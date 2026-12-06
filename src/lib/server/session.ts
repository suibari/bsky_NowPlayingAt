import type { RequestEvent } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { signSession } from './sessionToken';

export const SESSION_COOKIE = 'npat_session';
/** The pre-2026-12 unsigned cookie that held the bare DID. Ignored and deleted. */
export const LEGACY_DID_COOKIE = 'did';

const MAX_AGE = 60 * 60 * 24 * 30; // 30 days

/** The signed-in DID, as verified by hooks.server.ts; null when signed out. */
export function getDid(event: RequestEvent): string | null {
  return event.locals.did ?? null;
}

export async function setDidCookie(event: RequestEvent, did: string): Promise<void> {
  const token = await signSession(did, env.SESSION_SECRET ?? '', Math.floor(Date.now() / 1000) + MAX_AGE);
  event.cookies.set(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    // Local dev is served over http://127.0.0.1, where a Secure cookie is only
    // accepted by browsers that treat loopback as a trustworthy origin (Chrome,
    // Firefox — but not Safari). Drop the flag for http: so sign-in works in any
    // browser locally; every deployed origin is https: and keeps it.
    secure: event.url.protocol === 'https:',
    sameSite: 'lax',
    maxAge: MAX_AGE,
  });
  event.locals.did = did;
}

export function clearDidCookie(event: RequestEvent): void {
  event.cookies.delete(SESSION_COOKIE, { path: '/' });
  event.cookies.delete(LEGACY_DID_COOKIE, { path: '/' });
  event.locals.did = null;
}

/** Set by /api/auth/login?copy=0 so the callback reserves the legacy copy as declined. */
export const COPY_DECLINE_COOKIE = 'npat_copy_decline';
