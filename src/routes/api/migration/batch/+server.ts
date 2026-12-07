import { json, error, isHttpError } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env } from '$env/dynamic/private';
import { Agent } from '@atproto/api';
import { createSessionOAuthClient, restoreOAuthSession } from '$lib/server/oauth';
import { getMigration, getOAuthSession, updateMigration } from '$lib/server/db';
import { retryAfterFrom } from '$lib/server/listenbrainz';
import { hasServiceAuthorization } from '$lib/server/serviceAuth';
import { countLegacy, runMigrationBatch, type MigrationPds } from '$shared/migration';

// One batch of a user's legacy history copy, called by the home server's
// scheduler: { did } → { copied, remaining, done, retryAfter? }.
//
// Pace: after a batch the next one is due in 12 minutes, i.e. at most
// 5 batches (1000 plays) per user per hour. The scheduler only picks rows
// whose next_run_at has passed.
const NEXT_BATCH_MS = 12 * 60_000;

function pdsFor(agent: Agent, did: string): MigrationPds {
  return {
    async list(collection, { cursor, limit, reverse }) {
      const res = await agent.com.atproto.repo.listRecords({ repo: did, collection, cursor, limit, reverse });
      return { records: res.data.records as any, cursor: res.data.cursor };
    },
    async createMany(collection, writes) {
      await agent.com.atproto.repo.applyWrites({
        repo: did,
        writes: writes.map((w) => ({
          $type: 'com.atproto.repo.applyWrites#create' as const,
          collection,
          rkey: w.rkey,
          value: w.value as any,
        })),
      });
    },
  };
}

const later = (ms: number) => new Date(Date.now() + ms).toISOString();

export const POST: RequestHandler = async (event) => {
  if (!hasServiceAuthorization(event.request, env.NOWPLAYINGAT_SHARED_SECRET)) throw error(401, 'Unauthorized');

  const body = await event.request.json().catch(() => null);
  const did: string | undefined = body?.did;
  if (!did) throw error(400, 'did required');

  const row = await getMigration(did);
  if (!row || (row.status !== 'pending' && row.status !== 'running')) {
    return json({ ok: true, skipped: row?.status ?? 'none' });
  }

  // No stored session at all (signed out, or deleted as dead): nothing to restore.
  if (!(await getOAuthSession(did))) {
    await updateMigration(did, { status: 'failed', last_error: 'session expired' }, ['pending', 'running']);
    return json({ ok: false, failed: 'session expired' });
  }

  let agent: Agent;
  try {
    const client = await createSessionOAuthClient(event.url.origin, did);
    agent = new Agent(await restoreOAuthSession(client, did, event));
  } catch (e) {
    // 401 dead session / 403 scopes missing: cannot recover without the user.
    if (isHttpError(e) && (e.status === 401 || e.status === 403)) {
      const reason = e.status === 401 ? 'session expired' : 'scopes missing';
      await updateMigration(did, { status: 'failed', last_error: reason }, ['pending', 'running']);
      return json({ ok: false, failed: reason });
    }
    console.error('[migration] session restore failed for', did, e);
    await updateMigration(did, { next_run_at: later(NEXT_BATCH_MS) }, ['pending', 'running']);
    return json({ ok: false, error: 'temporarily unavailable' }, { status: 503 });
  }

  const pds = pdsFor(agent, did);
  try {
    const total = row.total ?? (await countLegacy(pds));
    if (row.status === 'pending' || row.total == null) {
      const started = await updateMigration(did, { status: 'running', total }, ['pending', 'running']);
      if (!started) return json({ ok: true, skipped: 'declined' });
    }

    const r = await runMigrationBatch(pds, row.cursor);
    const copied = Math.min(total, row.copied + r.visited);
    const saved = await updateMigration(
      did,
      {
        cursor: r.cursor,
        copied: r.done ? total : copied,
        status: r.done ? 'done' : 'running',
        next_run_at: later(NEXT_BATCH_MS),
        last_error: null,
      },
      ['running'],
    );
    // Declined while the batch ran: the plays written stay, the state stays declined.
    if (!saved) return json({ ok: true, copied: r.created, skipped: 'declined' });
    console.log(`[migration] ${did}: +${r.created} (visited ${r.visited}) ${saved.copied}/${total}${r.done ? ' done' : ''}`);
    return json({ ok: true, copied: r.created, remaining: Math.max(0, total - saved.copied), done: r.done });
  } catch (e) {
    const retryAfter = retryAfterFrom(e);
    if (retryAfter) {
      await updateMigration(did, { next_run_at: later(Number(retryAfter) * 1000) }, ['pending', 'running']);
      return json({ ok: false, retryAfter: Number(retryAfter) });
    }
    console.error('[migration] batch failed for', did, e);
    await updateMigration(
      did,
      { next_run_at: later(NEXT_BATCH_MS), last_error: e instanceof Error ? e.message.slice(0, 500) : String(e) },
      ['pending', 'running'],
    );
    return json({ ok: false, error: 'batch failed' }, { status: 502 });
  }
};
