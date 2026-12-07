import { ComAtprotoRepoGetRecord } from '@atproto/api';
import { expect, it, vi } from 'vitest';
import { detectedPlayKey, readDetectedPlay } from './detectedPlay';
import { NSID_TEAL_PLAY } from './teal';

const did = 'did:plc:synthetic';
const rkey = '3ldzpn6azvz23';
const ref = { uri: `at://${did}/${NSID_TEAL_PLAY}/${rkey}`, cid: 'synthetic-cid' };
const value = { $type: NSID_TEAL_PLAY, trackName: 'Synthetic track' };

it('accepts only a single record key in the requested repo and collection', () => {
  expect(detectedPlayKey(did, ref.uri)).toBe(rkey);
  expect(detectedPlayKey('did:plc:other', ref.uri)).toBeNull();
  expect(detectedPlayKey(did, `${ref.uri}/other`)).toBeNull();
});

it('uses the PDS record for a matching URI and CID', async () => {
  const getRecord = vi.fn().mockResolvedValue({ data: { ...ref, value } });
  await expect(readDetectedPlay({ getRecord }, did, rkey, ref)).resolves.toEqual({ ...ref, value });
  expect(getRecord).toHaveBeenCalledOnce();
  expect(getRecord).toHaveBeenCalledWith(
    { repo: did, collection: NSID_TEAL_PLAY, rkey },
    { signal: expect.any(AbortSignal) },
  );
});

it('skips absent CIDs, mismatched references, and records written by this app', async () => {
  for (const data of [
    { ...ref, cid: undefined, value },
    { ...ref, cid: 'older-cid', value },
    { ...ref, uri: `${ref.uri}2`, value },
    { ...ref, value: { ...value, submissionClientAgent: 'nowplayingat/1 (+https://nowplayingat.suibari.com)' } },
  ]) {
    const getRecord = vi.fn().mockResolvedValue({ data });
    await expect(readDetectedPlay({ getRecord }, did, rkey, ref)).resolves.toBeNull();
  }
});

it('reports a record the PDS no longer has as missing', async () => {
  const notFound = new ComAtprotoRepoGetRecord.RecordNotFoundError(
    Object.assign(new Error('Could not locate record'), { status: 400, error: 'RecordNotFound' }) as never,
  );
  const getRecord = vi.fn().mockRejectedValue(notFound);
  await expect(readDetectedPlay({ getRecord }, did, rkey, ref)).resolves.toBe('record_missing');
});

it('propagates other PDS errors', async () => {
  const getRecord = vi.fn().mockRejectedValue(new Error('upstream failure'));
  await expect(readDetectedPlay({ getRecord }, did, rkey, ref)).rejects.toThrow('upstream failure');
});
