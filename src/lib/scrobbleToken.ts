// Shared state of the signed-in user's scrobbler token, used by the settings
// card and the setup guide so issuing in one shows up in the other.
//
// While a token exists but no play has arrived through it yet, the status is
// re-fetched every 10 seconds (only while someone is subscribed and the tab
// is visible), so the UI can flip to "plays are arriving" on its own.

import { derived, get, writable } from 'svelte/store';
import { t } from '$lib/i18n';

export type ReceivedPlay = { track: string; artist: string; playedAt: string; client: string };
export type TokenStatus = {
  issued: boolean;
  createdAt?: string;
  lastUsedAt?: string | null;
  lastPlay?: ReceivedPlay | null;
};

export type TokenState = {
  status: TokenStatus | null; // null until first loaded
  /** The plain token, kept in memory only right after issuing (shown once). */
  freshToken: string;
  busy: boolean;
  error: string;
};

// A play counts as "since this token" when played after it was issued, with
// slack: scrobblers send the start time of a song that was already playing.
const SINCE_SLACK_MS = 15 * 60_000;
const POLL_MS = 10_000;

const state = writable<TokenState>({ status: null, freshToken: '', busy: false, error: '' });

/** The last play received since the current token was issued, if any. */
export function receivedSinceIssue(s: TokenStatus | null): ReceivedPlay | null {
  if (!s?.issued || !s.lastPlay || !s.createdAt) return null;
  return Date.parse(s.lastPlay.playedAt) >= Date.parse(s.createdAt) - SINCE_SLACK_MS ? s.lastPlay : null;
}

async function request(method: 'GET' | 'POST' | 'DELETE', quiet = false): Promise<void> {
  if (!quiet) state.update((s) => ({ ...s, busy: true, error: '' }));
  try {
    const res = await fetch('/api/scrobble-token', { method });
    if (!res.ok) throw new Error(String(res.status));
    const body = await res.json();
    state.update((s) => ({
      ...s,
      status: body,
      freshToken: body.token ?? (method === 'DELETE' ? '' : s.freshToken),
    }));
  } catch {
    if (!quiet) state.update((s) => ({ ...s, error: get(t)('settings.token.error') }));
  } finally {
    if (!quiet) state.update((s) => ({ ...s, busy: false }));
  }
}

let subscribers = 0;
let loaded = false;
let timer: ReturnType<typeof setInterval> | null = null;

function syncPolling() {
  const s = get(state);
  const waiting = !!s.status?.issued && !receivedSinceIssue(s.status);
  const want = subscribers > 0 && waiting;
  if (want && !timer) {
    timer = setInterval(() => {
      if (document.visibilityState === 'visible' && !get(state).busy) void request('GET', true);
    }, POLL_MS);
  } else if (!want && timer) {
    clearInterval(timer);
    timer = null;
  }
}
state.subscribe(() => {
  if (typeof window !== 'undefined') syncPolling();
});

export const scrobbleToken = {
  subscribe(run: (v: TokenState) => void) {
    const unsub = state.subscribe(run);
    subscribers++;
    if (typeof window !== 'undefined') {
      if (!loaded) {
        loaded = true;
        void request('GET');
      }
      syncPolling();
    }
    return () => {
      unsub();
      subscribers--;
      if (typeof window !== 'undefined') syncPolling();
    };
  },
  /** Issue, or re-issue after confirming (the old token stops working). */
  issue() {
    const s = get(state);
    if (s.status?.issued && !confirm(get(t)('settings.token.reissueConfirm'))) return;
    void request('POST');
  },
  revoke() {
    if (!confirm(get(t)('settings.token.revokeConfirm'))) return;
    void request('DELETE');
  },
};

export const tokenReceived = derived(scrobbleToken, (s) => receivedSinceIssue(s.status));
export const tokenWaiting = derived(scrobbleToken, (s) => !!s.status?.issued && !receivedSinceIssue(s.status));
