import { redirect, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createOAuthClient } from '$lib/server/oauth';
import { setDidCookie } from '$lib/server/session';
import { publicAgent } from '$lib/atproto';
import { upsertSession, reserveMigration } from '$lib/server/db';
import { missingScopes } from '$shared/oauthScope';
import { COPY_DECLINE_COOKIE } from '$lib/server/session';

export const GET: RequestHandler = async (event) => {
  const params = event.url.searchParams;

  try {
    const oauthClient = await createOAuthClient(event.url.origin);
    const { session } = await oauthClient.callback(params);
    const did = session.did;

    // Fetch handle from public API
    let handle: string = did;
    try {
      const profile = await publicAgent.getProfile({ actor: did as any });
      handle = profile.data.handle;
    } catch {
      // fallback to DID
    }

    // Insert session row for new users only; ignore if already exists to preserve lastfm settings
    await upsertSession({ did, bsky_handle: handle, lastfm_username: '', enabled: false }, 'ignore');

    await setDidCookie(event, did);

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
    console.error('OAuth callback error:', e?.message, 'cause:', e?.cause?.message ?? e?.cause, 'cause2:', e?.cause?.cause?.message ?? e?.cause?.cause, 'stack:', e?.stack);
    throw error(500, 'OAuth callback failed');
  }

  // throw redirect outside try-catch: SvelteKit's redirect() throws a Redirect object,
  // not a Response instance, so it would be caught and mishandled if inside try-catch.
  throw redirect(302, '/');
};
