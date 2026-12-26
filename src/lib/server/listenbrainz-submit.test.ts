import type { Agent } from '@atproto/api';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from '../../routes/1/submit-listens/+server';
import { getSession, type UserSession } from './db';
import { agentFor, lookupToken, touchInBackground } from './listenbrainz';

vi.mock('$lib/server/db', () => ({ getSession: vi.fn(), setLastScrobbleKey: vi.fn() }));
vi.mock('$lib/server/autoPost', () => ({ maybeAutoPost: vi.fn() }));
vi.mock('$lib/server/listenbrainz', () => ({
  agentFor: vi.fn(), lookupToken: vi.fn(), touchInBackground: vi.fn(),
  lbJson: (body: unknown) => Response.json(body),
}));

const did = 'did:plc:synthetic';
const token = { did, created_at: '2026-12-06T00:00:00Z', last_used_at: null, tokenHash: 'synthetic-hash' };
const trackName = 'synthetic-track';
const listen = {
  listen_type: 'single',
  payload: [{ listened_at: 1796515200, track_metadata: { artist_name: 'Synthetic artist', track_name: trackName } }],
};

function event() {
  const request = new Request('https://nowplaying.example.invalid/1/submit-listens', {
    method: 'POST',
    headers: { Authorization: 'Token synthetic', 'Content-Type': 'application/json' },
    body: JSON.stringify(listen),
  });
  return { request } as Parameters<typeof POST>[0];
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(lookupToken).mockResolvedValue(token);
});

it('requires a matching live OAuth session before acknowledging a duplicate or touching the token', async () => {
  vi.mocked(agentFor).mockResolvedValue(new Response(null, { status: 401 }));
  const requestEvent = event();
  expect((await POST(requestEvent)).status).toBe(401);
  expect(agentFor).toHaveBeenCalledWith(requestEvent, did);
  expect(touchInBackground).not.toHaveBeenCalled();
  expect(getSession).not.toHaveBeenCalled();
});

it('acknowledges the duplicate after restoration without submitting it to the PDS again', async () => {
  const repo = { createRecord: vi.fn() };
  vi.mocked(agentFor).mockResolvedValue({ com: { atproto: { repo } } } as unknown as Agent);
  vi.mocked(getSession).mockResolvedValue({ last_scrobble_key: `Synthetic artist::${trackName}::1796515200` } as UserSession);
  const requestEvent = event();
  expect((await POST(requestEvent)).status).toBe(200);
  expect(touchInBackground).toHaveBeenCalledWith(requestEvent, token);
  expect(repo.createRecord).not.toHaveBeenCalled();
});
