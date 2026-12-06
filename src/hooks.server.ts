import type { Handle } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { SESSION_COOKIE, LEGACY_DID_COOKIE } from '$lib/server/session';
import { verifySession } from '$lib/server/sessionToken';

let warnedNoSecret = false;

// Resolve the signed-in DID once per request. Routes read it through
// getDid(event), which only trusts event.locals.did.
export const handle: Handle = async ({ event, resolve }) => {
  const secret = env.SESSION_SECRET ?? '';
  if (!secret && !warnedNoSecret) {
    console.error('[session] SESSION_SECRET is not set: every request is treated as signed out');
    warnedNoSecret = true;
  }
  event.locals.did = await verifySession(event.cookies.get(SESSION_COOKIE), secret, Math.floor(Date.now() / 1000));

  // The old unsigned cookie is never trusted; drop it so it stops being sent.
  if (event.cookies.get(LEGACY_DID_COOKIE) !== undefined) {
    event.cookies.delete(LEGACY_DID_COOKIE, { path: '/' });
  }
  return resolve(event);
};
