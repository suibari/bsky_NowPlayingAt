import { describe, expect, test, vi } from 'vitest';
import { fakePds } from '$shared/migration.fake';
import { NSID_TEAL_PLAY } from '$shared/teal';
import { NEXT_BATCH_MS, runMigrationStep, type MigrationPatch } from './migrationBatch';
import type { MigrationRow, MigrationStatus } from './db';

const NOW = Date.parse('2026-12-14T00:00:00Z');

// The row as it sits for the users stuck since 2026-12-06.
const stuckRow = (): MigrationRow => ({
  did: 'did:plc:stuck',
  status: 'pending',
  cursor: null,
  copied: 0,
  total: null,
  next_run_at: '2026-12-06T00:00:00Z',
  last_error: null,
  updated_at: '2026-12-06T00:00:00Z',
});

/** history_migrations with one row, PATCHed like updateMigration. */
function fakeStore(row: MigrationRow) {
  const updates: MigrationPatch[] = [];
  return {
    row,
    updates,
    update: vi.fn(async (patch: MigrationPatch, from: MigrationStatus[]) => {
      updates.push(patch);
      if (!from.includes(row.status)) return null;
      Object.assign(row, patch);
      return { ...row };
    }),
  };
}

const deps = (
  pds: ReturnType<typeof fakePds>['pds'],
  store: ReturnType<typeof fakeStore>,
  retryAfter: (e: unknown) => string | null = () => null,
) => ({
  pds,
  update: store.update,
  retryAfter,
  now: () => NOW,
});

describe('runMigrationStep', () => {
  test('first batch of a stuck 5,622-record user: same requests as a 250-record user, no count', async () => {
    async function firstBatch(n: number) {
      const { pds, calls } = fakePds(n);
      const store = fakeStore(stuckRow());
      const res = await runMigrationStep(store.row, deps(pds, store));
      return { res, pdsCalls: calls.list + calls.createMany, dbCalls: store.update.mock.calls.length, row: store.row };
    }
    const small = await firstBatch(250);
    const large = await firstBatch(5622);

    expect(large.pdsCalls).toBe(small.pdsCalls);
    expect(large.dbCalls).toBe(1);
    expect(small.dbCalls).toBe(1);
    expect(large.res).toEqual({ status: 200, body: { ok: true, copied: 200, total: null, done: false } });
    expect(large.row).toMatchObject({ status: 'running', copied: 200, total: null, last_error: null });
  });

  test('a stuck 5,622-record user runs to completion; the total is set at the end', async () => {
    const { pds, repo } = fakePds(5622);
    const store = fakeStore(stuckRow());
    let batches = 0;
    for (let done = false; !done && batches < 40; batches++) {
      const res = await runMigrationStep({ ...store.row }, deps(pds, store));
      done = 'done' in res.body && res.body.done;
      if (!done) expect(store.row.total).toBeNull();
    }
    expect(batches).toBe(29);
    expect(store.row).toMatchObject({ status: 'done', copied: 5622, total: 5622 });
    expect(repo.get(NSID_TEAL_PLAY)!.size).toBe(5622);
  });

  test('a row started under the old count keeps its total until done', async () => {
    const { pds } = fakePds(250);
    const store = fakeStore({ ...stuckRow(), status: 'running', total: 250 });
    await runMigrationStep({ ...store.row }, deps(pds, store));
    expect(store.row).toMatchObject({ copied: 200, total: 250 });
    await runMigrationStep({ ...store.row }, deps(pds, store));
    expect(store.row).toMatchObject({ status: 'done', copied: 250, total: 250 });
  });

  test('a failed batch moves next_run_at 12 minutes ahead and records the error', async () => {
    const { pds } = fakePds(300);
    pds.failNext();
    const store = fakeStore(stuckRow());
    const res = await runMigrationStep(store.row, deps(pds, store));
    expect(res.status).toBe(502);
    expect(Date.parse(store.row.next_run_at)).toBe(NOW + NEXT_BATCH_MS);
    expect(store.row).toMatchObject({ status: 'pending', copied: 0, cursor: null, last_error: 'boom' });
  });

  test('when recording the failure also fails, the endpoint still answers instead of throwing', async () => {
    const { pds } = fakePds(300);
    pds.failNext();
    const store = fakeStore(stuckRow());
    store.update.mockRejectedValueOnce(new Error('Too many subrequests.'));
    const res = await runMigrationStep(store.row, deps(pds, store));
    expect(res).toEqual({ status: 502, body: { ok: false, error: 'batch failed' } });
  });

  test('a PDS 429 waits as long as the PDS says', async () => {
    const { pds } = fakePds(300);
    pds.failNext(Object.assign(new Error('rate limited'), { status: 429 }));
    const store = fakeStore(stuckRow());
    const res = await runMigrationStep(store.row, deps(pds, store, () => '1800'));
    expect(res).toEqual({ status: 200, body: { ok: false, retryAfter: 1800 } });
    expect(Date.parse(store.row.next_run_at)).toBe(NOW + 1_800_000);
    expect(store.row.last_error).toBeNull();
  });

  test('a decline that lands mid-batch is kept', async () => {
    const { pds } = fakePds(300);
    const store = fakeStore(stuckRow());
    const row = { ...store.row };
    store.row.status = 'declined';
    const res = await runMigrationStep(row, deps(pds, store));
    expect(res.body).toMatchObject({ ok: true, skipped: 'declined' });
    expect(store.row.status).toBe('declined');
  });
});
