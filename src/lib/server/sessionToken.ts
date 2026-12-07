// Signed session token: `v1.<did>.<exp>.<sig>`.
//
// v1 is no longer issued: the npat_session cookie now holds a v2 random token
// checked against browser_sessions (see session.ts). hooks.server.ts still
// verifies v1 cookies to move them to v2 without signing anyone out; this file
// can go once the last v1 cookie has expired (30 days after the v2 deploy).
//
// The token carries the DID in clear (it is not a secret; it identifies the
// account) together with an expiry, authenticated by HMAC-SHA256 under
// SESSION_SECRET. Without the secret a token for another DID cannot be made,
// which an unsigned DID cookie allowed. Web Crypto only, so it runs on Workers.

const VERSION = 'v1';
const enc = new TextEncoder();

function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  try {
    const bin = atob(pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
}

const DID_RE = /^did:[a-z]+:[A-Za-z0-9._:%-]+$/;

export async function signSession(did: string, secret: string, expSec: number): Promise<string> {
  if (!secret) throw new Error('SESSION_SECRET is not set');
  if (!DID_RE.test(did)) throw new Error('invalid did');
  const payload = `${VERSION}.${did}.${expSec}`;
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(payload));
  return `${payload}.${b64url(sig)}`;
}

/** The DID in a valid, unexpired token; null for anything else. */
export async function verifySession(
  token: string | undefined | null,
  secret: string,
  nowSec: number,
): Promise<string | null> {
  return (await verifySessionClaims(token, secret, nowSec))?.did ?? null;
}

/** The DID and expiry (unix seconds) of a valid, unexpired token. */
export async function verifySessionClaims(
  token: string | undefined | null,
  secret: string,
  nowSec: number,
): Promise<{ did: string; exp: number } | null> {
  if (!token || !secret) return null;
  // A did:web may contain '.', so take the version, expiry and signature from
  // the ends and treat everything in between as the DID.
  const parts = token.split('.');
  if (parts.length < 4) return null;
  const version = parts[0];
  const sigStr = parts[parts.length - 1];
  const expStr = parts[parts.length - 2];
  const did = parts.slice(1, -2).join('.');
  if (version !== VERSION || !DID_RE.test(did) || !/^\d{1,12}$/.test(expStr)) return null;
  if (Number(expStr) <= nowSec) return null;
  const sig = fromB64url(sigStr);
  if (!sig || sig.length !== 32) return null;
  // subtle.verify compares in constant time.
  const ok = await crypto.subtle.verify(
    'HMAC',
    await hmacKey(secret),
    sig,
    enc.encode(`${version}.${did}.${expStr}`),
  );
  return ok ? { did, exp: Number(expStr) } : null;
}
