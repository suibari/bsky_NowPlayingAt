// PostgREST access for nowplayingat schema tables (behind Cloudflare Access)
import { env } from '$env/dynamic/private';
import { createGuardedFetch } from '$shared/guardedFetch';

const cfHeaders = () => ({
  'CF-Access-Client-Id': env.CF_CLIENT_ID,
  'CF-Access-Client-Secret': env.CF_CLIENT_SECRET,
});

// PostgREST multi-schema: GET uses Accept-Profile, writes use Content-Profile
const readHeaders = () => ({
  ...cfHeaders(),
  'Accept-Profile': 'nowplayingat',
});

const writeHeaders = () => ({
  ...cfHeaders(),
  'Content-Type': 'application/json',
  'Content-Profile': 'nowplayingat',
});

// Requests carry the Cloudflare Access service token, so redirects are refused
// (with redirect: 'manual' and a status check, since Workers has no
// redirect: 'error'). A redirect (for example to the Access login page) fails
// here like any other bad answer instead of being followed. A stalled
// database times out. Every query reads one row by key, so answers are a few
// KB (an OAuth session is the largest); the default 16 MiB cap never touches
// them.
const DB_TIMEOUT_MS = 15_000;
const dbFetch = createGuardedFetch({ timeoutMs: DB_TIMEOUT_MS });

async function pgFetch(url: string, init: RequestInit): Promise<Response> {
  const res = await dbFetch(url, init);
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`PostgREST ${init.method ?? 'GET'} ${url} → ${res.status}: ${body}`);
  }
  return res;
}

// --- stateStore (oauth_states) ---

export async function setOAuthState(key: string, state: unknown): Promise<void> {
  await pgFetch(`${env.POSTGREST_URL}/oauth_states`, {
    method: 'POST',
    headers: { ...writeHeaders(), 'Prefer': 'resolution=merge-duplicates' },
    body: JSON.stringify({ key, state }),
  });
}

export async function getOAuthState(key: string): Promise<unknown> {
  const res = await pgFetch(
    `${env.POSTGREST_URL}/oauth_states?key=eq.${encodeURIComponent(key)}`,
    { headers: readHeaders() }
  );
  const rows: any[] = await res.json();
  return rows[0]?.state ?? undefined;
}

export async function delOAuthState(key: string): Promise<void> {
  await pgFetch(
    `${env.POSTGREST_URL}/oauth_states?key=eq.${encodeURIComponent(key)}`,
    { method: 'DELETE', headers: writeHeaders() }
  );
}

// --- sessionStore (oauth_sessions) ---

export async function setOAuthSession(sub: string, session: unknown): Promise<void> {
  await pgFetch(`${env.POSTGREST_URL}/oauth_sessions`, {
    method: 'POST',
    headers: { ...writeHeaders(), 'Prefer': 'resolution=merge-duplicates' },
    body: JSON.stringify({ sub, session }),
  });
}

export async function getOAuthSession(sub: string): Promise<unknown> {
  const res = await pgFetch(
    `${env.POSTGREST_URL}/oauth_sessions?sub=eq.${encodeURIComponent(sub)}`,
    { headers: readHeaders() }
  );
  const rows: any[] = await res.json();
  return rows[0]?.session ?? undefined;
}

export async function delOAuthSession(sub: string): Promise<void> {
  await pgFetch(
    `${env.POSTGREST_URL}/oauth_sessions?sub=eq.${encodeURIComponent(sub)}`,
    { method: 'DELETE', headers: writeHeaders() }
  );
}

// --- browser sessions (browser_sessions, see db/browser_sessions.sql) ---
// Keyed by the SHA-256 hash of the npat_session cookie token. Each row points
// at an OAuth session and is deleted with it.

export async function insertBrowserSession(tokenHash: string, sub: string, expiresAt: string): Promise<void> {
  await pgFetch(`${env.POSTGREST_URL}/browser_sessions`, {
    method: 'POST',
    headers: writeHeaders(),
    body: JSON.stringify({ token_hash: tokenHash, sub, expires_at: expiresAt }),
  });
}

