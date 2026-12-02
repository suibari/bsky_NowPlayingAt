import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { Agent } from '@atproto/api';
import { JoseKey } from '@atproto/jwk-jose';
import { OAuthClient } from '@atproto/oauth-client';

const database = 'https://database.invalid';
const loopback = 'http://127.0.0.1:5173';
const site = 'https://nowplaying.invalid';
const owner = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const otherUser = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb';
const privateEnv = {
  POSTGREST_URL: database,
  CF_CLIENT_ID: 'test',
  CF_CLIENT_SECRET: 'test',
};

// Resolve the SvelteKit imports without starting the application's live bindings.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '$env/dynamic/private') {
      return nextResolve(`data:text/javascript,export const env = ${JSON.stringify(privateEnv)}`, context);
    }
    if (specifier.startsWith('$lib/')) {
      return nextResolve(new URL(`../src/lib/${specifier.slice(5)}.ts`, import.meta.url).href, context);
    }
    if (context.parentURL?.includes('/src/lib/server/') && ['./db', './session'].includes(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { publicAgent } = await import('../src/lib/atproto.ts');
const { getDid, startBrowserSession } = await import('../src/lib/server/session.ts');
const { GET: login } = await import('../src/routes/api/auth/login/+server.ts');
const { GET: callback } = await import('../src/routes/oauth/callback/+server.ts');
const { POST: logout } = await import('../src/routes/api/auth/logout/+server.ts');
const { GET: registration, PATCH: updateRegistration } = await import('../src/routes/api/register/+server.ts');
const { POST: config } = await import('../src/routes/api/config/+server.ts');
const { POST: post } = await import('../src/routes/api/feed/post/+server.ts');

function browser(origin, initialCookies = []) {
  const values = new Map(initialCookies);
  const options = new Map();
  return {
    values,
    options,
    event(path, body, method = body === undefined ? 'GET' : 'POST') {
      const url = new URL(path, origin);
      return {
        url,
        request: new Request(url, { method, body: JSON.stringify(body) }),
        setHeaders: (headers) => assert.equal(headers['cache-control'], 'no-store'),
        cookies: {
          get: (name) => values.get(name),
          set(name, value, attributes) {
            values.set(name, value);
            options.set(name, attributes);
          },
          delete: (name) => values.delete(name),
        },
      };
    },
  };
}

function mockDatabase(t) {
  const sessions = new Map();
  const oauthStates = new Map();
  const calls = t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, database);
    if (url.pathname === '/browser_sessions') {
      if (init.method === 'POST') {
        const row = JSON.parse(init.body);
        sessions.set(row.token_hash, row);
        return new Response(null, { status: 201 });
      }
      const hash = url.searchParams.get('token_hash').slice(3);
      const current = url.searchParams.get('expires_at').slice(3);
      const row = sessions.get(hash);
      if (!row || row.expires_at <= current) return Response.json([]);
      if (init.method === 'DELETE') sessions.delete(hash);
      return Response.json([{ sub: row.sub }]);
    }
    if (url.pathname === '/oauth_sessions') {
      assert.equal(url.searchParams.get('sub'), `eq.${owner}`);
      return Response.json([{ session: { authMethod: { method: 'none' } } }]);
    }
    if (url.pathname === '/oauth_states') {
      const key = url.searchParams.get('key').slice(3);
      const state = oauthStates.get(key);
      if (init.method === 'DELETE') {
        oauthStates.delete(key);
        return new Response(null, { status: 204 });
      }
      return Response.json(state ? [{ state }] : []);
    }
    if (url.pathname === '/sessions') {
      if (init.method === 'POST') {
        const row = JSON.parse(init.body);
        assert.equal(row.did, owner);
        if ('hide_from_feed' in row) {
          assert.equal(row.hide_from_feed, true);
          assert.equal(init.headers.Prefer, 'resolution=merge-duplicates');
        } else {
          assert.equal(init.headers.Prefer, 'resolution=ignore-duplicates');
        }
        return new Response(null, { status: 201 });
      }
      assert.equal(url.searchParams.get('did'), `eq.${owner}`);
      return Response.json([{ lastfm_username: 'owner-lastfm', enabled: true }]);
    }
    assert.fail(`Unexpected database request to ${url.pathname}`);
  });
  return { sessions, oauthStates, calls };
}

