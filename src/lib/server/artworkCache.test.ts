import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { GET } from '../../routes/api/artwork/+server';

vi.mock('$env/dynamic/private', () => ({ env: { YOUTUBE_API_KEY: 'synthetic' } }));

const fetchMock = vi.fn<typeof fetch>();
const cache = { match: vi.fn(), put: vi.fn().mockResolvedValue(undefined) };

function search(): ReturnType<typeof GET> {
  const url = new URL('https://app.example.invalid/api/artwork?artist=Artist&title=Song&v=3');
  return GET({ url } as Parameters<typeof GET>[0]);
}

function emptyResult(host: string): Response {
  switch (host) {
    case 'itunes.apple.com': return Response.json({ results: [] });
    case 'api.deezer.com': return Response.json({ data: [] });
    case 'musicbrainz.org': return Response.json({ recordings: [] });
    case 'www.googleapis.com': return Response.json({ items: [] });
    default: throw new Error(`Unexpected host ${host}`);
  }
}

beforeEach(() => {
  fetchMock.mockReset();
  cache.match.mockReset();
  cache.put.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('caches', { default: cache });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test.each(['itunes.apple.com', 'api.deezer.com'])(
  'caches a miss briefly if %s fails', async (failedHost) => {
    fetchMock.mockImplementation(async (input) => {
      const { hostname } = new URL(String(input));
      if (hostname !== failedHost) return emptyResult(hostname);
      if (hostname === 'api.deezer.com') return Response.json({ error: { type: 'ServiceException' } });
      return new Response(null, { status: 503 });
    });
    const response = await search();
    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=600');
    const [key, cached] = cache.put.mock.calls[0];
    expect(new URL(key.url).searchParams.get('v')).toBe('4');
    expect(cached.headers.get('Cache-Control')).toBe('public, max-age=600');
  },
);

test('a complete miss keeps the longer cache lifetime', async () => {
  fetchMock.mockImplementation(async (input) => emptyResult(new URL(String(input)).hostname));
  const response = await search();
  expect(response.status).toBe(404);
  expect(response.headers.get('Cache-Control')).toBe('public, max-age=86400');
});

test('keeps a matched result when another provider fails', async () => {
  fetchMock.mockImplementation(async (input) => {
    const { hostname } = new URL(String(input));
    if (hostname === 'itunes.apple.com') return new Response(null, { status: 429 });
    return Response.json({ data: [{
      artist: { name: 'Artist' }, title: 'Song', album: { cover_xl: 'https://images.example.invalid/cover.jpg' },
    }] });
  });
  const response = await search();
  expect(response.status).toBe(302);
  expect(response.headers.get('Cache-Control')).toBe('public, max-age=2592000');
});
