// Pure auto-post decision, shared by the ingest endpoint and Jetstream detection.

export const HOUR_MS = 60 * 60 * 1000;

/** How a play reached us. Only `single` and `detected` are ever posted. */
export type PlaySourceKind = 'single' | 'detected' | 'import' | 'playing_now';

export interface AutoPostInput {
  kind: PlaySourceKind;
  enabled: boolean;
  /** 0–100 */
  probability: number;
  /** ms of the last Bluesky auto-post, null when never posted. */
  lastPostedAt: number | null;
  /** ms when the song was played (listened_at / playedTime / receive time). */
  playedAt: number;
  now: number;
  /** Uniform [0, 1); injectable for tests. */
  random: number;
}

export type AutoPostDecision =
  | { post: false; reason: 'kind' | 'disabled' | 'stale' | 'miss' }
  | { post: true; reason: 'probability' | 'forced' };

/** Whether a play is posted at all, ignoring the dice: right kind, enabled, played within the hour. */
export function isAutoPostEligible(i: Pick<AutoPostInput, 'kind' | 'enabled' | 'playedAt' | 'now'>):
  | { ok: true }
  | { ok: false; reason: 'kind' | 'disabled' | 'stale' } {
  if (i.kind !== 'single' && i.kind !== 'detected') return { ok: false, reason: 'kind' };
  if (!i.enabled) return { ok: false, reason: 'disabled' };
  if (i.now - i.playedAt >= HOUR_MS) return { ok: false, reason: 'stale' };
  return { ok: true };
}

export function decideAutoPost(i: AutoPostInput): AutoPostDecision {
  const eligible = isAutoPostEligible(i);
  if (!eligible.ok) return { post: false, reason: eligible.reason };
  if (i.random * 100 < i.probability) return { post: true, reason: 'probability' };
  // Forced hourly post: probability ≥ 1%, an hour since the last post, and the
  // song itself is recent (already guaranteed by eligibility).
  const hourSincePost = i.lastPostedAt == null || i.now - i.lastPostedAt >= HOUR_MS;
  if (i.probability >= 1 && hourSincePost) return { post: true, reason: 'forced' };
  return { post: false, reason: 'miss' };
}
