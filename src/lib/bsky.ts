import { get } from 'svelte/store';
import { userProfile } from '$lib/stores';
import { publicAgent, getPdsEndpoint } from '$lib/atproto';
import { getBacklinks } from '$lib/constellation';
import type { Track as MusicTrack } from '$lib/music';
import { type HistoryRecord, type PlaylistRecord, type ReactionRecord, type Track as SchemaTrack, type ConstellationRecord } from '$lib/schema';
import type { AppBskyFeedPost, BlobRef } from '@atproto/api';
import { Agent } from '@atproto/api';
import { songKey } from '$shared/keys';
import { artworkUrlFor, listPlays, type ListFn, type RawRecord } from '$shared/plays';

export const NSID_HISTORY = 'com.suibari.nowplayingat.history';
export const NSID_CONFIG = 'com.suibari.nowplayingat.config';
export const NSID_REACTION = 'com.suibari.nowplayingat.reaction';
export const NSID_PLAYLIST = 'com.suibari.nowplayingat.playlist';

// --- HISTORY ---

export async function createHistoryRecord(track: MusicTrack, imgBlob?: string | BlobRef, postUri?: string) {
  const res = await fetch('/api/history', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...track, imgBlob, postUri }),
  });
  if (!res.ok) throw new Error('Failed to create history record');
  // Any cached full scan of my own history is now one record short.
  const myDid = get(userProfile)?.did;
  if (myDid) invalidateHistoryScan(myDid);
  return res.json();
}

/** listRecords against a user's PDS, shaped for `$shared/plays`. */
function pdsListFn(pdsAgent: Agent, did: string): ListFn {
  return async (collection, { cursor, limit }) => {
    const res = await pdsAgent.com.atproto.repo.listRecords({ repo: did, collection, limit, cursor });
    return { records: res.data.records as unknown as RawRecord[], cursor: res.data.cursor };
  };
}

/**
 * One page of a user's plays, newest first: teal plays (both namespaces) and
 * legacy history merged, shares applied, duplicates removed. `cursor` is the
 * opaque value from the previous page.
 */
export async function getHistory(did: string, cursor?: string, limit = 50): Promise<{
  records: { uri: string, cid: string, value: HistoryRecord }[];
  cursor?: string;
}> {
  const pds = await getPdsEndpoint(did);
  if (!pds) return { records: [] };

  const pdsAgent = new Agent({ service: pds });
  const res = await listPlays(pdsListFn(pdsAgent, did), { before: cursor, limit, artworkFallback: artworkUrlFor });
  return {
    records: res.plays.map((p) => ({ uri: p.uri, cid: p.cid, value: p as HistoryRecord })),
    cursor: res.cursor,
  };
}

// Full-history scans are shared per DID: the profile page (artist tags) and the
// report tab both need every record, and paging the PDS twice for the same user
// is pure waste. Callers can watch progress so the UI fills in as pages land.
type HistoryScan = {
  records: HistoryRecord[];
  done: boolean;
  completedAt: number;
  listeners: Set<(records: HistoryRecord[]) => void>;
  promise: Promise<HistoryRecord[]>;
};

const historyScans = new Map<string, HistoryScan>();
// A finished scan is reused for this long, so switching tabs is instant without
// the view going stale when records are added elsewhere (e.g. an auto-post).
const HISTORY_SCAN_TTL_MS = 2 * 60 * 1000;

/**
 * Page through a user's whole history, caching the result per DID.
 * `onProgress` receives the records collected so far — immediately if a scan is
 * already underway or finished, then once per additional page.
 */
export function fetchAllHistory(
  did: string,
  onProgress?: (records: HistoryRecord[]) => void,
): Promise<HistoryRecord[]> {
  let scan = historyScans.get(did);
  if (scan?.done && Date.now() - scan.completedAt > HISTORY_SCAN_TTL_MS) {
    historyScans.delete(did);
    scan = undefined;
  }

  if (!scan) {
    const created: HistoryScan = {
      records: [],
      done: false,
      completedAt: 0,
      listeners: new Set(),
      promise: null as unknown as Promise<HistoryRecord[]>,
    };
    created.promise = (async () => {
      let cursor: string | undefined;
      do {
        const { records, cursor: next } = await getHistory(did, cursor);
        // A fresh array each time, so callers can assign it straight to state.
        created.records = [...created.records, ...records.map((r) => r.value)];
        created.listeners.forEach((listener) => listener(created.records));
        cursor = next;
      } while (cursor);
      return created.records;
    })();
    created.promise.then(
      () => {
        created.done = true;
        created.completedAt = Date.now();
        created.listeners.clear();
      },
      () => {
        // Let the next caller retry from scratch.
        historyScans.delete(did);
        created.listeners.clear();
      },
    );
    historyScans.set(did, created);
    scan = created;
  }

  if (onProgress) {
    if (scan.records.length > 0) onProgress(scan.records);
    if (!scan.done) scan.listeners.add(onProgress);
  }

  return scan.promise;
}

