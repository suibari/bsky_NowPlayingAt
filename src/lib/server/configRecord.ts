import type { Agent } from '@atproto/api';
import { NSID_CONFIG, recordedHide } from '$shared/hideSetting';

// Writes to the user's config record. Every write is conditional on the record
// not having changed since it was read (swapRecord): opening the site and
// saving the settings can overlap, and the older value must not win.

const HUB_DID = 'did:plc:uixgxpiqf4i63p6rgpu7ytmx';
const HUB_REF = `at://${HUB_DID}/app.bsky.actor.profile/self`;
/**
 * Key for new records (older ones have a TID). A fixed key lets two concurrent
 * first writes collide instead of leaving two records, and it sorts first in
 * listRecords, which is where every reader looks.
 */
const NEW_RKEY = 'self';
const ATTEMPTS = 3;

export interface ConfigRepo {
  latest(): Promise<{ rkey: string; cid: string; value: Record<string, unknown> } | undefined>;
  /** False when the record is no longer `swap` (null: when it already exists). */
  put(rkey: string, record: Record<string, unknown>, swap: string | null): Promise<boolean>;
}

export function configRepo(agent: Agent, did: string): ConfigRepo {
  return {
    async latest() {
      const { data } = await agent.com.atproto.repo.listRecords({ repo: did, collection: NSID_CONFIG, limit: 1 });
      const record = data.records[0];
      return record && {
        rkey: record.uri.split('/').pop()!,
        cid: record.cid,
        value: record.value as Record<string, unknown>,
      };
    },
    async put(rkey, record, swapRecord) {
      try {
        await agent.com.atproto.repo.putRecord({ repo: did, collection: NSID_CONFIG, rkey, record, swapRecord });
        return true;
      } catch (e) {
        if ((e as { error?: string })?.error === 'InvalidSwap') return false;
        throw e;
      }
    },
  };
}

function merged(
  current: Record<string, unknown> | undefined,
  hide: boolean | undefined,
  now: string,
): Record<string, unknown> {
  return {
    ...current,
    $type: NSID_CONFIG,
    hubRef: HUB_REF,
    createdAt: current?.createdAt ?? current?.updatedAt ?? now,
    updatedAt: now,
    ...(hide === undefined ? {} : { hideFromFeed: hide }),
  };
}

/** Record the user's choice. Throws when it could not be written. */
export async function writeHide(repo: ConfigRepo, hide: boolean): Promise<void> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const current = await repo.latest();
    if (current?.value.hideFromFeed === hide) return;
    const record = merged(current?.value, hide, new Date().toISOString());
    if (await repo.put(current?.rkey ?? NEW_RKEY, record, current?.cid ?? null)) return;
  }
  throw new Error('the config record kept changing');
}

/**
 * Make sure the record exists, points at the hub and states the choice. A
 * choice that is already recorded is left alone; a missing one is copied from
 * the database, and left missing when the database has no answer.
 * Returns true when this call created the record.
 */
export async function ensureConfigRecord(
  repo: ConfigRepo,
  savedHide: () => Promise<boolean | undefined>,
): Promise<boolean> {
  const current = await repo.latest();
  const missing = recordedHide(current?.value) === undefined;
  const hide = missing ? await savedHide() : undefined;
  if (current && current.value.hubRef === HUB_REF && hide === undefined) return false;
  const record = merged(current?.value, hide, new Date().toISOString());
  // Lost to a concurrent write: that one is newer, and the next visit checks again.
  const written = await repo.put(current?.rkey ?? NEW_RKEY, record, current?.cid ?? null);
  return written && !current;
}
