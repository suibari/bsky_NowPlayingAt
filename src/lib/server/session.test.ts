// Browser session (cookie v2) and the sign-in binding, end to end through the
// route handlers. PostgREST and the OAuth client's network calls are faked;
// the OAuth client's own state handling (stateStore) is the real one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { OAuthClient } from '@atproto/oauth-client';
import { JoseKey } from '@atproto/jwk-jose';
import { publicAgent } from '$lib/server/publicAgent';
import { getSessionDid, OAUTH_FLOW_COOKIE, SESSION_COOKIE, LEGACY_DID_COOKIE } from './session';
import { signSession } from './sessionToken';
import { env } from '$env/dynamic/private';
import { handle } from '../../hooks.server';
import { GET as login } from '../../routes/api/auth/login/+server';
import { GET as callback } from '../../routes/oauth/callback/+server';
import { POST as logout } from '../../routes/api/auth/logout/+server';
import { GET as migration } from '../../routes/api/migration/+server';
import { POST as feedPost } from '../../routes/api/feed/post/+server';

const DB = 'https://database.invalid';
const ORIGIN = 'http://127.0.0.1:5173';
const OWNER = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const OLD_SCOPE = 'atproto repo:com.suibari.nowplayingat.history';

type Cookie = { value: string; options: Record<string, unknown> };

/** A browser: a cookie jar shared by the requests made from it. */
function browser(initial: Record<string, string> = {}) {
  const jar = new Map<string, Cookie>(Object.entries(initial).map(([k, v]) => [k, { value: v, options: {} }]));
  return {
    jar,
    cookie: (name: string) => jar.get(name)?.value,
    event(path: string, init?: { method?: string; body?: unknown }): RequestEvent {
      const url = new URL(path, ORIGIN);
      const request = new Request(url, {
        method: init?.method ?? (init?.body === undefined ? 'GET' : 'POST'),
        body: init?.body === undefined ? undefined : JSON.stringify(init.body),
      });
      return {
        url,
        request,
        locals: {},
        platform: undefined,
        setHeaders: () => {},
        cookies: {
          get: (name: string) => jar.get(name)?.value,
          getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
          set: (name: string, value: string, options: Record<string, unknown>) => {
            jar.set(name, { value, options });
          },
          delete: (name: string) => {
            jar.delete(name);
          },
          serialize: () => '',
        },
      } as unknown as RequestEvent;
    },
  };
}

/** In-memory PostgREST for the tables these flows touch. */
function fakeDatabase() {
  const browserSessions = new Map<string, { sub: string; expires_at: string }>();
  const oauthStates = new Map<string, any>();
  const oauthSessions = new Map<string, any>([[OWNER, { authMethod: { method: 'none' } }]]);
  const requests: string[] = [];

  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    expect(url.origin).toBe(DB);
    const method = init?.method ?? 'GET';
    requests.push(`${method} ${url.pathname}`);
    const eq = (k: string) => url.searchParams.get(k)?.replace(/^eq\./, '') ?? '';

    switch (url.pathname) {
      case '/browser_sessions': {
        if (method === 'POST') {
          const row = JSON.parse(String(init!.body));
          if (!oauthSessions.has(row.sub)) return new Response('fk violation', { status: 409 });
          browserSessions.set(row.token_hash, { sub: row.sub, expires_at: row.expires_at });
          return new Response(null, { status: 201 });
        }
        const hash = eq('token_hash');
        const row = browserSessions.get(hash);
        if (method === 'DELETE') {
          browserSessions.delete(hash);
          return Response.json(row ? [row] : []);
        }
        const after = url.searchParams.get('expires_at')!.replace(/^gt\./, '');
        return Response.json(row && row.expires_at > after ? [{ sub: row.sub }] : []);
      }
      case '/oauth_sessions': {
        const sub = eq('sub');
        if (method === 'DELETE') {
          oauthSessions.delete(sub);
          for (const [h, r] of browserSessions) if (r.sub === sub) browserSessions.delete(h); // cascade
          return new Response(null, { status: 204 });
        }
        return Response.json(oauthSessions.has(sub) ? [{ session: oauthSessions.get(sub) }] : []);
      }
      case '/oauth_states': {
        if (method === 'POST') {
          const row = JSON.parse(String(init!.body));
          oauthStates.set(row.key, row.state);
          return new Response(null, { status: 201 });
        }
        const key = eq('key');
        if (method === 'DELETE') {
          oauthStates.delete(key);
          return new Response(null, { status: 204 });
        }
        return Response.json(oauthStates.has(key) ? [{ state: oauthStates.get(key) }] : []);
      }
      case '/sessions':
        return new Response(null, { status: 201 });
      case '/history_migrations':
        return Response.json([]);
    }
    throw new Error(`unexpected database request ${method} ${url.pathname}`);
  });
  return { browserSessions, oauthStates, oauthSessions, requests, fetchMock };
}