/** Drop a cached scan, e.g. after the owner deletes one of their records. */
export function invalidateHistoryScan(did: string) {
  historyScans.delete(did);
}

/** Delete one of my plays by AT-URI (teal play with its share, or legacy history). */
export async function deleteHistoryRecord(uri: string) {
  const res = await fetch('/api/history', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uri }),
  });
  if (!res.ok) throw new Error('Failed to delete history record');
  return res.json();
}

// --- REACTIONS ---

export async function deleteReactionRecord(rkey: string) {
  const res = await fetch('/api/reaction', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rkey }),
  });
  if (!res.ok) throw new Error('Failed to delete reaction');
  return res.json();
}

export async function getMyRecentReaction(subjectUri: string): Promise<{ uri: string; value: ReactionRecord } | null> {
  const res = await fetch(`/api/reaction?subjectUri=${encodeURIComponent(subjectUri)}`);
  if (!res.ok) return null;
  const data = await res.json();
  return data;
}

export async function createReactionRecord(opts: {
  subjectUri: string;
  emoji: string;
  track?: MusicTrack;
  playlist?: { record: any; author: { did: string; handle: string; avatar?: string; displayName?: string } }
}) {
  const res = await fetch('/api/reaction', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(opts),
  });
  if (!res.ok) throw new Error('Failed to create reaction');
  return res.json();
}

// --- PLAYLISTS ---

export async function createPlaylist(name: string) {
  const res = await fetch('/api/playlist', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, tracks: [] }),
  });
  if (!res.ok) throw new Error('Failed to create playlist');
  return res.json();
}

export async function getPlaylists(did: string): Promise<{ uri: string, cid: string, value: PlaylistRecord }[]> {
  const pds = await getPdsEndpoint(did);
  if (!pds) return [];

  const pdsAgent = new Agent({ service: pds });
  const res = await pdsAgent.com.atproto.repo.listRecords({
    repo: did,
    collection: NSID_PLAYLIST
  });
  return res.data.records as unknown as { uri: string, cid: string, value: PlaylistRecord }[];
}

export async function getPlaylist(did: string, rkey: string) {
  const pds = await getPdsEndpoint(did);
  if (!pds) throw new Error("PDS not found");

  const pdsAgent = new Agent({ service: pds });
  const res = await pdsAgent.com.atproto.repo.getRecord({
    repo: did,
    collection: NSID_PLAYLIST,
    rkey: rkey
  });
  return res.data;
}

export async function deletePlaylist(rkey: string) {
  const res = await fetch('/api/playlist', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rkey }),
  });
  if (!res.ok) throw new Error('Failed to delete playlist');
  return res.json();
}

export async function addToPlaylist(playlistUri: string, track: MusicTrack, currentPlaylistRecordWrapper: { uri: string, cid: string, value: PlaylistRecord }) {
  const content = currentPlaylistRecordWrapper.value;

  const newTracks: SchemaTrack[] = [...(content.tracks || []), {
    provider: track.provider,
    track: track.title,
    artist: track.artist,
    album: track.album,
    trackUri: track.trackUri,
    img: track.artworkUrl,
    links: { spotify: track.spotifyUrl, youtube: track.youtubeMusicUrl }
  }];

  const rkey = playlistUri.split('/').pop()!;

  const res = await fetch('/api/playlist', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      rkey,
      record: { ...content, tracks: newTracks },
    }),
  });
  if (!res.ok) throw new Error('Failed to update playlist');
  return res.json();
}

// --- FEED ---

export async function postToFeed(track: MusicTrack, text?: string) {
  const res = await fetch('/api/feed/post', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ track, text }),
  });
  if (!res.ok) throw new Error('Failed to post to feed');
  return res.json();
}

// --- CONFIG ---

