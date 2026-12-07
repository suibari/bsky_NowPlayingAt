import { json, error, isHttpError } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env } from '$env/dynamic/private';
import { hasServiceAuthorization } from '$lib/server/serviceAuth';
import { Agent } from '@atproto/api';
import { createSessionOAuthClient, restoreOAuthSession } from '$lib/server/oauth';
import { claimDetectedUri } from '$lib/server/db';
import { maybeAutoPost } from '$lib/server/autoPost';
import { detectedPlayKey, readDetectedPlay } from '$shared/detectedPlay';

// Called by the home server's Jetstream detection with a teal play another
// client already wrote. Only the reference is used as a hint; the authenticated
// PDS supplies the current record before it is claimed for auto-posting.
export const POST: RequestHandler = async (event) => {
  if (!hasServiceAuthorization(event.request, env.NOWPLAYINGAT_SHARED_SECRET)) {
    throw error(401, 'Unauthorized');
  }

  const body = await event.request.json().catch(() => null);
  const did: unknown = body?.did;
  const uri: unknown = body?.play?.uri;
  const cid: unknown = body?.play?.cid;
  if (typeof did !== 'string' || !did || typeof uri !== 'string' || typeof cid !== 'string' || !cid) {
    throw error(400, 'did and play { uri, cid } required');
  }
  const rkey = detectedPlayKey(did, uri);
  if (!rkey) throw error(400, 'Invalid play URI for DID');

  try {
    const oauthClient = await createSessionOAuthClient(event.url.origin, did);
    const session = await restoreOAuthSession(oauthClient, did, event);
    const agent = new Agent(session);
    const play = await readDetectedPlay(agent.com.atproto.repo, did, rkey, { uri, cid });
    if (play === 'record_missing') return json({ ok: true, decision: 'record_missing', posted: false });
    if (!play) return json({ ok: true, decision: 'record_mismatch', posted: false });
    if (!(await claimDetectedUri(did, play.uri))) return json({ ok: true, duplicate: true });
    const result = await maybeAutoPost({
      agent,
      did,
      play,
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
