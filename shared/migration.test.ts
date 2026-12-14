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

import { MIGRATION_BATCH_MAX, runMigrationBatch } from './migration';
import { fakePds } from './migration.fake';

describe('runMigrationBatch', () => {
  test('250 legacy records: 200, then 50 and done, then nothing', async () => {
    const { pds, repo } = fakePds(250);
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

describe('runMigrationBatch subrequests', () => {
  // Workers cap the subrequests of one request; a batch must not cost more
  // for a user with thousands of legacy records than for one with a few hundred.
  async function callsForFirstBatch(legacyCount: number) {
    const { pds, calls } = fakePds(legacyCount);
    await runMigrationBatch(pds, null);
    return calls.list + calls.createMany;
  }

  test('a 5,622-record history costs the same as a 250-record one', async () => {
    const small = await callsForFirstBatch(250);
    const large = await callsForFirstBatch(5622);
    expect(large).toBe(small);
    // 2 legacy pages + 1 page of existing plays + 1 applyWrites
    expect(large).toBeLessThanOrEqual(Math.ceil(MIGRATION_BATCH_MAX / 100) + 2);
  });

  test('every batch of a 5,622-record history stays within that bound', async () => {
    const { pds, calls } = fakePds(5622);
    let cursor: string | null = null;
    for (let i = 0; i < 40; i++) {
      const before = calls.list + calls.createMany;
      const b = await runMigrationBatch(pds, cursor);
      expect(calls.list + calls.createMany - before).toBeLessThanOrEqual(4);
      cursor = b.cursor;
      if (b.done) break;
    }
  });
});
