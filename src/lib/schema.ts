import type { BlobRef } from '@atproto/api';

export const NSID_HISTORY = 'com.suibari.nowplayingat.history';
export const NSID_CONFIG = 'com.suibari.nowplayingat.config';
export const NSID_REACTION = 'com.suibari.nowplayingat.reaction';
export const NSID_PLAYLIST = 'com.suibari.nowplayingat.playlist';
export const NSID_PROFILE = 'com.suibari.nowplayingat.profile';
export * from '$shared/teal';
import type { PlaySource } from '$shared/plays';
export type { PlaySource, PlayView } from '$shared/plays';

// Constellation Source Path
export const REACTION_SOURCE = `${NSID_REACTION}:subjectUri`;
// Bluesky likes pointing at a post: app.bsky.feed.like record's `subject.uri` field.
export const LIKE_SOURCE = 'app.bsky.feed.like:subject.uri';

export interface Track {
  provider?: string;
  track: string;
  artist: string;
  album: string;
  trackUri: string;
  img: string;
  imgBlob?: string | BlobRef;
  genres?: string[];
  links: {
    spotify?: string;
    youtube?: string;
  };
}

/**
 * A play as the UI sees it. Legacy `com.suibari.nowplayingat.history` records and
 * teal plays are both converted to this shape by `$shared/plays` (PlayView), so
 * the fields below keep their legacy names. The optional tail says where the
 * play came from.
 */
export interface HistoryRecord extends Track {
  $type?: string;
  comment?: string;
  postedAt: string;
  // AT-URI of the Bluesky post (app.bsky.feed.post) created for this track, if posted.
  // Used to aggregate app.bsky.feed.like via Constellation backlinks.
  postUri?: string;
  source?: PlaySource;
  uri?: string;
  cid?: string;
  shareUri?: string;
  playedAt?: string;
  sortTime?: number;
  clientAgent?: string;
}

export interface ReactionRecord extends Partial<Track> {
  $type: typeof NSID_REACTION;
  subjectUri: string;
  emoji: string;

  // Metadata
  kind?: 'track' | 'playlist';

  // Playlist Metadata (Object)
  playlist?: {
    uri: string;
    title: string;
    author: { did: string; handle: string; avatar?: string; displayName?: string };
  };

  createdAt: string;
}

export interface PlaylistRecord {
  $type: typeof NSID_PLAYLIST;
  name: string;
  tracks: Track[];
  createdAt: string;
  isDefault?: boolean;
  postUri?: string;
}

// NowPlayingAt's own actor profile. The shape mirrors app.bsky.actor.profile so
// a Bluesky profile can be used as a drop-in fallback when a user has never
// edited their NowPlayingAt profile.
export interface ProfileRecord {
  $type: typeof NSID_PROFILE;
  displayName?: string;
  description?: string;
  avatar?: BlobRef;
  banner?: BlobRef;
  createdAt?: string;
}

export interface ConfigRecord {
  $type: typeof NSID_CONFIG;
  hubRef: string;
  createdAt?: string;
  updatedAt: string;
  /** Hide the user's plays from feeds and live. Missing: not recorded yet (shared/hideSetting.ts). */
  hideFromFeed?: boolean;
}

export interface ConstellationRecord {
  did: string;
  collection: string;
  rkey: string;
  uri?: string;
  cid?: string;
  value?: unknown;
  author?: { did: string; handle?: string; avatar?: string };
  [key: string]: unknown;
}
