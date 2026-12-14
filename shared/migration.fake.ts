// In-memory PDS for the legacy history copy tests (not shipped: only *.test.ts import it).
import { NSID_LEGACY_HISTORY } from './plays';
import { NSID_TEAL_PLAY } from './teal';
import { tidFromMs } from './tid';
import type { MigrationPds } from './migration';

const DID = 'did:plc:test';

export function fakePds(legacyCount: number) {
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
  /** PDS requests made so far, i.e. Workers subrequests. */
  const calls = { list: 0, createMany: 0 };
  let failNext: unknown = null;
  const pds: MigrationPds & { failNext(e?: unknown): void } = {
    failNext: (e = new Error('boom')) => (failNext = e),
    async list(collection, { cursor, limit, reverse }) {
      calls.list++;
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
      calls.createMany++;
      if (failNext) {
        const e = failNext;
        failNext = null;
        throw e;
      }
      const col = repo.get(collection)!;
      for (const w of writes) if (col.has(w.rkey)) throw new Error(`duplicate ${w.rkey}`);
      for (const w of writes) col.set(w.rkey, w.value);
    },
  };
  return { pds, repo, calls };
}
