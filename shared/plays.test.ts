import { describe, expect, test } from 'vitest';
import {
  applyShares,
  artworkUrlFor,
  bareMbId,
  buildClientAgent,
  buildPlayRecord,
  buildShareRecord,
  dedupePlays,
  fromLegacyHistory,
  fromTealPlay,
  isOwnClientAgent,
  isNowPlayingAtPlay,
  listPlays,
  NSID_LEGACY_HISTORY,
  playRkey,
  type LegacyHistoryValue,
  type ListFn,
  type PlayView,
  type RawRecord,
} from './plays';
import { NSID_SHARE, NSID_TEAL_PLAY, NSID_TEAL_PLAY_ALPHA, type TealPlayRecord } from './teal';
import { rkeyOf, tidFromMs, tidToMicros } from './tid';

const DID = 'did:plc:test';
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);

function teal(ms: number, value: Partial<TealPlayRecord>, nsid = NSID_TEAL_PLAY, clock = 1): RawRecord<TealPlayRecord> {
  return {
    uri: `at://${DID}/${nsid}/${tidFromMs(ms, clock)}`,
    cid: `cid-${nsid}-${ms}-${clock}`,
    value: { trackName: 'Song', artists: [{ artistName: 'Artist' }], playedTime: new Date(ms).toISOString(), ...value },
  };
}

function legacy(ms: number, value: Record<string, unknown> = {}, clock = 2): RawRecord<LegacyHistoryValue> {
  return {
    uri: `at://${DID}/${NSID_LEGACY_HISTORY}/${tidFromMs(ms, clock)}`,
    cid: `cid-legacy-${ms}`,
    value: { track: 'Song', artist: 'Artist', album: 'Album', postedAt: new Date(ms).toISOString(), ...value },
  };
}

describe('fromTealPlay (design mapping table)', () => {
  test('maps every column', () => {
    const v = fromTealPlay(
      teal(T0, {
        trackName: '夜に駆ける',
        artists: [{ artistName: 'YOASOBI' }, { artistName: 'Ayase' }],
        releaseName: 'THE BOOK',
        originUri: 'https://open.spotify.com/track/abc',
        musicServiceUri: 'https://www.spotify.com',
        submissionClientAgent: 'piper/0.1',
        unknownField: 'ignored',
      } as Partial<TealPlayRecord>),
    );
    expect(v.track).toBe('夜に駆ける');
    expect(v.artist).toBe('YOASOBI, Ayase');
    expect(v.album).toBe('THE BOOK');
    expect(v.trackUri).toBe('https://open.spotify.com/track/abc');
    expect(v.links).toEqual({ spotify: 'https://open.spotify.com/track/abc' });
    expect(v.provider).toBe('spotify.com');
    expect(v.img).toBe('');
    expect(v.source).toBe('teal');
    expect(v.playedAt).toBe(new Date(T0).toISOString());
    expect(v.postedAt).toBe(v.playedAt);
    expect(v.sortTime).toBe(T0 * 1000);
  });

  test('falls back to artistNames, rkey time and client id', () => {
    const raw = teal(T0, { artists: undefined, artistNames: ['A', 'B'], playedTime: undefined, submissionClientAgent: 'pano/3.0 (x)' });
    const v = fromTealPlay(raw, 'teal-alpha');
    expect(v.artist).toBe('A, B');
    expect(v.playedAt).toBe(new Date(T0).toISOString());
    expect(v.provider).toBe('pano');
    expect(v.source).toBe('teal-alpha');
  });

  test('detects YouTube links and tolerates non-TID rkeys', () => {
    const v = fromTealPlay({
      uri: `at://${DID}/${NSID_TEAL_PLAY}/self`,
      cid: 'c',
      value: { trackName: 'x', originUri: 'https://music.youtube.com/watch?v=1', playedTime: new Date(T0).toISOString() },
    });
    expect(v.links).toEqual({ youtube: 'https://music.youtube.com/watch?v=1' });
    expect(v.sortTime).toBe(T0 * 1000);
  });
});