/** The DID of an unexpired browser session; null when missing or expired. */
export async function getBrowserSession(tokenHash: string): Promise<string | null> {
  const params = new URLSearchParams({
    token_hash: `eq.${tokenHash}`,
    expires_at: `gt.${new Date().toISOString()}`,
    select: 'sub',
  });
  const res = await pgFetch(`${env.POSTGREST_URL}/browser_sessions?${params}`, {
    headers: { ...readHeaders(), 'Cache-Control': 'no-store' },
  });
  const rows: { sub: string }[] = await res.json();
  return rows[0]?.sub ?? null;
}

/** Delete a browser session; returns its DID when it had not expired yet. */
export async function deleteBrowserSession(tokenHash: string): Promise<string | null> {
  const params = new URLSearchParams({ token_hash: `eq.${tokenHash}` });
  const res = await pgFetch(`${env.POSTGREST_URL}/browser_sessions?${params}`, {
    method: 'DELETE',
    headers: { ...writeHeaders(), 'Prefer': 'return=representation' },
  });
  const rows: { sub: string; expires_at: string }[] = await res.json();
  const row = rows[0];
  return row && Date.parse(row.expires_at) > Date.now() ? row.sub : null;
}

// --- distributed lock (oauth_locks) ---
// Lease-based row lock backing the OAuth client's per-user refresh serialization.
// See db/oauth_locks.sql for the table + RPC definitions.

export async function tryAcquireLock(name: string, owner: string, ttlMs: number): Promise<boolean> {
  const res = await pgFetch(`${env.POSTGREST_URL}/rpc/try_acquire_lock`, {
    method: 'POST',
    headers: writeHeaders(),
    body: JSON.stringify({ p_name: name, p_owner: owner, p_ttl_ms: ttlMs }),
  });
  // The function returns a scalar boolean; PostgREST serialises it as `true`/`false`.
  return (await res.json()) === true;
}

export async function releaseLock(name: string, owner: string): Promise<void> {
  await pgFetch(`${env.POSTGREST_URL}/rpc/release_lock`, {
    method: 'POST',
    headers: writeHeaders(),
    body: JSON.stringify({ p_name: name, p_owner: owner }),
  });
}

// --- sessions (user settings for auto Now Playing) ---

export interface UserSession {
  did: string;
  bsky_handle: string;
  last_scrobble_key: string | null;
  last_scrobble_ts: string | null;
  last_detected_uri: string | null;
  enabled: boolean;
  custom_text: string | null;
  attach_image: boolean;
  post_probability: number;
  hide_from_feed: boolean;
  muted_dids: string[];
}

export async function upsertSession(data: {
  did: string;
  bsky_handle: string;
  enabled: boolean;
  custom_text?: string | null;
  attach_image?: boolean;
  post_probability?: number;
  hide_from_feed?: boolean;
}, onConflict: 'merge' | 'ignore' = 'merge'): Promise<void> {
  await pgFetch(`${env.POSTGREST_URL}/sessions`, {
    method: 'POST',
    headers: {
      ...writeHeaders(),
      'Prefer': onConflict === 'ignore'
        ? 'resolution=ignore-duplicates'
        : 'resolution=merge-duplicates',
    },
    body: JSON.stringify(data),
  });
}

export async function getSession(did: string): Promise<UserSession | null> {
  const res = await pgFetch(
    `${env.POSTGREST_URL}/sessions?did=eq.${encodeURIComponent(did)}`,
    { headers: readHeaders() }
  );
  const rows: UserSession[] = await res.json();
  return rows[0] ?? null;
}

export async function upsertHideFromFeed(did: string, bsky_handle: string, hide_from_feed: boolean): Promise<void> {
  await pgFetch(`${env.POSTGREST_URL}/sessions`, {
    method: 'POST',
    headers: { ...writeHeaders(), 'Prefer': 'resolution=merge-duplicates' },
    body: JSON.stringify({ did, bsky_handle, hide_from_feed }),
  });
}

