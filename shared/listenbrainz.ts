// ListenBrainz `submit-listens` body → teal play inputs.
// https://listenbrainz.readthedocs.io/en/latest/users/json.html

import type { PlayInput } from './plays';

export type ListenType = 'single' | 'import' | 'playing_now';
export const MAX_IMPORT = 1000;
// A teal record's TID has a 53-bit Unix timestamp in microseconds.
const MAX_LISTENED_AT = Math.floor(Number.MAX_SAFE_INTEGER / 1_000_000);

export interface ParsedListen {
  input: PlayInput;
  /** Seconds since epoch from the client; absent for playing_now or when omitted. */
  listenedAt?: number;
}

export type ParseResult =
  | { ok: true; listenType: ListenType; listens: ParsedListen[] }
  | { ok: false; error: string };

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

function numberOr(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined;
}

/** `spotify` / `spotify.com` / `https://open.spotify.com/...` → `https://spotify.com`. */
export function musicServiceUri(v: unknown): string | undefined {
  const s = str(v);
  if (!s) return undefined;
  try {
    const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`).hostname;
    if (!host.includes('.')) return undefined;
    return `https://${host.replace(/^(www|open|music)\./, '')}`;
  } catch {
    return undefined;
  }
}

function originUri(info: Record<string, unknown>): string | undefined {
  const origin = str(info.origin_url);
  if (origin && /^https?:\/\//i.test(origin)) return origin;
  const spotify = str(info.spotify_id);
  if (spotify && /^https?:\/\//i.test(spotify)) return spotify;
  return undefined;
}

function parseOne(raw: unknown, listenType: ListenType, receivedAt: Date, index: number): ParsedListen | string {
  if (!raw || typeof raw !== 'object') return `payload[${index}] must be an object`;
  const item = raw as Record<string, unknown>;
  const meta = item.track_metadata as Record<string, unknown> | undefined;
  if (!meta || typeof meta !== 'object') return `payload[${index}].track_metadata is required`;
  const artist = str(meta.artist_name);
  const track = str(meta.track_name);
  if (!artist) return `payload[${index}].track_metadata.artist_name is required`;
  if (!track) return `payload[${index}].track_metadata.track_name is required`;

  let listenedAt: number | undefined;
  if (listenType !== 'playing_now' && item.listened_at !== undefined) {
    const n = numberOr(item.listened_at);
    const seconds = Math.floor(n ?? 0);
    if (seconds < 1 || seconds > MAX_LISTENED_AT) {
      return `payload[${index}].listened_at must be a positive unix timestamp representable as a TID`;
    }
    listenedAt = seconds;
  }
  if (listenType === 'import' && listenedAt === undefined) {
    return `payload[${index}].listened_at is required for import`;
  }

  const info = (meta.additional_info && typeof meta.additional_info === 'object'
    ? meta.additional_info
    : {}) as Record<string, unknown>;
  const durationMs = numberOr(info.duration_ms);
  const durationSec = durationMs !== undefined ? Math.round(durationMs / 1000) : numberOr(info.duration);
  const mbids = Array.isArray(info.artist_mbids) ? info.artist_mbids.filter((x) => typeof x === 'string') : [];
  const client = str(info.submission_client) ?? str(info.media_player);

  const input: PlayInput = {
    track,
    artist,
    album: str(meta.release_name),
    playedAt: listenedAt !== undefined ? new Date(listenedAt * 1000) : receivedAt,
    originUri: originUri(info),
    musicServiceUri: musicServiceUri(info.music_service) ?? musicServiceUri(info.music_service_name),
    durationSec: durationSec !== undefined ? Math.round(durationSec) : undefined,
    recordingMbId: str(info.recording_mbid),
    releaseMbId: str(info.release_mbid),
    artistMbId: mbids.length === 1 ? mbids[0] : undefined,
    isrc: str(info.isrc),
    agentNote: `via ${client ?? 'listenbrainz-api'}`,
  };
  return { input, listenedAt };
}

export function parseSubmitListens(body: unknown, receivedAt: Date): ParseResult {
  if (!body || typeof body !== 'object') return { ok: false, error: 'body must be a JSON object' };
  const { listen_type, payload } = body as Record<string, unknown>;
  if (listen_type !== 'single' && listen_type !== 'import' && listen_type !== 'playing_now') {
    return { ok: false, error: 'listen_type must be single, import or playing_now' };
  }
  if (!Array.isArray(payload) || payload.length === 0) return { ok: false, error: 'payload must be a non-empty array' };
  if (listen_type !== 'import' && payload.length !== 1) {
    return { ok: false, error: `${listen_type} takes exactly one listen` };
  }
  if (payload.length > MAX_IMPORT) return { ok: false, error: `import takes at most ${MAX_IMPORT} listens` };

  const listens: ParsedListen[] = [];
  for (let i = 0; i < payload.length; i++) {
    const r = parseOne(payload[i], listen_type, receivedAt, i);
    if (typeof r === 'string') return { ok: false, error: r };
    listens.push(r);
  }
  return { ok: true, listenType: listen_type, listens };
}

/**
 * Resubmission key: same artist, title and listened_at means the same listen.
 * Null without listened_at, where a resend and a repeat listen look identical;
 * such listens are always recorded.
 */
export function scrobbleKey(l: ParsedListen): string | null {
  if (l.listenedAt === undefined) return null;
  return `${l.input.artist}::${l.input.track}::${l.listenedAt}`;
}
