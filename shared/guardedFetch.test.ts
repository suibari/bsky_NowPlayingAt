import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGuardedFetch, GuardedFetchError } from './guardedFetch';

type Call = { input: unknown; init?: RequestInit };

/** A fetch mock that records its calls and answers with `respond`. */
function mockFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchFn = (async (input: unknown, init?: RequestInit) => {
    const call = { input, init };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { calls, fetchFn };
}

/** A body streamed in `chunks` chunks of `size` bytes, without Content-Length. */
function streamed(chunks: number, size: number) {
  let sent = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent++ < chunks) controller.enqueue(new Uint8Array(size));
      else controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  return { body, wasCancelled: () => cancelled };
}

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof GuardedFetchError ? e.code : `other: ${e}`;
  }
  return 'resolved';
};

describe('guardedFetch', () => {
  afterEach(() => vi.useRealTimers());

  it('passes a plain response through, fully read', async () => {
    const { calls, fetchFn } = mockFetch(() => Response.json({ ok: 1 }, { headers: { 'x-a': 'b' } }));
    const res = await createGuardedFetch({ fetch: fetchFn })('https://pds.example.com/xrpc/x', {
      headers: { accept: 'application/json' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-a')).toBe('b');
    expect(await res.json()).toEqual({ ok: 1 });
    expect(calls[0].init?.redirect).toBe('manual');
    expect(calls[0].init?.headers).toEqual({ accept: 'application/json' });
  });

  it('keeps error statuses for the caller to handle', async () => {
    const { fetchFn } = mockFetch(() => new Response('nope', { status: 502 }));
    const res = await createGuardedFetch({ fetch: fetchFn })('https://pds.example.com/');
    expect(res.status).toBe(502);
    expect(await res.text()).toBe('nope');
  });

  it('keeps empty-body statuses valid', async () => {
    const { fetchFn } = mockFetch(() => new Response(null, { status: 204 }));
    expect((await createGuardedFetch({ fetch: fetchFn })('https://pds.example.com/')).status).toBe(204);
  });

  it.each([301, 302, 303, 307, 308])('refuses a %i redirect instead of following it', async (status) => {
    const { calls, fetchFn } = mockFetch(() =>
      new Response(null, { status, headers: { location: 'http://127.0.0.1/admin' } }));
    expect(await codeOf(createGuardedFetch({ fetch: fetchFn })('https://pds.example.com/'))).toBe('redirect');
    expect(calls).toHaveLength(1);
  });

  it('refuses an opaque manual redirect (browsers)', async () => {
    const opaque = new Response(null, { status: 200 });
    Object.defineProperty(opaque, 'type', { value: 'opaqueredirect' });
    const { fetchFn } = mockFetch(() => opaque);
    expect(await codeOf(createGuardedFetch({ fetch: fetchFn })('https://pds.example.com/'))).toBe('redirect');
  });

  it('followRedirects lets the platform follow, and still caps the final body', async () => {
    const { calls, fetchFn } = mockFetch(() =>
      new Response('', { headers: { 'content-length': String(2048) } }));
    const follow = createGuardedFetch({ fetch: fetchFn, followRedirects: true, maxBytes: 1024 });
    expect(await codeOf(follow('https://api.example.com/'))).toBe('too_large');
    expect(calls[0].init?.redirect).toBe('follow');
  });

  it('times out a server that never answers', async () => {
    const { calls, fetchFn } = mockFetch(({ init }) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
    }));
    const started = Date.now();
    expect(await codeOf(createGuardedFetch({ fetch: fetchFn, timeoutMs: 30 })('https://pds.example.com/'))).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(2000);
    expect(calls[0].init?.signal?.aborted).toBe(true);
  });

  it('times out a body that trickles in too slowly', async () => {
    // Like a real fetch, the body stream errors when the request signal aborts.
    const { fetchFn } = mockFetch(({ init }) => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1));
        init?.signal?.addEventListener('abort', () => controller.error(init.signal!.reason));
      },
    })));
    expect(await codeOf(createGuardedFetch({ fetch: fetchFn, timeoutMs: 30 })('https://pds.example.com/'))).toBe('timeout');
  });

  it('still honours the caller signal', async () => {
    const { fetchFn } = mockFetch(({ init }) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
    }));
    const caller = new AbortController();
    const p = createGuardedFetch({ fetch: fetchFn, timeoutMs: 10_000 })('https://pds.example.com/', { signal: caller.signal });
    caller.abort(new Error('caller gave up'));
    await expect(p).rejects.toThrow('caller gave up');
  });

  it('refuses a declared Content-Length over the cap without reading the body', async () => {
    const { body, wasCancelled } = streamed(1, 10);
    const { fetchFn } = mockFetch(() => new Response(body, { headers: { 'content-length': '1025' } }));
    expect(await codeOf(createGuardedFetch({ fetch: fetchFn, maxBytes: 1024 })('https://pds.example.com/'))).toBe('too_large');
    expect(wasCancelled()).toBe(true);
  });

  it('stops reading an undeclared body once it passes the cap', async () => {
    const { body, wasCancelled } = streamed(1000, 512);
    const { fetchFn } = mockFetch(() => new Response(body));
    expect(await codeOf(createGuardedFetch({ fetch: fetchFn, maxBytes: 1024 })('https://pds.example.com/'))).toBe('too_large');
    expect(wasCancelled()).toBe(true);
  });

  it('stops reading a body larger than its Content-Length claims', async () => {
    const { body } = streamed(10, 512);
    const { fetchFn } = mockFetch(() => new Response(body, { headers: { 'content-length': '10' } }));
    expect(await codeOf(createGuardedFetch({ fetch: fetchFn, maxBytes: 1024 })('https://pds.example.com/'))).toBe('too_large');
  });

  it('accepts a body exactly at the cap', async () => {
    const { body } = streamed(2, 512);
    const { fetchFn } = mockFetch(() => new Response(body));
    const res = await createGuardedFetch({ fetch: fetchFn, maxBytes: 1024 })('https://pds.example.com/');
    expect((await res.arrayBuffer()).byteLength).toBe(1024);
  });

  it('defaults to a 16 MiB cap', async () => {
    const { fetchFn } = mockFetch(() => new Response('', { headers: { 'content-length': String(16 * 1024 * 1024 + 1) } }));
    expect(await codeOf(createGuardedFetch({ fetch: fetchFn })('https://pds.example.com/'))).toBe('too_large');
  });

  it('uses the global fetch at call time when none is given', async () => {
    const stub = vi.fn(async () => Response.json({ via: 'global' }));
    vi.stubGlobal('fetch', stub);
    try {
      const res = await createGuardedFetch()('https://pds.example.com/');
      expect(await res.json()).toEqual({ via: 'global' });
      expect(stub).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
