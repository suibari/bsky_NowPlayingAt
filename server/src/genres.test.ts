import { describe, expect, test } from 'vitest';
import { fillGenres, GenreCache, needsFetch, pickArtistsToFill, RETRY_ERROR_MS, type GenreEntry } from './genres';

const NOW = Date.UTC(2026, 11, 6);
const DAY = 86_400_000;

function memCache(rows: { artist_key: string; genres: string[]; status: 'ok' | 'none' | 'error'; fetched_at: string }[] = []) {
  const saved: any[] = [];
  const cache = new GenreCache(async () => rows, async (r) => { saved.push(...r); });
  return { cache, saved };
}

describe('needsFetch', () => {
  test('missing entries are fetched', () => expect(needsFetch(undefined, NOW)).toBe(true));
  test('errors retry after 24 h', () => {
    const e: GenreEntry = { genres: [], status: 'error', fetchedAt: NOW - RETRY_ERROR_MS + 1 };
    expect(needsFetch(e, NOW)).toBe(false);
    expect(needsFetch({ ...e, fetchedAt: NOW - RETRY_ERROR_MS }, NOW)).toBe(true);
  });
  test('ok entries are refreshed after 30 days', () => {
    expect(needsFetch({ genres: ['Rock'], status: 'ok', fetchedAt: NOW - 29 * DAY }, NOW)).toBe(false);
    expect(needsFetch({ genres: ['Rock'], status: 'ok', fetchedAt: NOW - 30 * DAY }, NOW)).toBe(true);
  });
});

describe('pickArtistsToFill', () => {
  test('most-played uncached artists first, capped', () => {
    const cached = new Map<string, GenreEntry>([['b', { genres: ['Pop'], status: 'ok', fetchedAt: NOW }]]);
    const picks = pickArtistsToFill(
      [
        { key: 'a', name: 'A', plays: 1 },
        { key: 'b', name: 'B', plays: 99 },
        { key: 'c', name: 'C', plays: 5 },
        { key: 'd', name: 'D', plays: 3 },
      ],
      (k) => cached.get(k),
      NOW,
      2,
    );
    expect(picks.map((p) => p.key)).toEqual(['c', 'd']);
  });
});

describe('GenreCache', () => {
  test('seed never overwrites and only ok entries yield genres', async () => {
    const { cache } = memCache([
      { artist_key: 'x', genres: ['Jazz'], status: 'ok', fetched_at: new Date(NOW).toISOString() },
      { artist_key: 'y', genres: [], status: 'error', fetched_at: new Date(NOW).toISOString() },
    ]);
    await cache.refresh();
    cache.seed('x', ['Rock']);
    cache.seed('z', ['Anime']);
    expect(cache.genresFor('x')).toEqual(['Jazz']);
    expect(cache.genresFor('y')).toEqual([]);
    expect(cache.genresFor('z')).toEqual(['Anime']);
  });

  test('a failing load leaves an empty, usable cache', async () => {
    const cache = new GenreCache(async () => { throw new Error('no db'); }, async () => {});
    await cache.refresh();
    expect(cache.genresFor('anything')).toEqual([]);
  });
});

describe('fillGenres', () => {
  test('records ok / none / error and flushes', async () => {
    const { cache, saved } = memCache();
    const counts = await fillGenres(
      cache,
      [
        { key: 'ok', name: 'OK', plays: 3 },
        { key: 'none', name: 'NONE', plays: 2 },
        { key: 'err', name: 'ERR', plays: 1 },
      ],
      async (artist) => {
        if (artist === 'ERR') throw new Error('boom');
        return artist === 'OK' ? ['rock', 'alt'] : [];
      },
      async (tags) => tags.map((t) => t.toUpperCase()),
      () => NOW,
    );
    expect(counts).toEqual({ ok: 1, none: 1, error: 1 });
    expect(cache.genresFor('ok')).toEqual(['ROCK', 'ALT']);
    expect(saved.map((r) => [r.artist_key, r.status])).toEqual([['ok', 'ok'], ['none', 'none'], ['err', 'error']]);
  });
});
