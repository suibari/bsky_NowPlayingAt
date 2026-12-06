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

async function getJson(url: string, headers?: Record<string, string>): Promise<any> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
  return res.json();
}

// Stores answer in the language of their locale: Deezer gives "オアシス" for
// Oasis to Japanese callers and "Kirinji" for キリンジ to English ones.
// Scrobblers send either spelling, so Deezer is asked in both languages.

/**
 * iTunes Search (Japanese store): strong on anime and J-pop singles.
 * It limits requests per IP and answers 429 to most calls from Cloudflare's
 * shared addresses, so it cannot be the only source.
 */
async function itunesCandidates(term: string): Promise<ArtworkCandidate[]> {
  const data = await getJson(
    `https://itunes.apple.com/search?country=JP&media=music&entity=song&limit=15&term=${encodeURIComponent(term)}`,
  );
  return (data?.results ?? [])
    .filter((r: any) => r?.artworkUrl100)
    .map((r: any) => ({
      artist: String(r.artistName ?? ''),
      title: String(r.trackName ?? ''),
      album: String(r.collectionName ?? ''),
      imageUrl: String(r.artworkUrl100).replace(/\/\d+x\d+bb\./, '/600x600bb.'),
    }));
}

/** Deezer names artists in the Accept-Language (otherwise in the caller's region's language). */
async function deezerCandidates(term: string, lang: 'ja' | 'en'): Promise<ArtworkCandidate[]> {
  const data = await getJson(`https://api.deezer.com/search?q=${encodeURIComponent(term)}`, {
    'Accept-Language': lang,
  });
  return (data?.data ?? [])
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
async function catalogArtwork(q: ArtworkQuery): Promise<CatalogResult> {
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
        settle(itunesCandidates(term)),
        settle(deezerCandidates(term, 'ja')),
        settle(deezerCandidates(term, 'en')),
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
    hit = pickArtwork(await search(term), q);
    if (hit) return { imageUrl: hit.imageUrl, unreachable: false };
  }
  return { unreachable: answered === 0 };
}

/** Cover Art Archive front image of a release or release group, if it has one. */
async function caaFront(kind: 'release' | 'release-group', mbid: string): Promise<string | undefined> {
  // CAA answers 307 to the thumbnail on archive.org, or 404 when there is no front cover.
  const res = await fetch(`https://coverartarchive.org/${kind}/${mbid}/front-500`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  });
  const location = res.headers.get('location');
  return res.status >= 300 && res.status < 400 && location ? location : undefined;
}

/** The release's own cover, else its release group's (another edition of the same record). */
async function releaseGroupArtwork(releaseMbId: string): Promise<string | undefined> {
  try {
    const rel = await getJson(
      `https://musicbrainz.org/ws/2/release/${releaseMbId}?fmt=json&inc=release-groups`,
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
  const catalog = await catalogArtwork({ artist, title, album });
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
      { headers: { 'User-Agent': MB_UA } },
    );
    if (mbRes.ok) {
      const mbData = await mbRes.json();
      const releases: Array<{ id: string }> = mbData?.recordings?.[0]?.releases ?? [];
      for (const release of releases) {
        for (const variant of ['front-500', 'front'] as const) {
          const caaRes = await fetch(`https://coverartarchive.org/release/${release.id}/${variant}`);
          if (caaRes.ok && caaRes.headers.get('content-type')?.startsWith('image/')) {
            return { artworkUrl: caaRes.url };
          }
        }
      }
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

  return { artworkUrl: undefined, unreachable: catalog.unreachable };
}
