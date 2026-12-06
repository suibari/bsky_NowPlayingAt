import { env } from '$env/dynamic/private';
import { pickArtwork, type ArtworkCandidate, type ArtworkQuery } from '$shared/artworkMatch';

const MB_UA = 'NowPlayingAt/1.0 (https://nowplayingat.suibari.com)';

export interface ArtworkResult {
  artworkUrl: string | undefined;
  isYouTube?: boolean;
}

const SEARCH_TIMEOUT_MS = 8000;

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
  return res.json();
}

/** iTunes Search (Japanese store): strong on anime and J-pop singles. */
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

async function deezerCandidates(term: string): Promise<ArtworkCandidate[]> {
  const data = await getJson(`https://api.deezer.com/search?q=${encodeURIComponent(term)}`);
  return (data?.data ?? [])
    .map((r: any) => ({
      artist: String(r.artist?.name ?? ''),
      title: String(r.title ?? ''),
      album: String(r.album?.title ?? ''),
      imageUrl: String(r.album?.cover_xl || r.album?.cover_big || ''),
    }))
    .filter((c: ArtworkCandidate) => c.imageUrl);
}

/** Search both catalogs and keep only results that are this song. */
async function catalogArtwork(q: ArtworkQuery): Promise<string | undefined> {
  const settle = async (p: Promise<ArtworkCandidate[]>) =>
    p.catch((e) => {
      console.warn('[artwork] catalog search failed:', e);
      return [] as ArtworkCandidate[];
    });

  // iTunes first: on equal scores the earlier candidate wins.
  const both = await Promise.all([
    settle(itunesCandidates(`${q.artist} ${q.title}`)),
    settle(deezerCandidates(`${q.artist} ${q.title}`)),
  ]);
  let hit = pickArtwork(both.flat(), q);
  if (hit) return hit.imageUrl;

  // Artist + title can miss when the artist is credited differently or the
  // title has symbols the search drops; retry with the title alone.
  const byTitle = await Promise.all([settle(itunesCandidates(q.title)), settle(deezerCandidates(q.title))]);
  hit = pickArtwork(byTitle.flat(), q);
  return hit?.imageUrl;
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
  // 1. Catalog search, only accepting results that match the song
  const fromCatalog = await catalogArtwork({ artist, title, album });
  if (fromCatalog) return { artworkUrl: fromCatalog };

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

  return { artworkUrl: undefined };
}
