import { redirect, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createOAuthClient, type CallbackBinding } from '$lib/server/oauth';
import { finishOAuthFlow, startBrowserSession } from '$lib/server/session';
import { publicAgent } from '$lib/server/publicAgent';
import { upsertSession, reserveMigration } from '$lib/server/db';
import { missingScopes } from '$shared/oauthScope';
import { COPY_DECLINE_COOKIE } from '$lib/server/session';

// Sent back to / when the callback is not from the browser that started the
// sign-in (other browser, or the 30-minute flow cookie expired); the layout
// shows a translated message for it.
const RESTART_SIGNIN = '/?auth_error=restart';

export const GET: RequestHandler = async (event) => {
  const params = event.url.searchParams;

  const expected = await finishOAuthFlow(event);
  if (!expected) throw redirect(303, RESTART_SIGNIN);
  const binding: CallbackBinding = { expected, mismatched: false };

  try {
    const oauthClient = await createOAuthClient(event.url.origin, binding);
    const { session, state } = await oauthClient.callback(params);
    if (state !== expected) throw new Error('OAuth state does not match this browser');
    const did = session.did;

    // Fetch handle from public API
    let handle: string = did;
    try {
      const profile = await publicAgent.getProfile({ actor: did as any });
      handle = profile.data.handle;
    } catch {
      // fallback to DID
    }

    // Insert the settings row for new users only; existing settings are kept.
    await upsertSession({ did, bsky_handle: handle, enabled: false }, 'ignore');

    await startBrowserSession(event, did);

    // With the full scope set, reserve the legacy history copy (the home
    // server's scheduler runs it). A failure here must not block sign-in;
    // the next sign-in tries again.
    const declined = event.cookies.get(COPY_DECLINE_COOKIE) === '1';
    event.cookies.delete(COPY_DECLINE_COOKIE, { path: '/' });
    try {
      const { scope } = await session.getTokenInfo(false);
      if (missingScopes(scope).length === 0) await reserveMigration(did, declined);
    } catch (e) {
      console.error('[callback] could not reserve history copy for', did, e);
    }
  } catch (e: any) {
    if (binding.mismatched) {
      console.warn('[callback] state was started in another browser');
      throw redirect(303, RESTART_SIGNIN);
    }
    console.error('OAuth callback error:', e?.message, 'cause:', e?.cause?.message ?? e?.cause, 'cause2:', e?.cause?.cause?.message ?? e?.cause?.cause, 'stack:', e?.stack);
    throw error(500, 'OAuth callback failed');
  }

  // throw redirect outside try-catch: SvelteKit's redirect() throws a Redirect object,
  // not a Response instance, so it would be caught and mishandled if inside try-catch.
  throw redirect(302, '/');
};
