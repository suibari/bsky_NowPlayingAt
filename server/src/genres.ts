// Artist-level genre cache (nowplayingat.artist_genres).
//
// teal plays carry no genre, so genres are a property of the artist, looked up
// at aggregation time. The cache is filled a few artists per stats scan from a
// pluggable GenreSource (raw tags) and normalized to the fixed taxonomy.
// Every failure here is non-fatal: aggregation simply goes on without a genre.

import { loadArtistGenres, upsertArtistGenres, type ArtistGenreRow } from './db.js';

export type GenreStatus = 'ok' | 'none' | 'error';

export interface GenreEntry {
  genres: string[];
  status: GenreStatus;
  fetchedAt: number; // ms
}

/** Raw tags for an artist (optionally helped by one of their track titles). */
export type GenreSource = (artist: string, sampleTitle?: string) => Promise<string[]>;
/** Map raw tags to canonical genres. */
export type GenreNormalizer = (tags: string[]) => Promise<string[]>;

const DAY = 24 * 60 * 60 * 1000;
export const REFETCH_OK_MS = 30 * DAY;
export const REFETCH_NONE_MS = 30 * DAY;
export const RETRY_ERROR_MS = 1 * DAY;
// MusicBrainz allows ~1 request/s and each artist takes 2+ requests, so a scan
// tops up a modest number and the cache fills over successive hourly scans.
export const MAX_FILLS_PER_SCAN = 20;

export function needsFetch(entry: GenreEntry | undefined, now: number): boolean {
  if (!entry) return true;
  const age = now - entry.fetchedAt;
  if (entry.status === 'error') return age >= RETRY_ERROR_MS;
  if (entry.status === 'none') return age >= REFETCH_NONE_MS;
  return age >= REFETCH_OK_MS;
}

export interface FillCandidate {
  key: string; // normalized artist
  name: string; // display name
  sampleTitle?: string;
  plays: number;
}

/** The most-played artists that need a (re)fetch, at most `max`. */
export function pickArtistsToFill(
  candidates: Iterable<FillCandidate>,
  get: (key: string) => GenreEntry | undefined,
  now: number,
  max = MAX_FILLS_PER_SCAN,
): FillCandidate[] {
  return [...candidates]
    .filter((c) => c.key && needsFetch(get(c.key), now))
    .sort((a, b) => b.plays - a.plays)
    .slice(0, max);
}

export class GenreCache {
  private entries = new Map<string, GenreEntry>();
  private dirty = new Map<string, GenreEntry>();
  loaded = false;

  constructor(
    private load: () => Promise<ArtistGenreRow[]> = loadArtistGenres,
    private save: (rows: ArtistGenreRow[]) => Promise<void> = upsertArtistGenres,
  ) {}

  async refresh(): Promise<void> {
    try {
      const rows = await this.load();
      this.entries = new Map(
        rows.map((r) => [r.artist_key, { genres: r.genres ?? [], status: r.status, fetchedAt: new Date(r.fetched_at).getTime() }]),
      );
      this.loaded = true;
    } catch (e) {
      console.warn('[genres] cache load failed:', e instanceof Error ? e.message : e);
    }
  }

  get(key: string): GenreEntry | undefined {
    return this.entries.get(key);
  }

  /** Genres to count for an artist ([] when unknown). */
  genresFor(key: string): string[] {
    const e = this.entries.get(key);
    return e?.status === 'ok' ? e.genres : [];
  }

  /** Seed from a legacy record's genres; never overwrites an existing entry. */
  seed(key: string, genres: string[], now = Date.now()): void {
    if (!key || !genres.length || this.entries.has(key)) return;
    this.set(key, { genres, status: 'ok', fetchedAt: now });
  }

  set(key: string, entry: GenreEntry): void {
    this.entries.set(key, entry);
    this.dirty.set(key, entry);
  }

  async flush(): Promise<void> {
    if (this.dirty.size === 0) return;
    const rows: ArtistGenreRow[] = [...this.dirty].map(([artist_key, e]) => ({
      artist_key,
      genres: e.genres,
      status: e.status,
      fetched_at: new Date(e.fetchedAt).toISOString(),
    }));
    try {
      await this.save(rows);
      this.dirty.clear();
    } catch (e) {
      console.warn('[genres] cache save failed:', e instanceof Error ? e.message : e);
    }
  }
}

/** Fetch genres for the picked artists one at a time and store the results. */
export async function fillGenres(
  cache: GenreCache,
  picks: FillCandidate[],
  source: GenreSource,
  normalize: GenreNormalizer,
  now = () => Date.now(),
): Promise<{ ok: number; none: number; error: number }> {
  const counts = { ok: 0, none: 0, error: 0 };
  for (const c of picks) {
    try {
      const tags = await source(c.name, c.sampleTitle);
      const genres = tags.length ? await normalize(tags) : [];
      const status: GenreStatus = genres.length ? 'ok' : 'none';
      cache.set(c.key, { genres, status, fetchedAt: now() });
      counts[status]++;
    } catch (e) {
      cache.set(c.key, { genres: [], status: 'error', fetchedAt: now() });
      counts.error++;
    }
  }
  await cache.flush();
  return counts;
}

// One process-wide cache shared by the stats scan and the hot refresh.
let shared: GenreCache | undefined;
let sharedAt = 0;

/** The shared cache, reloaded from the DB when older than `maxAgeMs`. */
export async function getGenreCache(maxAgeMs = 10 * 60 * 1000): Promise<GenreCache> {
  if (!shared) shared = new GenreCache();
  if (!shared.loaded || Date.now() - sharedAt >= maxAgeMs) {
    await shared.refresh();
    sharedAt = Date.now();
  }
  return shared;
}
