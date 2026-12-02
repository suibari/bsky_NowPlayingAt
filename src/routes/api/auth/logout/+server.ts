import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createSessionOAuthClient } from '$lib/server/oauth';
import { endBrowserSession, finishOAuthFlow } from '$lib/server/session';

export const POST: RequestHandler = async (event) => {
  const did = await endBrowserSession(event);
  await finishOAuthFlow(event);
  if (did) {
    try {
      const oauthClient = await createSessionOAuthClient(event.url.origin, did);
      await oauthClient.revoke(did);
    } catch {
      // The browser session has already been revoked.
    }
  }
  return json({ ok: true });
};