let db: ReturnType<typeof fakeDatabase>;
let dpopJwk: any;

beforeEach(async () => {
  db = fakeDatabase();
  dpopJwk = (await JoseKey.generate(['ES256'])).privateJwk;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});

  // authorize(): store the state like the real client does, keyed by the
  // OAuth `state` sent to the authorization server.
  let n = 0;
  vi.spyOn(OAuthClient.prototype, 'authorize').mockImplementation(async function (this: any, _input, options) {
    const key = `flow-${++n}`;
    await this.stateStore.set(key, { appState: options?.state, dpopKey: await JoseKey.fromJWK(dpopJwk) });
    return new URL(`https://authorization.invalid/?state=${key}`);
  });
  // callback(): the real client's first steps (look the state up, delete it,
  // hand back appState), then a successful token exchange.
  vi.spyOn(OAuthClient.prototype, 'callback').mockImplementation(async function (this: any, params: URLSearchParams) {
    const key = params.get('state')!;
    const stored = await this.stateStore.get(key);
    if (!stored) throw new Error(`Unknown authorization session "${key}"`);
    await this.stateStore.del(key);
    return {
      session: { did: OWNER, getTokenInfo: async () => ({ scope: 'atproto' }) },
      state: stored.appState ?? null,
    } as any;
  });
  vi.spyOn(publicAgent, 'getProfile').mockResolvedValue({ data: { handle: 'owner.invalid' } } as any);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function startLogin(client: ReturnType<typeof browser>): Promise<string> {
  const res = await login(client.event('/api/auth/login?handle=owner.invalid') as any);
  expect(res.status).toBe(200);
  const { url } = await res.json();
  return new URL(url).searchParams.get('state')!;
}

async function thrown(p: unknown): Promise<any> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a throw');
}

async function signIn() {
  const client = browser();
  const state = await startLogin(client);
  const r = await thrown(callback(client.event(`/oauth/callback?state=${state}&code=x`) as any));
  expect(r).toMatchObject({ status: 302, location: '/' });
  return client;
}

describe('sign-in', () => {
  it('binds the callback to the starting browser and issues a v2 session', async () => {
    const client = browser();
    const state = await startLogin(client);
    expect(client.jar.get(OAUTH_FLOW_COOKIE)?.options).toMatchObject({ httpOnly: true, sameSite: 'lax', maxAge: 30 * 60 });

    const r = await thrown(callback(client.event(`/oauth/callback?state=${state}&code=x`) as any));
    expect(r).toMatchObject({ status: 302, location: '/' });
    expect(client.cookie(OAUTH_FLOW_COOKIE)).toBeUndefined();

    const token = client.cookie(SESSION_COOKIE)!;
    expect(token).toMatch(/^v2\.[a-f0-9]{64}$/);
    expect(client.jar.get(SESSION_COOKIE)!.options).toMatchObject({ httpOnly: true, maxAge: 30 * 24 * 60 * 60 });
    const [[hash, row]] = [...db.browserSessions];
    expect(hash).not.toContain(token.slice(3));
    expect(row.sub).toBe(OWNER);

    expect(await getSessionDid(client.event('/api/me'))).toBe(OWNER);
    const res = await migration(client.event('/api/migration') as any);
    expect(res.status).toBe(200);
  });

  it('sends a callback from another browser back to / with a message, keeping the flow usable', async () => {
    const owner = browser();
    const state = await startLogin(owner);

    // No flow cookie at all (e.g. the link was opened in another browser).
    const stranger = browser();
    const r1 = await thrown(callback(stranger.event(`/oauth/callback?state=${state}&code=x`) as any));
    expect(r1).toMatchObject({ status: 303, location: '/?auth_error=restart' });

    // Another browser with its own, different sign-in in progress.
    const other = browser();
    await startLogin(other);
    const r2 = await thrown(callback(other.event(`/oauth/callback?state=${state}&code=x`) as any));
    expect(r2).toMatchObject({ status: 303, location: '/?auth_error=restart' });
    expect(other.cookie(SESSION_COOKIE)).toBeUndefined();
    expect(db.browserSessions.size).toBe(0);
    expect(db.oauthStates.has(state)).toBe(true);

    // The browser that started it can still finish.
    const r3 = await thrown(callback(owner.event(`/oauth/callback?state=${state}&code=x`) as any));
    expect(r3).toMatchObject({ status: 302, location: '/' });
    expect(await getSessionDid(owner.event('/api/me'))).toBe(OWNER);
  });

  it('requires starting again once the flow cookie has expired', async () => {
    const client = browser();
    const state = await startLogin(client);
    client.jar.delete(OAUTH_FLOW_COOKIE); // the browser drops it after 30 minutes
    const r = await thrown(callback(client.event(`/oauth/callback?state=${state}&code=x`) as any));
    expect(r).toMatchObject({ status: 303, location: '/?auth_error=restart' });
    expect(OAuthClient.prototype.callback).not.toHaveBeenCalled();
  });
});

