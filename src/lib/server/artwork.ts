import { env } from '$env/dynamic/private';
import { bareTitle, leadArtist, pickArtwork, type ArtworkCandidate, type ArtworkQuery } from '$shared/artworkMatch';

const MB_UA = 'NowPlayingAt/1.0 (https://nowplayingat.suibari.com)';

export interface ArtworkResult {
  artworkUrl: string | undefined;
  isYouTube?: boolean;
  /** No catalog could be reached; a miss should be retried soon, not cached. */
  unreachable?: boolean;
}

const SEARCH_TIMEOUT_MS = 8000;
const LOOKUP_TIMEOUT_MS = 15000;
const MAX_QUERY_LENGTH = 256;
const MAX_JSON_BYTES = 512 * 1024;
const MAX_CANDIDATES = 25;
const MAX_RELEASES = 3;
const RELEASE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function isArtworkQueryWithinLimit(artist: string, title: string, album?: string): boolean {
  return artist.length <= MAX_QUERY_LENGTH && title.length <= MAX_QUERY_LENGTH &&
    (album?.length ?? 0) <= MAX_QUERY_LENGTH;
}

async function getJson(url: string, signal: AbortSignal, headers?: Record<string, string>): Promise<any> {
  signal.throwIfAborted();
  const res = await fetch(url, {
    headers,
    redirect: 'manual',
    signal: AbortSignal.any([signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]),
  });
  if (!res.ok || !res.body || Number(res.headers.get('content-length')) > MAX_JSON_BYTES) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Catalog response rejected (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let json = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(json + decoder.decode());
      size += value.byteLength;
      if (size > MAX_JSON_BYTES) throw new Error('Catalog response too large');
      json += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// Stores answer in the language of their locale: Deezer gives "オアシス" for
// Oasis to Japanese callers and "Kirinji" for キリンジ to English ones.
// Scrobblers send either spelling, so Deezer is asked in both languages.

/**
 * iTunes Search (Japanese store): strong on anime and J-pop singles.
 * It limits requests per IP and answers 429 to most calls from Cloudflare's
 * shared addresses, so it cannot be the only source.
 */
async function itunesCandidates(term: string, signal: AbortSignal): Promise<ArtworkCandidate[]> {
  const data = await getJson(
    `https://itunes.apple.com/search?country=JP&media=music&entity=song&limit=15&term=${encodeURIComponent(term)}`,
    signal,
  );
  return (data?.results ?? [])
    .slice(0, 15)
    .filter((r: any) => r?.artworkUrl100)
    .map((r: any) => ({
      artist: String(r.artistName ?? ''),
      title: String(r.trackName ?? ''),
      album: String(r.collectionName ?? ''),
      imageUrl: String(r.artworkUrl100).replace(/\/\d+x\d+bb\./, '/600x600bb.'),
    }));
}

/** Deezer names artists in the Accept-Language (otherwise in the caller's region's language). */
async function deezerCandidates(term: string, lang: 'ja' | 'en', signal: AbortSignal): Promise<ArtworkCandidate[]> {
  const data = await getJson(`https://api.deezer.com/search?limit=${MAX_CANDIDATES}&q=${encodeURIComponent(term)}`, signal, {
    'Accept-Language': lang,
  });
  return (data?.data ?? [])
    .slice(0, MAX_CANDIDATES)
    .map((r: any) => ({
      artist: String(r.artist?.name ?? ''),
      title: String(r.title ?? ''),
      album: String(r.album?.title ?? ''),
      imageUrl: String(r.album?.cover_xl || r.album?.cover_big || ''),
    }))
    .filter((c: ArtworkCandidate) => c.imageUrl);
}

interface CatalogResult {
  imageUrl?: string;
  /** Every search failed, so "not found" means nothing. */
  unreachable: boolean;
}

/** Search the catalogs and keep only results that are this song. */
async function catalogArtwork(q: ArtworkQuery, signal: AbortSignal): Promise<CatalogResult> {
  let answered = 0;
  const settle = async (p: Promise<ArtworkCandidate[]>) => {
    try {
      const r = await p;
      answered++;
      return r;
    } catch (e) {
      console.warn('[artwork] catalog search failed:', e);
      return [] as ArtworkCandidate[];
    }
  };

  // iTunes first: on equal scores the earlier candidate wins.
  const search = async (term: string) =>
    (
      await Promise.all([
        settle(itunesCandidates(term, signal)),
        settle(deezerCandidates(term, 'ja', signal)),
        settle(deezerCandidates(term, 'en', signal)),
      ])
    ).flat();

  // Search with the bare title: suffixes like "- From The Album 'Round About
  // Midnight" bury the song in the results. Matching still sees the full title.
  const title = bareTitle(q.title) || q.title;
  const terms = [`${q.artist} ${title}`];
  // "A feat. B" or "Uchu Nekoko, 宇宙ネコ子" can find nothing as a whole.
  const lead = leadArtist(q.artist);
  if (lead !== q.artist) terms.push(`${lead} ${title}`);
  // The artist may be credited differently, or spelled in another script.
  terms.push(title);

  let hit: ArtworkCandidate | null = null;
  for (const term of terms) {
    if (signal.aborted) break;
    hit = pickArtwork(await search(term), q);
    if (hit) return { imageUrl: hit.imageUrl, unreachable: false };
  }
  return { unreachable: answered === 0 };
}

/**
 * Resolve jacket image URL using a fallback chain.
 * Priority: iTunes / Deezer (matched on artist and title) → MusicBrainz + CAA → YouTube
 */
export async function resolveArtworkUrl(
  artist: string,
  title: string,
  album: string | undefined,
): Promise<ArtworkResult> {
  if (!isArtworkQueryWithinLimit(artist, title, album)) return { artworkUrl: undefined };
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
  // 1. Catalog search, only accepting results that match the song
  const catalog = await catalogArtwork({ artist, title, album }, signal);
  if (catalog.imageUrl) return { artworkUrl: catalog.imageUrl };

  // 2. MusicBrainz recording search → Cover Art Archive
  try {
    const mbQuery = encodeURIComponent(`recording:"${title}" AND artist:"${artist}"`);
    const mbData = await getJson(
      `https://musicbrainz.org/ws/2/recording/?query=${mbQuery}&fmt=json&limit=1&inc=releases`,
      signal,
      { 'User-Agent': MB_UA },
    );
    const releases: Array<{ id: string }> = mbData?.recordings?.[0]?.releases ?? [];
    for (const release of releases.slice(0, MAX_RELEASES)) {
      if (typeof release?.id !== 'string' || !RELEASE_ID.test(release.id)) continue;
      for (const variant of ['front-500', 'front'] as const) {
        signal.throwIfAborted();
        const caaRes = await fetch(`https://coverartarchive.org/release/${release.id}/${variant}`, { signal });
        await caaRes.body?.cancel().catch(() => {});
        if (caaRes.ok && caaRes.headers.get('content-type')?.startsWith('image/')) {
          return { artworkUrl: caaRes.url };
        }
      }
    }
  } catch (e) {
    console.warn('[artwork] MusicBrainz fetch failed:', e);
  }

  // 3. YouTube Data API v3 (Last resort)
  if (env.YOUTUBE_API_KEY && !signal.aborted) {
    try {
      const ytQuery = encodeURIComponent(`${artist} ${title}`);
      const data = await getJson(
        `https://www.googleapis.com/youtube/v3/search?part=snippet&q=${ytQuery}&type=video&maxResults=1&key=${encodeURIComponent(env.YOUTUBE_API_KEY)}`,
        signal,
      );
      const snippet = data?.items?.[0]?.snippet;
      const thumb = snippet?.thumbnails?.high?.url || snippet?.thumbnails?.medium?.url || snippet?.thumbnails?.default?.url;
      if (thumb) {
        return { artworkUrl: thumb, isYouTube: true };
      }
    } catch (e) {
      console.warn('[artwork] YouTube fetch failed:', e);
    }
  }

  return { artworkUrl: undefined, unreachable: catalog.unreachable || signal.aborted };
}
