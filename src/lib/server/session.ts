import type { RequestEvent } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { deleteBrowserSession, getBrowserSession, getOAuthSession, insertBrowserSession } from './db';
import { verifySessionClaims } from './sessionToken';

// Browser session, cookie v2: npat_session holds `v2.<random token>`, and only
// the token's SHA-256 hash is stored in browser_sessions (with its DID and
// expiry). Signing out deletes the row, so a copied cookie stops working on
// the server side too. v1 cookies (signed `v1.<did>.<exp>.<sig>`) are moved to
// v2 by hooks.server.ts.

export const SESSION_COOKIE = 'npat_session';
/** The pre-2026-12 unsigned cookie that held the bare DID. Ignored and deleted. */
export const LEGACY_DID_COOKIE = 'did';
/** Set by /api/auth/login?copy=0 so the callback reserves the legacy copy as declined. */
export const COPY_DECLINE_COOKIE = 'npat_copy_decline';
/** Ties an OAuth callback to the browser that started the sign-in. */
export const OAUTH_FLOW_COOKIE = 'npat_oauth_flow';

const SESSION_MAX_AGE = 60 * 60 * 24 * 30; // 30 days
const OAUTH_FLOW_MAX_AGE = 60 * 30; // 30 minutes
const V2_TOKEN = /^v2\.[a-f0-9]{64}$/;
const FLOW_TOKEN = /^[a-f0-9]{64}$/;

function cookieOptions(event: RequestEvent) {
  return {
    path: '/',
    httpOnly: true,
    // Local dev is served over http://127.0.0.1, where a Secure cookie is only
    // accepted by browsers that treat loopback as a trustworthy origin (Chrome,
    // Firefox — but not Safari). Drop the flag for http: so sign-in works in any
    // browser locally; every deployed origin is https: and keeps it.
    secure: event.url.protocol === 'https:',
    sameSite: 'lax',
  } as const;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function randomHex(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

async function sha256(value: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));
}

function readV2Token(event: RequestEvent): string | null {
  const token = event.cookies.get(SESSION_COOKIE);
  return token && V2_TOKEN.test(token) ? token : null;
}

/**
 * The signed-in DID, or null when signed out. Looked up in browser_sessions at
 * most once per request; later calls reuse the result in event.locals.
 */
export function getSessionDid(event: RequestEvent): Promise<string | null> {
  event.locals.sessionDid ??= lookupSession(event);
  return event.locals.sessionDid;
}

async function lookupSession(event: RequestEvent): Promise<string | null> {
  const token = readV2Token(event);
  if (!token) return null;
  const did = await getBrowserSession(await sha256(token));
  // Expired or revoked: stop the browser from sending it.
  if (!did) clearSessionCookie(event);
  return did;
}

/** Issue a new browser session for `did` (after OAuth sign-in or a v1 move). */
export async function startBrowserSession(
  event: RequestEvent,
  did: string,
  expiresAtSec = Math.floor(Date.now() / 1000) + SESSION_MAX_AGE,
): Promise<void> {
  // A session this browser already had is replaced, not left behind.
  await endBrowserSession(event).catch(() => {});
  const token = `v2.${randomHex()}`;
  await insertBrowserSession(await sha256(token), did, new Date(expiresAtSec * 1000).toISOString());
  event.cookies.set(SESSION_COOKIE, token, {
    ...cookieOptions(event),
    maxAge: Math.max(0, expiresAtSec - Math.floor(Date.now() / 1000)),
  });
  event.locals.sessionDid = Promise.resolve(did);
}

/** Revoke this browser's session; returns its DID when it was still valid. */
export async function endBrowserSession(event: RequestEvent): Promise<string | null> {
  const token = readV2Token(event);
  clearSessionCookie(event);
  return token ? deleteBrowserSession(await sha256(token)) : null;
}

/** Drop the session cookies without touching the database. */
export function clearSessionCookie(event: RequestEvent): void {
  event.cookies.delete(SESSION_COOKIE, cookieOptions(event));
  if (event.cookies.get(LEGACY_DID_COOKIE) !== undefined) {
    event.cookies.delete(LEGACY_DID_COOKIE, cookieOptions(event));
  }
  event.locals.sessionDid = Promise.resolve(null);
}

/**
 * Called from hooks.server.ts on every request: delete the old unsigned `did`
 * cookie and move a v1 signed cookie to a v2 browser session, keeping its
 * expiry. A v1 cookie whose OAuth session is gone is dropped.
 */
export async function upgradeLegacySession(event: RequestEvent): Promise<void> {
  if (event.cookies.get(LEGACY_DID_COOKIE) !== undefined) {
    event.cookies.delete(LEGACY_DID_COOKIE, cookieOptions(event));
  }
  const value = event.cookies.get(SESSION_COOKIE);
  if (!value?.startsWith('v1.')) return;

  const secret = env.SESSION_SECRET ?? '';
  if (!secret) {
    // Keep the cookie: it can still be moved once the secret is configured.
    console.error('[session] SESSION_SECRET is not set: v1 session cookies cannot be moved to v2');
    return;
  }
  const claims = await verifySessionClaims(value, secret, Math.floor(Date.now() / 1000));
  if (!claims) {
    clearSessionCookie(event);
    return;
  }
  try {
    if (!(await getOAuthSession(claims.did))) {
      clearSessionCookie(event);
      return;
    }
    await startBrowserSession(event, claims.did, claims.exp);
  } catch (e) {
    // Database hiccup: signed out for this request; the next one tries again.
    console.error('[session] could not move v1 session to v2 for', claims.did, e);
    event.locals.sessionDid = Promise.resolve(null);
  }
}

/**
 * Start binding an OAuth sign-in to this browser: set a random flow cookie and
 * return the value to pass as the OAuth `state` (its hash).
 */
export function startOAuthFlow(event: RequestEvent): Promise<string> {
  const token = randomHex();
  event.cookies.set(OAUTH_FLOW_COOKIE, token, { ...cookieOptions(event), maxAge: OAUTH_FLOW_MAX_AGE });
  return sha256(token);
}

/**
 * The OAuth `state` this browser started with (and consume the flow cookie);
 * null when it has no flow cookie, e.g. another browser or after 30 minutes.
 */
export async function finishOAuthFlow(event: RequestEvent): Promise<string | null> {
  const token = event.cookies.get(OAUTH_FLOW_COOKIE);
  event.cookies.delete(OAUTH_FLOW_COOKIE, cookieOptions(event));
  return token && FLOW_TOKEN.test(token) ? sha256(token) : null;
}
