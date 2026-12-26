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
const CATALOG_TIMEOUT_MS = 15000;
const MAX_QUERY_LENGTH = 256;
const MAX_JSON_BYTES = 512 * 1024;
const MAX_CANDIDATES = 25;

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

// Cloudflare Workers' free plan allows 50 subrequests per invocation, and every
// hop of a followed redirect counts. Cover Art Archive answers 307 to
// archive.org, which redirects again to a storage node, so a followed lookup
// costs three. Its redirects are read, not followed: one subrequest each.
//
// The MusicBrainz release list has no bound (a song on many compilations lists
// dozens), so only the first releases are tried: thumbnails first, then the
// original image of a few. See artwork.test.ts for the worst-case count.
/** Releases from the MusicBrainz search tried for a front-500 thumbnail. */
export const MB_THUMB_TRIES = 12;
/** Of those, releases tried for the original front image after no thumbnail was found. */
export const MB_ORIGINAL_TRIES = 4;

// The original may be a PDF booklet; only images can be shown or attached.
const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp)$/i;

/** Cover Art Archive front image of a release or release group, if it has one. */
async function caaFront(
  kind: 'release' | 'release-group',
  mbid: string,
  size: 'front-500' | 'front' = 'front-500',
): Promise<string | undefined> {
  // CAA answers 307 to the image on archive.org, or 404 when there is no front cover.
  const res = await fetch(`https://coverartarchive.org/${kind}/${mbid}/${size}`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  });
  const location = res.headers.get('location');
  if (!(res.status >= 300 && res.status < 400 && location)) return undefined;
  if (size === 'front' && !IMAGE_EXT_RE.test(location.split(/[?#]/)[0])) return undefined;
  return location;
}

/** First front cover among the releases, thumbnails first. Never more than MB_THUMB_TRIES + MB_ORIGINAL_TRIES requests. */
async function releasesArtwork(releaseIds: string[]): Promise<string | undefined> {
  for (const id of releaseIds.slice(0, MB_THUMB_TRIES)) {
    const url = await caaFront('release', id, 'front-500');
    if (url) return url;
  }
  for (const id of releaseIds.slice(0, MB_ORIGINAL_TRIES)) {
    const url = await caaFront('release', id, 'front');
    if (url) return url;
  }
  return undefined;
}

/** The release's own cover, else its release group's (another edition of the same record). */
async function releaseGroupArtwork(releaseMbId: string): Promise<string | undefined> {
  try {
    const rel = await getJson(
      `https://musicbrainz.org/ws/2/release/${releaseMbId}?fmt=json&inc=release-groups`,
      // Outside the catalog budget: one lookup with its own timeout.
      AbortSignal.timeout(SEARCH_TIMEOUT_MS),
      { 'User-Agent': MB_UA },
    );
    const rg = rel?.['release-group']?.id;
    return typeof rg === 'string' ? await caaFront('release-group', rg) : undefined;
  } catch (e) {
    console.warn('[artwork] release group lookup failed:', e);
    return undefined;
  }
}

/**
 * Resolve jacket image URL using a fallback chain.
 * Priority: CAA by release MBID → iTunes / Deezer (matched on artist and title)
 * → CAA by release group → MusicBrainz search + CAA → YouTube
 */
export async function resolveArtworkUrl(
  artist: string,
  title: string,
  album: string | undefined,
  releaseMbId?: string,
): Promise<ArtworkResult> {
  if (!isArtworkQueryWithinLimit(artist, title, album)) return { artworkUrl: undefined };
  const signal = AbortSignal.timeout(CATALOG_TIMEOUT_MS);

  // 0. The play names its exact release: its cover is the right one.
  if (releaseMbId) {
    try {
      const url = await caaFront('release', releaseMbId);
      if (url) return { artworkUrl: url };
    } catch (e) {
      console.warn('[artwork] Cover Art Archive fetch failed:', e);
    }
  }

  // 1. Catalog search, only accepting results that match the song
  const catalog = await catalogArtwork({ artist, title, album }, signal);
  if (catalog.imageUrl) return { artworkUrl: catalog.imageUrl };

  // 1b. Another edition of the named release may have a cover.
  if (releaseMbId) {
    const url = await releaseGroupArtwork(releaseMbId);
    if (url) return { artworkUrl: url };
  }

  // 2. MusicBrainz recording search → Cover Art Archive
  try {
    const mbQuery = encodeURIComponent(`recording:"${title}" AND artist:"${artist}"`);
    const mbRes = await fetch(
      `https://musicbrainz.org/ws/2/recording/?query=${mbQuery}&fmt=json&limit=1&inc=releases`,
      { headers: { 'User-Agent': MB_UA }, signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS) },
    );
    if (mbRes.ok) {
      const mbData = await mbRes.json();
      const releases: Array<{ id?: unknown }> = mbData?.recordings?.[0]?.releases ?? [];
      const url = await releasesArtwork(
        releases.map((r) => r?.id).filter((id): id is string => typeof id === 'string'),
      );
      if (url) return { artworkUrl: url };
    }
  } catch (e) {
    console.warn('[artwork] MusicBrainz fetch failed:', e);
  }

  // 3. YouTube Data API v3 (Last resort)
  if (env.YOUTUBE_API_KEY) {
    try {
      const ytQuery = encodeURIComponent(`${artist} ${title}`);
      const ytRes = await fetch(
        `https://www.googleapis.com/youtube/v3/search?part=snippet&q=${ytQuery}&type=video&maxResults=1&key=${env.YOUTUBE_API_KEY}`
      );
      if (ytRes.ok) {
        const data = await ytRes.json();
        if (data.items && data.items.length > 0) {
          const snippet = data.items[0].snippet;
          const thumb = snippet.thumbnails?.high?.url || snippet.thumbnails?.medium?.url || snippet.thumbnails?.default?.url;
          if (thumb) {
            return { artworkUrl: thumb, isYouTube: true };
          }
        }
      }
    } catch (e) {
      console.warn('[artwork] YouTube fetch failed:', e);
    }
  }

  return { artworkUrl: undefined, unreachable: catalog.unreachable || signal.aborted };
}