describe('browser session', () => {
  it('is looked up once per request', async () => {
    const client = await signIn();
    const event = client.event('/api/me');
    db.requests.length = 0;
    expect(await getSessionDid(event)).toBe(OWNER);
    expect(await getSessionDid(event)).toBe(OWNER);
    expect(db.requests).toEqual(['GET /browser_sessions']);
  });

  it('is rejected and its cookie dropped after it expires', async () => {
    const client = await signIn();
    const [row] = db.browserSessions.values();
    row.expires_at = new Date(Date.now() - 1000).toISOString();
    expect(await getSessionDid(client.event('/api/me'))).toBeNull();
    expect(client.cookie(SESSION_COOKIE)).toBeUndefined();
  });

  it('is revoked on the server by sign-out', async () => {
    const revoke = vi.spyOn(OAuthClient.prototype, 'revoke').mockRejectedValue(new Error('revocation outage'));
    const client = await signIn();
    const copied = browser({ [SESSION_COOKIE]: client.cookie(SESSION_COOKIE)! });

    const res = await logout(client.event('/api/auth/logout', { body: {} }) as any);
    expect(res.status).toBe(200);
    expect(revoke).toHaveBeenCalledWith(OWNER);
    expect(client.cookie(SESSION_COOKIE)).toBeUndefined();
    expect(db.browserSessions.size).toBe(0);

    // A copy of the cookie made before sign-out no longer works.
    expect(await thrown(migration(copied.event('/api/migration') as any))).toMatchObject({ status: 401 });
  });

  it('never trusts the old unsigned did cookie, and deletes it', async () => {
    const client = browser({ [LEGACY_DID_COOKIE]: OWNER });
    const event = client.event('/api/me');
    await handle({ event, resolve: async () => new Response('ok') } as any);
    expect(client.cookie(LEGACY_DID_COOKIE)).toBeUndefined();
    expect(await getSessionDid(event)).toBeNull();
    expect(db.requests).toEqual([]);
  });
});

describe('v1 cookie migration', () => {
  const run = async (client: ReturnType<typeof browser>) => {
    const event = client.event('/api/me');
    await handle({ event, resolve: async () => new Response('ok') } as any);
    return event;
  };

  it('moves a valid v1 cookie to a v2 session with the same expiry', async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const client = browser({ [SESSION_COOKIE]: await signSession(OWNER, env.SESSION_SECRET!, exp) });
    const event = await run(client);

    expect(client.cookie(SESSION_COOKIE)).toMatch(/^v2\./);
    const [row] = db.browserSessions.values();
    expect(row).toEqual({ sub: OWNER, expires_at: new Date(exp * 1000).toISOString() });
    db.requests.length = 0;
    expect(await getSessionDid(event)).toBe(OWNER);
    expect(db.requests).toEqual([]); // resolved during the move
    expect(await getSessionDid(client.event('/api/me'))).toBe(OWNER);
  });

  it('drops a v1 cookie whose OAuth session is gone', async () => {
    db.oauthSessions.clear();
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const client = browser({ [SESSION_COOKIE]: await signSession(OWNER, env.SESSION_SECRET!, exp) });
    const event = await run(client);
    expect(client.cookie(SESSION_COOKIE)).toBeUndefined();
    expect(await getSessionDid(event)).toBeNull();
  });

  it('drops a forged or expired v1 cookie', async () => {
    const past = Math.floor(Date.now() / 1000) - 10;
    for (const value of [
      await signSession(OWNER, 'another-secret', past + 3600),
      await signSession(OWNER, env.SESSION_SECRET!, past),
    ]) {
      const client = browser({ [SESSION_COOKIE]: value });
      const event = await run(client);
      expect(client.cookie(SESSION_COOKIE)).toBeUndefined();
      expect(await getSessionDid(event)).toBeNull();
    }
    expect(db.browserSessions.size).toBe(0);
  });
});

describe('manual post', () => {
  it('goes through the scope check and refuses a pre-teal grant', async () => {
    const client = await signIn();
    vi.spyOn(OAuthClient.prototype, 'restore').mockResolvedValue({
      did: OWNER,
      getTokenInfo: async () => ({ scope: OLD_SCOPE }),
    } as any);
    const song = { track: { title: 'A song', artist: 'An artist' } };
    const e = await thrown(feedPost(client.event('/api/feed/post', { body: song }) as any));
    expect(e).toMatchObject({ status: 403, body: { message: 'REAUTH_REQUIRED' } });
  });
});
