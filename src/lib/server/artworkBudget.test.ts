import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { resolveArtworkUrl } from './artwork';
import { GET } from '../../routes/api/artwork/+server';

vi.mock('$env/dynamic/private', () => ({ env: {} }));

const fetchMock = vi.fn<typeof fetch>();

function emptyCatalog(url: URL): Response {
  return Response.json(url.hostname === 'itunes.apple.com' ? { results: [] } : { data: [] });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('rejects oversized metadata before any search, for public and internal callers', async () => {
  const url = new URL('https://app.example.invalid/api/artwork?title=Song');
  url.searchParams.set('artist', 'あ'.repeat(257));
  expect((await GET({ url } as Parameters<typeof GET>[0])).status).toBe(400);
  expect((await resolveArtworkUrl('Artist', 'Song', 'A'.repeat(257))).artworkUrl).toBeUndefined();
  expect(fetchMock).not.toHaveBeenCalled();
});

test('bounds catalog and cover archive calls and cancels unused response bodies', async () => {
  const cancel = vi.fn();
  fetchMock.mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'musicbrainz.org') {
      return Response.json({ recordings: [{ releases: Array.from({ length: 10 }, (_, index) => ({
        id: `12345678-0000-0000-0000-${String(index).padStart(12, '0')}`,
      })) }] });
    }
    if (url.hostname === 'coverartarchive.org') {
      return new Response(new ReadableStream({ cancel }), { status: 404 });
    }
    return emptyCatalog(url);
  });

  expect((await resolveArtworkUrl('Artist feat. Guest', 'Song', undefined)).artworkUrl).toBeUndefined();
  const hosts = fetchMock.mock.calls.map(([input]) => new URL(String(input)).hostname);
  expect(hosts.filter((host) => host === 'coverartarchive.org')).toHaveLength(6);
  expect(hosts.filter((host) => host === 'itunes.apple.com' || host === 'api.deezer.com')).toHaveLength(9);
  expect(cancel).toHaveBeenCalledTimes(6);
});

test('cancels oversized catalog bodies without a length header and uses other results', async () => {
  const cancel = vi.fn();
  fetchMock.mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'itunes.apple.com') {
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array(512 * 1024 + 1)); },
        cancel,
      }));
    }
    expect(url.hostname).toBe('api.deezer.com');
    return Response.json({ data: [{
      artist: { name: 'Artist' }, title: 'Song', album: { cover_xl: 'https://images.example.invalid/cover.jpg' },
    }] });
  });

  expect((await resolveArtworkUrl('Artist', 'Song', undefined)).artworkUrl).toBe('https://images.example.invalid/cover.jpg');
  expect(cancel).toHaveBeenCalledOnce();
});

test('stops the entire lookup when the shared deadline expires', async () => {
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((delay) => delay === 15_000 ? deadline.signal : timeout(delay));
  fetchMock.mockImplementation(async (input, init) => {
    expect(init?.signal?.aborted).toBe(false);
    queueMicrotask(() => deadline.abort());
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    });
  });

  expect(await resolveArtworkUrl('Artist feat. Guest', 'Song', undefined)).toEqual({
    artworkUrl: undefined,
    unreachable: true,
  });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});
