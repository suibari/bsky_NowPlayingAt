import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getSessionDid } from '$lib/server/session';
import { getMigration, reserveMigration, updateMigration, type MigrationRow } from '$lib/server/db';

// The signed-in user's legacy history copy: GET progress, POST
// { action: 'decline' | 'resume' }. Declining stops further batches and keeps
// what was already copied; resuming copies only what is left.

function view(row: MigrationRow | null) {
  return {
    status: row?.status ?? 'none',
    copied: row?.copied ?? 0,
    total: row?.total ?? null,
    lastError: row?.last_error ?? null,
    updatedAt: row?.updated_at ?? null,
  };
}

export const GET: RequestHandler = async (event) => {
  const did = await getSessionDid(event);
  if (!did) throw error(401, 'Unauthorized');
  return json(view(await getMigration(did)));
};

export const POST: RequestHandler = async (event) => {
  const did = await getSessionDid(event);
  if (!did) throw error(401, 'Unauthorized');
  const body = await event.request.json().catch(() => null);
  const action = body?.action;

  if (action === 'decline') {
    const row = await getMigration(did);
    if (!row) return json(view(await reserveMigration(did, true)));
    if (row.status === 'done' || row.status === 'declined') return json(view(row));
    return json(view((await updateMigration(did, { status: 'declined' }, [row.status])) ?? (await getMigration(did))));
  }

  if (action === 'resume') {
    const row = await getMigration(did);
    if (!row) return json(view(await reserveMigration(did, false)));
    if (row.status !== 'declined' && row.status !== 'failed') return json(view(row));
    const resumed = await updateMigration(
      did,
      { status: 'pending', last_error: null, next_run_at: new Date().toISOString() },
      ['declined', 'failed'],
    );
    return json(view(resumed ?? (await getMigration(did))));
  }

  throw error(400, "action must be 'decline' or 'resume'");
};
