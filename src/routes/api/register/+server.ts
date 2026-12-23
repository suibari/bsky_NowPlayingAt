import { json, error, isHttpError } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { Agent } from '@atproto/api';
import { getSessionDid } from '$lib/server/session';
import { upsertSession, getSession, upsertHideFromFeed, getScrobbleToken } from '$lib/server/db';
import { publicAgent } from '$lib/server/publicAgent';
import { getPdsEndpoint } from '$shared/pdsEndpoint';
import { guardedFetch } from '$shared/guardedFetch';
import { configRepo, writeHide } from '$lib/server/configRecord';
import { createSessionOAuthClient, restoreOAuthSession } from '$lib/server/oauth';
import { readRecordedHide } from '$shared/hideSetting';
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
    const res = await guardedFetch(url, { signal: AbortSignal.timeout(8000) });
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

/** The hide setting: the user's record first, the database for users not moved yet. */
async function currentHide(did: string, saved: boolean | undefined): Promise<boolean> {
  const pds = await getPdsEndpoint(did);
  if (!pds) throw new Error('PDS not found');
  return (await readRecordedHide(pds, did, guardedFetch)) ?? saved ?? false;
}

/**
 * Save the hide setting to the user's record. Returns the error response when
 * the PDS refused; a dead session or missing scope (401/403) is thrown as is,
 * so the UI can ask for a new sign-in.
 */
async function saveHide(event: RequestEvent, did: string, hide: boolean): Promise<Response | null> {
  try {
    const client = await createSessionOAuthClient(event.url.origin, did);
    const session = await restoreOAuthSession(client, did, event);
    await writeHide(configRepo(new Agent(session), did), hide);
    return null;
  } catch (e) {
    if (isHttpError(e) && (e.status === 401 || e.status === 403)) throw e;
    console.error('[register] could not write the config record for', did, e);
    return json({ error: 'PDS_SAVE_FAILED' }, { status: 502 });
  }
}

// GET: current auto-post settings, plus whether the "set up recording" banner applies.
export const GET: RequestHandler = async (event) => {
  const did = await getSessionDid(event);
  if (!did) throw error(401, 'Unauthorized');

  const saved = getSession(did);
  const [session, hide, token, otherClient] = await Promise.all([
    saved,
    // null: unknown. The settings page then leaves the switch disabled.
    saved.then((s) => currentHide(did, s?.hide_from_feed)).catch(() => null),
    getScrobbleToken(did).catch(() => null),
    hasRecentOtherClientPlay(did).catch(() => false),
  ]);
  return json({
    enabled: session?.enabled ?? false,
    custom_text: session?.custom_text ?? null,
    attach_image: session?.attach_image ?? true,
    post_probability: session?.post_probability ?? 100,
    hide_from_feed: hide,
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

// POST: save the auto-post settings, and the hide setting when it is included.
export const POST: RequestHandler = async (event) => {
  const did = await getSessionDid(event);
  if (!did) throw error(401, 'Unauthorized');

  const { enabled, custom_text, attach_image, post_probability, hide_from_feed } = await event.request.json();
  const probability = typeof post_probability === 'number'
    ? Math.max(0, Math.min(100, Math.round(post_probability)))
    : 100;

  // The record first: nothing is saved when it fails. The copy in the database
  // is only read while a record has no value (shared/hideSetting).
  const hide = typeof hide_from_feed === 'boolean' ? hide_from_feed : undefined;
  if (hide !== undefined) {
    const failed = await saveHide(event, did, hide);
    if (failed) return failed;
  }

  try {
    await upsertSession({
      did,
      bsky_handle: await handleOf(did),
      enabled: enabled ?? true,
      custom_text: custom_text?.trim() || null,
      attach_image: attach_image ?? true,
      post_probability: probability,
      hide_from_feed: hide,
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
  if (typeof hide_from_feed !== 'boolean') throw error(400, 'hide_from_feed must be a boolean');
  const failed = await saveHide(event, did, hide_from_feed);
  if (failed) return failed;
  try {
    await upsertHideFromFeed(did, await handleOf(did), hide_from_feed);
  } catch {
    return json({ error: 'DB_SAVE_FAILED' }, { status: 500 });
  }
  return json({ ok: true });
};
