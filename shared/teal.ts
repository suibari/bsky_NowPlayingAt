// teal.fm lexicon shapes (lexicons/fm.teal/*, "not officially released" as of
// 2026-12) plus NowPlayingAt's own share record. Only the fields we read or
// write are typed; unknown fields from other clients must be tolerated.

export const NSID_TEAL_PLAY = 'fm.teal.feed.play';
// Removed from the lexicons in 2026-07 (renamed to fm.teal.feed.play with the
// same shape). Read-only: other clients may still hold old records.
export const NSID_TEAL_PLAY_ALPHA = 'fm.teal.alpha.feed.play';
export const NSID_TEAL_STATUS = 'fm.teal.actor.status';
export const NSID_SHARE = 'com.suibari.nowplayingat.share';

export interface TealArtist {
  artistName: string;
  artistMbId?: string;
}

export interface TealPlayRecord {
  $type?: typeof NSID_TEAL_PLAY | typeof NSID_TEAL_PLAY_ALPHA;
  trackName: string;
  trackMbId?: string;
  recordingMbId?: string;
  duration?: number; // seconds
  /** @deprecated use artists */
  artistNames?: string[];
  /** @deprecated use artists */
  artistMbIds?: string[];
  artists?: TealArtist[];
  releaseName?: string;
  releaseMbId?: string;
  isrc?: string;
  originUri?: string;
  musicServiceUri?: string;
  submissionClientAgent?: string;
  playedTime?: string; // datetime
  trackDiscriminant?: string;
  releaseDiscriminant?: string;
}

/** fm.teal.feed.defs#playView: like a play record, but `artists` is required. */
export interface TealPlayView extends Omit<TealPlayRecord, '$type' | 'artists'> {
  artists: TealArtist[];
}

export interface TealStatusRecord {
  $type: typeof NSID_TEAL_STATUS;
  time: string;
  expiry?: string;
  item: TealPlayView;
}

export interface StrongRef {
  uri: string;
  cid: string;
}

/**
 * NowPlayingAt-only data that has no place in a teal play: the Bluesky post,
 * the user's comment, service links and the artwork. Created only for plays
 * the user shared (posted to Bluesky, or recorded by hand).
 */
export interface ShareRecord {
  $type: typeof NSID_SHARE;
  subject: StrongRef; // -> fm.teal.feed.play
  postUri?: string;
  comment?: string;
  links?: { spotify?: string; youtube?: string };
  img?: string;
  imgBlob?: unknown; // BlobRef on write; plain JSON blob on read
  createdAt: string;
}
