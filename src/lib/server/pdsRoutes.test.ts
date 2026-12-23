// The server routes that read the signed-in user's own PDS: register GET,
// scrobble-token GET and reaction GET. The PDS comes from the user's DID
// document, so it goes through the shared resolver (checked endpoint) and the
// guarded fetch (no redirects, capped size). Only the network is faked here.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const DID = 'did:plc:abcdefghijklmnopqrstuvwx';
const PLAY_AGENT = 'nowplayingat/1.0 (+np.example; via Pano Scrobbler)';

vi.mock('$lib/server/session', () => ({ getSessionDid: async () => DID }));
vi.mock('$lib/server/db', () => ({
  getSession: async () => ({ hide_from_feed: true }),
  getScrobbleToken: async () => ({ created_at: '2026-12-01T00:00:00Z', last_used_at: null }),
  upsertSession: vi.fn(),
  upsertHideFromFeed: vi.fn(),
  upsertScrobbleToken: vi.fn(),
  deleteScrobbleToken: vi.fn(),
}));
vi.mock('$lib/server/oauth', () => ({ createSessionOAuthClient: vi.fn(), restoreOAuthSession: vi.fn() }));
vi.mock('$lib/server/configRecord', () => ({ configRepo: vi.fn(), writeHide: vi.fn() }));
vi.mock('$lib/server/publicAgent', () => ({ publicAgent: { getProfile: vi.fn() } }));

const register = await import('../../routes/api/register/+server');
const scrobbleToken = await import('../../routes/api/scrobble-token/+server');
const reaction = await import('../../routes/api/reaction/+server');

/** What the user's DID document names as PDS. */
let serviceEndpoint: string;
/** How the PDS answers: records per collection, or a redirect. */
let pds: { redirect?: boolean; records: Record<string, object[]> };
let requested: string[];

vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  requested.push(url.href);
  if (url.origin === 'https://plc.directory') {
    return Response.json({
      id: DID,
      service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint }],
    });
  }
  if (pds.redirect) return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } });
  const collection = url.searchParams.get('collection') ?? '';
  return Response.json({ records: pds.records[collection] ?? [] });
});
const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
afterAll(() => warn.mockRestore());

const event = (path: string) =>
  ({ url: new URL(`https://np.example${path}`), request: new Request(`https://np.example${path}`) }) as any;
const body = async (res: Response | Promise<Response>) => (await res).json();

const recentPlay = {
  uri: `at://${DID}/fm.teal.feed.play/3abc`,
  value: {
    trackName: 'Song',
    artists: [{ artistName: 'Artist' }],
    playedTime: new Date().toISOString(),
    submissionClientAgent: PLAY_AGENT,
  },
};
const otherClientPlay = {
  ...recentPlay,
  value: { ...recentPlay.value, submissionClientAgent: 'piper/1.0' },
};
const reactionRecord = {
  uri: `at://${DID}/com.suibari.nowplayingat.reaction/3abc`,
  cid: 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm',
  value: { subjectUri: 'at://did:plc:x/post/1', emoji: '🎵' },
};

beforeEach(() => {
  serviceEndpoint = 'https://pds.example.com';
  pds = {
    records: {
      'com.suibari.nowplayingat.config': [{ value: { hideFromFeed: false } }],
      'fm.teal.feed.play': [otherClientPlay, recentPlay],
      'com.suibari.nowplayingat.reaction': [reactionRecord],
    },
  };
  requested = [];
  warn.mockClear();
});

const pdsRequests = () => requested.filter((u) => !u.startsWith('https://plc.directory/'));

describe('a PDS that passes the check', () => {
  it('is read as before by the three routes', async () => {
    const reg = await body(register.GET(event('/api/register')));
    expect(reg).toMatchObject({ hide_from_feed: false, other_client_recent: true, setup_needed: false });

    const tok = await body(scrobbleToken.GET(event('/api/scrobble-token')));
    expect(tok.lastPlay).toEqual({
      track: 'Song',
      artist: 'Artist',
      playedAt: recentPlay.value.playedTime,
      client: 'Pano Scrobbler',
    });

    const rx = await body(reaction.GET(event('/api/reaction?subjectUri=at://did:plc:x/post/1')));
    expect(rx).toEqual({ uri: reactionRecord.uri, value: reactionRecord.value });

    expect(pdsRequests().every((u) => u.startsWith('https://pds.example.com/xrpc/'))).toBe(true);
  });
});

describe.each([
  ['http', 'http://pds.example.com'],
  ['an IP address', 'https://10.0.0.1'],
  ['a private name', 'https://pds.internal'],
  ['a path', 'https://pds.example.com/admin'],
])('a PDS endpoint with %s', (_, endpoint) => {
  beforeEach(() => {
    serviceEndpoint = endpoint;
  });

  it('is never requested, and is treated like a missing PDS', async () => {
    const reg = await body(register.GET(event('/api/register')));
    expect(reg).toMatchObject({ hide_from_feed: null, other_client_recent: false, setup_needed: false });
    expect((await body(scrobbleToken.GET(event('/api/scrobble-token')))).lastPlay).toBeNull();
    expect(await body(reaction.GET(event('/api/reaction?subjectUri=x')))).toBeNull();

    expect(pdsRequests()).toEqual([]);
    // DID and reason code only.
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^\\[pds\\] skipping "${DID}": endpoint_`)));
  });
});

describe('a PDS that answers with a redirect', () => {
  beforeEach(() => {
    pds.redirect = true;
  });

  it('is not followed by register and scrobble-token, which fall back as on a PDS error', async () => {
    const reg = await body(register.GET(event('/api/register')));
    expect(reg).toMatchObject({ hide_from_feed: null, other_client_recent: false });
    expect((await body(scrobbleToken.GET(event('/api/scrobble-token')))).lastPlay).toBeNull();
    expect(requested.some((u) => u.includes('169.254.169.254'))).toBe(false);
  });

  it('is not followed by reaction GET either', async () => {
    await expect(reaction.GET(event('/api/reaction?subjectUri=x'))).rejects.toThrow();
    expect(requested.some((u) => u.includes('169.254.169.254'))).toBe(false);
  });
});
