// One batch of the legacy history → teal play copy. Pure apart from the
// injected PDS calls, so the Worker endpoint and the tests run the same code.
//
// Idempotency: each legacy record maps to a fixed rkey (buildMigratedPlay),
// and before writing, the teal plays already in the batch's time range are
// listed so existing rkeys are skipped. Re-running a batch after a failure
// therefore writes only what is missing.

import { buildMigratedPlay, NSID_LEGACY_HISTORY, type LegacyHistoryValue, type RawRecord } from './plays';
import { NSID_TEAL_PLAY, type TealPlayRecord } from './teal';
import { rkeyOf, tidFromMicros, tidToMicros } from './tid';

export const MIGRATION_BATCH_MAX = 200;
const PAGE = 100; // listRecords limit

export interface MigrationPds {
  list(
    collection: string,
    opts: { cursor?: string; limit: number; reverse: boolean },
  ): Promise<{ records: RawRecord[]; cursor?: string }>;
  /** Create all of these in one applyWrites call. */
  createMany(collection: string, writes: { rkey: string; value: unknown }[]): Promise<void>;
}

export interface BatchResult {
  /** Plays written by this batch. */
  created: number;
  /** Legacy records visited by this batch (written or already present). */
  visited: number;
  /** Legacy rkey to resume after. Unchanged when nothing was visited. */
  cursor: string | null;
  done: boolean;
}

export async function countLegacy(pds: MigrationPds): Promise<number> {
  let n = 0;
  let cursor: string | undefined;
  for (;;) {
    const page = await pds.list(NSID_LEGACY_HISTORY, { cursor, limit: PAGE, reverse: true });
    n += page.records.length;
    if (page.records.length < PAGE || !page.cursor) return n;
    cursor = page.cursor;
  }
}

/** Existing fm.teal.feed.play rkeys between `minRkey` and `maxRkey` (inclusive). */
async function existingRkeys(pds: MigrationPds, minRkey: string, maxRkey: string): Promise<Set<string>> {
  const out = new Set<string>();
  // In reverse (oldest-first) mode the PDS returns rkeys strictly greater than
  // the cursor; one microsecond before the oldest target covers every clock id.
  let cursor: string | undefined = tidFromMicros(tidToMicros(minRkey)! - 1, 1023);
  for (;;) {
    const page = await pds.list(NSID_TEAL_PLAY, { cursor, limit: PAGE, reverse: true });
    for (const r of page.records) {
      const k = rkeyOf(r.uri);
      if (k > maxRkey) return out;
      out.add(k);
    }
    if (page.records.length < PAGE || !page.cursor) return out;
    cursor = page.cursor;
  }
}

export async function runMigrationBatch(
  pds: MigrationPds,
  cursor: string | null,
  max = MIGRATION_BATCH_MAX,
): Promise<BatchResult> {
  // 1. Up to `max` legacy records after the cursor, oldest first.
  const legacy: RawRecord<LegacyHistoryValue>[] = [];
  let next = cursor ?? undefined;
  let exhausted = false;
  while (legacy.length < max) {
    const limit = Math.min(PAGE, max - legacy.length);
    const page = await pds.list(NSID_LEGACY_HISTORY, { cursor: next, limit, reverse: true });
    legacy.push(...(page.records as RawRecord<LegacyHistoryValue>[]));
    if (page.records.length < limit || !page.cursor) {
      exhausted = true;
      break;
    }
    next = page.cursor;
  }
  if (legacy.length === 0) return { created: 0, visited: 0, cursor, done: true };

  // 2. Target rkeys (deduplicated within the batch).
  const targets = new Map<string, TealPlayRecord>();
  for (const r of legacy) {
    const m = buildMigratedPlay(r);
    if (m && !targets.has(m.rkey)) targets.set(m.rkey, m.record);
  }

  // 3. Skip what is already on the PDS.
  let writes: { rkey: string; value: unknown }[] = [];
  if (targets.size) {
    const keys = [...targets.keys()].sort();
    const have = await existingRkeys(pds, keys[0], keys[keys.length - 1]);
    writes = keys.filter((k) => !have.has(k)).map((k) => ({ rkey: k, value: targets.get(k) }));
  }

  // 4. Write. A failure here throws before the cursor moves, so the batch is retried.
  if (writes.length) await pds.createMany(NSID_TEAL_PLAY, writes);

  return {
    created: writes.length,
    visited: legacy.length,
    cursor: rkeyOf(legacy[legacy.length - 1].uri),
    done: exhausted,
  };
}
