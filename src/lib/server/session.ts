import type { RequestEvent } from '@sveltejs/kit';
import type { OAuthSession } from '@atproto/oauth-client';
import { deleteBrowserSession, getBrowserSession, insertBrowserSession } from './db';

const SESSION_MAX_AGE = 60 * 60 * 24 * 30;
const OAUTH_FLOW_MAX_AGE = 60 * 10;
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;

function cookieOptions(event: RequestEvent) {
  return { path: '/', httpOnly: true, secure: event.url.protocol === 'https:', sameSite: 'lax' } as const;
}

function cookieName(event: RequestEvent, name: string): string {
  return event.url.protocol === 'https:' ? `__Host-${name}` : name;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function randomToken(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

async function tokenHash(event: RequestEvent, token: string): Promise<string> {
  const input = new TextEncoder().encode(`${event.url.origin}\n${token}`);
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', input)));
}

function readToken(event: RequestEvent, name: string): string | null {
  const token = event.cookies.get(cookieName(event, name));
  return token && TOKEN_PATTERN.test(token) ? token : null;
}

function clearLegacyCookie(event: RequestEvent): void {
  if (event.cookies.get('did') !== undefined) {
    event.cookies.delete('did', cookieOptions(event));
  }
}

export async function getDid(event: RequestEvent): Promise<string | null> {
  event.setHeaders({ 'cache-control': 'no-store' });
  clearLegacyCookie(event);
  const token = readToken(event, 'nowplaying_session');
  if (!token) return null;
  const did = await getBrowserSession(await tokenHash(event, token));
  if (!did) clearBrowserSessionCookie(event);
  return did;
}

export async function startBrowserSession(event: RequestEvent, session: OAuthSession): Promise<void> {
  await endBrowserSession(event);
  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_MAX_AGE * 1000).toISOString();
  await insertBrowserSession(await tokenHash(event, token), session.did, expiresAt);
  event.cookies.set(cookieName(event, 'nowplaying_session'), token, {
    ...cookieOptions(event),
    maxAge: SESSION_MAX_AGE,
  });
}

export function clearBrowserSessionCookie(event: RequestEvent): void {
  event.cookies.delete(cookieName(event, 'nowplaying_session'), cookieOptions(event));
  clearLegacyCookie(event);
}

export async function endBrowserSession(event: RequestEvent): Promise<string | null> {
  const token = readToken(event, 'nowplaying_session');
  const did = token ? await deleteBrowserSession(await tokenHash(event, token)) : null;
  clearBrowserSessionCookie(event);
  return did;
}

export function startOAuthFlow(event: RequestEvent): Promise<string> {
  event.setHeaders({ 'cache-control': 'no-store' });
  const token = randomToken();
  event.cookies.set(cookieName(event, 'nowplaying_oauth'), token, {
    ...cookieOptions(event),
    maxAge: OAUTH_FLOW_MAX_AGE,
  });
  return tokenHash(event, token);
}

export async function finishOAuthFlow(event: RequestEvent): Promise<string | null> {
  const token = readToken(event, 'nowplaying_oauth');
  event.cookies.delete(cookieName(event, 'nowplaying_oauth'), cookieOptions(event));
  return token ? tokenHash(event, token) : null;
}
