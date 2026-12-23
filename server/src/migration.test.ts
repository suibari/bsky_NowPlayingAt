import { describe, expect, it, vi } from 'vitest';

vi.mock('./db.js', () => ({ claimDueMigrations: vi.fn() }));

const { MigrationScheduler, CLAIM_LEASE_MS } = await import('./migration.js');

const TICK = 60_000;

/**
 * history_migrations as the scheduler sees it, claimed the way
 * CLAIM_DUE_MIGRATIONS_SQL does: due rows (pending / running, next_run_at
 * passed), oldest next_run_at first, moved `leaseMs` ahead when picked.
 */
function fakeQueue(rows: { did: string; nextRunAt: number }[]) {
  let clock = 0;
  const table = rows.map((r) => ({ ...r, status: 'pending' as 'pending' | 'running' | 'done' }));
  return {
    table,
    advance: (ms: number) => (clock += ms),
    now: () => clock,
    async claimDue(limit: number, leaseMs: number) {
      const due = table
        .filter((r) => (r.status === 'pending' || r.status === 'running') && r.nextRunAt <= clock)
        .sort((a, b) => a.nextRunAt - b.nextRunAt || a.did.localeCompare(b.did))
        .slice(0, limit);
      for (const r of due) r.nextRunAt = clock + leaseMs;
      return due.map((r) => r.did);
    },
  };
}

/** Endpoint stand-in: the listed users fail with a 500 that records nothing. */
function fakeEndpoint(queue: ReturnType<typeof fakeQueue>, failing: Set<string>) {
  const calls: { did: string; at: number }[] = [];
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const { did } = JSON.parse(String(init?.body));
    calls.push({ did, at: queue.now() });
    if (failing.has(did)) return new Response(JSON.stringify({ message: 'Internal Error' }), { status: 500 });
    const row = queue.table.find((r) => r.did === did)!;
    row.status = 'running';
    row.nextRunAt = queue.now() + 12 * 60_000;
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
  return { calls, fetch: fetch as unknown as typeof globalThis.fetch };
}

describe('MigrationScheduler', () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});

  // The 2026-12-06 situation: three users whose batch always fails hold the
  // oldest next_run_at; two more users are waiting behind them.
  const stuck = ['did:plc:stuck1', 'did:plc:stuck2', 'did:plc:stuck3'];
  const setup = () => {
    const queue = fakeQueue([
      ...stuck.map((did) => ({ did, nextRunAt: -10_000 })),
      { did: 'did:plc:next1', nextRunAt: -5_000 },
      { did: 'did:plc:next2', nextRunAt: 0 },
    ]);
    const endpoint = fakeEndpoint(queue, new Set(stuck));
    const scheduler = new MigrationScheduler('https://example.test', 'secret', {
      claimDue: (l, ms) => queue.claimDue(l, ms),
      fetch: endpoint.fetch,
    });
    return { queue, endpoint, scheduler };
  };

  it('users stuck in failing batches do not keep the slots: the others start on the next tick', async () => {
    const { queue, endpoint, scheduler } = setup();
    await scheduler.tick();
    expect(endpoint.calls.map((c) => c.did)).toEqual(stuck);

    queue.advance(TICK);
    await scheduler.tick();
    expect(endpoint.calls.slice(3).map((c) => c.did)).toEqual(['did:plc:next1', 'did:plc:next2']);
  });

  it('a failing batch is retried after the lease, not every minute', async () => {
    const { queue, endpoint, scheduler } = setup();
    for (let i = 0; i < 60; i++) {
      await scheduler.tick();
      queue.advance(TICK);
    }
    for (const did of stuck) {
      const at = endpoint.calls.filter((c) => c.did === did).map((c) => c.at);
      expect(at.length).toBe(5); // minutes 0, 12, 24, 36, 48
      for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(CLAIM_LEASE_MS);
    }
  });

  it('a request that throws (timeout, network) also leaves the user waiting a full lease', async () => {
    const queue = fakeQueue([{ did: 'did:plc:a', nextRunAt: 0 }]);
    const fetch = vi.fn(async () => {
      throw new Error('The operation was aborted due to timeout');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const scheduler = new MigrationScheduler('https://example.test', 'secret', {
      claimDue: (l, ms) => queue.claimDue(l, ms),
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    await scheduler.tick();
    expect(queue.table[0].nextRunAt).toBe(CLAIM_LEASE_MS);
    queue.advance(TICK);
    await scheduler.tick();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('the default fetch refuses a redirect (the secret is not sent on) and fails like a network error', async () => {
    const queue = fakeQueue([{ did: 'did:plc:a', nextRunAt: 0 }]);
    const global = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.test/' } }));
    vi.stubGlobal('fetch', global);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const scheduler = new MigrationScheduler('https://example.test', 'secret', {
        claimDue: (l, ms) => queue.claimDue(l, ms),
      });
      await scheduler.tick();
      expect(global).toHaveBeenCalledOnce();
      expect((global.mock.calls[0] as unknown as [string, RequestInit])[1].redirect).toBe('manual');
      expect(error).toHaveBeenCalledWith('[MIGRATION] did:plc:a: request failed:', expect.stringContaining('redirect refused'));
      expect(queue.table[0].nextRunAt).toBe(CLAIM_LEASE_MS);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