test('OAuth sign-in binds the verified subject to normal settings and posting, then revokes it on logout', async (t) => {
  const { sessions, oauthStates } = mockDatabase(t);
  const client = browser(loopback, [['did', otherUser]]);
  const flow = 'synthetic-flow';
  const key = await JoseKey.generate(['ES256']);
  t.mock.method(OAuthClient.prototype, 'authorize', async (handle, options) => {
    const state = handle === 'owner.invalid' ? flow : 'other-synthetic-flow';
    oauthStates.set(state, { appState: options.state, dpopJwk: key.privateJwk });
    return new URL('https://authorization.invalid/');
  });
  const actualCallback = OAuthClient.prototype.callback;
  const callbackMock = t.mock.method(OAuthClient.prototype, 'callback', async function (params) {
    // Keep the real state's browser check before simulating a successful exchange.
    if (!await this.stateStore.get(params.get('state'))) return actualCallback.call(this, params);
    await this.stateStore.del(params.get('state'));
    return { session: { did: owner } };
  });
  t.mock.method(publicAgent, 'getProfile', async ({ actor }) => {
    assert.equal(actor, owner);
    return { data: { handle: 'owner.invalid' } };
  });
  const restore = t.mock.method(OAuthClient.prototype, 'restore', async (did) => {
    assert.equal(did, owner);
    return { did, async fetchHandler(path, init) {
      const url = new URL(path, 'https://pds.invalid');
      if (url.pathname.endsWith('.listRecords')) {
        assert.equal(url.searchParams.get('repo'), owner);
        return Response.json({ records: [] });
      }
      assert.ok(url.pathname.endsWith('.createRecord'));
      const record = await new Response(init.body).json();
      assert.equal(record.repo, owner);
      return Response.json({
        uri: `at://${owner}/${record.collection}/test`,
        cid: 'bafyreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      });
    } };
  });
  const sendPost = t.mock.method(Agent.prototype, 'post', async function () {
    assert.equal(this.did, owner);
    return { uri: `at://${owner}/app.bsky.feed.post/test` };
  });
  const revoke = t.mock.method(OAuthClient.prototype, 'revoke', async (did) => {
    assert.equal(did, owner);
    throw new Error('Synthetic revocation service outage');
  });

  assert.equal((await login(client.event('/api/auth/login?handle=owner.invalid'))).status, 200);
  const callbackPath = '/oauth/callback?state=synthetic-flow';
  await assert.rejects(callback(browser(loopback).event(callbackPath)), { status: 400 });
  assert.equal(callbackMock.mock.callCount(), 0);
  assert.equal(oauthStates.has(flow), true);
  const separateClient = browser(loopback);
  await login(separateClient.event('/api/auth/login?handle=other.invalid'));
  t.mock.method(console, 'error', () => {});
  await assert.rejects(callback(separateClient.event(callbackPath)), { status: 500 });
  assert.equal(oauthStates.has(flow), true);
  await assert.rejects(callback(client.event(callbackPath)), { status: 302, location: '/' });
  assert.equal(client.values.has('did'), false);
  assert.equal(client.values.has('nowplaying_oauth'), false);
  const issuedCookies = [...client.values];
  assert.equal((await registration(client.event('/api/register')).then((res) => res.json())).lastfm_username, 'owner-lastfm');
  assert.equal((await updateRegistration(client.event('/api/register', { hide_from_feed: true }, 'PATCH'))).status, 200);
  assert.equal((await config(client.event('/api/config', {}))).status, 200);
  const song = { track: { title: 'A song', artist: 'An artist' } };
  assert.equal((await post(client.event('/api/feed/post', song))).status, 200);
  assert.equal(sendPost.mock.callCount(), 1);
  assert.equal(restore.mock.callCount(), 2);

  assert.equal((await logout(client.event('/api/auth/logout', {}))).status, 200);
  assert.equal(revoke.mock.callCount(), 1);
  assert.equal(sessions.size, 0);
  const signedOut = browser(loopback, issuedCookies);
  await assert.rejects(updateRegistration(signedOut.event('/api/register', { hide_from_feed: true }, 'PATCH')), { status: 401 });
  await assert.rejects(registration(signedOut.event('/api/register')), { status: 401 });
  await assert.rejects(post(signedOut.event('/api/feed/post', song)), { status: 401 });
  assert.equal(restore.mock.callCount(), 2);
});

test('browser sessions are opaque, origin-bound and time-limited', async (t) => {
  const { sessions, calls } = mockDatabase(t);
  const legacy = browser(site, [['did', owner]]);
  assert.equal(await getDid(legacy.event('/api/me')), null);
  assert.equal(legacy.values.has('did'), false);
  assert.equal(calls.mock.callCount(), 0);

  const client = browser(site);
  await startBrowserSession(client.event('/oauth/callback'), { did: owner });
  const name = '__Host-nowplaying_session';
  const token = client.values.get(name);
  assert.deepEqual(client.options.get(name), {
    path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 30 * 24 * 60 * 60,
  });
  const [[hash, row]] = [...sessions];
  assert.notEqual(token, hash);
  assert.notEqual(token, owner);
  assert.equal(await getDid(client.event('/api/me')), owner);
  assert.equal(await getDid(browser('https://another.invalid', [[name, token]]).event('/api/me')), null);
  row.expires_at = new Date(0).toISOString();
  assert.equal(await getDid(client.event('/api/me')), null);
  assert.equal(client.values.has(name), false);
});