export async function ensureConfig() {
  await fetch('/api/config', { method: 'POST' });
}

const HUB_DID = 'did:plc:uixgxpiqf4i63p6rgpu7ytmx';
const HUB_REF = `at://${HUB_DID}/app.bsky.actor.profile/self`;

// Process slow per-user PDS fetches in batches so callers can render progressively.
const TIMELINE_BATCH_SIZE = 25;

// --- FOLLOWEES FEED (おすすめ) ---

/**
 * Build the "Recommend" feed: history records played by the people the given
 * user follows, returned in random order. Item shape matches the discovery
 * timeline `history` items so they can be rendered with ActivityCard.
 */
export async function getFolloweesFeed(did: string) {
  // 1. Collect followees (with their profiles) up to a reasonable cap.
  const follows: any[] = [];
  let cursor: string | undefined = undefined;
  for (let page = 0; page < 3; page++) {
    const res = await publicAgent.app.bsky.graph.getFollows({ actor: did, limit: 100, cursor });
    follows.push(...res.data.follows);
    cursor = res.data.cursor;
    if (!cursor) break;
  }

  if (follows.length === 0) return [];

  const profilesByDid = new Map<string, any>();
  follows.forEach((f) => profilesByDid.set(f.did, f));
  const followeeDids = Array.from(profilesByDid.keys());

  const followeeDidsSet = new Set(followeeDids);

  // 2. Try to use the cached global timeline to filter followee records.
  try {
    const cacheRes = await fetch('/api/timeline');
    if (cacheRes.ok) {
      const { data } = await cacheRes.json();
      if (data && Array.isArray(data) && data.length > 0) {
        const cachedItems = data.filter((item: any) =>
          item.author && item.author.did && followeeDidsSet.has(item.author.did) && item.type === 'history'
        );
        if (cachedItems.length > 0) {
          return cachedItems.sort(() => Math.random() - 0.5);
        }
      }
    }
  } catch (e) {
    console.warn("Failed to load timeline cache for followees feed", e);
  }

  // 3. Fallback: Fetch each followee's recent history in batches.
  const items: any[] = [];
  for (let i = 0; i < followeeDids.length; i += TIMELINE_BATCH_SIZE) {
    const batch = followeeDids.slice(i, i + TIMELINE_BATCH_SIZE);
    await Promise.all(batch.map(async (followeeDid) => {
      try {
        const { records } = await getHistory(followeeDid);
        const author = profilesByDid.get(followeeDid) || { did: followeeDid, handle: 'unknown' };
        records.forEach((r) => {
          items.push({
            type: 'history',
            author,
            record: r.value,
            uri: r.uri,
            cid: r.cid,
            indexedAt: (r.value as any).postedAt || (r.value as any).createdAt,
          });
        });
      } catch (e) {
        console.warn(`Failed to fetch history for ${followeeDid}`, e);
      }
    }));
  }

  // 4. Random order.
  return items.sort(() => Math.random() - 0.5);
}

// --- HYDRATION ---

export async function hydrateReactions(records: ConstellationRecord[]): Promise<{ record: ReactionRecord, authorDid: string, uri: string }[]> {
  const results: { record: ReactionRecord, authorDid: string, uri: string }[] = [];
  const pdsCache = new Map<string, string | null>();

  await Promise.all(records.map(async (rec) => {
    try {
      let pds = pdsCache.get(rec.did);
      if (pds === undefined) {
        pds = await getPdsEndpoint(rec.did);
        pdsCache.set(rec.did, pds);
      }
      if (!pds) return;

      const pdsAgent = new Agent({ service: pds });
      const res = await pdsAgent.com.atproto.repo.getRecord({
        repo: rec.did,
        collection: rec.collection,
        rkey: rec.rkey
      });

      if (res.success && res.data.value) {
        results.push({
          record: res.data.value as unknown as ReactionRecord,
          authorDid: rec.did,
          uri: res.data.uri || `at://${rec.did}/${rec.collection}/${rec.rkey}`
        });
      }
    } catch (e) { console.warn(`Failed to hydrate reaction for ${rec.did}:`, e); }
  }));

  return results;
}

// --- SONG KEY ---

// Stable per-song key. Plays without a track link (e.g. from a scrobbler) have no trackUri, so we key songs by
// normalized artist::title and fall back to trackUri/subjectUri only if both empty.
export { songKey };
