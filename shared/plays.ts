// One view of a user's plays across fm.teal.feed.play, the retired
// fm.teal.alpha.feed.play and NowPlayingAt's legacy history records.
//
// Everything here is pure and dependency-free so the browser, the Cloudflare
// Worker and the poller produce identical lists. PDS access is injected as a
// `ListFn`. All teal field mapping lives in this file; when the (still
// unreleased) lexicon changes, this is the one place to update.

import { normalizeArtist } from './keys';
import {
  NSID_SHARE,
  NSID_TEAL_PLAY,
  NSID_TEAL_PLAY_ALPHA,
  type ShareRecord,
  type StrongRef,
  type TealPlayRecord,
} from './teal';
import { clockIdFor, rkeyOf, tidFromMicros, tidToMicros } from './tid';

export const NSID_LEGACY_HISTORY = 'com.suibari.nowplayingat.history';

export const NPAT_CLIENT = 'nowplayingat';
export const NPAT_VERSION = '2';
export const NPAT_SITE = 'https://nowplayingat.suibari.com';

/** Window within which two teal plays from different clients are the same play. */
export const CROSS_CLIENT_WINDOW_MS = 120_000;

export type PlaySource = 'teal' | 'teal-alpha' | 'legacy';

export interface RawRecord<V = unknown> {
  uri: string;
  cid: string;
  value: V;
}

/** Legacy com.suibari.nowplayingat.history record (read-only). */
export interface LegacyHistoryValue {
  provider?: string;
  track?: string;
  artist?: string;
  album?: string;
  trackUri?: string;
  img?: string;
  imgBlob?: unknown;
  genres?: string[];
  links?: { spotify?: string; youtube?: string };
  comment?: string;
  postUri?: string;
  postedAt?: string;
}

/**
 * Display shape for one play. Keeps the legacy HistoryRecord field names so
 * existing components keep working; adds where the play came from.
 */
export interface PlayView {
  provider?: string;
  track: string;
  artist: string;
  album: string;
  trackUri: string;
  img: string;
  // BlobRef-shaped JSON from the PDS; `any` so web code can treat it as BlobRef.
  imgBlob?: any;
  genres?: string[];
  links: { spotify?: string; youtube?: string };
  comment?: string;
  postUri?: string;
  /** Same as playedAt; kept for components that read `postedAt`. */
  postedAt: string;

  source: PlaySource;
  uri: string;
  cid: string;
  shareUri?: string;
  /** ISO time the track was played ('' when unknown). */
  playedAt: string;
  /** Ordering key: rkey TID time in microseconds (falls back to playedAt). */
  sortTime: number;
  /** submissionClientAgent for teal plays, 'nowplayingat' for legacy ones. */
  clientAgent?: string;
  /** A NowPlayingAt play merged into this representative during deduplication. */
  includesNowPlayingAtPlay?: true;
  /** MusicBrainz release id (bare UUID) when the teal play carries one. */
  releaseMbId?: string;
}

// ---------------------------------------------------------------------------
// Client agent

export function buildClientAgent(note?: string): string {
  const suffix = note ? `; ${note}` : '';
  return truncate(`${NPAT_CLIENT}/${NPAT_VERSION} (+${NPAT_SITE}${suffix})`, 256);
}

/** True for plays NowPlayingAt itself wrote (live, manual or migrated). */
export function isOwnClientAgent(agent: string | undefined): boolean {
  return !!agent && agent.startsWith(`${NPAT_CLIENT}/`);
}

/**
 * True for plays that came through NowPlayingAt: legacy history, copies of it,
 * and plays it wrote (manual, or received with a scrobbler token). Plays other
 * teal apps recorded are shown on profiles but left out of site-wide stats.
 */
export function isNowPlayingAtPlay(p: Pick<PlayView, 'source' | 'clientAgent' | 'includesNowPlayingAtPlay'>): boolean {
  return p.source === 'legacy' || isOwnClientAgent(p.clientAgent) || p.includesNowPlayingAtPlay === true;
}

function clientIdOf(agent: string | undefined): string {
  if (!agent) return 'unknown';
  const slash = agent.indexOf('/');
  return (slash > 0 ? agent.slice(0, slash) : agent).trim().toLowerCase() || 'unknown';
}

// ---------------------------------------------------------------------------
// Converters

