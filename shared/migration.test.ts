import { describe, expect, test } from 'vitest';
import {
  buildMigratedPlay,
  dedupePlays,
  fromLegacyHistory,
  fromTealPlay,
  isOwnClientAgent,
  NSID_LEGACY_HISTORY,
  type LegacyHistoryValue,
} from './plays';
import { NSID_TEAL_PLAY } from './teal';
import { tidFromMs, tidToMicros } from './tid';

const DID = 'did:plc:test';
const legacy = (rkey: string, v: LegacyHistoryValue) => ({
  uri: `at://${DID}/${NSID_LEGACY_HISTORY}/${rkey}`,
  cid: 'bafylegacy',
  value: v,
});

describe('buildMigratedPlay', () => {
  const rec = legacy(tidFromMs(Date.parse('2025-03-01T12:34:56.789Z'), 7), {
    track: 'irony',
    artist: 'ClariS',
    album: 'irony',
    trackUri: 'https://open.spotify.com/track/abc',
    postedAt: '2025-03-01T12:34:56.789Z',
    comment: 'いい曲',
    postUri: 'at://did:plc:test/app.bsky.feed.post/xyz',
  });

  test('same input → same rkey', () => {
    expect(buildMigratedPlay(rec)!.rkey).toBe(buildMigratedPlay(structuredClone(rec))!.rkey);
  });

  test('different legacy rkeys at the same instant get different rkeys', () => {
    const other = legacy(tidFromMs(Date.parse('2025-03-01T12:34:56.789Z'), 8), rec.value);
    expect(buildMigratedPlay(other)!.rkey).not.toBe(buildMigratedPlay(rec)!.rkey);
  });

  test('playedTime equals postedAt, and the rkey encodes that time', () => {
    const { rkey, record } = buildMigratedPlay(rec)!;
    expect(record.playedTime).toBe('2025-03-01T12:34:56.789Z');
    expect(Math.floor(tidToMicros(rkey)! / 1000)).toBe(Date.parse('2025-03-01T12:34:56.789Z'));
  });

  test('carries title, artist, album and link; marked as migrated by NowPlayingAt', () => {
    const { record } = buildMigratedPlay(rec)!;
    expect(record.$type).toBe(NSID_TEAL_PLAY);
    expect(record.trackName).toBe('irony');
    expect(record.artists?.[0].artistName).toBe('ClariS');
    expect(record.releaseName).toBe('irony');
    expect(record.originUri).toBe('https://open.spotify.com/track/abc');
    expect(record.submissionClientAgent).toMatch(/^nowplayingat\/\d+ \(\+https:\/\/nowplayingat\.suibari\.com; migrated\)$/);
    expect(isOwnClientAgent(record.submissionClientAgent)).toBe(true);
  });

  test('missing postedAt falls back to the legacy rkey time', () => {
    const ms = Date.parse('2024-01-02T03:04:05.000Z');
    const { record } = buildMigratedPlay(legacy(tidFromMs(ms, 1), { track: 'a', artist: 'b' }))!;
    expect(record.playedTime).toBe('2024-01-02T03:04:05.000Z');
  });

  test('the copy and its legacy record collapse into one play that keeps comment and post', () => {
    const { rkey, record } = buildMigratedPlay(rec)!;
    const copied = fromTealPlay({ uri: `at://${DID}/${NSID_TEAL_PLAY}/${rkey}`, cid: 'bafyteal', value: record });
    const merged = dedupePlays([copied, fromLegacyHistory(rec)]);
    expect(merged).toHaveLength(1);
    expect(merged[0].source).toBe('teal');
    expect(merged[0].comment).toBe('いい曲');
    expect(merged[0].postUri).toBe('at://did:plc:test/app.bsky.feed.post/xyz');
  });
});

// --- runMigrationBatch against an in-memory PDS ------------------------------

import { countLegacy, runMigrationBatch, type MigrationPds } from './migration';

