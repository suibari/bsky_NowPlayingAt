// fetch for the poller's calls to the Workers API (/api/cache, /api/auto-post,
// /api/migration/batch). The destination is our own and fixed, but the
// requests carry the shared secret in Authorization, so redirects are refused
// (the secret would go to whatever host a redirect names), and a stalled
// answer times out instead of holding the poller.

import { createGuardedFetch } from '../../shared/guardedFetch.js';

/** The endpoints answer a few hundred bytes of JSON. */
const MAX_API_RESPONSE_BYTES = 1024 * 1024;

/** KV writes of up to a few hundred KB. */
export const CACHE_PUSH_TIMEOUT_MS = 60_000;
/**
 * An auto-post resolves artwork (several catalog searches with their own
 * timeouts), uploads the image and writes the post, so it gets more room.
 */
export const AUTO_POST_TIMEOUT_MS = 120_000;

export function createApiFetch(timeoutMs: number): typeof fetch {
  return createGuardedFetch({ timeoutMs, maxBytes: MAX_API_RESPONSE_BYTES });
}
