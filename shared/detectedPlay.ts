import { ComAtprotoRepoGetRecord, type Agent } from '@atproto/api';
import { isOwnClientAgent } from './plays';
import { NSID_TEAL_PLAY, type StrongRef, type TealPlayRecord } from './teal';

const GET_RECORD_TIMEOUT_MS = 10_000;
const RECORD_KEY = /^(?!\.{1,2}$)[a-zA-Z0-9._~:-]{1,512}$/;

export function detectedPlayKey(did: string, uri: string): string | null {
  const prefix = `at://${did}/${NSID_TEAL_PLAY}/`;
  const rkey = uri.slice(prefix.length);
  return uri.startsWith(prefix) && RECORD_KEY.test(rkey) ? rkey : null;
}

export async function readDetectedPlay(
  repo: Pick<Agent['com']['atproto']['repo'], 'getRecord'>,
  did: string,
  rkey: string,
  ref: StrongRef,
): Promise<(StrongRef & { value: TealPlayRecord }) | 'record_missing' | null> {
  let data: ComAtprotoRepoGetRecord.OutputSchema;
  try {
    ({ data } = await repo.getRecord(
      { repo: did, collection: NSID_TEAL_PLAY, rkey },
      { signal: AbortSignal.timeout(GET_RECORD_TIMEOUT_MS) },
    ));
  } catch (e) {
    // The play was deleted (or never existed) by the time we looked it up.
    if (e instanceof ComAtprotoRepoGetRecord.RecordNotFoundError) return 'record_missing';
    throw e;
  }
  if (data.uri !== ref.uri || data.cid !== ref.cid) return null;
  const value = data.value as unknown as TealPlayRecord;
  if (
    value?.$type !== NSID_TEAL_PLAY ||
    typeof value.trackName !== 'string' ||
    !value.trackName.trim() ||
    isOwnClientAgent(typeof value.submissionClientAgent === 'string' ? value.submissionClientAgent : undefined)
  ) return null;
  return { uri: data.uri, cid: data.cid, value };
}