describe('fromLegacyHistory', () => {
  test('keeps every field of a real-shaped legacy record', () => {
    const blob = { $type: 'blob', ref: { $link: 'bafy' }, mimeType: 'image/jpeg', size: 1 };
    const v = fromLegacyHistory(
      legacy(T0, {
        provider: 'lastfm',
        trackUri: 'https://www.discogs.com/release/1',
        img: 'https://lastfm.freetls.fastly.net/i/u/300x300/x.jpg',
        imgBlob: blob,
        genres: ['j-pop'],
        links: { spotify: 'https://open.spotify.com/track/s', youtube: 'https://youtu.be/y' },
        comment: 'いい曲',
        postUri: 'at://did:plc:test/app.bsky.feed.post/3p',
      }),
    );
    expect(v).toMatchObject({
      provider: 'lastfm',
      track: 'Song',
      artist: 'Artist',
      album: 'Album',
      trackUri: 'https://www.discogs.com/release/1',
      img: 'https://lastfm.freetls.fastly.net/i/u/300x300/x.jpg',
      imgBlob: blob,
      genres: ['j-pop'],
      links: { spotify: 'https://open.spotify.com/track/s', youtube: 'https://youtu.be/y' },
      comment: 'いい曲',
      postUri: 'at://did:plc:test/app.bsky.feed.post/3p',
      source: 'legacy',
      playedAt: new Date(T0).toISOString(),
    });
  });
});

describe('applyShares', () => {
  const play = fromTealPlay(teal(T0, {}));
  const share = (subjectUri: string): RawRecord<any> => ({
    uri: `at://${DID}/${NSID_SHARE}/${tidFromMs(T0 + 1000)}`,
    cid: 's',
    value: buildShareRecord({ uri: subjectUri, cid: 'x' }, { postUri: 'at://p', comment: 'hi', img: 'https://img' }),
  });

  test('overlays a matching share', () => {
    const [v] = applyShares([play], [share(play.uri)]);
    expect(v.shareUri).toBeDefined();
    expect(v.postUri).toBe('at://p');
    expect(v.comment).toBe('hi');
    expect(v.img).toBe('https://img');
  });

  test('ignores non-matching and orphan shares', () => {
    const [v] = applyShares([play], [share(`at://${DID}/${NSID_TEAL_PLAY}/gone`)]);
    expect(v).toEqual(play);
  });
});

