// Scrobble tokens for the ListenBrainz-compatible endpoint.
// `npat_` + 32 random bytes (base64url). Only the SHA-256 is stored: the token
// is unguessable, so a fast hash is enough (no password-style KDF needed).

export const TOKEN_PREFIX = 'npat_';

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function generateScrobbleToken(): string {
  return TOKEN_PREFIX + b64url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function hashScrobbleToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The token from `Authorization: Token <t>` (ListenBrainz style); also accepts `Bearer`. */
export function tokenFromAuthHeader(header: string | null): string | null {
  const m = header?.match(/^\s*(?:Token|Bearer)\s+(\S+)\s*$/i);
  return m ? m[1] : null;
}
