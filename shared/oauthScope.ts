// The OAuth scope the app asks for, shared by the production client, the
// loopback (dev) client, the login route and the re-authorization check.
//
// Keep static/client-metadata.json's "scope" in sync with REQUIRED_SCOPE
// (shared/oauthScope.test.ts checks it).

const REPO_COLLECTIONS = [
  'com.suibari.nowplayingat.config',
  'com.suibari.nowplayingat.history',
  'com.suibari.nowplayingat.playlist',
  'com.suibari.nowplayingat.profile',
  'com.suibari.nowplayingat.reaction',
  'com.suibari.nowplayingat.share',
  'fm.teal.feed.play',
  'fm.teal.actor.status',
] as const;

export const REQUIRED_SCOPES: readonly string[] = [
  'atproto',
  'blob:*/*',
  ...REPO_COLLECTIONS.map((c) => `repo:${c}`),
  'repo:app.bsky.feed.post?action=create',
];

export const REQUIRED_SCOPE = REQUIRED_SCOPES.join(' ');

/**
 * Required scopes absent from `granted` (a space-separated scope string as
 * stored in the session's tokenSet). Compared as exact tokens: a broader grant
 * such as `repo:*` is not recognized and would ask for re-authorization, which
 * is the safe direction.
 */
export function missingScopes(granted: string | undefined | null): string[] {
  const have = new Set((granted ?? '').split(/\s+/).filter(Boolean));
  return REQUIRED_SCOPES.filter((s) => !have.has(s));
}
