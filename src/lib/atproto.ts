import { Agent as AtpAgent } from '@atproto/api';

export const publicAgent = new AtpAgent({ service: 'https://public.api.bsky.app' });

// Start OAuth flow: calls server-side route which returns the Bluesky authorize URL
// `copy: false` comes from the re-sign-in prompt: the legacy history copy is
// then reserved as declined.
export async function signIn(handle: string, opts: { copy?: boolean } = {}) {
  const copyParam = opts.copy === false ? '&copy=0' : '';
  const res = await fetch(`/api/auth/login?handle=${encodeURIComponent(handle)}${copyParam}`);
  if (!res.ok) throw new Error('Failed to start OAuth flow');
  const { url } = await res.json();
  window.location.href = url;
}

// Bluesky のアカウントを持っていない人向けのサインアップ導線。
// ハンドルの代わりに entryway を渡し、prompt=create で認可サーバーの
// アカウント作成画面から始める。作成が終わるとそのまま同意画面に進むので、
// 戻ってきた時点でサインイン済みになる。
export const DEFAULT_ENTRYWAY = 'https://bsky.social';

export async function signUp(entryway: string = DEFAULT_ENTRYWAY) {
  const res = await fetch(
    `/api/auth/login?handle=${encodeURIComponent(entryway)}&prompt=create`
  );
  if (!res.ok) throw new Error('Failed to start OAuth signup flow');
  const { url } = await res.json();
  window.location.href = url;
}

export async function signOut() {
  // The session is revoked on the server; report a failure instead of
  // pretending the browser is signed out.
  const res = await fetch('/api/auth/logout', { method: 'POST' });
  if (!res.ok) throw new Error('Failed to sign out');
}

// The PDS of a DID, resolved and checked by the shared resolver (https origin
// on a public domain name, guarded fetch). It is a plain Web API module, so the
// browser can use it too; server code imports it from $shared directly.
export { getPdsEndpoint } from '$shared/pdsEndpoint';
