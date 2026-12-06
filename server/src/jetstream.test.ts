import { describe, expect, it, vi } from 'vitest';

vi.mock('./db.js', () => ({ getAutoPostDids: vi.fn(), loadJetstreamCursor: vi.fn(), saveJetstreamCursor: vi.fn() }));

const { backoffMs, catchUpCursor, playToForward } = await import('./jetstream.js');

const did = 'did:plc:alice';
const wanted = new Set([did]);
const event = (record: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  did,
  time_us: 1,
  kind: 'commit',
  commit: { operation: 'create', collection: 'fm.teal.feed.play', rkey: '3abc', cid: 'bafy', record },
  ...over,
});
const piper = { trackName: 'irony', artists: [{ artistName: 'ClariS' }], submissionClientAgent: 'piper/v0.0.2' };

describe('playToForward', () => {
  it('forwards another client’s new play for a watched user', () => {
    expect(playToForward(event(piper), wanted)).toEqual({
      did,
      play: { uri: `at://${did}/fm.teal.feed.play/3abc`, cid: 'bafy', value: piper },
    });
  });

  it('skips plays written by nowplayingat itself', () => {
    const own = { ...piper, submissionClientAgent: 'nowplayingat/2 (+https://nowplayingat.suibari.com; via Web Scrobbler)' };
    expect(playToForward(event(own), wanted)).toBeNull();
  });

  it('skips unwatched users, deletes/updates, other collections and non-commits', () => {
    expect(playToForward(event(piper, { did: 'did:plc:bob' }), wanted)).toBeNull();
    const e = event(piper);
    expect(playToForward({ ...e, commit: { ...e.commit, operation: 'delete' } }, wanted)).toBeNull();
    expect(playToForward({ ...e, commit: { ...e.commit, operation: 'update' } }, wanted)).toBeNull();
    expect(playToForward({ ...e, commit: { ...e.commit, collection: 'fm.teal.alpha.feed.play' } }, wanted)).toBeNull();
    expect(playToForward({ did, time_us: 1, kind: 'identity' }, wanted)).toBeNull();
  });
});

describe('catchUpCursor', () => {
  const now = 1_800_000_000_000_000;
  it('does nothing on the first run or without a real gap', () => {
    expect(catchUpCursor(null, now)).toBeNull();
    expect(catchUpCursor(now - 3_000_000, now)).toBeNull();
  });
  it('rewinds 5 s from the saved position', () => {
    expect(catchUpCursor(now - 600_000_000, now)).toBe(now - 605_000_000);
  });
  it('covers at most the last hour', () => {
    expect(catchUpCursor(now - 5 * 3600_000_000, now)).toBe(now - 3600_000_000);
  });
});

describe('backoffMs', () => {
  it('doubles up to 60 s', () => {
    expect([1, 2, 3, 7, 20].map(backoffMs)).toEqual([1000, 2000, 4000, 60000, 60000]);
  });
});
