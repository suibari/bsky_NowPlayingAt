// The DB side of one legacy history copy batch, separated from the HTTP
// handler (src/routes/api/migration/batch/+server.ts) so the tests can count
// the PDS and DB calls one batch makes.
//
// Cloudflare Workers allow a fixed number of subrequests per request, so the
// work of one batch must not grow with the user's history: there is no
// up-front count of the legacy records. `total` stays null while the copy
// runs and is set to `copied` when the last batch finishes.

import { runMigrationBatch, type MigrationPds } from '$shared/migration';
import type { MigrationRow, MigrationStatus } from '$lib/server/db';

/** After a batch (or a failed one) the next is due this much later: ≤ 5 batches / hour. */
export const NEXT_BATCH_MS = 12 * 60_000;

export type MigrationPatch = Partial<Omit<MigrationRow, 'did' | 'updated_at'>>;

export interface MigrationStepDeps {
  pds: MigrationPds;
  /** updateMigration bound to the user: PATCH while status is in `from`, null when nothing matched. */
  update(patch: MigrationPatch, from: MigrationStatus[]): Promise<MigrationRow | null>;
  /** Seconds to wait when `e` is a PDS rate limit, else null. */
  retryAfter(e: unknown): string | null;
  now?: () => number;
}

export type MigrationStepResult =
  | { status: 200; body: { ok: true; copied: number; total: number | null; done: boolean } }
  | { status: 200; body: { ok: true; copied: number; skipped: 'declined' } }
  | { status: 200; body: { ok: false; retryAfter: number } }
  | { status: 502; body: { ok: false; error: 'batch failed' } };

const ACTIVE: MigrationStatus[] = ['pending', 'running'];

export async function runMigrationStep(row: MigrationRow, deps: MigrationStepDeps): Promise<MigrationStepResult> {
  const now = deps.now ?? Date.now;
  const later = (ms: number) => new Date(now() + ms).toISOString();

  try {
    const r = await runMigrationBatch(deps.pds, row.cursor);
    // When done, the count of records visited becomes the total. A total from
    // before (rows started under the old up-front count) caps the progress.
    const visited = row.copied + r.visited;
    const copied = r.done || row.total == null ? visited : Math.min(row.total, visited);
    // One write per batch: pending → running happens here too. The status
    // guard keeps a decline that landed mid-batch; the plays written stay.
    const saved = await deps.update(
      {
        cursor: r.cursor,
        copied,
        total: r.done ? copied : (row.total ?? null),
        status: r.done ? 'done' : 'running',
        next_run_at: later(NEXT_BATCH_MS),
        last_error: null,
      },
      ACTIVE,
    );
    if (!saved) return { status: 200, body: { ok: true, copied: r.created, skipped: 'declined' } };
    console.log(`[migration] ${row.did}: +${r.created} (visited ${r.visited}) ${saved.copied}${r.done ? ' done' : ''}`);
    return { status: 200, body: { ok: true, copied: r.created, total: saved.total, done: r.done } };
  } catch (e) {
    const retryAfter = deps.retryAfter(e);
    const wait = retryAfter ? Number(retryAfter) * 1000 : NEXT_BATCH_MS;
    if (!retryAfter) console.error('[migration] batch failed for', row.did, e);
    // Best effort: the scheduler already moved next_run_at forward before
    // calling (server/src/migration.ts), so a failure here still backs off.
    await deps
      .update(
        retryAfter
          ? { next_run_at: later(wait) }
          : { next_run_at: later(wait), last_error: e instanceof Error ? e.message.slice(0, 500) : String(e) },
        ACTIVE,
      )
      .catch((err) => console.error('[migration] could not record the failure for', row.did, err));
    if (retryAfter) return { status: 200, body: { ok: false, retryAfter: Number(retryAfter) } };
    return { status: 502, body: { ok: false, error: 'batch failed' } };
  }
}
