// Shared bits of the ListenBrainz-compatible endpoints (/1/...).
import type { RequestEvent } from '@sveltejs/kit';
import { isHttpError } from '@sveltejs/kit';
import { Agent } from '@atproto/api';
import { findScrobbleTokenByHash, getOAuthSession, touchScrobbleToken, type ScrobbleTokenRow } from '$lib/server/db';
import { hashScrobbleToken } from '$lib/server/scrobbleToken';
import { createSessionOAuthClient, restoreOAuthSession } from '$lib/server/oauth';

// Scrobblers run in browser extensions and web players; the token, not a
// cookie, authenticates, so any origin may call.
export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400',
};

export const REAUTH_MESSAGE =
  'なうぷれあっとに再ログインしてください / Please sign in to NowPlayingAt again: https://nowplayingat.suibari.com';

/** ListenBrainz error shape: { code, error }. */
export function lbError(status: number, message: string, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ code: status, error: message }), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...headers },
  });
}

export function lbJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

export function preflight(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

type AuthenticatedScrobbleToken = ScrobbleTokenRow & { tokenHash: string };

export async function lookupToken(token: string | null): Promise<AuthenticatedScrobbleToken | null> {
  if (!token) return null;
  const tokenHash = await hashScrobbleToken(token);
  const row = await findScrobbleTokenByHash(tokenHash);
  return row && { ...row, tokenHash };
}

/** Run after the response when the platform allows it (Workers), else inline. */
export function background(event: RequestEvent, task: Promise<unknown>): Promise<void> | void {
  const guarded = task.then(
    () => undefined,
    (e) => console.error('[listenbrainz] background task failed:', e),
  );
  const ctx = (event.platform as any)?.context;
  if (ctx?.waitUntil) ctx.waitUntil(guarded);
  else return guarded;
}

export function touchInBackground(event: RequestEvent, row: AuthenticatedScrobbleToken): void {
  void background(event, touchScrobbleToken(row, row.tokenHash));
}

/**
 * The user's PDS agent, or the HTTP response to send instead: 401 when there
 * is no usable OAuth session (the scrobbler should tell the user to sign in
 * again), 503 when restoring failed for a transient reason.
 */
export async function agentFor(event: RequestEvent, did: string): Promise<Agent | Response> {
  try {
    if (!(await getOAuthSession(did))) return lbError(401, REAUTH_MESSAGE);
    const client = await createSessionOAuthClient(event.url.origin, did);
    return new Agent(await restoreOAuthSession(client, did, event));
  } catch (e) {
    // 401: dead session. 403: granted before the teal scopes were added.
    if (isHttpError(e) && (e.status === 401 || e.status === 403)) return lbError(401, REAUTH_MESSAGE);
    console.error('[listenbrainz] session restore failed for', did, e);
    return lbError(503, 'Temporarily unavailable, please retry later.');
  }
}

/** Seconds to wait from a PDS 429 (ratelimit-reset is a unix timestamp). */
export function retryAfterFrom(e: unknown): string | null {
  const err = e as { status?: number; headers?: Record<string, string> };
  if (err?.status !== 429) return null;
  const reset = Number(err.headers?.['ratelimit-reset']);
  const secs = Number.isFinite(reset) ? Math.max(1, Math.ceil(reset - Date.now() / 1000)) : 60;
  return String(secs);
}
