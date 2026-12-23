// Raw genre tags for an artist, for the artist genre cache (genres.ts).
//
// 1. MusicBrainz: artist search (score >= 90), then the artist's genres, or
//    failing that its most-voted tags.
// 2. For anison credits ("キャラ名 (CV: 声優)"), retry 1 with the voice actor.
// 3. Discogs: the most frequent genres/styles among the artist's releases.
//
// Returns [] when nothing is found (cached as 'none'); throws on network or
// HTTP errors so the cache records 'error' and retries sooner.

import type { GenreSource } from './genres.js';
import { createGuardedFetch } from '../../shared/guardedFetch.js';

const USER_AGENT = 'NowPlayingAt/2 (https://nowplayingat.suibari.com)';
const MB_BASE = 'https://musicbrainz.org/ws/2';
const DISCOGS_BASE = 'https://api.discogs.com';
const MB_MIN_SCORE = 90;
const MAX_TAGS = 5;
const TIMEOUT_MS = 15_000;
/** Search and lookup answers are tens of KB; anything near this is broken. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

// MusicBrainz is asked without credentials, so its redirects are followed as
// before. Discogs requests carry the token in Authorization: a redirect would
// hand it to another host, so they are refused.
const publicFetch = createGuardedFetch({ timeoutMs: TIMEOUT_MS, maxBytes: MAX_RESPONSE_BYTES, followRedirects: true });
const authedFetch = createGuardedFetch({ timeoutMs: TIMEOUT_MS, maxBytes: MAX_RESPONSE_BYTES });

/**
 * Serializes calls and keeps at least `gapMs` between their starts.
 * MusicBrainz allows one request per second per client.
 */
export function spacedQueue(gapMs: number) {
  let last = 0;
  let chain: Promise<unknown> = Promise.resolve();
  return function run<T>(fn: () => Promise<T>): Promise<T> {
    const next = chain.then(async () => {
      const wait = last + gapMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
      return fn();
    });
    chain = next.catch(() => {});
    return next;
  };
}

// 1/s is the documented limit; MusicBrainz still answers 503 to bursts near it.
const mbQueue = spacedQueue(1500);
const discogsQueue = spacedQueue(1100);

const RATE_LIMIT_RETRIES = 2;
const RATE_LIMIT_WAIT_MS = 3000;

/** GET JSON; 503/429 (rate limited) are retried after a pause. */
async function getJson(url: string, headers: Record<string, string> = {}): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const fetchFn = 'Authorization' in headers ? authedFetch : publicFetch;
    const res = await fetchFn(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...headers },
    });
    if (res.ok) return res.json();
    if ((res.status === 503 || res.status === 429) && attempt < RATE_LIMIT_RETRIES) {
      await new Promise((r) => setTimeout(r, RATE_LIMIT_WAIT_MS * (attempt + 1)));
      continue;
    }
    throw new Error(`${new URL(url).host} ${res.status}`);
  }
}

/** The voice actor in an anison credit, only when a CV/声優/Vo marker is present. */
export function extractSeiyuu(artist: string): string | undefined {
  const m = artist
    .normalize('NFKC')
    .match(/[(（][^)）]*?(?:CV|声優|Vo)[.:：．\s]*([^)）]+?)\s*[)）]/i);
  return m ? m[1].trim() : undefined;
}

type Counted = { name?: string; count?: number };

/** Names by vote count, highest first, at most `max`. */
export function topNames(list: Counted[] | undefined, max = MAX_TAGS): string[] {
  return (list ?? [])
    .filter((x) => typeof x?.name === 'string' && x.name.trim() && (x.count ?? 0) > 0)
    .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
    .map((x) => x.name!.trim())
    .slice(0, max);
}

function luceneQuote(s: string): string {
  return `"${s.replace(/[\\"]/g, '\\$&')}"`;
}

export async function musicBrainzTags(artist: string): Promise<string[]> {
  const q = encodeURIComponent(`artist:${luceneQuote(artist)}`);
  const search = await mbQueue(() => getJson(`${MB_BASE}/artist?query=${q}&limit=3&fmt=json`));
  const hit = (search?.artists ?? [])[0];
  if (!hit?.id || (hit.score ?? 0) < MB_MIN_SCORE) return [];
  const detail = await mbQueue(() => getJson(`${MB_BASE}/artist/${hit.id}?inc=genres+tags&fmt=json`));
  const genres = topNames(detail?.genres);
  return genres.length ? genres : topNames(detail?.tags);
}

export async function discogsTags(artist: string, token = process.env.DISCOGS_TOKEN): Promise<string[]> {
  if (!token) return [];
  const url = `${DISCOGS_BASE}/database/search?artist=${encodeURIComponent(artist)}&type=release&per_page=15`;
  const data = await discogsQueue(() => getJson(url, { Authorization: `Discogs token=${token}` }));
  const counts = new Map<string, number>();
  for (const r of data?.results ?? []) {
    for (const g of [...(r.genre ?? []), ...(r.style ?? [])]) {
      if (typeof g === 'string' && g.trim()) counts.set(g.trim(), (counts.get(g.trim()) ?? 0) + 1);
    }
  }
  return topNames([...counts].map(([name, count]) => ({ name, count })));
}

export const genreSource: GenreSource = async (artist) => {
  const name = artist.trim();
  if (!name) return [];

  const mb = await musicBrainzTags(name);
  if (mb.length) return mb;

  const seiyuu = extractSeiyuu(name);
  if (seiyuu && seiyuu !== name) {
    const mbSeiyuu = await musicBrainzTags(seiyuu);
    if (mbSeiyuu.length) return mbSeiyuu;
  }

  const dc = await discogsTags(name);
  if (dc.length || !seiyuu || seiyuu === name) return dc;
  return discogsTags(seiyuu);
};
