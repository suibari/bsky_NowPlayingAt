import { describe, expect, it } from 'vitest';
import { musicServiceUri, parseSubmitListens, scrobbleKey } from './listenbrainz';
import { buildPlayRecord } from './plays';

const now = new Date('2026-12-06T12:00:00Z');
const listen = (extra: Record<string, unknown> = {}, meta: Record<string, unknown> = {}) => ({
  listened_at: 1796558400,
  track_metadata: { artist_name: 'ClariS', track_name: 'irony', release_name: 'Birthday', ...meta },
  ...extra,
});

describe('parseSubmitListens', () => {
  it('parses a single listen with additional_info into a teal play', () => {
    const r = parseSubmitListens(
      {
        listen_type: 'single',
        payload: [
          listen({}, {
            additional_info: {
              duration_ms: 248500,
              origin_url: 'https://www.youtube.com/watch?v=abc',
              music_service: 'youtube.com',
              recording_mbid: 'rec-1',
              release_mbid: 'rel-1',
              artist_mbids: ['art-1'],
              isrc: 'JPXX01234567',
              submission_client: 'Web Scrobbler',
            },
          }),
        ],
      },
      now,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.listenType).toBe('single');
    const rec = buildPlayRecord(r.listens[0].input);
    expect(rec).toMatchObject({
      trackName: 'irony',
      artists: [{ artistName: 'ClariS', artistMbId: 'art-1' }],
      releaseName: 'Birthday',
      playedTime: new Date(1796558400 * 1000).toISOString(),
      duration: 249,
      originUri: 'https://www.youtube.com/watch?v=abc',
      musicServiceUri: 'https://youtube.com',
      recordingMbId: 'rec-1',
      releaseMbId: 'rel-1',
      isrc: 'JPXX01234567',
    });
    expect(rec.submissionClientAgent).toMatch(/^nowplayingat\/\d+ \(\+https:\/\/nowplayingat\.suibari\.com; via Web Scrobbler\)$/);
  });

  it('uses the receive time when listened_at is missing, and skips the resubmission key', () => {
    const r = parseSubmitListens({ listen_type: 'single', payload: [{ track_metadata: { artist_name: 'a', track_name: 't' } }] }, now);
    expect(r.ok && r.listens[0].input.playedAt.getTime()).toBe(now.getTime());
    expect(r.ok && scrobbleKey(r.listens[0])).toBe(null);
  });

  it('keys resubmissions by artist, title and listened_at', () => {
    const r = parseSubmitListens({ listen_type: 'single', payload: [listen()] }, now);
    expect(r.ok && scrobbleKey(r.listens[0])).toBe('ClariS::irony::1796558400');
  });

  it('accepts playing_now without listened_at', () => {
    const r = parseSubmitListens({ listen_type: 'playing_now', payload: [{ track_metadata: { artist_name: 'a', track_name: 't' } }] }, now);
    expect(r.ok && r.listenType).toBe('playing_now');
  });

  it('accepts an import of 1000 and rejects 1001', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => listen({ listened_at: 1796558400 - i }));
    const ok = parseSubmitListens({ listen_type: 'import', payload: many(1000) }, now);
    expect(ok.ok && ok.listens.length).toBe(1000);
    const tooMany = parseSubmitListens({ listen_type: 'import', payload: many(1001) }, now);
    expect(tooMany).toEqual({ ok: false, error: 'import takes at most 1000 listens' });
  });

  it('requires listened_at on import', () => {
    const r = parseSubmitListens({ listen_type: 'import', payload: [{ track_metadata: { artist_name: 'a', track_name: 't' } }] }, now);
    expect(r.ok).toBe(false);
  });

  it('accepts the upper timestamp representable as a TID and rejects out-of-range timestamps', () => {
    const maxSeconds = Math.floor(Number.MAX_SAFE_INTEGER / 1_000_000);
    const parseAt = (listened_at: number) =>
      parseSubmitListens({ listen_type: 'import', payload: [listen({ listened_at })] }, now);
    expect(parseAt(maxSeconds).ok).toBe(true);
    expect(parseAt(maxSeconds + 1).ok).toBe(false);
    expect(parseAt(0.9).ok).toBe(false);
  });

  it('rejects missing artist or track', () => {
    for (const meta of [{ track_name: 't' }, { artist_name: 'a' }, { artist_name: ' ', track_name: 't' }]) {
      const r = parseSubmitListens({ listen_type: 'single', payload: [{ track_metadata: meta }] }, now);
      expect(r.ok).toBe(false);
    }
  });

  it('rejects a bad listen_type, a bad shape and more than one single', () => {
    expect(parseSubmitListens({ listen_type: 'scrobble', payload: [listen()] }, now).ok).toBe(false);
    expect(parseSubmitListens({ listen_type: 'single' }, now).ok).toBe(false);
    expect(parseSubmitListens('nope', now).ok).toBe(false);
    expect(parseSubmitListens({ listen_type: 'single', payload: [listen(), listen()] }, now).ok).toBe(false);
  });
});

describe('musicServiceUri', () => {
  it('normalizes names, domains and URLs', () => {
    expect(musicServiceUri('spotify.com')).toBe('https://spotify.com');
    expect(musicServiceUri('https://open.spotify.com/track/x')).toBe('https://spotify.com');
    expect(musicServiceUri('music.apple.com')).toBe('https://apple.com');
    expect(musicServiceUri('spotify')).toBeUndefined();
  });
});
