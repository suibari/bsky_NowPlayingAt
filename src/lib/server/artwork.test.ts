// Subrequest budget of artwork lookups (issue #52). Cloudflare Workers' free
// plan stops an invocation at 50 subrequests: every fetch, every hop of a
// followed redirect, and calls to bindings such as the Cache API all count.
// The fake network below charges each request what it would cost on Workers
// and the tests drive the lookups down their longest paths.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '$env/dynamic/private';

const WORKERS_FREE_SUBREQUESTS = 50;

const db = { getSession: vi.fn(), markAutoPosted: vi.fn() };
const createShare = vi.fn();
vi.mock('$lib/server/db', () => db);
vi.mock('$lib/server/plays', () => ({ createShare }));
vi.mock('$lib/server/image', () => ({
  processImage: async (blob: Blob) => ({ blob, width: 1, height: 1 }),
}));

const { resolveArtworkUrl, MB_THUMB_TRIES, MB_ORIGINAL_TRIES } = await import('./artwork');
const { maybeAutoPost } = await import('./autoPost');
const artworkApi = await import('../../routes/api/artwork/+server');

const RELEASE = '11111111-1111-4111-8111-111111111111';
const releaseId = (i: number) => `22222222-2222-4222-8222-${String(i).padStart(12, '0')}`;

/** What the fake catalogs know. Everything misses unless set. */
interface World {
  /** Releases listed by the MusicBrainz recording search. */
  releases: number;
  /** `release/<id>/<size>` paths that CAA redirects to an image. */
  caaHits: Set<string>;
  youtubeThumb?: string;
}

let world: World;
let subrequests = 0;
let caaInits: RequestInit[] = [];

const ARCHIVE = 'https://archive.org/download/mbid-x/mbid-x-1';

function caaPath(url: URL): string {
  return url.pathname.replace(/^\//, '');
}

vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  subrequests++;
  switch (url.host) {
    case 'itunes.apple.com':
      return Response.json({ results: [] });
    case 'api.deezer.com':
      return Response.json({ data: [] });
    case 'musicbrainz.org':
      if (url.pathname.startsWith('/ws/2/release/')) {
        return Response.json({ 'release-group': { id: '33333333-3333-4333-8333-333333333333' } });
      }
      return Response.json({
        recordings: [{ releases: Array.from({ length: world.releases }, (_, i) => ({ id: releaseId(i) })) }],
      });
    case 'coverartarchive.org': {
      caaInits.push(init ?? {});
      const path = caaPath(url);
      if (!world.caaHits.has(path)) return new Response('not found', { status: 404 });
      const ext = path.endsWith('front-500') ? '_thumb500.jpg' : '.jpg';
      return new Response(null, { status: 307, headers: { location: `${ARCHIVE}${ext}` } });
    }
    case 'www.googleapis.com':
      return Response.json({
        items: world.youtubeThumb ? [{ snippet: { thumbnails: { high: { url: world.youtubeThumb } } } }] : [],
      });
    case 'archive.org':
      // archive.org redirects once more to a storage node: two subrequests.
      subrequests++;
      return new Response(new Blob([new Uint8Array([1])], { type: 'image/jpeg' }));
    case 'i.ytimg.com':
      return new Response(new Blob([new Uint8Array([1])], { type: 'image/jpeg' }));
    default:
      throw new Error(`unexpected fetch ${url}`);
  }
});

// Workers' Cache API: each match/put is a subrequest.
const cacheStore = new Map<string, Response>();
vi.stubGlobal('caches', {
  default: {
    match: async (req: Request) => {
      subrequests++;
      return cacheStore.get(req.url)?.clone();
    },
    put: async (req: Request, res: Response) => {
      subrequests++;
      cacheStore.set(req.url, res);
    },
  },
});

const savedYoutubeKey = env.YOUTUBE_API_KEY;
afterAll(() => {
  env.YOUTUBE_API_KEY = savedYoutubeKey;
});

beforeEach(() => {
  env.YOUTUBE_API_KEY = 'test-key';
  world = { releases: 100, caaHits: new Set() };
  subrequests = 0;
  caaInits = [];
  cacheStore.clear();
  vi.clearAllMocks();
});

const thumb = (i: number) => `release/${releaseId(i)}/front-500`;
const original = (i: number) => `release/${releaseId(i)}/front`;

/** The scenarios that reach deepest into the fallback chain. */
const worstWorlds: Array<[string, () => Partial<World>]> = [
  ['nothing found anywhere', () => ({})],
  ['only the last thumbnail tried', () => ({ caaHits: new Set([thumb(MB_THUMB_TRIES - 1)]) })],
  ['only the last original tried', () => ({ caaHits: new Set([original(MB_ORIGINAL_TRIES - 1)]) })],
  ['only YouTube', () => ({ youtubeThumb: 'https://i.ytimg.com/vi/x/hqdefault.jpg' })],
];

