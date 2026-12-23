import { Agent as AtpAgent } from '@atproto/api';
import { guardedFetch } from '../../shared/guardedFetch.js';

// Fixed destination, but a stalled or oversized answer must not hold the
// poller: requests time out, redirects are refused and bodies are capped.
export const publicAgent = new AtpAgent({ service: 'https://public.api.bsky.app', fetch: guardedFetch });

// DIDs reach the poller from other people's records, so their PDS is resolved
// and checked by the shared resolver; see shared/pdsEndpoint.ts.
export { getPdsEndpoint } from '../../shared/pdsEndpoint.js';
