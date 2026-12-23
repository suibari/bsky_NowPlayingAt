import { afterEach, describe, expect, it, vi } from 'vitest';
import { getBacklinks, getPostLikes, MAX_BACKLINK_PAGES } from './constellation';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Constellation stand-in: `page(n)` answers the n-th request (0-based). */
function stubConstellation(page: (n: number) => Response) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return page(calls.length - 1);
  }));
  return calls;
}

const record = (n: number) => ({ did: `did:plc:${n}`, collection: 'c', rkey: 'self' });

describe('getBacklinks', () => {
  it('follows the cursor until it ends', async () => {
    const calls = stubConstellation((n) =>
      Response.json({ records: [record(n)], cursor: n < 1 ? `c${n + 1}` : undefined }));
    expect((await getBacklinks('at://hub')).map((r) => r.did)).toEqual(['did:plc:0', 'did:plc:1']);
    expect(calls).toHaveLength(2);
    expect(new URL(calls[1].url).searchParams.get('cursor')).toBe('c1');
  });

  it(`stops after ${MAX_BACKLINK_PAGES} pages when the cursor never ends, keeping what it read`, async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const calls = stubConstellation((n) => Response.json({ records: [record(n)], cursor: `c${n + 1}` }));
    const records = await getBacklinks('at://hub');
    expect(calls).toHaveLength(MAX_BACKLINK_PAGES);
    expect(records).toHaveLength(MAX_BACKLINK_PAGES);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`Stopped after ${MAX_BACKLINK_PAGES} pages`));
  });

  it('does not follow redirects; a redirect ends the walk like a network error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const calls = stubConstellation((n) =>
      n === 0
        ? Response.json({ records: [record(0)], cursor: 'c1' })
        : new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }));
    expect(await getBacklinks('at://hub')).toEqual([record(0)]);
    expect(calls).toHaveLength(2);
    expect(calls[0].init?.redirect).toBe('manual');
  });

  it('times out a page that never answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.stubGlobal('fetch', vi.fn((_input: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
      })));
      const p = getBacklinks('at://hub');
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await p).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('getPostLikes', () => {
  it('fails like a network error on a redirect', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stubConstellation(() => new Response(null, { status: 301, headers: { location: 'https://elsewhere.example/' } }));
    expect(await getPostLikes('at://post')).toEqual({ count: 0, dids: [] });
  });
});
