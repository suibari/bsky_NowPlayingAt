import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { REQUIRED_SCOPE, REQUIRED_SCOPES, missingScopes } from './oauthScope';

const OLD_SCOPE =
  'atproto blob:*/* repo:com.suibari.nowplayingat.config repo:com.suibari.nowplayingat.history repo:com.suibari.nowplayingat.playlist repo:com.suibari.nowplayingat.profile repo:com.suibari.nowplayingat.reaction repo:app.bsky.feed.post?action=create';

describe('missingScopes', () => {
  it('is empty when everything is granted, in any order', () => {
    expect(missingScopes(REQUIRED_SCOPE)).toEqual([]);
    expect(missingScopes([...REQUIRED_SCOPES].reverse().join('  '))).toEqual([]);
  });

  it('lists exactly the new scopes for a pre-cutover session', () => {
    expect(missingScopes(OLD_SCOPE)).toEqual([
      'repo:com.suibari.nowplayingat.share',
      'repo:fm.teal.feed.play',
      'repo:fm.teal.actor.status',
    ]);
  });

  it('treats a missing scope string as nothing granted', () => {
    expect(missingScopes(undefined)).toEqual([...REQUIRED_SCOPES]);
    expect(missingScopes('')).toEqual([...REQUIRED_SCOPES]);
  });

  it('ignores extra scopes', () => {
    expect(missingScopes(`${REQUIRED_SCOPE} transition:generic`)).toEqual([]);
  });
});

describe('client metadata', () => {
  it('publishes the same scope', () => {
    const meta = JSON.parse(readFileSync('static/client-metadata.json', 'utf8'));
    expect(meta.scope).toBe(REQUIRED_SCOPE);
  });
});