describe('MusicBrainz release tries', () => {
  it('try thumbnails of the first releases, then originals of fewer, however many releases there are', async () => {
    const r = await resolveArtworkUrl('Artist', 'Song', undefined);
    expect(r.artworkUrl).toBeUndefined();
    const tried = caaInits.length;
    expect(tried).toBe(MB_THUMB_TRIES + MB_ORIGINAL_TRIES);
  });

  it('prefer a later release thumbnail over an earlier release original', async () => {
    world.caaHits = new Set([original(0), thumb(5)]);
    const r = await resolveArtworkUrl('Artist', 'Song', undefined);
    expect(r.artworkUrl).toBe(`${ARCHIVE}_thumb500.jpg`);
  });

  it('fall back to an original image when no tried release has a thumbnail', async () => {
    world.caaHits = new Set([original(1)]);
    const r = await resolveArtworkUrl('Artist', 'Song', undefined);
    expect(r.artworkUrl).toBe(`${ARCHIVE}.jpg`);
  });

  it('never try releases beyond the cap', async () => {
    world.caaHits = new Set([thumb(MB_THUMB_TRIES), original(MB_ORIGINAL_TRIES)]);
    const r = await resolveArtworkUrl('Artist', 'Song', undefined);
    expect(r.artworkUrl).toBeUndefined();
  });

  it('read Cover Art Archive redirects instead of following them (one subrequest per lookup)', async () => {
    await resolveArtworkUrl('Artist', 'Song', undefined, RELEASE);
    expect(caaInits.length).toBeGreaterThan(0);
    for (const init of caaInits) expect(init.redirect).toBe('manual');
  });
});

describe('worst-case subrequests stay under the Workers free plan limit', () => {
  // cache.match 1 + CAA release 1 + catalogs 3 terms × 3 + release lookup 1
  // + CAA release group 1 + recording search 1 + release tries + YouTube 1 + cache.put 1
  const API_WORST = 16 + MB_THUMB_TRIES + MB_ORIGINAL_TRIES;

  it.each(worstWorlds)('/api/artwork: %s', async (_name, w) => {
    Object.assign(world, w());
    // Three artist spellings: "A feat. B" adds the lead artist's search.
    const res = await artworkApi.GET({
      url: new URL(`https://np.example/api/artwork?artist=A+feat.+B&title=Song&release=${RELEASE}`),
      platform: undefined,
    } as any);
    expect([302, 404]).toContain(res.status);
    expect(subrequests).toBeLessThanOrEqual(API_WORST);
    expect(subrequests).toBeLessThan(WORKERS_FREE_SUBREQUESTS);
  });

  it('/api/artwork reaches the computed worst case when nothing is found', async () => {
    await artworkApi.GET({
      url: new URL(`https://np.example/api/artwork?artist=A+feat.+B&title=Song&release=${RELEASE}`),
      platform: undefined,
    } as any);
    expect(subrequests).toBe(API_WORST);
    expect(API_WORST).toBe(32);
  });

  // getSession 1 + catalogs 9 + recording search 1 + release tries
  // + either (YouTube search 1 + its thumbnail 1) or (CAA image via archive.org's redirect 2)
  // + uploadBlob 1 + post 1 + markAutoPosted 1 + createShare 1
  const AUTO_POST_WORST = 17 + MB_THUMB_TRIES + MB_ORIGINAL_TRIES;

  it.each(worstWorlds)('auto-post: %s', async (_name, w) => {
    Object.assign(world, w());
    db.getSession.mockImplementation(async () => {
      subrequests++;
      return { enabled: true, post_probability: 100, attach_image: true, custom_text: null };
    });
    db.markAutoPosted.mockImplementation(async () => void subrequests++);
    createShare.mockImplementation(async () => {
      subrequests++;
      return { uri: 'at://share', cid: 'c' };
    });
    const agent = {
      uploadBlob: async () => (subrequests++, { data: { blob: { ref: 'b' } } }),
      post: async () => (subrequests++, { uri: 'at://post', cid: 'c' }),
    };
    const result = await maybeAutoPost({
      agent: agent as any,
      did: 'did:plc:a',
      play: {
        uri: 'at://did:plc:a/fm.teal.alpha.feed.play/x',
        cid: 'c',
        value: { trackName: 'Song', artists: [{ artistName: 'A feat. B' }], playedTime: new Date().toISOString() } as any,
      },
      kind: 'single',
      receivedAt: new Date(),
      random: 0,
    });
    expect(result.postUri).toBe('at://post');
    expect(subrequests).toBeLessThanOrEqual(AUTO_POST_WORST);
    expect(AUTO_POST_WORST).toBe(33);
    expect(subrequests).toBeLessThan(WORKERS_FREE_SUBREQUESTS);
  });
});
