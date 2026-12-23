// Detect teal plays that other clients write for registered users, and hand
// them to the Workers' /api/auto-post for the posting decision.
//
// Normal path: the shared Jetstream relay on the home LAN. It honours only
// `wantedCollections` (it ignores `wantedDids` and `cursor`), so DIDs are
// filtered here and missed events cannot be replayed through it. Gaps (startup,
// reconnect) are filled from public Jetstream with a cursor, at most the last
// hour (older plays are never posted). When the relay stays unreachable, the
// subscription moves to public Jetstream directly until the relay is back.

import { getAutoPostDids, loadJetstreamCursor, saveJetstreamCursor } from './db.js';
import { isOwnClientAgent } from '../../shared/plays.js';
import { NSID_TEAL_PLAY, type TealPlayRecord } from '../../shared/teal.js';
import { AUTO_POST_TIMEOUT_MS, createApiFetch } from './apiFetch.js';

// Shared secret in Authorization: redirects refused, see apiFetch.ts.
const autoPostFetch = createApiFetch(AUTO_POST_TIMEOUT_MS);

const HOUR_US = 60 * 60 * 1_000_000;
const REWIND_US = 5 * 1_000_000;
const CAUGHT_UP_US = 5 * 1_000_000;
const CATCH_UP_TIMEOUT_MS = 3 * 60_000;
// With wantedDids the replay is sparse: a quiet stretch means it reached the present.
const CATCH_UP_IDLE_MS = 15_000;
const DIDS_REFRESH_MS = 5 * 60_000;
const CURSOR_SAVE_MS = 10_000;
const MAX_BACKOFF_MS = 60_000;
const RELAY_FAILURES_BEFORE_FALLBACK = 5;
const RELAY_RETRY_WHILE_DIRECT_MS = 5 * 60_000;
const SEEN_URIS_MAX = 2000;

export interface JetstreamConfig {
  relayUrl: string;
  publicUrls: string[];
  apiUrl: string;
  sharedSecret: string;
  /** Fixed DID list instead of the DB (local testing, so real users are never touched). */
  wantedDidsOverride?: string[];
}

export function jetstreamConfigFromEnv(apiUrl: string, sharedSecret: string): JetstreamConfig {
  return {
    relayUrl: process.env.JETSTREAM_RELAY_URL ?? 'ws://192.168.1.200:8000/subscribe',
    publicUrls: (process.env.JETSTREAM_PUBLIC_URLS ??
      'wss://jetstream2.us-east.bsky.network/subscribe,wss://jetstream1.us-west.bsky.network/subscribe')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    apiUrl,
    sharedSecret,
    wantedDidsOverride: process.env.JETSTREAM_WANTED_DIDS
      ? process.env.JETSTREAM_WANTED_DIDS.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined,
  };
}

// --- pure helpers (unit-tested) ---

export interface JetstreamCommitEvent {
  did: string;
  time_us: number;
  kind: string;
  commit?: { operation?: string; collection?: string; rkey?: string; cid?: string; record?: unknown };
}

/** The play to forward, or null: creates of teal plays by wanted users, not written by us. */
export function playToForward(
  e: JetstreamCommitEvent,
  wanted: ReadonlySet<string>,
): { did: string; play: { uri: string; cid: string; value: TealPlayRecord } } | null {
  const c = e.commit;
  if (e.kind !== 'commit' || !c || c.operation !== 'create' || c.collection !== NSID_TEAL_PLAY) return null;
  if (!wanted.has(e.did) || !c.rkey || !c.cid) return null;
  const value = c.record as TealPlayRecord | undefined;
  if (!value?.trackName) return null;
  if (isOwnClientAgent(value.submissionClientAgent)) return null;
  return { did: e.did, play: { uri: `at://${e.did}/${NSID_TEAL_PLAY}/${c.rkey}`, cid: c.cid, value } };
}

/** Where to start a catch-up from public Jetstream, or null when there is no gap worth filling. */
export function catchUpCursor(savedUs: number | null, nowUs: number): number | null {
  if (savedUs == null) return null; // first run: nothing to resume
  if (nowUs - savedUs <= REWIND_US) return null;
  return Math.max(savedUs - REWIND_US, nowUs - HOUR_US);
}

export function backoffMs(failures: number): number {
  return Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.max(0, failures - 1));
}

function withParams(base: string, params: Record<string, string | string[] | undefined>): string {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined) continue;
    for (const x of Array.isArray(v) ? v : [v]) u.searchParams.append(k, x);
  }
  return u.toString();
}

// --- the subscriber ---