function parseIsoMicros(s: string | undefined): number | null {
  if (!s) return null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : ms * 1000;
}

function toIso(micros: number | null): string {
  return micros == null ? '' : new Date(micros / 1000).toISOString();
}

function linksFromUri(uri: string | undefined): { spotify?: string; youtube?: string } {
  if (!uri) return {};
  let host = '';
  try {
    host = new URL(uri).hostname.toLowerCase();
  } catch {
    return {};
  }
  if (host === 'open.spotify.com' || host.endsWith('.spotify.com')) return { spotify: uri };
  if (host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com')) return { youtube: uri };
  return {};
}

function providerOf(rec: TealPlayRecord): string | undefined {
  if (rec.musicServiceUri) {
    try {
      return new URL(rec.musicServiceUri).hostname.replace(/^www\./, '');
    } catch {
      /* fall through */
    }
  }
  return rec.submissionClientAgent ? clientIdOf(rec.submissionClientAgent) : undefined;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A bare MusicBrainz UUID; some clients write it as "mbid:<uuid>". */
export function bareMbId(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const id = v.trim().toLowerCase().replace(/^mbid:/, '');
  return UUID_RE.test(id) ? id : undefined;
}

function artistOf(rec: TealPlayRecord): string {
  const fromArtists = Array.isArray(rec.artists)
    ? rec.artists.map((a) => (typeof a?.artistName === 'string' ? a.artistName.trim() : '')).filter(Boolean)
    : [];
  if (fromArtists.length) return fromArtists.join(', ');
  const fromNames = Array.isArray(rec.artistNames)
    ? rec.artistNames.filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim())
    : [];
  return fromNames.join(', ');
}

export function fromTealPlay(raw: RawRecord<TealPlayRecord>, source: 'teal' | 'teal-alpha' = 'teal'): PlayView {
  const v = (raw.value ?? {}) as TealPlayRecord;
  const tidMicros = tidToMicros(rkeyOf(raw.uri));
  const playedMicros = parseIsoMicros(v.playedTime) ?? tidMicros;
  const playedAt = toIso(playedMicros);
  return {
    provider: providerOf(v),
    track: typeof v.trackName === 'string' ? v.trackName : '',
    artist: artistOf(v),
    album: typeof v.releaseName === 'string' ? v.releaseName : '',
    trackUri: typeof v.originUri === 'string' ? v.originUri : '',
    img: '',
    links: linksFromUri(v.originUri),
    postedAt: playedAt,
    source,
    uri: raw.uri,
    cid: raw.cid,
    playedAt,
    sortTime: tidMicros ?? playedMicros ?? 0,
    clientAgent: v.submissionClientAgent,
    releaseMbId: bareMbId(v.releaseMbId),
  };
}

export function fromLegacyHistory(raw: RawRecord<LegacyHistoryValue>): PlayView {
  const v = (raw.value ?? {}) as LegacyHistoryValue;
  const tidMicros = tidToMicros(rkeyOf(raw.uri));
  const postedMicros = parseIsoMicros(v.postedAt) ?? tidMicros;
  const playedAt = toIso(postedMicros);
  return {
    provider: v.provider,
    track: v.track ?? '',
    artist: v.artist ?? '',
    album: v.album ?? '',
    trackUri: v.trackUri ?? '',
    img: v.img ?? '',
    imgBlob: v.imgBlob,
    genres: Array.isArray(v.genres) && v.genres.length ? v.genres : undefined,
    links: { ...(v.links ?? {}) },
    comment: v.comment,
    postUri: v.postUri,
    postedAt: playedAt,
    source: 'legacy',
    uri: raw.uri,
    cid: raw.cid,
    playedAt,
    sortTime: tidMicros ?? postedMicros ?? 0,
    clientAgent: NPAT_CLIENT,
  };
}

// ---------------------------------------------------------------------------
// Shares

/** Overlay share data onto the plays it references. Orphan shares are ignored. */
export function applyShares(plays: PlayView[], shares: RawRecord<ShareRecord>[]): PlayView[] {
  const bySubject = new Map<string, RawRecord<ShareRecord>>();
  for (const s of shares) {
    const subject = s.value?.subject?.uri;
    if (subject && !bySubject.has(subject)) bySubject.set(subject, s);
  }
  return plays.map((p) => {
    const s = bySubject.get(p.uri);
    if (!s) return p;
    const v = s.value;
    return {
      ...p,
      shareUri: s.uri,
      postUri: v.postUri ?? p.postUri,
      comment: v.comment ?? p.comment,
      links: { ...p.links, ...(v.links ?? {}) },
      img: v.img ?? p.img,
      imgBlob: v.imgBlob ?? p.imgBlob,
    };
  });
}

// ---------------------------------------------------------------------------
// Dedup

function normTitle(s: string): string {
  return s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Normalized artist + title, used to decide whether two plays are the same song. */
export function playSongKey(p: Pick<PlayView, 'artist' | 'track'>): string {
  return `${normalizeArtist(p.artist)}::${normTitle(p.track)}`;
}

function playedMs(p: PlayView): number | null {
  if (!p.playedAt) return null;
  const ms = Date.parse(p.playedAt);
  return Number.isNaN(ms) ? null : ms;
}

function inheritLegacy(teal: PlayView, legacy: PlayView): PlayView {
  if (teal.shareUri) return { ...teal, genres: teal.genres ?? legacy.genres };
  return {
    ...teal,
    comment: teal.comment ?? legacy.comment,
    postUri: teal.postUri ?? legacy.postUri,
    img: teal.img || legacy.img,
    imgBlob: teal.imgBlob ?? legacy.imgBlob,
    links: { ...legacy.links, ...teal.links },
    trackUri: teal.trackUri || legacy.trackUri,
    genres: teal.genres ?? legacy.genres,
  };
}

function keepPlayOrigin(representative: PlayView, duplicate: PlayView): PlayView {
  if (isNowPlayingAtPlay(duplicate) && !isNowPlayingAtPlay(representative)) {
    return { ...representative, includesNowPlayingAtPlay: true };
  }
  return representative;
}

/** Preference among duplicate teal plays: shared > written by us > first seen. */
function preferTeal(a: PlayView, b: PlayView): PlayView {
  if (!!a.shareUri !== !!b.shareUri) return a.shareUri ? a : b;
  const ao = isOwnClientAgent(a.clientAgent);
  const bo = isOwnClientAgent(b.clientAgent);
  if (ao !== bo) return ao ? a : b;
  return a;
}

/**
 * Collapse duplicates, keeping input order (newest first) for survivors:
 *  1. legacy vs teal: same song, playedTime == postedAt to the second → keep
 *     teal, inheriting the legacy share-like fields when teal has no share.
 *  2. teal vs teal, different clients: same song within 120 s → keep one.
 *  3. teal vs teal, same client: same song and identical playedTime → keep one.
 */
export function dedupePlays(plays: PlayView[]): PlayView[] {
  const out: (PlayView | null)[] = [...plays];
  const groups = new Map<string, number[]>();
  out.forEach((p, i) => {
    if (!p || playedMs(p) == null) return;
    const k = playSongKey(p);
    if (!k || k === '::') return;
    const g = groups.get(k);
    if (g) g.push(i);
    else groups.set(k, [i]);
  });

  for (const idxs of groups.values()) {
    if (idxs.length < 2) continue;
    // Legacy ↔ teal (rule 1).
    const tealBySecond = new Map<number, number>();
    for (const i of idxs) {
      const p = out[i]!;
      if (p.source !== 'legacy') tealBySecond.set(Math.floor(playedMs(p)! / 1000), i);
    }
    for (const i of idxs) {
      const p = out[i];
      if (!p || p.source !== 'legacy') continue;
      const t = tealBySecond.get(Math.floor(playedMs(p)! / 1000));
      if (t == null || !out[t]) continue;
      out[t] = keepPlayOrigin(inheritLegacy(out[t]!, p), p);
      out[i] = null;
    }
    // Teal ↔ teal (rules 2 and 3).
    const tealIdx = idxs.filter((i) => out[i] && out[i]!.source !== 'legacy');
    for (let a = 0; a < tealIdx.length; a++) {
      const ia = tealIdx[a];
      if (!out[ia]) continue;
      for (let b = a + 1; b < tealIdx.length; b++) {
        const ib = tealIdx[b];
        const pa = out[ia];
        const pb = out[ib];
        if (!pa || !pb) continue;
        const sameClient = clientIdOf(pa.clientAgent) === clientIdOf(pb.clientAgent);
        const diff = Math.abs(playedMs(pa)! - playedMs(pb)!);
        const dup = sameClient ? diff === 0 : diff <= CROSS_CLIENT_WINDOW_MS;
        if (!dup) continue;
        const keep = preferTeal(pa, pb);
        out[ia] = keepPlayOrigin(keep, keep === pa ? pb : pa);
        out[ib] = null;
      }
    }
  }
  return out.filter((p): p is PlayView => p !== null);
}

/** Same-origin URL that lazily resolves artwork for a play without its own. */
export const ARTWORK_RESOLVER_VERSION = '3';

export function artworkUrlFor(p: Pick<PlayView, 'artist' | 'track' | 'album' | 'releaseMbId'>): string {
  if (!p.artist || !p.track) return '';
  const q = new URLSearchParams({ artist: p.artist, title: p.track });
  if (p.album) q.set('album', p.album);
  // The exact release finds its cover even when no store sells the record.
  if (p.releaseMbId) q.set('release', p.releaseMbId);
  // Resolver version: browsers cache the redirect for 30 days, so a better
  // resolver needs a new URL to be seen.
  q.set('v', ARTWORK_RESOLVER_VERSION);
  return `/api/artwork?${q.toString()}`;
}

// ---------------------------------------------------------------------------
// Merge + pagination

export type ListFn = (
  collection: string,
  opts: { cursor?: string; limit: number },
) => Promise<{ records: RawRecord[]; cursor?: string }>;

export interface ListPlaysOptions {
  /** ISO time or microsecond string: only plays ordered strictly before it. */
  before?: string;
  /** Plays to return; omit to return everything. */
  limit?: number;
  /** Records requested per listRecords call. */
  pageSize?: number;
  /** URL for plays that have no artwork of their own. */
  artworkFallback?: (p: PlayView) => string;
  /** Safety cap for full scans: stop each collection after this many pages. */
  maxPagesPerCollection?: number;
}

export interface ListPlaysResult {
  plays: PlayView[];
  /** Pass as `before` to get the next page; undefined at the end. */
  cursor?: string;
}

const PLAY_COLLECTIONS: [string, PlaySource][] = [
  [NSID_TEAL_PLAY, 'teal'],
  [NSID_TEAL_PLAY_ALPHA, 'teal-alpha'],
  [NSID_LEGACY_HISTORY, 'legacy'],
];

/** Shares are written shortly after their play; look this far past a page. */
const SHARE_LAG_MICROS = 10 * 60 * 1_000_000;
const WINDOW_MICROS = CROSS_CLIENT_WINDOW_MS * 1000;

function parseBefore(before: string | undefined): number | null {
  if (!before) return null;
  if (/^\d+$/.test(before)) return Number(before);
  return parseIsoMicros(before);
}

class Stream {
  items: RawRecord[] = [];
  done = false;
  private cursor: string | undefined;
  /** Sort time of the oldest record fetched so far. */
  low = Number.POSITIVE_INFINITY;
  private pages = 0;

  constructor(
    private list: ListFn,
    readonly collection: string,
    startMicros: number | null,
    private pageSize: number,
    private maxPages = Number.POSITIVE_INFINITY,
  ) {
    this.cursor = startMicros == null ? undefined : tidFromMicros(startMicros, 0);
  }

  async next(sortOf: (r: RawRecord) => number): Promise<void> {
    if (this.done) return;
    let res: { records: RawRecord[]; cursor?: string };
    try {
      res = await this.list(this.collection, { cursor: this.cursor, limit: this.pageSize });
    } catch {
      // A missing collection (or a PDS hiccup) must not hide the others.
      this.done = true;
      return;
    }
    for (const r of res.records) {
      this.items.push(r);
      this.low = Math.min(this.low, sortOf(r));
    }
    this.cursor = res.cursor;
    this.pages++;
    if (!res.cursor || res.records.length === 0 || this.pages >= this.maxPages) this.done = true;
  }
}

/**
 * Merge plays from all play collections, newest first, with shares applied and
 * duplicates removed. With `limit`, returns one page plus a cursor; without,
 * returns everything (for full scans).
 */
export async function listPlays(list: ListFn, opts: ListPlaysOptions = {}): Promise<ListPlaysResult> {
  const pageSize = opts.pageSize ?? 100;
  const before = parseBefore(opts.before);
  // Fetch a little newer than `before` too: those plays are context for
  // dedup decisions at the page edge but are never returned again.
  const fetchFrom = before == null ? null : before + WINDOW_MICROS;

  const views = new Map<string, PlayView>();
  const toView = (r: RawRecord, source: PlaySource): PlayView => {
    let v = views.get(r.uri);
    if (!v) {
      v =
        source === 'legacy'
          ? fromLegacyHistory(r as RawRecord<LegacyHistoryValue>)
          : fromTealPlay(r as RawRecord<TealPlayRecord>, source);
      views.set(r.uri, v);
    }
    return v;
  };

  const streams = PLAY_COLLECTIONS.map(
    ([nsid, source]) => [new Stream(list, nsid, fetchFrom, pageSize, opts.maxPagesPerCollection), source] as const,
  );
  const sortOf = (source: PlaySource) => (r: RawRecord) => toView(r, source).sortTime;

  await Promise.all(streams.map(([s, src]) => s.next(sortOf(src))));

  // Everything at or above `frontier` is complete: no unfetched record can be newer.
  const frontier = () => {
    let f = Number.NEGATIVE_INFINITY;
    for (const [s] of streams) if (!s.done) f = Math.max(f, s.low);
    return f;
  };
  const allViews = () => streams.flatMap(([s, src]) => s.items.map((r) => toView(r, src)));
  const eligible = (v: PlayView) => before == null || v.sortTime < before;

  if (opts.limit == null) {
    while (streams.some(([s]) => !s.done)) {
      await Promise.all(streams.map(([s, src]) => s.next(sortOf(src))));
    }
  } else {
    for (;;) {
      const f = frontier();
      const safe = allViews()
        .filter((v) => v.sortTime >= f && eligible(v))
        .sort((a, b) => b.sortTime - a.sortTime);
      // Need `limit` safe plays plus a full dedup window below the last one.
      const enough =
        safe.length >= opts.limit && f <= safe[opts.limit - 1].sortTime - WINDOW_MICROS;
      if (enough || streams.every(([s]) => s.done)) break;
      // Advance the stream bounding the frontier.
      let pick = streams.find(([s]) => !s.done && s.low === f) ?? streams.find(([s]) => !s.done)!;
      await pick[0].next(sortOf(pick[1]));
    }
  }

  const f = frontier();
  let merged = allViews()
    .filter((v) => v.sortTime >= f)
    .sort((a, b) => b.sortTime - a.sortTime);

  // Shares for the fetched range.
  const oldest = merged.length ? merged[merged.length - 1].sortTime : 0;
  const shares = await fetchShares(list, fetchFrom, oldest, pageSize);
  merged = dedupePlays(applyShares(merged, shares)).sort((a, b) => b.sortTime - a.sortTime);

  let page = merged.filter(eligible);
  let cursor: string | undefined;
  if (opts.limit != null && page.length > opts.limit) {
    page = page.slice(0, opts.limit);
    cursor = String(page[page.length - 1].sortTime);
  } else if (opts.limit != null && streams.some(([s]) => !s.done) && page.length) {
    cursor = String(page[page.length - 1].sortTime);
  }

  if (opts.artworkFallback) {
    const fb = opts.artworkFallback;
    page = page.map((p) => (p.img || p.imgBlob ? p : { ...p, img: fb(p) }));
  }
  return { plays: page, cursor };
}

async function fetchShares(
  list: ListFn,
  fetchFrom: number | null,
  oldestMicros: number,
  pageSize: number,
): Promise<RawRecord<ShareRecord>[]> {
  const start = fetchFrom == null ? null : fetchFrom + SHARE_LAG_MICROS;
  const s = new Stream(list, NSID_SHARE, start, pageSize);
  const sortOf = (r: RawRecord) => tidToMicros(rkeyOf(r.uri)) ?? 0;
  while (!s.done && s.low >= oldestMicros) await s.next(sortOf);
  return s.items as RawRecord<ShareRecord>[];
}

// ---------------------------------------------------------------------------
// Record builders

function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max);
}