// --- mutes (per-viewer mute list, stored on sessions.muted_dids) ---

export async function getMutedDids(viewerDid: string): Promise<string[]> {
  const res = await pgFetch(
    `${env.POSTGREST_URL}/sessions?did=eq.${encodeURIComponent(viewerDid)}&select=muted_dids`,
    { headers: readHeaders() }
  );
  const rows: { muted_dids: string[] }[] = await res.json();
  return rows[0]?.muted_dids ?? [];
}

export async function addMute(viewerDid: string, mutedDid: string): Promise<void> {
  const current = await getMutedDids(viewerDid);
  if (current.includes(mutedDid)) return;
  await pgFetch(`${env.POSTGREST_URL}/sessions?did=eq.${encodeURIComponent(viewerDid)}`, {
    method: 'PATCH',
    headers: writeHeaders(),
    body: JSON.stringify({ muted_dids: [...current, mutedDid] }),
  });
}

export async function removeMute(viewerDid: string, mutedDid: string): Promise<void> {
  const current = await getMutedDids(viewerDid);
  const next = current.filter((d) => d !== mutedDid);
  await pgFetch(`${env.POSTGREST_URL}/sessions?did=eq.${encodeURIComponent(viewerDid)}`, {
    method: 'PATCH',
    headers: writeHeaders(),
    body: JSON.stringify({ muted_dids: next }),
  });
}

/** Remember the last ingested play (resubmission check) without touching last_scrobble_ts. */
export async function setLastScrobbleKey(did: string, key: string): Promise<void> {
  await pgFetch(`${env.POSTGREST_URL}/sessions?did=eq.${encodeURIComponent(did)}`, {
    method: 'PATCH',
    headers: writeHeaders(),
    body: JSON.stringify({ last_scrobble_key: key }),
  });
}

/** Stamp a Bluesky auto-post (drives the forced hourly post). */
export async function markAutoPosted(did: string): Promise<void> {
  await pgFetch(`${env.POSTGREST_URL}/sessions?did=eq.${encodeURIComponent(did)}`, {
    method: 'PATCH',
    headers: writeHeaders(),
    body: JSON.stringify({ last_scrobble_ts: new Date().toISOString() }),
  });
}

/**
 * Claim a detected teal play for processing: true only for the first caller
 * with this URI. One conditional UPDATE, so concurrent or replayed deliveries
 * of the same play cannot both pass.
 */
export async function claimDetectedUri(did: string, uri: string): Promise<boolean> {
  const q = `did=eq.${encodeURIComponent(did)}&or=(last_detected_uri.is.null,last_detected_uri.neq.${encodeURIComponent(`"${uri}"`)})`;
  const res = await pgFetch(`${env.POSTGREST_URL}/sessions?${q}`, {
    method: 'PATCH',
    headers: { ...writeHeaders(), Prefer: 'return=representation' },
    body: JSON.stringify({ last_detected_uri: uri }),
  });
  const rows: unknown[] = await res.json();
  return rows.length > 0;
}

// --- scrobble tokens (ListenBrainz-compatible ingest) ---

export interface ScrobbleTokenRow {
  did: string;
  created_at: string;
  last_used_at: string | null;
}

