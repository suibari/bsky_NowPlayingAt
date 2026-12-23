// Schedules the legacy history → teal copy. Each minute, up to 3 users whose
// copy is due get one batch each from the Workers endpoint, which does the
// PDS work and sets the next due time (12 minutes later, so at most 5 batches
// per user per hour; later still after a PDS 429).
//
// Backoff does not depend on the Workers endpoint: picking a user moves its
// next_run_at 12 minutes ahead first (claimDueMigrations). If the batch then
// fails in a way that records nothing (500, timeout, network error), the user
// still waits a full interval, and the users queued behind it are picked on
// the next ticks instead of the same failing users every minute.

import { claimDueMigrations } from './db.js';
import { createApiFetch } from './apiFetch.js';

const TICK_MS = 60_000;
const MAX_CONCURRENT_USERS = 3;
const BATCH_TIMEOUT_MS = 90_000;
/** Same as the Workers endpoint's pace (NEXT_BATCH_MS in src/lib/server/migrationBatch.ts). */
export const CLAIM_LEASE_MS = 12 * 60_000;

export interface MigrationSchedulerDeps {
  claimDue(limit: number, leaseMs: number): Promise<string[]>;
  fetch: typeof fetch;
}

export class MigrationScheduler {
  private busy = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private deps: MigrationSchedulerDeps;

  constructor(
    private apiUrl: string,
    private secret: string,
    deps: Partial<MigrationSchedulerDeps> = {},
  ) {
    // Shared secret in Authorization: redirects refused, see apiFetch.ts.
    this.deps = { claimDue: claimDueMigrations, fetch: createApiFetch(BATCH_TIMEOUT_MS), ...deps };
  }

  start(): void {
    console.log('[MIGRATION] scheduler started');
    void this.tick();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One pass. Skipped while the previous pass is still running. */
  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const dids = await this.deps.claimDue(MAX_CONCURRENT_USERS, CLAIM_LEASE_MS);
      await Promise.all(dids.map((did) => this.runBatch(did)));
    } catch (e) {
      console.error('[MIGRATION] tick failed:', e);
    } finally {
      this.busy = false;
    }
  }

  private async runBatch(did: string): Promise<void> {
    try {
      const res = await this.deps.fetch(`${this.apiUrl}/api/migration/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.secret}` },
        body: JSON.stringify({ did }),
        signal: AbortSignal.timeout(BATCH_TIMEOUT_MS),
      });
      const body = await res.json().catch(() => ({}));
      console.log(`[MIGRATION] ${did}: ${res.status} ${JSON.stringify(body)}`);
    } catch (e) {
      // next_run_at was already moved forward when the row was claimed.
      console.error(`[MIGRATION] ${did}: request failed:`, e instanceof Error ? e.message : e);
    }
  }
}
