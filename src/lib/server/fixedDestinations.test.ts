// Fixed-destination calls from the Workers code (Discogs, YouTube, the
// catalog searches, PostgREST, the AppView): bounded in time and size, and
// requests carrying credentials refuse redirects. A request that hits a limit
// fails the way any other failed request did before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '$env/dynamic/private';
import { searchDiscogsQuery } from './music';
import { resolveArtworkUrl } from './artwork';
import { getSession } from './db';
import { publicAgent } from './publicAgent';

type Call = { url: URL; init?: RequestInit };
let calls: Call[];

/** Global fetch stand-in; `route` answers each request, or never (null). */
function stubFetch(route: (url: URL) => Response | null) {
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    calls.push({ url, init: input instanceof Request ? { redirect: input.redirect, signal: input.signal, ...init } : init });
    const res = route(url);
    if (res) return Promise.resolve(res);
    return new Promise<Response>((_, reject) => {
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      signal?.addEventListener('abort', () => reject(signal.reason));
    });
  }));
}

const redirectAway = () => new Response(null, { status: 302, headers: { location: 'https://attacker.example/' } });
const callsTo = (host: string) => calls.filter((c) => c.url.host === host);

const saved = { ...env };
beforeEach(() => {
  calls = [];
  env.DISCOGS_TOKEN = 'discogs-test-token';
  env.YOUTUBE_API_KEY = 'youtube-test-key';
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  Object.assign(env, saved);
});

describe('Discogs search (token in the URL)', () => {
  it('refuses a redirect and answers no results, as for any failure', async () => {
    stubFetch(redirectAway);
    expect(await searchDiscogsQuery('oasis')).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0].init?.redirect).toBe('manual');
  });

  it('times out instead of waiting forever', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    stubFetch(() => null);
    const p = searchDiscogsQuery('oasis');
    await vi.advanceTimersByTimeAsync(8000);
    expect(await p).toEqual([]);
  });

  it('gives up on an oversized answer', async () => {
    stubFetch(() => new Response('', { headers: { 'content-length': String(5 * 1024 * 1024) } }));
    expect(await searchDiscogsQuery('oasis')).toEqual([]);
  });
});

describe('artwork lookups', () => {
  // Every catalog misses, so the lookup reaches YouTube.
  const misses = (url: URL): Response | null => {
    switch (url.host) {
      case 'itunes.apple.com':
        return Response.json({ results: [] });
      case 'api.deezer.com':
        return Response.json({ data: [] });
      case 'musicbrainz.org':
        return Response.json({ recordings: [] });
      default:
        return null;
    }
  };

  it('YouTube (API key in the URL) times out instead of holding the request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    stubFetch(misses);
    const p = resolveArtworkUrl('Artist', 'Song', undefined);
    await vi.advanceTimersByTimeAsync(8000);
    expect((await p).artworkUrl).toBeUndefined();
    expect(callsTo('www.googleapis.com')).toHaveLength(1);
  });

  it('YouTube refuses a redirect; the keyless catalogs still follow theirs', async () => {
    stubFetch((url) => (url.host === 'www.googleapis.com' ? redirectAway() : misses(url)));
    expect((await resolveArtworkUrl('Artist', 'Song', undefined)).artworkUrl).toBeUndefined();
    expect(callsTo('www.googleapis.com')[0].init?.redirect).toBe('manual');
    for (const host of ['itunes.apple.com', 'api.deezer.com', 'musicbrainz.org']) {
      expect(callsTo(host).length).toBeGreaterThan(0);
      for (const c of callsTo(host)) expect(c.init?.redirect).toBe('follow');
    }
  });

  it('an oversized catalog answer counts as a failed search', async () => {
    stubFetch((url) =>
      url.host === 'itunes.apple.com' || url.host === 'api.deezer.com'
        ? new Response('', { headers: { 'content-length': String(5 * 1024 * 1024) } })
        : url.host === 'www.googleapis.com'
          ? Response.json({ items: [] })
          : misses(url));
    expect(await resolveArtworkUrl('Artist', 'Song', undefined)).toEqual({ artworkUrl: undefined, unreachable: true });
  });

  it('Cover Art Archive still yields the Location of its redirect', async () => {
    const mbid = '11111111-1111-4111-8111-111111111111';
    stubFetch((url) =>
      url.host === 'coverartarchive.org'
        ? new Response('redirecting', { status: 307, headers: { location: 'https://archive.org/download/x_thumb500.jpg' } })
        : misses(url));
    expect(await resolveArtworkUrl('Artist', 'Song', undefined, mbid)).toEqual({
      artworkUrl: 'https://archive.org/download/x_thumb500.jpg',
    });
    expect(callsTo('coverartarchive.org')[0].init?.redirect).toBe('manual');
  });
});

describe('PostgREST (Cloudflare Access headers)', () => {
  it('refuses a redirect with manual + status check and fails like an error status', async () => {
    stubFetch(redirectAway);
    await expect(getSession('did:plc:a')).rejects.toThrow('redirect refused');
    expect(calls).toHaveLength(1);
    expect(calls[0].init?.redirect).toBe('manual');
    expect(calls[0].url.host).toBe('database.invalid');
  });

  it('times out a database that never answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    stubFetch(() => null);
    const p = getSession('did:plc:a');
    const settled = p.catch((e) => e);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(String(await settled)).toContain('timed out');
  });

  it('reads a normal answer unchanged', async () => {
    stubFetch(() => Response.json([{ did: 'did:plc:a', enabled: true }]));
    expect(await getSession('did:plc:a')).toEqual({ did: 'did:plc:a', enabled: true });
  });
});

describe('server publicAgent', () => {
  it('goes through the guarded fetch (redirects refused)', async () => {
    stubFetch(redirectAway);
    await expect(publicAgent.getProfile({ actor: 'did:plc:a' })).rejects.toThrow();
    expect(calls).toHaveLength(1);
    expect(calls[0].url.host).toBe('public.api.bsky.app');
    expect(calls[0].init?.redirect).toBe('manual');
  });
});