/** Issue or re-issue: the new hash replaces the old one, so the old token stops working at once. */
export async function upsertScrobbleToken(did: string, tokenHash: string): Promise<void> {
  await pgFetch(`${env.POSTGREST_URL}/scrobble_tokens`, {
    method: 'POST',
    headers: { ...writeHeaders(), Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({ did, token_hash: tokenHash, created_at: new Date().toISOString(), last_used_at: null }),
  });
}

export async function deleteScrobbleToken(did: string): Promise<void> {
  await pgFetch(`${env.POSTGREST_URL}/scrobble_tokens?did=eq.${encodeURIComponent(did)}`, {
    method: 'DELETE',
    headers: writeHeaders(),
  });
}

export async function getScrobbleToken(did: string): Promise<ScrobbleTokenRow | null> {
  const res = await pgFetch(
    `${env.POSTGREST_URL}/scrobble_tokens?did=eq.${encodeURIComponent(did)}&select=did,created_at,last_used_at`,
    { headers: readHeaders() },
  );
  const rows: ScrobbleTokenRow[] = await res.json();
  return rows[0] ?? null;
}

export async function findScrobbleTokenByHash(tokenHash: string): Promise<ScrobbleTokenRow | null> {
  const res = await pgFetch(
    `${env.POSTGREST_URL}/scrobble_tokens?token_hash=eq.${encodeURIComponent(tokenHash)}&select=did,created_at,last_used_at`,
    { headers: readHeaders() },
  );
  const rows: ScrobbleTokenRow[] = await res.json();
  return rows[0] ?? null;
}

const TOKEN_TOUCH_INTERVAL_MS = 60 * 60 * 1000;

/** Update last_used_at, at most once an hour per token, to keep DB writes down. */
export async function touchScrobbleToken(row: ScrobbleTokenRow, now = Date.now()): Promise<void> {
  if (row.last_used_at && now - new Date(row.last_used_at).getTime() < TOKEN_TOUCH_INTERVAL_MS) return;
  await pgFetch(`${env.POSTGREST_URL}/scrobble_tokens?did=eq.${encodeURIComponent(row.did)}`, {
    method: 'PATCH',
    headers: writeHeaders(),
    body: JSON.stringify({ last_used_at: new Date(now).toISOString() }),
  });
}

// --- legacy history → teal copy (history_migrations) ---

export type MigrationStatus = 'pending' | 'running' | 'done' | 'declined' | 'failed';

export interface MigrationRow {
  did: string;
  status: MigrationStatus;
  cursor: string | null;
  copied: number;
  total: number | null;
  next_run_at: string;
  last_error: string | null;
  updated_at: string;
}

export async function getMigration(did: string): Promise<MigrationRow | null> {
  const res = await pgFetch(
    `${env.POSTGREST_URL}/history_migrations?did=eq.${encodeURIComponent(did)}`,
    { headers: readHeaders() }
  );
  const rows: MigrationRow[] = await res.json();
  return rows[0] ?? null;
}

/**
 * PATCH the row, optionally only while it is in one of `from` (so a decline
 * that lands mid-batch is not overwritten). Returns the updated row, or null
 * when nothing matched.
 */
export async function updateMigration(
  did: string,
  patch: Partial<Omit<MigrationRow, 'did' | 'updated_at'>>,
  from?: MigrationStatus[],
): Promise<MigrationRow | null> {
  let q = `did=eq.${encodeURIComponent(did)}`;
  if (from?.length) q += `&status=in.(${from.join(',')})`;
  const res = await pgFetch(`${env.POSTGREST_URL}/history_migrations?${q}`, {
    method: 'PATCH',
    headers: { ...writeHeaders(), Prefer: 'return=representation' },
    body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
  });
  const rows: MigrationRow[] = await res.json();
  return rows[0] ?? null;
}

/**
 * Reserve the copy at sign-in with the full scope set: no row → create
 * (pending, or declined when the user opted out on the re-sign-in prompt);
 * failed → back to pending; pending / running / declined / done stay.
 */
export async function reserveMigration(did: string, declined = false): Promise<MigrationRow | null> {
  const row = await getMigration(did);
  if (!row) {
    await pgFetch(`${env.POSTGREST_URL}/history_migrations`, {
      method: 'POST',
      headers: { ...writeHeaders(), Prefer: 'resolution=ignore-duplicates' },
      body: JSON.stringify({ did, status: declined ? 'declined' : 'pending' }),
    });
    return getMigration(did);
  }
  if (row.status === 'failed') {
    return updateMigration(
      did,
      { status: declined ? 'declined' : 'pending', last_error: null, next_run_at: new Date().toISOString() },
      ['failed'],
    );
  }
  return row;
}