export class JetstreamDetector {
  private wanted = new Set<string>();
  private seen = new Set<string>();
  private lastUs = 0; // newest time_us seen on the live stream
  private savedUs = 0;
  private catchUpUs: number | null = null; // progress of a running catch-up
  private live?: WebSocket;
  private liveIsDirect = false;
  private relayFailures = 0;
  private publicIndex = 0;
  private catchUp?: WebSocket;
  private timers: NodeJS.Timeout[] = [];
  private stopped = false;

  constructor(private cfg: JetstreamConfig) {}

  async start(): Promise<void> {
    await this.refreshWanted();
    this.savedUs = (await loadJetstreamCursor().catch(() => null)) ?? 0;
    this.timers.push(setInterval(() => void this.refreshWanted(), DIDS_REFRESH_MS));
    this.timers.push(setInterval(() => void this.saveCursor(), CURSOR_SAVE_MS));
    this.connectRelay();
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    this.live?.close();
    this.catchUp?.close();
  }

  private async refreshWanted(): Promise<void> {
    try {
      const dids = this.cfg.wantedDidsOverride ?? (await getAutoPostDids());
      const changed = dids.length !== this.wanted.size || dids.some((d) => !this.wanted.has(d));
      this.wanted = new Set(dids);
      if (changed) {
        console.log(`[jetstream] watching ${dids.length} users`);
        if (this.liveIsDirect) this.sendOptionsUpdate(this.live);
      }
    } catch (e) {
      console.warn('[jetstream] failed to load users:', e instanceof Error ? e.message : e);
    }
  }

  /** The cursor to persist: never past an unfinished catch-up, so a crash re-covers that range. */
  private async saveCursor(): Promise<void> {
    const us = this.catchUpUs ?? this.lastUs;
    if (!us || us === this.savedUs) return;
    try {
      await saveJetstreamCursor(us);
      this.savedUs = us;
    } catch (e) {
      console.warn('[jetstream] cursor save failed:', e instanceof Error ? e.message : e);
    }
  }

  private connectRelay(): void {
    if (this.stopped) return;
    const url = withParams(this.cfg.relayUrl, { wantedCollections: NSID_TEAL_PLAY });
    const resumeFrom = this.lastUs || this.savedUs || null;
    const ws = new WebSocket(url);
    let opened = false;
    ws.onopen = () => {
      opened = true;
      this.relayFailures = 0;
      this.live?.close(); // leaving direct mode
      this.live = ws;
      this.liveIsDirect = false;
      console.log(`[jetstream] connected to relay ${this.cfg.relayUrl}`);
      this.startCatchUp(catchUpCursor(resumeFrom, Date.now() * 1000));
    };
    ws.onmessage = (m) => this.onLiveMessage(m);
    onEnd(ws, () => {
      if (this.stopped) return;
      if (this.live === ws) this.live = undefined;
      if (opened) console.warn('[jetstream] relay connection closed');
      this.relayFailures++;
      if (this.relayFailures >= RELAY_FAILURES_BEFORE_FALLBACK) {
        if (!this.live) {
          console.warn(`[jetstream] relay unreachable ${this.relayFailures} times; using public Jetstream directly`);
          this.connectDirect(0);
        }
        setTimeout(() => this.connectRelay(), RELAY_RETRY_WHILE_DIRECT_MS);
      } else {
        setTimeout(() => this.connectRelay(), backoffMs(this.relayFailures));
      }
    });
  }

  /** Public Jetstream as the live stream (relay down). It resumes by cursor itself. */
  private connectDirect(failures: number): void {
    if (this.stopped || (this.live && !this.liveIsDirect)) return;
    const base = this.cfg.publicUrls[this.publicIndex % this.cfg.publicUrls.length];
    const cursor = catchUpCursor(this.lastUs || this.savedUs || null, Date.now() * 1000);
    const url = withParams(base, {
      wantedCollections: NSID_TEAL_PLAY,
      cursor: cursor != null ? String(cursor) : undefined,
    });
    const ws = new WebSocket(url);
    ws.onopen = () => {
      failures = 0;
      this.live = ws;
      this.liveIsDirect = true;
      this.sendOptionsUpdate(ws);
      console.log(`[jetstream] connected directly to ${base}`);
    };
    ws.onmessage = (m) => this.onLiveMessage(m);
    onEnd(ws, () => {
      if (this.stopped || (this.live && this.live !== ws)) return; // replaced by the relay
      this.live = undefined;
      this.publicIndex++;
      setTimeout(() => this.connectDirect(failures + 1), backoffMs(failures + 1));
    });
  }