export interface PlayInput {
  track: string;
  artist: string;
  album?: string;
  originUri?: string;
  musicServiceUri?: string;
  playedAt: Date;
  durationSec?: number;
  recordingMbId?: string;
  releaseMbId?: string;
  artistMbId?: string;
  isrc?: string;
  /** Free text appended inside the client agent parentheses, e.g. "via web-scrobbler". */
  agentNote?: string;
}

export function buildPlayRecord(input: PlayInput): TealPlayRecord & { $type: typeof NSID_TEAL_PLAY } {
  const rec: TealPlayRecord & { $type: typeof NSID_TEAL_PLAY } = {
    $type: NSID_TEAL_PLAY,
    trackName: truncate(input.track.trim() || 'Unknown', 256),
    artists: [
      {
        artistName: truncate(input.artist.trim() || 'Unknown', 256),
        ...(input.artistMbId ? { artistMbId: input.artistMbId } : {}),
      },
    ],
    playedTime: input.playedAt.toISOString(),
    submissionClientAgent: buildClientAgent(input.agentNote),
  };
  if (input.album?.trim()) rec.releaseName = truncate(input.album.trim(), 256);
  if (input.originUri) rec.originUri = input.originUri;
  if (input.musicServiceUri) rec.musicServiceUri = input.musicServiceUri;
  if (input.durationSec != null && Number.isFinite(input.durationSec) && input.durationSec > 0) {
    rec.duration = Math.round(input.durationSec);
  }
  if (input.recordingMbId) rec.recordingMbId = input.recordingMbId;
  if (input.releaseMbId) rec.releaseMbId = input.releaseMbId;
  if (input.isrc) rec.isrc = input.isrc;
  return rec;
}

