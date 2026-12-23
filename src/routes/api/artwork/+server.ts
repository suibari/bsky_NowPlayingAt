import type { RequestHandler } from './$types';
import { isArtworkQueryWithinLimit, resolveArtworkUrl } from '$lib/server/artwork';
import { ARTWORK_RESOLVER_VERSION, bareMbId } from '$shared/plays';

// Lazy artwork for plays that carry no image (teal plays have no image field).
// 302 to the resolved image, or 404 so the <img> falls back to its "No Art"
// state. Results go to the Workers Cache API, not KV: KV writes are capped per
// day, and an evicted entry here only costs one more lookup.
const FOUND_TTL = 30 * 24 * 60 * 60;
const MISSING_TTL = 24 * 60 * 60;
// When no catalog answered (rate limits, outages), the miss says nothing about
// the song; keep it briefly so a burst of the same play does not retry each time.
const UNREACHABLE_TTL = 10 * 60;

function cacheKey(url: URL, artist: string, title: string, album: string, release: string | undefined): Request {
  const k = new URL('/api/artwork', url.origin);
  // Earlier resolvers' answers stay cached for 30 days; a new version gets new keys.
  k.searchParams.set('v', ARTWORK_RESOLVER_VERSION);
  const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
  k.searchParams.set('artist', norm(artist));
  k.searchParams.set('title', norm(title));
  if (album) k.searchParams.set('album', norm(album));
  if (release) k.searchParams.set('release', release);
  return new Request(k.toString());
}

export const GET: RequestHandler = async ({ url, platform }) => {
  const artist = url.searchParams.get('artist')?.trim() ?? '';
  const title = url.searchParams.get('title')?.trim() ?? '';
  const album = url.searchParams.get('album')?.trim() ?? '';
  const release = bareMbId(url.searchParams.get('release'));
  if (!artist || !title) return new Response('artist and title required', { status: 400 });
  if (!isArtworkQueryWithinLimit(artist, title, album)) {
    return new Response('artwork query too long', { status: 400 });
  }

  const cache: Cache | undefined = (globalThis as any).caches?.default;
  const key = cacheKey(url, artist, title, album, release);
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit;
  }

  let target: string | undefined;
  let unreachable = false;
  try {
    ({ artworkUrl: target, unreachable = false } = await resolveArtworkUrl(artist, title, album || undefined, release));
  } catch (e) {
    console.warn('[artwork] resolve failed:', e);
    unreachable = true;
  }

  const res = target
    ? new Response(null, {
        status: 302,
        headers: { Location: target, 'Cache-Control': `public, max-age=${FOUND_TTL}` },
      })
    : new Response('not found', {
        status: 404,
        headers: { 'Cache-Control': `public, max-age=${unreachable ? UNREACHABLE_TTL : MISSING_TTL}` },
      });

  if (cache) {
    const put = cache.put(key, res.clone()).catch((e) => console.warn('[artwork] cache put failed:', e));
    const ctx = (platform as any)?.context;
    if (ctx?.waitUntil) ctx.waitUntil(put);
    else await put;
  }
  return res;
};
