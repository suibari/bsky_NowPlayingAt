import { describe, expect, it } from 'vitest';
import { configRepo, ensureConfigRecord, writeHide, type ConfigRepo } from './configRecord';

const HUB = 'at://did:plc:uixgxpiqf4i63p6rgpu7ytmx/app.bsky.actor.profile/self';
type Stored = { rkey: string; cid: string; value: Record<string, unknown> };

/** One config record with PDS swap semantics. `race` runs once, between the read and the write. */
function fakeRepo(value?: Record<string, unknown>, race?: (repo: ConfigRepo) => Promise<unknown>) {
  const state: { record?: Stored; puts: number } = {
    record: value && { rkey: '3oldtid', cid: 'cid0', value },
    puts: 0,
  };
  const repo: ConfigRepo = {
    latest: async () => state.record,
    async put(rkey, record, swap) {
      const run = race;
      race = undefined;
      await run?.(repo);
      if ((state.record?.cid ?? null) !== swap) return false;
      state.record = { rkey, cid: `cid${++state.puts}`, value: record };
      return true;
    },
  };
  return { state, repo };
}

const saved = (hide: boolean | undefined) => async () => hide;

describe('ensureConfigRecord', () => {
  it.each([true, false])('copies the saved setting (%s) into an existing record', async (hide) => {
    const { state, repo } = fakeRepo({ hubRef: HUB, createdAt: '2026-01-01T00:00:00Z', extra: 1 });
    expect(await ensureConfigRecord(repo, saved(hide))).toBe(false);
    expect(state.record).toMatchObject({
      rkey: '3oldtid',
      value: { hubRef: HUB, createdAt: '2026-01-01T00:00:00Z', extra: 1, hideFromFeed: hide },
    });
  });

  it('never overwrites a recorded choice, nor reads the database for it', async () => {
    const { state, repo } = fakeRepo({ hubRef: HUB, hideFromFeed: true });
    await ensureConfigRecord(repo, async () => {
      throw new Error('should not be read');
    });
    expect(state.puts).toBe(0);
  });

  it('keeps the recorded choice when only the hub reference is repaired', async () => {
    const { state, repo } = fakeRepo({ hubRef: 'old', hideFromFeed: true });
    await ensureConfigRecord(repo, saved(false));
    expect(state.record!.value).toMatchObject({ hubRef: HUB, hideFromFeed: true });
  });

  it('leaves the field out when the saved setting is unknown', async () => {
    const { state, repo } = fakeRepo({ hubRef: HUB });
    await ensureConfigRecord(repo, saved(undefined));
    expect(state.puts).toBe(0);
    const fresh = fakeRepo();
    expect(await ensureConfigRecord(fresh.repo, saved(undefined))).toBe(true);
    expect(fresh.state.record!.value).not.toHaveProperty('hideFromFeed');
  });

  it.each([{ hubRef: HUB }, undefined])('does not undo a choice saved meanwhile (record: %o)', async (value) => {
    const { state, repo } = fakeRepo(value, (r) => writeHide(r, true));
    expect(await ensureConfigRecord(repo, saved(false))).toBe(false);
    expect(state.record!.value.hideFromFeed).toBe(true);
  });
});

describe('writeHide', () => {
  it('creates the record when there is none', async () => {
    const { state, repo } = fakeRepo();
    await writeHide(repo, true);
    expect(state.record).toMatchObject({ rkey: 'self', value: { hubRef: HUB, hideFromFeed: true } });
  });

  it('writes again over a concurrent change', async () => {
    const { state, repo } = fakeRepo({ hubRef: HUB }, (r) => ensureConfigRecord(r, saved(false)));
    await writeHide(repo, true);
    expect(state.record!.value.hideFromFeed).toBe(true);
  });

  it('writes nothing when the choice is already recorded', async () => {
    const { state, repo } = fakeRepo({ hubRef: HUB, hideFromFeed: true });
    await writeHide(repo, true);
    expect(state.puts).toBe(0);
  });
});

describe('configRepo', () => {
  const agent = (error: unknown) =>
    ({ com: { atproto: { repo: { putRecord: async () => { throw error; } } } } }) as any;

  it('reports a lost swap, and throws anything else', async () => {
    const lost = Object.assign(new Error('swap'), { error: 'InvalidSwap' });
    expect(await configRepo(agent(lost), 'did:plc:a').put('self', {}, null)).toBe(false);
    await expect(configRepo(agent(new Error('down')), 'did:plc:a').put('self', {}, null)).rejects.toThrow('down');
  });
});