describe('dedupePlays (spec scenarios)', () => {
  test('copied legacy: teal wins and inherits legacy share-like fields', () => {
    const copy = fromTealPlay(teal(T0 + 400, { playedTime: new Date(T0).toISOString(), submissionClientAgent: buildClientAgent('migrated') }));
    const old = fromLegacyHistory(legacy(T0 + 999, { comment: 'c', postUri: 'at://post', img: 'https://i', genres: ['rock'] }));
    const out = dedupePlays([copy, old]);
    expect(out).toHaveLength(1);
    expect(out[0].source).toBe('teal');
    expect(out[0]).toMatchObject({ comment: 'c', postUri: 'at://post', img: 'https://i', genres: ['rock'] });
  });

  test('two clients 30 s apart → one play', () => {
    const a = fromTealPlay(teal(T0, { submissionClientAgent: buildClientAgent() }));
    const b = fromTealPlay(teal(T0 + 30_000, { submissionClientAgent: 'piper/1.0' }, NSID_TEAL_PLAY, 3));
    const out = dedupePlays([b, a]);
    expect(out).toHaveLength(1);
    expect(isOwnClientAgent(out[0].clientAgent)).toBe(true);
  });

  test('sitewide stats retain a legacy play represented by another teal client', () => {
    const other = fromTealPlay(teal(T0, { submissionClientAgent: 'piper/1.0' }));
    const old = fromLegacyHistory(legacy(T0));
    const merged = dedupePlays([other, old]);
    expect(merged.map((play) => play.uri)).toEqual([other.uri]);
    expect(merged.filter(isNowPlayingAtPlay)).toHaveLength(1);
    expect(dedupePlays([other]).filter(isNowPlayingAtPlay)).toHaveLength(0);
  });

  test('sitewide stats retain an app play represented by another client with a share', () => {
    const own = fromTealPlay(teal(T0, { submissionClientAgent: buildClientAgent() }));
    const shared = {
      ...fromTealPlay(teal(T0 + 30_000, { submissionClientAgent: 'piper/1.0' })),
      shareUri: 'at://did:plc:test/example.share/record',
    };
    for (const plays of [[own, shared], [shared, own]]) {
      const merged = dedupePlays(plays);
      expect(merged.map((play) => play.uri)).toEqual([shared.uri]);
      expect(merged.filter(isNowPlayingAtPlay)).toHaveLength(1);
    }
  });

  test('same client, identical playedTime (resend) → one play', () => {
    const a = fromTealPlay(teal(T0, { submissionClientAgent: 'pano/1' }, NSID_TEAL_PLAY, 1));
    const b = fromTealPlay(teal(T0, { submissionClientAgent: 'pano/1' }, NSID_TEAL_PLAY, 9));
    expect(dedupePlays([a, b])).toHaveLength(1);
  });

  test('same client, same song 4 minutes apart → two plays', () => {
    const a = fromTealPlay(teal(T0, { submissionClientAgent: 'pano/1' }));
    const b = fromTealPlay(teal(T0 + 240_000, { submissionClientAgent: 'pano/1' }));
    expect(dedupePlays([b, a])).toHaveLength(2);
  });

  test('different songs are never merged', () => {
    const a = fromTealPlay(teal(T0, { trackName: 'A', submissionClientAgent: 'x/1' }));
    const b = fromTealPlay(teal(T0 + 1000, { trackName: 'B', submissionClientAgent: 'y/1' }));
    expect(dedupePlays([b, a])).toHaveLength(2);
  });

  test('song match is NFKC / case / space insensitive', () => {
    const a = fromTealPlay(teal(T0, { trackName: 'ＡＢＣ  Song', submissionClientAgent: 'x/1' }));
    const b = fromTealPlay(teal(T0 + 1000, { trackName: 'abc song', submissionClientAgent: 'y/1' }));
    expect(dedupePlays([b, a])).toHaveLength(1);
  });
});

// Fake PDS: listRecords returns newest first, rkey < cursor.
function fakeList(store: Record<string, RawRecord[]>): ListFn & { calls: number } {
  const fn = (async (collection: string, { cursor, limit }: { cursor?: string; limit: number }) => {
    fn.calls++;
    const all = [...(store[collection] ?? [])].sort((a, b) => (rkeyOf(b.uri) < rkeyOf(a.uri) ? -1 : 1));
    const filtered = cursor ? all.filter((r) => rkeyOf(r.uri) < cursor) : all;
    const records = filtered.slice(0, limit);
    return { records, cursor: records.length === limit ? rkeyOf(records[records.length - 1].uri) : undefined };
  }) as ListFn & { calls: number };
  fn.calls = 0;
  return fn;
}