/** rkey for a play: a TID from its played time (random clock id unless a seed is given). */
export function playRkey(playedAt: Date, seed?: string): string {
  const clock = seed != null ? clockIdFor(seed) : Math.floor(Math.random() * 1024);
  return tidFromMicros(BigInt(playedAt.getTime()) * 1000n, clock);
}

export interface ShareInput {
  postUri?: string;
  comment?: string;
  links?: { spotify?: string; youtube?: string };
  img?: string;
  imgBlob?: unknown;
}

export function buildShareRecord(subject: StrongRef, input: ShareInput, now = new Date()): ShareRecord {
  const rec: ShareRecord = { $type: NSID_SHARE, subject, createdAt: now.toISOString() };
  if (input.postUri) rec.postUri = input.postUri;
  if (input.comment?.trim()) rec.comment = input.comment.trim();
  const links = Object.fromEntries(Object.entries(input.links ?? {}).filter(([, v]) => !!v));
  if (Object.keys(links).length) rec.links = links;
  if (input.img) rec.img = input.img;
  if (input.imgBlob) rec.imgBlob = input.imgBlob;
  return rec;
}

// ---------------------------------------------------------------------------
// Migration (legacy history → teal play)

/** `agentNote` that marks plays copied from the legacy history. */
export const MIGRATED_NOTE = 'migrated';

