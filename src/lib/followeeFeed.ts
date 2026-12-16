// "みんなのなうぷれ" realtime feed: one card per run of plays by the same user,
// with the people the viewer follows lifted to the top.

/** Cards lifted above the rest; more would push everyone else out of sight. */
export const MAX_FOLLOWEE_CARDS = 6;
/** A group card shows at most 9 covers. */
const MAX_GROUP_ITEMS = 9;
/** app.bsky.graph.getRelationships takes at most 30 `others`. */
const RELATIONSHIPS_MAX = 30;

/** Merge consecutive plays by the same user (2 or more) into one `__group` card. */
export function groupTimeline(items: any[]): any[] {
  const result: any[] = [];
  let i = 0;
  while (i < items.length) {
    const item = items[i];
    let j = i + 1;
    if (item.type === 'history') {
      while (j < items.length && items[j].type === 'history' && items[j].author.did === item.author.did) j++;
    }
    result.push(
      j - i >= 2
        ? { type: '__group', items: items.slice(i, j).slice(0, MAX_GROUP_ITEMS), author: item.author }
        : item,
    );
    i = j;
  }
  return result;
}

/**
 * Lift each followee's newest play card out of the feed. One card per person,
 * so a heavy listener does not fill the section; everything else keeps its
 * order in `others`. `cards` must be newest first.
 */
export function liftFollowees(
  cards: any[],
  followees: ReadonlySet<string>,
  max = MAX_FOLLOWEE_CARDS,
): { following: any[]; others: any[] } {
  const following: any[] = [];
  const others: any[] = [];
  const lifted = new Set<string>();
  for (const card of cards) {
    const did = card.author?.did;
    const isPlay = card.type === 'history' || card.type === '__group';
    if (isPlay && followees.has(did) && !lifted.has(did) && following.length < max) {
      lifted.add(did);
      following.push(card);
    } else {
      others.push(card);
    }
  }
  return { following, others };
}

type GetRelationships = (params: {
  actor: string;
  others: string[];
}) => Promise<{ data: { relationships: unknown[] } }>;

/**
 * Which of `dids` the viewer follows. Asks about the given people instead of
 * listing every follow, so it does not depend on how many the viewer has.
 */
export async function followedAmong(
  getRelationships: GetRelationships,
  viewer: string,
  dids: Iterable<string>,
): Promise<Set<string>> {
  const others = [...new Set(dids)].filter((did) => did !== viewer);
  const chunks: string[][] = [];
  for (let i = 0; i < others.length; i += RELATIONSHIPS_MAX) chunks.push(others.slice(i, i + RELATIONSHIPS_MAX));
  const pages = await Promise.all(chunks.map((chunk) => getRelationships({ actor: viewer, others: chunk })));
  const followed = new Set<string>();
  for (const { data } of pages) {
    for (const r of data.relationships as { did?: string; following?: string }[]) {
      if (r.did && r.following) followed.add(r.did);
    }
  }
  return followed;
}
