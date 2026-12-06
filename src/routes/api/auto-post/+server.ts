import { json, error, isHttpError } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env } from '$env/dynamic/private';
import { Agent } from '@atproto/api';
import { createSessionOAuthClient, restoreOAuthSession } from '$lib/server/oauth';
import { claimDetectedUri } from '$lib/server/db';
import { maybeAutoPost } from '$lib/server/autoPost';
import { hasServiceAuthorization } from '$lib/server/serviceAuth';
import { NSID_TEAL_PLAY, type TealPlayRecord } from '$shared/teal';

// Called by the home server's Jetstream detection with a teal play another
// client already wrote: { did, play: { uri, cid, value } }. Nothing is
// recorded here; the play is only put through the auto-post decision, once
// per URI (Jetstream catch-up replays overlap).
export const POST: RequestHandler = async (event) => {
  if (!hasServiceAuthorization(event.request, env.NOWPLAYINGAT_SHARED_SECRET)) {
    throw error(401, 'Unauthorized');
  }

  const body = await event.request.json().catch(() => null);
  const did: string | undefined = body?.did;
  const play = body?.play as { uri?: string; cid?: string; value?: TealPlayRecord } | undefined;
  if (!did || !play?.uri || !play.cid || !play.value?.trackName) {
    throw error(400, 'did and play { uri, cid, value } required');
  }
  if (!play.uri.startsWith(`at://${did}/${NSID_TEAL_PLAY}/`)) throw error(400, 'play does not belong to did');

  if (!(await claimDetectedUri(did, play.uri))) {
    return json({ ok: true, duplicate: true });
  }

  try {
    const oauthClient = await createSessionOAuthClient(event.url.origin, did);
    const session = await restoreOAuthSession(oauthClient, did, event);
    const result = await maybeAutoPost({
      agent: new Agent(session),
      did,
      play: { uri: play.uri, cid: play.cid, value: play.value },
      kind: 'detected',
      receivedAt: new Date(),
    });
    return json({
      ok: true,
      decision: result.decision.reason,
      posted: !!result.postUri,
      warnings: result.warnings.length ? result.warnings : undefined,
    });
  } catch (e) {
    // restoreOAuthSession throws SvelteKit HttpError (401 dead session / 503 transient).
    if (isHttpError(e)) {
      const message = typeof e.body === 'object' && e.body ? e.body.message : String(e.body);
      console.warn(`[auto-post] ${e.status}:`, message);
      return json({ ok: false, error: message }, { status: e.status });
    }
    console.error('[auto-post] error:', e);
    return json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
};
