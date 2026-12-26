import { afterEach, expect, it, vi } from 'vitest';
import { touchScrobbleToken } from './db';

vi.mock('$env/dynamic/private', () => ({
  env: { POSTGREST_URL: 'https://db.example.invalid', CF_CLIENT_ID: 'synthetic-id', CF_CLIENT_SECRET: 'synthetic-credential' },
}));

afterEach(() => vi.unstubAllGlobals());

it('limits usage updates to the matching token generation and its owner', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);
  const did = 'did:plc:synthetic';
  const now = Date.parse('2026-12-06T00:00:00Z');
  await touchScrobbleToken({ did, created_at: new Date(now).toISOString(), last_used_at: null }, 'synthetic-hash', now);
  expect(fetch).toHaveBeenCalledOnce();
  const [url, init] = fetch.mock.calls[0];
  const params = new URL(url).searchParams;
  expect(params.get('did')).toBe(`eq.${did}`);
  expect(params.get('token_hash')).toBe('eq.synthetic-hash');
  expect(init.method).toBe('PATCH');
});
