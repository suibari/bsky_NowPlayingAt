import { beforeEach, describe, expect, it, vi } from 'vitest';

const SHOWN = 'did:plc:shown';
const HIDDEN = 'did:plc:hidden';
const getHiddenFromFeedDids = vi.fn<() => Promise<string[]>>();

vi.mock('./db.js', () => ({ getHiddenFromFeedDids }));
vi.mock('./constellation.js', () => ({ getBacklinks: async () => [{ did: SHOWN }, { did: HIDDEN }] }));
vi.mock('./genres.js', () => ({
  getGenreCache: async () => ({ genresFor: () => [] }),
  fillGenres: vi.fn(),
  pickArtistsToFill: vi.fn(),
}));
vi.mock('./genreSource.js', () => ({ genreSource: {} }));
vi.mock('./ollama.js', () => ({ normalizeGenres: vi.fn() }));
vi.mock('./atproto.js', () => ({
  getPdsEndpoint: async () => 'https://pds.example',
  publicAgent: {
    app: {
      bsky: {
        actor: {
          getProfiles: async ({ actors }: { actors: string[] }) => ({
            data: { profiles: actors.map((did) => ({ did, handle: did.slice(8) })) },
          }),
        },
      },
    },
  },
}));
vi.mock('../../shared/plays.js', async (original) => ({
  ...(await original<typeof import('../../shared/plays.js')>()),
  // One play per user; the list function carries the DID through the URI.
  listPlays: async (list: (c: string, o: object) => Promise<{ records: { uri: string }[] }>) => {
    const { records } = await list('play', { limit: 1 });
    return {
      plays: records.map((r) => ({
        uri: r.uri, cid: 'cid', track: 'Song', artist: 'Artist', postedAt: new Date().toISOString(),
      })),
    };
  },
}));
vi.mock('@atproto/api', () => ({
  Agent: class {
    com = {
      atproto: {
        repo: {
          listRecords: async ({ repo, collection }: { repo: string; collection: string }) => ({
            data: {
              records: [{
                uri: `at://${repo}/${collection}/1`,
                cid: 'cid',
                value: {
                  createdAt: new Date().toISOString(),
                  kind: 'track', track: 'Song', artist: 'Artist', emoji: '👍',
                  name: 'Mix', tracks: [{}], isDefault: false,
                },
              }],
            },
          }),
        },
      },
    };
  },
}));

const { getHotContent } = await import('./bsky.js');

const typesOf = (timeline: any[], did: string) =>
  timeline.filter((i) => i.author.did === did).map((i) => i.type).sort();

describe('getHotContent timeline', () => {
  beforeEach(() => {
    getHiddenFromFeedDids.mockReset();
  });

  it('leaves out every item of users who hide themselves from feeds', async () => {
    getHiddenFromFeedDids.mockResolvedValue([HIDDEN]);
    const { timeline } = await getHotContent();
    expect(typesOf(timeline, HIDDEN)).toEqual([]);
    expect(typesOf(timeline, SHOWN)).toEqual(['history', 'playlist', 'reaction']);
  });

  it('includes everyone when nobody hides', async () => {
    getHiddenFromFeedDids.mockResolvedValue([]);
    const { timeline } = await getHotContent();
    expect(typesOf(timeline, HIDDEN)).toEqual(['history', 'playlist', 'reaction']);
  });

  it('fails instead of publishing when the setting cannot be read', async () => {
    getHiddenFromFeedDids.mockRejectedValue(new Error('db down'));
    await expect(getHotContent()).rejects.toThrow('db down');
  });
});
