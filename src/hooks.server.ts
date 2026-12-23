import type { Handle } from '@sveltejs/kit';
import { upgradeLegacySession } from '$lib/server/session';

// Only cookie housekeeping happens here: the old unsigned `did` cookie is
// deleted and a v1 signed session cookie is moved to a v2 browser session.
// Routes resolve the signed-in DID themselves with `await getSessionDid(event)`,
// which looks the session up at most once per request.
export const handle: Handle = async ({ event, resolve }) => {
  await upgradeLegacySession(event);
  return resolve(event);
};
