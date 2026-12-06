import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDid } from '$lib/server/session';
import { deleteScrobbleToken, getScrobbleToken, upsertScrobbleToken } from '$lib/server/db';
import { generateScrobbleToken, hashScrobbleToken } from '$lib/server/scrobbleToken';

// Token for the ListenBrainz-compatible endpoint. The plain token is returned
// only by POST (issue / re-issue); afterwards only its status is visible.

export const GET: RequestHandler = async (event) => {
  const did = getDid(event);
  if (!did) throw error(401, 'Unauthorized');
  const row = await getScrobbleToken(did);
  return json(row ? { issued: true, createdAt: row.created_at, lastUsedAt: row.last_used_at } : { issued: false });
};

export const POST: RequestHandler = async (event) => {
  const did = getDid(event);
  if (!did) throw error(401, 'Unauthorized');
  const token = generateScrobbleToken();
  await upsertScrobbleToken(did, await hashScrobbleToken(token));
  return json({ token, issued: true, createdAt: new Date().toISOString(), lastUsedAt: null });
};

export const DELETE: RequestHandler = async (event) => {
  const did = getDid(event);
  if (!did) throw error(401, 'Unauthorized');
  await deleteScrobbleToken(did);
  return json({ issued: false });
};
