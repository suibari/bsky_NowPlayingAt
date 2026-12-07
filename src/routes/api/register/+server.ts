import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getSessionDid } from '$lib/server/session';
import { upsertSession, getSession, upsertHideFromFeed, getScrobbleToken } from '$lib/server/db';
import { publicAgent, getPdsEndpoint } from '$lib/atproto';
import { isOwnClientAgent } from '$shared/plays';
import { NSID_TEAL_PLAY, type TealPlayRecord } from '$shared/teal';

const RECENT_MS = 30 * 24 * 60 * 60 * 1000;
const SCAN_PAGES = 3; // newest 300 plays at most

/**
 * True when the user recorded a teal play with another client (not
 * NowPlayingAt) in the last 30 days, read from their PDS newest first.
 */
async function hasRecentOtherClientPlay(did: string, now = Date.now()): Promise<boolean> {
  const pds = await getPdsEndpoint(did);
  if (!pds) return false;
  let cursor: string | undefined;
  for (let page = 0; page < SCAN_PAGES; page++) {
    const url = new URL(`${pds}/xrpc/com.atproto.repo.listRecords`);
    url.searchParams.set('repo', did);
    url.searchParams.set('collection', NSID_TEAL_PLAY);
    url.searchParams.set('limit', '100');
    if (cursor) url.searchParams.set('cursor', cursor);
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return false;
    const data = (await res.json()) as { records?: { value: TealPlayRecord }[]; cursor?: string };
    for (const r of data.records ?? []) {
      const played = Date.parse(r.value?.playedTime ?? '');
      // rkeys are TIDs of the played time, so once one is older we are done.
      if (Number.isFinite(played) && now - played > RECENT_MS) return false;
      if (!isOwnClientAgent(r.value?.submissionClientAgent)) return true;
    }
    if (!data.cursor || !data.records?.length) return false;
    cursor = data.cursor;
  }
  return false;
}

// GET: current auto-post settings, plus whether the "set up recording" banner applies.
export const GET: RequestHandler = async (event) => {
  const did = await getSessionDid(event);
  if (!did) throw error(401, 'Unauthorized');

  const [session, token, otherClient] = await Promise.all([
    getSession(did),
    getScrobbleToken(did).catch(() => null),
    hasRecentOtherClientPlay(did).catch(() => false),
  ]);
  return json({
    enabled: session?.enabled ?? false,
    custom_text: session?.custom_text ?? null,
    attach_image: session?.attach_image ?? true,
    post_probability: session?.post_probability ?? 100,
    hide_from_feed: session?.hide_from_feed ?? false,
    has_scrobble_token: !!token,
    other_client_recent: otherClient,
    setup_needed: !token && !otherClient,
  });
};

async function handleOf(did: string): Promise<string> {
  try {
    return (await publicAgent.getProfile({ actor: did })).data.handle;
  } catch {
    return did;
  }
}

// POST: save the auto-post settings
export const POST: RequestHandler = async (event) => {
  const did = await getSessionDid(event);
  if (!did) throw error(401, 'Unauthorized');

  const { enabled, custom_text, attach_image, post_probability, hide_from_feed } = await event.request.json();
  const probability = typeof post_probability === 'number'
    ? Math.max(0, Math.min(100, Math.round(post_probability)))
    : 100;

  try {
    await upsertSession({
      did,
      bsky_handle: await handleOf(did),
      enabled: enabled ?? true,
      custom_text: custom_text?.trim() || null,
      attach_image: attach_image ?? true,
      post_probability: probability,
      hide_from_feed: hide_from_feed ?? false,
    });
  } catch {
    return json({ error: 'DB_SAVE_FAILED' }, { status: 500 });
  }
  return json({ ok: true });
};

// PATCH: save hide_from_feed only
export const PATCH: RequestHandler = async (event) => {
  const did = await getSessionDid(event);
  if (!did) throw error(401, 'Unauthorized');

  const { hide_from_feed } = await event.request.json();
  try {
    await upsertHideFromFeed(did, await handleOf(did), hide_from_feed ?? false);
  } catch {
    return json({ error: 'DB_SAVE_FAILED' }, { status: 500 });
  }
  return json({ ok: true });
};