  private sendOptionsUpdate(ws: WebSocket | undefined): void {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: 'options_update',
        payload: { wantedCollections: [NSID_TEAL_PLAY], wantedDids: [...this.wanted] },
      }),
    );
  }

  /** Fill [cursor, now] from public Jetstream, then close. Runs beside the live relay stream. */
  private startCatchUp(cursor: number | null): void {
    if (cursor == null || this.catchUp || this.wanted.size === 0) return;
    const base = this.cfg.publicUrls[this.publicIndex % this.cfg.publicUrls.length];
    const url = withParams(base, {
      wantedCollections: NSID_TEAL_PLAY,
      wantedDids: [...this.wanted],
      cursor: String(cursor),
    });
    const startedAt = Date.now();
    const lagSec = Math.round((Date.now() * 1000 - cursor) / 1e6);
    console.log(`[jetstream] catching up ${lagSec}s from ${base}`);
    this.catchUpUs = cursor;
    let forwarded = 0;
    const ws = new WebSocket(url);
    this.catchUp = ws;
    const finish = (why: string) => {
      if (this.catchUp !== ws) return;
      this.catchUp = undefined;
      this.catchUpUs = null;
      clearTimeout(timeout);
      clearTimeout(idle);
      ws.close();
      console.log(`[jetstream] catch-up ${why} after ${Math.round((Date.now() - startedAt) / 1000)}s, forwarded ${forwarded}`);
    };
    const timeout = setTimeout(() => finish('timed out'), CATCH_UP_TIMEOUT_MS);
    let idle: NodeJS.Timeout | undefined;
    const armIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(() => finish('done (idle)'), CATCH_UP_IDLE_MS);
    };
    ws.onopen = armIdle;
    ws.onmessage = (m) => {
      armIdle();
      const e = parse(m.data);
      if (!e) return;
      if (e.time_us) this.catchUpUs = e.time_us;
      if (this.forward(e)) forwarded++;
      if (e.time_us && Date.now() * 1000 - e.time_us <= CAUGHT_UP_US) finish('done');
    };
    onEnd(ws, () => finish('closed'));
  }

  private onLiveMessage(m: MessageEvent): void {
    const e = parse(m.data);
    if (!e) return;
    if (e.time_us && e.time_us > this.lastUs) this.lastUs = e.time_us;
    this.forward(e);
  }

  private forward(e: JetstreamCommitEvent): boolean {
    const hit = playToForward(e, this.wanted);
    if (!hit || this.seen.has(hit.play.uri)) return false;
    this.seen.add(hit.play.uri);
    if (this.seen.size > SEEN_URIS_MAX) this.seen.delete(this.seen.values().next().value!);
    void this.post(hit);
    return true;
  }

  private async post(hit: NonNullable<ReturnType<typeof playToForward>>): Promise<void> {
    const label = `${hit.did} ${hit.play.value.artists?.[0]?.artistName ?? '?'} - ${hit.play.value.trackName}`;
    try {
      const res = await autoPostFetch(`${this.cfg.apiUrl}/api/auto-post`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.cfg.sharedSecret}` },
        body: JSON.stringify(hit),
      });
      const body: any = await res.json().catch(() => ({}));
      if (!res.ok) {
        console.error(`[jetstream] auto-post ${res.status} for ${label}: ${body.error ?? ''}`);
        return;
      }
      const what = body.duplicate ? 'duplicate' : body.posted ? 'POSTED' : `skip (${body.decision})`;
      console.log(`[jetstream] ${what}: ${label}`);
      for (const w of body.warnings ?? []) console.warn(`[jetstream] warning for ${label}: ${w}`);
    } catch (e) {
      console.error(`[jetstream] auto-post failed for ${label}:`, e instanceof Error ? e.message : e);
    }
  }
}

/**
 * Call `cb` once when the socket ends for any reason. Node's WebSocket may
 * report a refused connection with `error` alone (no `close`, readyState stuck
 * at CONNECTING), and a silent network can leave it hanging; a connect timeout
 * covers that.
 */
function onEnd(ws: WebSocket, cb: () => void, connectTimeoutMs = 15_000): void {
  let done = false;
  const end = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    try {
      ws.close();
    } catch {
      // already closed
    }
    cb();
  };
  const timer = setTimeout(() => {
    if (ws.readyState !== WebSocket.OPEN) end();
  }, connectTimeoutMs);
  ws.addEventListener('error', end);
  ws.addEventListener('close', end);
}

function parse(data: unknown): JetstreamCommitEvent | null {
  try {
    return JSON.parse(typeof data === 'string' ? data : String(data)) as JetstreamCommitEvent;
  } catch {
    return null;
  }
}
