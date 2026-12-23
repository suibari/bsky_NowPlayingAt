import { beforeEach, describe, expect, it, vi } from 'vitest';
import { error } from '@sveltejs/kit';

const DID = 'did:plc:a';
const db = {
  getSession: vi.fn(),
  upsertSession: vi.fn(),
  upsertHideFromFeed: vi.fn(),
  getScrobbleToken: async () => null,
};
const restoreOAuthSession = vi.fn();
const writeHide = vi.fn();
vi.mock('$lib/server/db', () => db);
vi.mock('$lib/server/session', () => ({ getSessionDid: async () => DID }));
vi.mock('$lib/server/oauth', () => ({ createSessionOAuthClient: async () => ({}), restoreOAuthSession }));
vi.mock('$lib/server/configRecord', () => ({ configRepo: () => 'repo', writeHide }));
vi.mock('$lib/server/publicAgent', () => ({
  publicAgent: { getProfile: async () => ({ data: { handle: 'a.test' } }) },
}));
vi.mock('$shared/pdsEndpoint', () => ({ getPdsEndpoint: async () => 'https://pds.example' }));
vi.mock('@atproto/api', () => ({ Agent: class {} }));

const api = await import('../../routes/api/register/+server');
let config: object | null | undefined;
vi.stubGlobal('fetch', async (input: URL) => {
  if (!String(input).includes('nowplayingat.config')) return Response.json({ records: [] });
  if (config === null) return new Response('', { status: 502 });
  return Response.json({ records: config ? [{ value: config }] : [] });
});

const call = (method: 'GET' | 'POST' | 'PATCH', body?: object) =>
  api[method]({
    url: new URL('https://np.example/api/register'),
    request: new Request('https://np.example/api/register', {
      method,
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  } as any) as Promise<Response>;
const shownHide = async () => (await (await call('GET')).json()).hide_from_feed;

beforeEach(() => {
  vi.resetAllMocks();
  config = undefined;
  db.getSession.mockResolvedValue({ hide_from_feed: true });
  restoreOAuthSession.mockResolvedValue({});
  writeHide.mockResolvedValue(undefined);
});

describe('GET /api/register', () => {
  it('prefers the record, then the database, and reports an unknown value as null', async () => {
    expect(await shownHide()).toBe(true);
    config = { hideFromFeed: false };
    expect(await shownHide()).toBe(false);
    config = null;
    expect(await shownHide()).toBeNull();
  });
});

describe('POST /api/register', () => {
  it('writes the record before the database', async () => {
    db.upsertSession.mockImplementation(async () => expect(writeHide).toHaveBeenCalledWith('repo', true));
    expect((await call('POST', { enabled: true, hide_from_feed: true })).status).toBe(200);
    expect(db.upsertSession).toHaveBeenCalledWith(expect.objectContaining({ hide_from_feed: true }));
  });

  it('leaves the hide setting alone when it is not included', async () => {
    expect((await call('POST', { enabled: true })).status).toBe(200);
    expect(writeHide).not.toHaveBeenCalled();
    expect(db.upsertSession.mock.calls[0][0].hide_from_feed).toBeUndefined();
  });

  it('saves nothing when the PDS refuses', async () => {
    writeHide.mockRejectedValue(new Error('PDS down'));
    const res = await call('POST', { enabled: true, hide_from_feed: true });
    expect([res.status, await res.json()]).toEqual([502, { error: 'PDS_SAVE_FAILED' }]);
    expect(db.upsertSession).not.toHaveBeenCalled();
  });

  it('passes a missing scope on, so the UI asks for a new sign-in', async () => {
    restoreOAuthSession.mockImplementation(async () => error(403, 'REAUTH_REQUIRED'));
    await expect(call('POST', { hide_from_feed: true })).rejects.toMatchObject({ status: 403 });
    expect(db.upsertSession).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/register', () => {
  it('saves only the hide setting, and rejects a value that is not a boolean', async () => {
    expect((await call('PATCH', { hide_from_feed: false })).status).toBe(200);
    expect(db.upsertHideFromFeed).toHaveBeenCalledWith(DID, 'a.test', false);
    await expect(call('PATCH', {})).rejects.toMatchObject({ status: 400 });
  });
});
