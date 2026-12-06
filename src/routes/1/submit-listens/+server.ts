import type { RequestHandler } from './$types';
import type { Agent } from '@atproto/api';
import { getSession, setLastScrobbleKey } from '$lib/server/db';
import { maybeAutoPost } from '$lib/server/autoPost';
import { tokenFromAuthHeader } from '$lib/server/scrobbleToken';
import { readBoundedJson, RequestBodyTooLarge } from '$lib/server/readBoundedJson';
import {
  agentFor,
  background,
  lbError,
  lbJson,
  lookupToken,
  preflight,
  retryAfterFrom,
  touchInBackground,
} from '$lib/server/listenbrainz';
import { parseSubmitListens, scrobbleKey, type ParsedListen } from '$shared/listenbrainz';
import { buildPlayRecord, playRkey } from '$shared/plays';
import { NSID_TEAL_PLAY, NSID_TEAL_STATUS, type TealStatusRecord } from '$shared/teal';

const APPLY_WRITES_MAX = 200;
const MAX_SUBMIT_BODY_BYTES = 1024 * 1024;
const STATUS_TTL_MS = 10 * 60 * 1000;
const OK = { status: 'ok' };

// ListenBrainz-compatible submission. "200 = recorded": the play is written
// before answering; the Bluesky post (single only) runs after the response.
export const POST: RequestHandler = async (event) => {
  const receivedAt = new Date();
  const row = await lookupToken(tokenFromAuthHeader(event.request.headers.get('Authorization')));
  if (!row) return lbError(401, 'Invalid authorization token.');

  let body: unknown;
  try {
    body = await readBoundedJson(event.request, MAX_SUBMIT_BODY_BYTES);
  } catch (e) {
    if (e instanceof RequestBodyTooLarge) return lbError(413, 'Listen payload is too large.');
    return lbError(400, 'Cannot parse JSON document.');
  }
  const parsed = parseSubmitListens(body, receivedAt);
  if (!parsed.ok) return lbError(400, parsed.error);

  touchInBackground(event, row);
  const did = row.did;
  const settings = await getSession(did).catch(() => null);

  // Resubmission after a client-side timeout: answer ok, write nothing.
  const key = parsed.listenType === 'single' ? scrobbleKey(parsed.listens[0]) : null;
  if (key && settings?.last_scrobble_key === key) return lbJson(OK);

  const agent = await agentFor(event, did);
  if (agent instanceof Response) return agent;

  try {
    if (parsed.listenType === 'playing_now') {
      await putStatus(agent, did, parsed.listens[0], receivedAt).catch((e) =>
        // Ephemeral; a lost update is not worth a resend.
        console.warn('[submit-listens] status update failed:', e),
      );
      return lbJson(OK);
    }

    if (parsed.listenType === 'import') {
      await importListens(agent, did, parsed.listens);
      return lbJson(OK);
    }

    // single
    const listen = parsed.listens[0];
    const value = buildPlayRecord(listen.input);
    const res = await agent.com.atproto.repo.createRecord({
      repo: did,
      collection: NSID_TEAL_PLAY,
      rkey: playRkey(listen.input.playedAt),
      record: value as any,
    });
    if (key) await setLastScrobbleKey(did, key).catch((e) => console.warn('[submit-listens] key save failed:', e));

    const post = maybeAutoPost({
      agent,
      did,
      play: { uri: res.data.uri, cid: res.data.cid, value },
      kind: 'single',
      receivedAt,
      settings,
    }).then((r) => {
      if (r.warnings.length) console.warn('[submit-listens] auto-post warnings:', did, r.warnings);
    });
    await background(event, post);
    return lbJson(OK);
  } catch (e) {
    const retryAfter = retryAfterFrom(e);
    if (retryAfter) return lbError(429, 'Rate limited by the PDS, retry later.', { 'Retry-After': retryAfter });
    console.error('[submit-listens] PDS write failed for', did, e);
    return lbError(503, 'Could not record the listen, please retry later.');
  }
};

export const OPTIONS: RequestHandler = async () => preflight();

/** 200 creates per applyWrites. Already-written chunks stay if a later one fails. */
async function importListens(agent: Agent, did: string, listens: ParsedListen[]): Promise<void> {
  for (let i = 0; i < listens.length; i += APPLY_WRITES_MAX) {
    const writes = listens.slice(i, i + APPLY_WRITES_MAX).map((l) => ({
      $type: 'com.atproto.repo.applyWrites#create' as const,
      collection: NSID_TEAL_PLAY,
      rkey: playRkey(l.input.playedAt),
      value: buildPlayRecord(l.input) as any,
    }));
    await agent.com.atproto.repo.applyWrites({ repo: did, writes });
  }
}

async function putStatus(agent: Agent, did: string, listen: ParsedListen, now: Date): Promise<void> {
  const { $type: _t, artists, ...rest } = buildPlayRecord({ ...listen.input, playedAt: now });
  const item = { ...rest, artists: artists ?? [] };
  const record: TealStatusRecord = {
    $type: NSID_TEAL_STATUS,
    time: now.toISOString(),
    expiry: new Date(now.getTime() + STATUS_TTL_MS).toISOString(),
    item,
  };
  await agent.com.atproto.repo.putRecord({ repo: did, collection: NSID_TEAL_STATUS, rkey: 'self', record: record as any });
}
