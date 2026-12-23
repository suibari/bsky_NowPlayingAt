import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { Agent } from '@atproto/api';
import { getSessionDid } from '$lib/server/session';
import { createSessionOAuthClient, restoreOAuthSession } from '$lib/server/oauth';
import { getPdsEndpoint } from '$shared/pdsEndpoint';
import { guardedFetch } from '$shared/guardedFetch';

const NSID_REACTION = 'com.suibari.nowplayingat.reaction';

// GET: check if user has reacted to a specific subject
export const GET: RequestHandler = async (event) => {
  const did = await getSessionDid(event);
  if (!did) return json(null);

  const subjectUri = event.url.searchParams.get('subjectUri');
  if (!subjectUri) throw error(400, 'subjectUri required');

  const pds = await getPdsEndpoint(did);
  if (!pds) return json(null);

  // A checked origin; requests go through the guarded fetch (timeout, no
  // redirects, capped response size).
  const pdsAgent = new Agent({ service: pds, fetch: guardedFetch });
  const res = await pdsAgent.com.atproto.repo.listRecords({
    repo: did,
    collection: NSID_REACTION,
    limit: 100,
  });

  const match = res.data.records.find((r: any) => r.value.subjectUri === subjectUri);
  if (!match) return json(null);
  return json({ uri: match.uri, value: match.value });
};

export const POST: RequestHandler = async (event) => {
  const did = await getSessionDid(event);
  if (!did) throw error(401, 'Unauthorized');

  const opts = await event.request.json();
  if (!opts.subjectUri) throw error(400, 'subjectUri required');

  const oauthClient = await createSessionOAuthClient(event.url.origin, did);
  const session = await restoreOAuthSession(oauthClient, did, event);
  const agent = new Agent(session);

  const record: any = {
    $type: NSID_REACTION,
    subjectUri: opts.subjectUri,
    emoji: opts.emoji,
    createdAt: new Date().toISOString(),
  };

  if (opts.track) {
    record.kind = 'track';
    record.provider = opts.track.provider;
    record.track = opts.track.title;
    record.artist = opts.track.artist;
    record.album = opts.track.album;
    record.img = opts.track.artworkUrl;
    record.links = { spotify: opts.track.spotifyUrl, youtube: opts.track.youtubeMusicUrl };
  } else if (opts.playlist) {
    record.kind = 'playlist';
    record.playlist = {
      uri: opts.subjectUri,
      title: opts.playlist.record.name,
      author: opts.playlist.author,
    };
  }

  const res = await agent.com.atproto.repo.createRecord({
    repo: did,
    collection: NSID_REACTION,
    record: record as any,
  });
  return json(res.data);
};

export const DELETE: RequestHandler = async (event) => {
  const did = await getSessionDid(event);
  if (!did) throw error(401, 'Unauthorized');

  const { rkey } = await event.request.json();

  const oauthClient = await createSessionOAuthClient(event.url.origin, did);
  const session = await restoreOAuthSession(oauthClient, did, event);
  const agent = new Agent(session);

  await agent.com.atproto.repo.deleteRecord({
    repo: did,
    collection: NSID_REACTION,
    rkey,
  });
  return json({ ok: true });
};
