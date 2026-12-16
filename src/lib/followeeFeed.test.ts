import { describe, expect, it, vi } from 'vitest';
import { followedAmong, groupTimeline, liftFollowees } from './followeeFeed';

const play = (did: string, n: number) => ({ type: 'history', author: { did }, uri: `${did}/${n}` });
const reaction = (did: string, n: number) => ({ type: 'reaction', author: { did }, uri: `${did}/r${n}` });

describe('groupTimeline', () => {
  it('merges consecutive plays by one user and keeps the newest 9', () => {
    const items = [...Array.from({ length: 12 }, (_, i) => play('a', i)), play('b', 0), play('a', 99)];
    const cards = groupTimeline(items);
    expect(cards.map((c) => c.type)).toEqual(['__group', 'history', 'history']);
    expect(cards[0].items).toEqual(items.slice(0, 9));
  });

  it('never groups reactions', () => {
    const items = [reaction('a', 0), reaction('a', 1), play('a', 2)];
    expect(groupTimeline(items)).toEqual(items);
  });
});

describe('liftFollowees', () => {
  it('lifts one newest card per followee and keeps the order of the rest', () => {
    const cards = [play('x', 0), play('a', 1), play('b', 2), play('a', 3), play('x', 4)];
    const { following, others } = liftFollowees(cards, new Set(['a', 'b']));
    expect(following).toEqual([cards[1], cards[2]]);
    expect(others).toEqual([cards[0], cards[3], cards[4]]);
  });

  it('lifts plays only, not reactions', () => {
    const cards = [reaction('a', 0), play('a', 1)];
    expect(liftFollowees(cards, new Set(['a']))).toEqual({ following: [cards[1]], others: [cards[0]] });
  });

  it('leaves followees past the cap in the feed', () => {
    const cards = ['a', 'b', 'c'].map((d) => play(d, 0));
    const { following, others } = liftFollowees(cards, new Set(['a', 'b', 'c']), 2);
    expect(following).toEqual(cards.slice(0, 2));
    expect(others).toEqual([cards[2]]);
  });

  it('changes nothing without followees', () => {
    const cards = [play('a', 0), play('b', 1)];
    expect(liftFollowees(cards, new Set())).toEqual({ following: [], others: cards });
  });
});

describe('followedAmong', () => {
  const fake = (follows: string[]) =>
    vi.fn(async ({ others }: { actor: string; others: string[] }) => ({
      data: {
        relationships: others.map((did) =>
          did === 'gone'
            ? { actor: did, notFound: true }
            : { did, ...(follows.includes(did) ? { following: 'at://follow' } : { followedBy: 'at://back' }) },
        ),
      },
    }));

  it('returns only people the viewer follows', async () => {
    const api = fake(['a']);
    expect(await followedAmong(api, 'me', ['a', 'b', 'gone', 'a', 'me'])).toEqual(new Set(['a']));
    expect(api).toHaveBeenCalledWith({ actor: 'me', others: ['a', 'b', 'gone'] });
  });

  it('asks in chunks of 30 so a long list is not cut off', async () => {
    const dids = Array.from({ length: 65 }, (_, i) => `d${i}`);
    const api = fake(['d0', 'd64']);
    expect(await followedAmong(api, 'me', dids)).toEqual(new Set(['d0', 'd64']));
    expect(api.mock.calls.map(([p]) => p.others.length)).toEqual([30, 30, 5]);
  });

  it('asks nothing when there is nobody else', async () => {
    const api = fake([]);
    expect(await followedAmong(api, 'me', ['me'])).toEqual(new Set());
    expect(api).not.toHaveBeenCalled();
  });

  it('fails as a whole when a request fails', async () => {
    await expect(followedAmong(vi.fn().mockRejectedValue(new Error('down')), 'me', ['a'])).rejects.toThrow('down');
  });
});
