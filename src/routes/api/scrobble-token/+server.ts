import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getSessionDid } from '$lib/server/session';
import { deleteScrobbleToken, getScrobbleToken, upsertScrobbleToken } from '$lib/server/db';
import { generateScrobbleToken, hashScrobbleToken } from '$lib/server/scrobbleToken';
import { getPdsEndpoint } from '$shared/pdsEndpoint';
import { guardedFetch } from '$shared/guardedFetch';
import { NSID_TEAL_PLAY, type TealPlayRecord } from '$shared/teal';
import { NPAT_CLIENT } from '$shared/plays';

// Token for the ListenBrainz-compatible endpoint. The plain token is returned
// only by POST (issue / re-issue); afterwards only its status is visible.

// Plays written by the ingest endpoint carry "(+<site>; via <client>)";
// manual records are "(+<site>; manual; via …)" and copies "(…; migrated)".
const INGEST_AGENT = new RegExp(`^${NPAT_CLIENT}/\\S+ \\(\\+\\S+; via ([^)]*)\\)$`);

export interface ReceivedPlay {
  track: string;
  artist: string;
  playedAt: string;
  client: string;
}

/** The newest play that arrived through the ingest endpoint, from the user's PDS. */
async function lastReceivedPlay(did: string): Promise<ReceivedPlay | null> {
  const pds = await getPdsEndpoint(did);
  if (!pds) return null;
  const url = new URL(`${pds}/xrpc/com.atproto.repo.listRecords`);
  url.searchParams.set('repo', did);
  url.searchParams.set('collection', NSID_TEAL_PLAY);
  url.searchParams.set('limit', '30');
  const res = await guardedFetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) return null;
  const data = (await res.json()) as { records?: { value: TealPlayRecord }[] };
  for (const { value: v } of data.records ?? []) {
    const m = INGEST_AGENT.exec(v?.submissionClientAgent ?? '');
    if (!m) continue;
    return {
      track: v.trackName,
      artist: v.artists?.map((a) => a.artistName).join(', ') ?? '',
      playedAt: v.playedTime ?? '',
      client: m[1],
    };
  }
  return null;
}

// GET: token status and the last play received through it (polled by the
// settings card while it waits for the first play).
export const GET: RequestHandler = async (event) => {
  const did = await getSessionDid(event);
  if (!did) throw error(401, 'Unauthorized');
  const row = await getScrobbleToken(did);
  if (!row) return json({ issued: false });
  const lastPlay = await lastReceivedPlay(did).catch(() => null);
  return json({ issued: true, createdAt: row.created_at, lastUsedAt: row.last_used_at, lastPlay });
};

export const POST: RequestHandler = async (event) => {
  const did = await getSessionDid(event);
  if (!did) throw error(401, 'Unauthorized');
  const token = generateScrobbleToken();
  await upsertScrobbleToken(did, await hashScrobbleToken(token));
  return json({ token, issued: true, createdAt: new Date().toISOString(), lastUsedAt: null });
};

export const DELETE: RequestHandler = async (event) => {
  const did = await getSessionDid(event);
  if (!did) throw error(401, 'Unauthorized');
  await deleteScrobbleToken(did);
  return json({ issued: false });
};