describe('listPlays pagination', () => {
  // 3 collections interleaved, 1 minute apart, distinct songs; plus duplicates.
  const tealRecs: RawRecord[] = [];
  const alphaRecs: RawRecord[] = [];
  const legacyRecs: RawRecord[] = [];
  for (let i = 0; i < 60; i++) {
    const ms = T0 - i * 60_000;
    const value = { trackName: `t${i}`, artists: [{ artistName: 'a' }], submissionClientAgent: `c${i % 2}/1` };
    if (i % 3 === 0) tealRecs.push(teal(ms, value));
    else if (i % 3 === 1) alphaRecs.push(teal(ms, value, NSID_TEAL_PLAY_ALPHA));
    else legacyRecs.push(legacy(ms, { track: `t${i}`, artist: 'a' }));
  }
  // A cross-client duplicate of t9 (teal) recorded 20 s later by another client.
  const dupMs = T0 - 9 * 60_000 + 20_000;
  tealRecs.push(teal(dupMs, { trackName: 't9', artists: [{ artistName: 'a' }], submissionClientAgent: 'other/1' }, NSID_TEAL_PLAY, 7));
  // A migrated copy of legacy t20: teal rkey at the legacy time, same playedTime.
  const legacy20 = legacyRecs.find((r) => (r.value as any).track === 't20')!;
  const l20ms = tidToMicros(rkeyOf(legacy20.uri))! / 1000;
  tealRecs.push(
    teal(l20ms, { trackName: 't20', artists: [{ artistName: 'a' }], submissionClientAgent: buildClientAgent('migrated') }, NSID_TEAL_PLAY, 5),
  );

  const store = { [NSID_TEAL_PLAY]: tealRecs, [NSID_TEAL_PLAY_ALPHA]: alphaRecs, [NSID_LEGACY_HISTORY]: legacyRecs };

  test.each([
    [1, 2], [2, 3], [3, 5], [5, 5], [7, 5], [10, 4], [9, 100],
  ])('pages through everything without duplicates or gaps (limit %i, pageSize %i)', async (limit, pageSize) => {
    const list = fakeList(store);
    const seen: PlayView[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const res = await listPlays(list, { limit, pageSize, before: cursor });
      seen.push(...res.plays);
      cursor = res.cursor;
      pages++;
    } while (cursor && pages < 200);
    const titles = seen.map((p) => p.track);
    expect(new Set(titles).size).toBe(titles.length);
    expect(titles).toHaveLength(60);
    for (let i = 0; i < 60; i++) expect(titles).toContain(`t${i}`);
    // newest first
    for (let i = 1; i < seen.length; i++) expect(seen[i - 1].sortTime).toBeGreaterThanOrEqual(seen[i].sortTime);
    // the migrated copy replaced the legacy record
    expect(seen.find((p) => p.track === 't20')!.source).toBe('teal');
  });

  test('full scan equals concatenated pages', async () => {
    const all = await listPlays(fakeList(store));
    expect(all.cursor).toBeUndefined();
    expect(all.plays).toHaveLength(60);
  });

  test('maxPagesPerCollection caps a full scan', async () => {
    const all = await listPlays(fakeList(store), { pageSize: 5, maxPagesPerCollection: 1 });
    expect(all.plays.length).toBeLessThanOrEqual(15);
    expect(all.plays.length).toBeGreaterThan(0);
  });

  test('a failing collection does not hide the others', async () => {
    const base = fakeList(store);
    const list: ListFn = (c, o) => (c === NSID_TEAL_PLAY_ALPHA ? Promise.reject(new Error('x')) : base(c, o));
    const all = await listPlays(list);
    expect(all.plays.length).toBe(60 - alphaRecs.length);
  });

  test('applies artwork fallback only to plays without art', async () => {
    const res = await listPlays(fakeList(store), { limit: 3, artworkFallback: (p) => `/api/artwork?t=${p.track}` });
    expect(res.plays[0].img).toBe('/api/artwork?t=t0');
  });
});

describe('artworkUrlFor', () => {
  test('encodes artist, title and album', () => {
    expect(artworkUrlFor({ artist: 'A&B', track: '夜', album: 'X' })).toBe('/api/artwork?artist=A%26B&title=%E5%A4%9C&album=X&v=3');
    expect(artworkUrlFor({ artist: 'A', track: 'T', album: '' })).toBe('/api/artwork?artist=A&title=T&v=3');
    expect(artworkUrlFor({ artist: '', track: 'T', album: '' })).toBe('');
  });

  test('passes the release MBID so the resolver can ask the Cover Art Archive', () => {
    const id = 'e33be891-bc35-4b33-83f0-6e27f2a9d14f';
    expect(artworkUrlFor({ artist: 'A', track: 'T', album: '', releaseMbId: id })).toBe(
      `/api/artwork?artist=A&title=T&release=${id}&v=3`,
    );
  });
});

