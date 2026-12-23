import { Agent as AtpAgent } from '@atproto/api';

export const publicAgent = new AtpAgent({ service: 'https://public.api.bsky.app' });

// DIDs reach the poller from other people's records, so their PDS is resolved
// and checked by the shared resolver; see shared/pdsEndpoint.ts.
export { getPdsEndpoint } from '../../shared/pdsEndpoint.js';
