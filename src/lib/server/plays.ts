// Server-side writes for plays: a teal play in the user's PDS, plus a
// NowPlayingAt share record when there is something teal cannot hold.
import type { Agent } from '@atproto/api';
import {
  buildPlayRecord,
  buildShareRecord,
  NSID_LEGACY_HISTORY,
  playRkey,
  type PlayInput,
  type ShareInput,
} from '$shared/plays';
import { NSID_SHARE, NSID_TEAL_PLAY, NSID_TEAL_PLAY_ALPHA, type ShareRecord, type StrongRef } from '$shared/teal';
import { rkeyOf, tidFromMicros, tidToMicros } from '$shared/tid';

export interface CreatedPlay {
  play: StrongRef;
  share?: StrongRef;
  /** Set when the play was written but the share was not. */
  shareError?: string;
}

function hasShareContent(s: ShareInput | undefined): s is ShareInput {
  if (!s) return false;
  return !!(s.postUri || s.comment?.trim() || s.img || s.imgBlob || s.links?.spotify || s.links?.youtube);
}

/** Create the play, then (optionally) its share. A failed share keeps the play. */
export async function createPlay(
  agent: Agent,
  did: string,
  input: PlayInput,
  share?: ShareInput,
): Promise<CreatedPlay> {
  const res = await agent.com.atproto.repo.createRecord({
    repo: did,
    collection: NSID_TEAL_PLAY,
    rkey: playRkey(input.playedAt),
    record: buildPlayRecord(input) as any,
  });
  const play = { uri: res.data.uri, cid: res.data.cid };
  if (!hasShareContent(share)) return { play };
  try {
    const shareRef = await createShare(agent, did, play, share);
    return { play, share: shareRef };
  } catch (e) {
    return { play, shareError: e instanceof Error ? e.message : String(e) };
  }
}

export async function createShare(agent: Agent, did: string, subject: StrongRef, share: ShareInput): Promise<StrongRef> {
  const res = await agent.com.atproto.repo.createRecord({
    repo: did,
    collection: NSID_SHARE,
    record: buildShareRecord(subject, share) as any,
  });
  return { uri: res.data.uri, cid: res.data.cid };
}

/** Shares are written after their play; search this far past the play's rkey time. */
const SHARE_SEARCH_MICROS = 24 * 60 * 60 * 1_000_000;

async function findSharesFor(agent: Agent, did: string, playUri: string): Promise<string[]> {
  const playMicros = tidToMicros(rkeyOf(playUri));
  let cursor = playMicros == null ? undefined : tidFromMicros(playMicros + SHARE_SEARCH_MICROS, 0);
  const found: string[] = [];
  for (let page = 0; page < 20; page++) {
    const res = await agent.com.atproto.repo.listRecords({ repo: did, collection: NSID_SHARE, limit: 100, cursor });
    for (const r of res.data.records) {
      if ((r.value as unknown as ShareRecord)?.subject?.uri === playUri) found.push(r.uri);
    }
    const last = res.data.records[res.data.records.length - 1];
    const lastMicros = last ? tidToMicros(rkeyOf(last.uri)) : null;
    if (!res.data.cursor || !last) break;
    // Shares older than the play cannot reference it.
    if (playMicros != null && lastMicros != null && lastMicros < playMicros) break;
    cursor = res.data.cursor;
  }
  return found;
}

function collectionOf(uri: string): string {
  const parts = uri.replace(/^at:\/\//, '').split('/');
  return parts[1] ?? '';
}

export class PlayDeleteError extends Error {}

/**
 * Delete one of the user's plays. Teal plays take their shares with them
 * (shares first, so a half-finished delete never leaves a share pointing at
 * nothing visible); legacy history records are deleted on their own.
 */
export async function deletePlay(agent: Agent, did: string, uri: string): Promise<void> {
  if (!uri.startsWith(`at://${did}/`)) throw new PlayDeleteError('not your record');
  const collection = collectionOf(uri);
  const rkey = rkeyOf(uri);
  if (collection === NSID_TEAL_PLAY || collection === NSID_TEAL_PLAY_ALPHA) {
    for (const shareUri of await findSharesFor(agent, did, uri)) {
      await agent.com.atproto.repo.deleteRecord({ repo: did, collection: NSID_SHARE, rkey: rkeyOf(shareUri) });
    }
    await agent.com.atproto.repo.deleteRecord({ repo: did, collection, rkey });
    return;
  }
  if (collection === NSID_LEGACY_HISTORY) {
    await agent.com.atproto.repo.deleteRecord({ repo: did, collection, rkey });
    return;
  }
  throw new PlayDeleteError(`unsupported collection: ${collection}`);
}
