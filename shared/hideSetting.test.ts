import { describe, expect, it } from 'vitest';
import { readRecordedHide, recordedHide } from './hideSetting';

describe('recordedHide', () => {
  it('tells a recorded choice from a missing one', () => {
    expect(recordedHide({ hideFromFeed: true })).toBe(true);
    expect(recordedHide({ hideFromFeed: false })).toBe(false);
    expect(recordedHide({ hubRef: 'x' })).toBeUndefined();
    expect(recordedHide(undefined)).toBeUndefined();
  });

  it('treats a hand-edited value of another type as hidden', () => {
    expect(recordedHide({ hideFromFeed: 'false' })).toBe(true);
    expect(recordedHide({ hideFromFeed: 0 })).toBe(true);
  });
});

describe('readRecordedHide', () => {
  const answer = (res: Response) => async () => res;

  it('reads the newest config record', async () => {
    const urls: string[] = [];
    const hide = await readRecordedHide('https://pds.example', 'did:plc:a', async (url) => {
      urls.push(String(url));
      return Response.json({ records: [{ value: { hideFromFeed: true } }] });
    });
    expect(hide).toBe(true);
    expect(urls).toEqual([
      'https://pds.example/xrpc/com.atproto.repo.listRecords?repo=did%3Aplc%3Aa&collection=com.suibari.nowplayingat.config&limit=1',
    ]);
  });

  it('distinguishes no record from an unreadable PDS', async () => {
    expect(await readRecordedHide('https://pds.example', 'did:plc:a', answer(Response.json({ records: [] })))).toBeUndefined();
    await expect(
      readRecordedHide('https://pds.example', 'did:plc:a', answer(new Response('', { status: 500 }))),
    ).rejects.toThrow('500');
  });
});
