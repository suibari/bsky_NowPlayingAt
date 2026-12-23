// The Bluesky AppView agent for server code. $lib/atproto has the same agent
// for the browser; on the server a stalled or oversized answer must not hold
// the Worker, so requests time out, redirects are refused and bodies are capped.
import { Agent as AtpAgent } from '@atproto/api';
import { guardedFetch } from '$shared/guardedFetch';

export const publicAgent = new AtpAgent({ service: 'https://public.api.bsky.app', fetch: guardedFetch });
