import { describe, expect, it } from 'vitest';
import { decideAutoPost, HOUR_MS, type AutoPostInput } from './autoPostRules';

const now = Date.UTC(2026, 11, 6, 12);
const base: AutoPostInput = {
  kind: 'single',
  enabled: true,
  probability: 50,
  lastPostedAt: now - 10 * 60 * 1000,
  playedAt: now - 60 * 1000,
  now,
  random: 0.99, // a miss unless probability is 100
};

describe('decideAutoPost', () => {
  it('posts on a probability hit', () => {
    expect(decideAutoPost({ ...base, random: 0.1 })).toEqual({ post: true, reason: 'probability' });
  });

  it('misses when the dice miss and the last post is recent', () => {
    expect(decideAutoPost(base)).toEqual({ post: false, reason: 'miss' });
  });

  it('forces a post an hour after the last one, for a recent song', () => {
    expect(decideAutoPost({ ...base, lastPostedAt: now - HOUR_MS })).toEqual({ post: true, reason: 'forced' });
    expect(decideAutoPost({ ...base, lastPostedAt: null })).toEqual({ post: true, reason: 'forced' });
  });

  it('does not force below 1%', () => {
    expect(decideAutoPost({ ...base, probability: 0, lastPostedAt: null })).toEqual({ post: false, reason: 'miss' });
  });

  it('never posts a song played an hour or more ago (offline batch)', () => {
    const stale = { ...base, playedAt: now - 2 * HOUR_MS, lastPostedAt: null, random: 0 };
    expect(decideAutoPost(stale)).toEqual({ post: false, reason: 'stale' });
  });

  it('never posts import or playing_now', () => {
    expect(decideAutoPost({ ...base, kind: 'import', random: 0 })).toEqual({ post: false, reason: 'kind' });
    expect(decideAutoPost({ ...base, kind: 'playing_now', random: 0 })).toEqual({ post: false, reason: 'kind' });
  });

  it('treats detected plays like single', () => {
    expect(decideAutoPost({ ...base, kind: 'detected', random: 0 })).toEqual({ post: true, reason: 'probability' });
  });

  it('never posts for a user with auto-post disabled', () => {
    expect(decideAutoPost({ ...base, enabled: false, random: 0, lastPostedAt: null })).toEqual({
      post: false,
      reason: 'disabled',
    });
  });
});
