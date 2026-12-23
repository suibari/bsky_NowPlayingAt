import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { Agent } from '@atproto/api';
import { getSessionDid } from '$lib/server/session';
import { createSessionOAuthClient, restoreOAuthSession } from '$lib/server/oauth';
import { configRepo, ensureConfigRecord } from '$lib/server/configRecord';
import { getSession } from '$lib/server/db';

const NSID_PLAYLIST = 'com.suibari.nowplayingat.playlist';

// Called each time a signed-in user opens the site. Also moves the hide setting
// from the database into the record for users who set it before it lived there.
export const POST: RequestHandler = async (event) => {
  const did = await getSessionDid(event);
  if (!did) throw error(401, 'Unauthorized');

  const oauthClient = await createSessionOAuthClient(event.url.origin, did);
  const session = await restoreOAuthSession(oauthClient, did, event);
  const agent = new Agent(session);

  try {
    const created = await ensureConfigRecord(configRepo(agent, did), async () => {
      try {
        return (await getSession(did))?.hide_from_feed;
      } catch (e) {
        console.error('[config] could not read the saved hide setting for', did, e);
        return undefined;
      }
    });
    if (created) {
      // Tag the auto-created favorites so timeline filters can identify it reliably.
      await agent.com.atproto.repo.createRecord({
        repo: did,
        collection: NSID_PLAYLIST,
        record: {
          $type: NSID_PLAYLIST,
          name: 'お気に入り',
          tracks: [],
          createdAt: new Date().toISOString(),
          isDefault: true,
        },
      });
    }
  } catch (e) {
    console.warn('ensureConfig failed:', e);
  }

  return json({ ok: true });
};
