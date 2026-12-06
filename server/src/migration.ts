// Schedules the legacy history → teal copy. Each minute, up to 3 users whose
// copy is due get one batch each from the Workers endpoint, which does the
// PDS work and sets the next due time (12 minutes later, so at most 5 batches
// per user per hour; later still after a PDS 429).

import { getDueMigrations } from './db.js';

const TICK_MS = 60_000;
const MAX_CONCURRENT_USERS = 3;
const BATCH_TIMEOUT_MS = 90_000;

export class MigrationScheduler {
  private busy = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private apiUrl: string, private secret: string) {}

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
      const dids = await getDueMigrations(MAX_CONCURRENT_USERS);
      await Promise.all(dids.map((did) => this.runBatch(did)));
    } catch (e) {
      console.error('[MIGRATION] tick failed:', e);
    } finally {
      this.busy = false;
    }
  }

  private async runBatch(did: string): Promise<void> {
    try {
      const res = await fetch(`${this.apiUrl}/api/migration/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.secret}` },
        body: JSON.stringify({ did }),
        signal: AbortSignal.timeout(BATCH_TIMEOUT_MS),
      });
      const body = await res.json().catch(() => ({}));
      console.log(`[MIGRATION] ${did}: ${res.status} ${JSON.stringify(body)}`);
    } catch (e) {
      // The row keeps its next_run_at, so the next tick retries.
      console.error(`[MIGRATION] ${did}: request failed:`, e instanceof Error ? e.message : e);
    }
  }
}