function fakePds(legacyCount: number) {
  const repo = new Map<string, Map<string, unknown>>([
    [NSID_LEGACY_HISTORY, new Map()],
    [NSID_TEAL_PLAY, new Map()],
  ]);
  const base = Date.parse('2024-06-01T00:00:00Z');
  for (let i = 0; i < legacyCount; i++) {
    const ms = base + i * 60_000;
    repo.get(NSID_LEGACY_HISTORY)!.set(tidFromMs(ms, i % 1024), {
      track: `t${i}`,
      artist: 'a',
      postedAt: new Date(ms).toISOString(),
    });
  }
  let failNext = false;
  const pds: MigrationPds & { failNext(): void } = {
    failNext: () => (failNext = true),
    async list(collection, { cursor, limit, reverse }) {
      const keys = [...repo.get(collection)!.keys()].sort();
      if (!reverse) keys.reverse();
      const after = keys.filter((k) => (cursor == null ? true : reverse ? k > cursor : k < cursor));
      const slice = after.slice(0, limit);
      return {
        records: slice.map((k) => ({ uri: `at://${DID}/${collection}/${k}`, cid: 'c', value: repo.get(collection)!.get(k) })),
        cursor: slice.length ? slice[slice.length - 1] : undefined,
      };
    },
    async createMany(collection, writes) {
      if (failNext) {
        failNext = false;
        throw new Error('boom');
      }
      const col = repo.get(collection)!;
      for (const w of writes) if (col.has(w.rkey)) throw new Error(`duplicate ${w.rkey}`);
      for (const w of writes) col.set(w.rkey, w.value);
    },
  };
  return { pds, repo };
}

describe('runMigrationBatch', () => {
  test('250 legacy records: 200, then 50 and done, then nothing', async () => {
    const { pds, repo } = fakePds(250);
    expect(await countLegacy(pds)).toBe(250);
    const b1 = await runMigrationBatch(pds, null);
    expect(b1).toMatchObject({ created: 200, visited: 200, done: false });
    const b2 = await runMigrationBatch(pds, b1.cursor);
    expect(b2).toMatchObject({ created: 50, visited: 50, done: true });
    const b3 = await runMigrationBatch(pds, b2.cursor);
    expect(b3).toMatchObject({ created: 0, visited: 0, done: true });
    expect(repo.get(NSID_TEAL_PLAY)!.size).toBe(250);
    expect(repo.get(NSID_LEGACY_HISTORY)!.size).toBe(250);
  });

  test('a failed write leaves the cursor; the retry writes the batch once', async () => {
    const { pds, repo } = fakePds(150);
    pds.failNext();
    await expect(runMigrationBatch(pds, null)).rejects.toThrow('boom');
    const b = await runMigrationBatch(pds, null);
    expect(b).toMatchObject({ created: 150, done: true });
    expect(repo.get(NSID_TEAL_PLAY)!.size).toBe(150);
  });

  test('re-running from an old cursor skips plays already copied', async () => {
    const { pds, repo } = fakePds(120);
    await runMigrationBatch(pds, null, 70); // copied 70, cursor update "lost"
    const b = await runMigrationBatch(pds, null);
    expect(b).toMatchObject({ created: 50, visited: 120, done: true });
    expect(repo.get(NSID_TEAL_PLAY)!.size).toBe(120);
  });

  test('teal plays from other clients in the same range are left alone', async () => {
    const { pds, repo } = fakePds(30);
    const teal = repo.get(NSID_TEAL_PLAY)!;
    for (let i = 0; i < 300; i++) teal.set(tidFromMs(Date.parse('2024-06-01T00:00:00Z') + i * 5_000, 999), { trackName: 'x' });
    const b = await runMigrationBatch(pds, null);
    expect(b).toMatchObject({ created: 30, done: true });
    expect(teal.size).toBe(330);
  });

  test('no legacy history → done with nothing written', async () => {
    const { pds, repo } = fakePds(0);
    expect(await runMigrationBatch(pds, null)).toMatchObject({ created: 0, visited: 0, done: true });
    expect(repo.get(NSID_TEAL_PLAY)!.size).toBe(0);
  });
});
