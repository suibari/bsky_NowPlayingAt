// "Hide my listening history from feeds and live", kept in the user's own
// com.suibari.nowplayingat.config record as `hideFromFeed`.
//
// The record is the source of truth. Its absence means "not moved yet": the
// old value is then still in the database (sessions.hide_from_feed). Readers
// outside this service only see the record, so they must not treat a missing
// field as "shown".

export const NSID_CONFIG = 'com.suibari.nowplayingat.config';

/** Config record value, as far as this setting is concerned. */
export interface HideSettingRecord {
  hideFromFeed?: boolean;
}

/**
 * The recorded choice, or undefined when the field was never written. Users may
 * edit the record by hand, so anything other than `false` counts as hidden.
 */
export function recordedHide(value: unknown): boolean | undefined {
  const hide = (value as HideSettingRecord | undefined)?.hideFromFeed as unknown;
  if (hide === undefined || hide === null) return undefined;
  return hide !== false;
}

/**
 * Read the recorded choice from a user's PDS (public, no auth). Throws when the
 * PDS cannot be read, so callers never mistake an outage for "not recorded".
 */
export async function readRecordedHide(
  pds: string,
  did: string,
  fetchFn: typeof fetch = fetch,
): Promise<boolean | undefined> {
  const url = new URL('/xrpc/com.atproto.repo.listRecords', pds);
  url.search = new URLSearchParams({ repo: did, collection: NSID_CONFIG, limit: '1' }).toString();
  const res = await fetchFn(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`could not read the config record: ${res.status}`);
  const data = (await res.json()) as { records?: { value: unknown }[] };
  return recordedHide(data.records?.[0]?.value);
}