describe('bareMbId', () => {
  test('accepts bare and "mbid:"-prefixed UUIDs, rejects anything else', () => {
    const id = 'e33be891-bc35-4b33-83f0-6e27f2a9d14f';
    expect(bareMbId(id)).toBe(id);
    expect(bareMbId(`mbid:${id.toUpperCase()}`)).toBe(id);
    expect(bareMbId('mbid:not-a-uuid')).toBeUndefined();
    expect(bareMbId(undefined)).toBeUndefined();
  });

  test('fromTealPlay keeps the release MBID', () => {
    const id = 'e33be891-bc35-4b33-83f0-6e27f2a9d14f';
    const p = fromTealPlay(teal(T0, { trackName: 'T', artists: [{ artistName: 'A' }], releaseMbId: `mbid:${id}` }));
    expect(p.releaseMbId).toBe(id);
  });
});

describe('record builders', () => {
  test('buildPlayRecord satisfies lexicon requirements', () => {
    const rec = buildPlayRecord({
      track: 'x'.repeat(300),
      artist: 'A',
      album: '  ',
      playedAt: new Date(T0),
      durationSec: 200.4,
      originUri: 'https://open.spotify.com/track/1',
      agentNote: 'via web-scrobbler',
    });
    expect(rec.$type).toBe(NSID_TEAL_PLAY);
    expect(rec.trackName).toHaveLength(256);
    expect(rec.artists).toEqual([{ artistName: 'A' }]);
    expect(rec.releaseName).toBeUndefined();
    expect(rec.duration).toBe(200);
    expect(rec.playedTime).toBe(new Date(T0).toISOString());
    expect(rec.submissionClientAgent!.length).toBeLessThanOrEqual(256);
    expect(rec.submissionClientAgent).toMatch(/^nowplayingat\/2 \(\+https:\/\/nowplayingat\.suibari\.com; via web-scrobbler\)$/);
    expect(isOwnClientAgent(rec.submissionClientAgent)).toBe(true);
  });

  test('playRkey encodes played time; seeded rkeys are stable', () => {
    const d = new Date(T0);
    expect(tidToMicros(playRkey(d))).toBe(T0 * 1000);
    expect(playRkey(d, 'seed')).toBe(playRkey(d, 'seed'));
  });

  test('buildShareRecord drops empty fields', () => {
    const rec = buildShareRecord({ uri: 'at://x', cid: 'c' }, { comment: '  ', links: { spotify: undefined } }, new Date(T0));
    expect(rec).toEqual({ $type: NSID_SHARE, subject: { uri: 'at://x', cid: 'c' }, createdAt: new Date(T0).toISOString() });
  });
});

describe('isNowPlayingAtPlay', () => {
  test('legacy, own and ingested plays count; other clients do not', () => {
    expect(isNowPlayingAtPlay({ source: 'legacy', clientAgent: 'nowplayingat' })).toBe(true);
    expect(isNowPlayingAtPlay({ source: 'teal', clientAgent: buildClientAgent('migrated') })).toBe(true);
    expect(isNowPlayingAtPlay({ source: 'teal', clientAgent: buildClientAgent('via Web Scrobbler') })).toBe(true);
    expect(isNowPlayingAtPlay({ source: 'teal', clientAgent: 'piper/v0.1.0' })).toBe(false);
    expect(isNowPlayingAtPlay({ source: 'teal-alpha', clientAgent: undefined })).toBe(false);
  });
});
