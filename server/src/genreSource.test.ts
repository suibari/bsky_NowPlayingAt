import { afterEach, describe, expect, test, vi } from 'vitest';
import { extractSeiyuu, genreSource, spacedQueue, topNames } from './genreSource';

describe('extractSeiyuu', () => {
  test.each([
    ['高坂穂乃果 (CV.新田恵海)', '新田恵海'],
    ['キャラ（CV：声優 太郎）', '声優 太郎'],
    ['(K)NoW_NAME', undefined],
    ['Radiohead', undefined],
  ])('%s', (input, want) => expect(extractSeiyuu(input)).toBe(want));
});

test('topNames: by count, positive only, at most 5', () => {
  const list = [
    { name: 'a', count: 1 }, { name: 'b', count: 5 }, { name: 'z', count: 0 },
    { name: 'c', count: 3 }, { name: 'd', count: 2 }, { name: 'e', count: 2 }, { name: 'f', count: 1 },
  ];
  expect(topNames(list)).toEqual(['b', 'c', 'd', 'e', 'a']);
});

test('spacedQueue keeps the gap between starts', async () => {
  const run = spacedQueue(50);
  const starts: number[] = [];
  await Promise.all([1, 2, 3].map(() => run(async () => { starts.push(Date.now()); })));
  expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(45);
  expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(45);
});

// --- genreSource flow with a fake fetch -------------------------------------

type Route = (url: URL) => unknown;
function mockFetch(route: Route) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(input);
    calls.push(`${url.host}${url.pathname}?${url.searchParams.get('query') ?? url.searchParams.get('artist') ?? ''}`);
    const body = route(url);
    if (body === 503) return new Response('busy', { status: 503 });
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('genreSource', { timeout: 30_000 }, () => {
  test('MusicBrainz genres win; low scores are ignored', async () => {
    mockFetch((u) => {
      if (u.pathname === '/ws/2/artist') return { artists: [{ id: 'mb1', score: 100 }] };
      if (u.pathname === '/ws/2/artist/mb1') return { genres: [{ name: 'rock', count: 3 }], tags: [{ name: 'x', count: 9 }] };
      return {};
    });
    expect(await genreSource('Radiohead')).toEqual(['rock']);
  });

  test('tags when the artist has no genres', async () => {
    mockFetch((u) => {
      if (u.pathname === '/ws/2/artist') return { artists: [{ id: 'mb1', score: 95 }] };
      if (u.pathname === '/ws/2/artist/mb1') return { genres: [], tags: [{ name: 'anime', count: 2 }, { name: 'j-pop', count: 4 }] };
      return {};
    });
    expect(await genreSource('Someone')).toEqual(['j-pop', 'anime']);
  });

  test('CV credit: retries with the voice actor, then Discogs', async () => {
    process.env.DISCOGS_TOKEN = 'test';
    const calls = mockFetch((u) => {
      if (u.pathname === '/ws/2/artist') {
        const q = u.searchParams.get('query')!;
        return q.includes('新田恵海') && !q.includes('CV')
          ? { artists: [{ id: 'mb2', score: 100 }] }
          : { artists: [{ id: 'nope', score: 40 }] };
      }
      if (u.pathname === '/ws/2/artist/mb2') return { genres: [], tags: [] };
      if (u.host === 'api.discogs.com') {
        return u.searchParams.get('artist') === '新田恵海'
          ? { results: [{ genre: ['Pop'], style: ['J-pop', 'Anison'] }, { genre: ['Pop'], style: ['Anison'] }] }
          : { results: [] };
      }
      return {};
    });
    expect(await genreSource('高坂穂乃果 (CV.新田恵海)')).toEqual(['Pop', 'Anison', 'J-pop']);
    expect(calls.filter((c) => c.startsWith('api.discogs.com'))).toHaveLength(2);
  });

  test('nothing anywhere → []', async () => {
    process.env.DISCOGS_TOKEN = 'test';
    mockFetch((u) => (u.pathname === '/ws/2/artist' ? { artists: [] } : { results: [] }));
    expect(await genreSource('Unknown Act')).toEqual([]);
  });

  test('persistent 503 throws (cached as error, retried sooner)', async () => {
    mockFetch(() => 503);
    await expect(genreSource('Radiohead')).rejects.toThrow('503');
  });
});

describe('genreSource redirects', () => {
  test('Discogs (token in Authorization) refuses a redirect; MusicBrainz still follows', async () => {
    process.env.DISCOGS_TOKEN = 'test';
    const inits = new Map<string, RequestInit | undefined>();
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      inits.set(url.host, init);
      if (url.host === 'api.discogs.com') {
        return new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } });
      }
      return Response.json(url.pathname === '/ws/2/artist' ? { artists: [] } : {});
    }));
    await expect(genreSource('Unknown Act')).rejects.toThrow('redirect refused');
    expect(inits.get('musicbrainz.org')?.redirect).toBe('follow');
    expect(inits.get('api.discogs.com')?.redirect).toBe('manual');
  });
});