/**
 * The teal play a legacy history record is copied to, and its rkey. The rkey
 * is a TID from the record's postedAt (the legacy rkey's own time when that is
 * missing) with a clock id hashed from the legacy rkey, so the same legacy
 * record always maps to the same rkey and a re-run can see what is already
 * there. playedTime equals postedAt to the millisecond, which is what lets
 * `dedupePlays` pair the copy with its legacy record.
 */
export function buildMigratedPlay(raw: RawRecord<LegacyHistoryValue>): {
  rkey: string;
  record: TealPlayRecord & { $type: typeof NSID_TEAL_PLAY };
} | null {
  const v = (raw.value ?? {}) as LegacyHistoryValue;
  const legacyRkey = rkeyOf(raw.uri);
  const micros = parseIsoMicros(v.postedAt) ?? tidToMicros(legacyRkey);
  if (micros == null) return null;
  const playedAt = new Date(Math.floor(micros / 1000));
  const record = buildPlayRecord({
    track: v.track ?? '',
    artist: v.artist ?? '',
    album: v.album,
    originUri: v.trackUri || undefined,
    playedAt,
    agentNote: MIGRATED_NOTE,
  });
  const rkey = tidFromMicros(BigInt(playedAt.getTime()) * 1000n, clockIdFor(legacyRkey));
  return { rkey, record };
}
