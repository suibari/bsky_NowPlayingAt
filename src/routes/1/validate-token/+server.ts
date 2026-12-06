import type { RequestHandler } from './$types';
import { getSession } from '$lib/server/db';
import { tokenFromAuthHeader } from '$lib/server/scrobbleToken';
import { lbError, lbJson, lookupToken, preflight } from '$lib/server/listenbrainz';

// ListenBrainz-compatible token check. Accepts the header or ?token= (as LB does).
export const GET: RequestHandler = async ({ request, url }) => {
  const token = tokenFromAuthHeader(request.headers.get('Authorization')) ?? url.searchParams.get('token');
  if (!token) return lbError(400, 'You need to provide an Authorization token.');
  const row = await lookupToken(token);
  if (!row) return lbJson({ code: 200, message: 'Token invalid.', valid: false });
  const session = await getSession(row.did).catch(() => null);
  return lbJson({ code: 200, message: 'Token valid.', valid: true, user_name: session?.bsky_handle || row.did });
};

export const OPTIONS: RequestHandler = async () => preflight();
