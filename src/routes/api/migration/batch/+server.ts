import { json, error, isHttpError } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env } from '$env/dynamic/private';
import { Agent } from '@atproto/api';
import { createSessionOAuthClient, restoreOAuthSession } from '$lib/server/oauth';
import { getMigration, getOAuthSession, updateMigration } from '$lib/server/db';
import { retryAfterFrom } from '$lib/server/listenbrainz';
import { hasServiceAuthorization } from '$lib/server/serviceAuth';
import type { MigrationPds } from '$shared/migration';
import { NEXT_BATCH_MS, runMigrationStep } from '$lib/server/migrationBatch';

// One batch of a user's legacy history copy, called by the home server's
// scheduler: { did } → { copied, total, done, retryAfter? }.
//
// Pace: after a batch the next one is due in 12 minutes, i.e. at most
// 5 batches (1000 plays) per user per hour. The scheduler only picks rows
// whose next_run_at has passed, and moves next_run_at forward itself before
// calling, so a batch that dies here still waits before the next try.
//
// Subrequests: one call stays within a fixed number of DB / PDS requests
// whatever the size of the history (see $lib/server/migrationBatch).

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
    agent = new Agent(await restoreOAuthSession(client, did));
  } catch (e) {
    // 401 dead session / 403 scopes missing: cannot recover without the user.
    if (isHttpError(e) && (e.status === 401 || e.status === 403)) {
      const reason = e.status === 401 ? 'session expired' : 'scopes missing';
      await updateMigration(did, { status: 'failed', last_error: reason }, ['pending', 'running']);
      return json({ ok: false, failed: reason });
    }
    console.error('[migration] session restore failed for', did, e);
    // Best effort; the scheduler has already moved next_run_at forward.
    await updateMigration(did, { next_run_at: later(NEXT_BATCH_MS) }, ['pending', 'running']).catch(() => null);
    return json({ ok: false, error: 'temporarily unavailable' }, { status: 503 });
  }

  const result = await runMigrationStep(row, {
    pds: pdsFor(agent, did),
    update: (patch, from) => updateMigration(did, patch, from),
    retryAfter: retryAfterFrom,
  });
  return json(result.body, { status: result.status });
};
