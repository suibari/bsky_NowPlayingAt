import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiFetch } from './apiFetch';
import { GuardedFetchError } from '../../shared/guardedFetch';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('createApiFetch (Bearer requests to the Workers API)', () => {
  it('refuses a redirect instead of sending the secret on', async () => {
    const stub = vi.fn(async () => new Response(null, { status: 307, headers: { location: 'https://attacker.example/' } }));
    vi.stubGlobal('fetch', stub);
    const p = createApiFetch(60_000)('https://api.example/api/cache', {
      method: 'PUT',
      headers: { Authorization: 'Bearer s3cret' },
      body: '{}',
    });
    await expect(p).rejects.toMatchObject({ code: 'redirect' });
    expect(stub).toHaveBeenCalledOnce();
    expect((stub.mock.calls[0] as unknown as [string, RequestInit])[1].redirect).toBe('manual');
  });

  it('times out an endpoint that never answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('fetch', vi.fn((_input: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
    })));
    const p = createApiFetch(60_000)('https://api.example/api/auto-post', { method: 'POST' });
    const settled = p.catch((e) => e);
    await vi.advanceTimersByTimeAsync(60_000);
    const e = await settled;
    expect(e).toBeInstanceOf(GuardedFetchError);
    expect(e.code).toBe('timeout');
  });
});
