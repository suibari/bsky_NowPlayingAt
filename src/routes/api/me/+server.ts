import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getSessionDid } from '$lib/server/session';
import { publicAgent } from '$lib/server/publicAgent';
import { getOAuthSession } from '$lib/server/db';
import { missingScopes } from '$shared/oauthScope';

/**
 * True when the stored OAuth session lacks a required scope (signed in before
 * the teal collections were added) or is gone. Read from the stored token set
 * so this check never refreshes tokens.
 */
async function needsReauth(did: string): Promise<boolean> {
  try {
    const stored = (await getOAuthSession(did)) as { tokenSet?: { scope?: string } } | undefined;
    if (!stored) return true;
    return missingScopes(stored.tokenSet?.scope).length > 0;
  } catch (e) {
    // DB hiccup: don't block the whole UI behind the re-sign-in prompt.
    console.error('[me] session lookup failed:', e);
    return false;
  }
}

export const GET: RequestHandler = async (event) => {
  const did = await getSessionDid(event);
  if (!did) throw error(401, 'Unauthorized');

  try {
    const [profile, reauth] = await Promise.all([
      publicAgent.getProfile({ actor: did as any }),
      needsReauth(did),
    ]);
    return json({
      did,
      handle: profile.data.handle,
      displayName: profile.data.displayName ?? null,
      avatar: profile.data.avatar ?? null,
      needsReauth: reauth,
    });
  } catch (e) {
    console.error('Profile fetch failed:', e);
    throw error(401, 'Unauthorized');
  }
};
