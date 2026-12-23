import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { Agent } from '@atproto/api';
import { getSessionDid } from '$lib/server/session';
import { createSessionOAuthClient, restoreOAuthSession } from '$lib/server/oauth';
import { createPlay, deletePlay, PlayDeleteError } from '$lib/server/plays';
import { NSID_LEGACY_HISTORY } from '$shared/plays';

// Manual record from search: a teal play plus a share holding the links,
// artwork, comment and (when posted) the Bluesky post.
export const POST: RequestHandler = async (event) => {
  const did = await getSessionDid(event);
  if (!did) throw error(401, 'Unauthorized');

  const { imgBlob, ...track } = await event.request.json();
  if (!track.title || !track.artist) throw error(400, 'title and artist required');

  const oauthClient = await createSessionOAuthClient(event.url.origin, did);
  const session = await restoreOAuthSession(oauthClient, did, event);
  const agent = new Agent(session);

  const created = await createPlay(
    agent,
    did,
    {
      track: track.title,
      artist: track.artist,
      album: track.album,
      originUri: track.trackUri || undefined,
      playedAt: new Date(),
      agentNote: `manual; via ${track.provider ?? 'search'}`,
    },
    {
      postUri: track.postUri,
      comment: track.comment,
      links: { spotify: track.spotifyUrl, youtube: track.youtubeMusicUrl },
      img: track.artworkUrl,
      imgBlob,
    },
  );
  if (created.shareError) console.warn('[history] share record failed:', created.shareError);

  return json({
    uri: created.play.uri,
    cid: created.play.cid,
    shareUri: created.share?.uri,
    warnings: created.shareError ? [`share: ${created.shareError}`] : undefined,
  });
};

// Body: { uri } for any play (teal or legacy), or the old { rkey } for legacy history.
export const DELETE: RequestHandler = async (event) => {
  const did = await getSessionDid(event);
  if (!did) throw error(401, 'Unauthorized');

  const body = await event.request.json();
  const uri: string | undefined =
    body.uri ?? (body.rkey ? `at://${did}/${NSID_LEGACY_HISTORY}/${body.rkey}` : undefined);
  if (!uri) throw error(400, 'uri required');

  const oauthClient = await createSessionOAuthClient(event.url.origin, did);
  const session = await restoreOAuthSession(oauthClient, did, event);
  const agent = new Agent(session);

  try {
    await deletePlay(agent, did, uri);
  } catch (e) {
    if (e instanceof PlayDeleteError) throw error(400, e.message);
    throw e;
  }
  return json({ ok: true });
};
