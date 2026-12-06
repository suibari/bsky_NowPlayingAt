# Verification: add-teal-play-layer

Run on 2026-12-06 against the local dev server (`vite dev`, http://127.0.0.1:5173)
signed in through the loopback client with the new scope
(migrate-history-to-teal 1.1). Real PDS: the maintainer's own account
(`did:plc:uixgxpiqf4i63p6rgpu7ytmx`, PDS `verpa.us-west.host.bsky.network`).
Every record created here was deleted again.

## teal play: manual record → display → reaction → delete (3.1, 3.2, 6.1)

1. `POST /api/history` with a song from search plus a comment and a Spotify link.
   - Result: `{uri: …/fm.teal.feed.play/3n3y6z2m3aszb, shareUri: …/com.suibari.nowplayingat.share/3n3y6z3r2xg2s}`.
   - `getRecord` on the PDS:
     - The play has `trackName`, `artists[].artistName`, `releaseName`, `playedTime` and `submissionClientAgent = nowplayingat/2 (+https://nowplayingat.suibari.com; manual; via verification)`.
     - The share has `subject = {uri, cid}` of that play, plus the `comment`, `links.spotify` and `createdAt`.
2. Profile → 履歴 (signed in): the card is shown under 2026-12-06 with the comment. The artwork comes through `/api/artwork`; the play itself has no image.
3. `POST /api/reaction`, then `GET /api/reaction?subjectUri=…`: the reaction record is created and read back. The UI uses the song (trackUri or the songKey) as the reaction subject, which teal does not change. Removed with `DELETE /api/reaction`.
4. `DELETE /api/history {uri: <play uri>}` → `{ok: true}`. `getRecord` on the play, the share and the reaction all return `RecordNotFound`.

## Legacy history: display → delete (3.2, 6.1)

1. One `com.suibari.nowplayingat.history` record was created through a temporary dev-only route. The route was removed afterwards and never committed.
2. Profile → 履歴: the record is shown with its comment, merged into the list.
3. `DELETE /api/history {uri: <history uri>}` → `{ok: true}`; `getRecord` returns `RecordNotFound`.
4. `DELETE /api/history {uri: at://<did>/app.bsky.feed.post/…}` → 400 `unsupported collection`.

## Auto-post recording (3.3)

- `POST /api/auto-post` with `skipPost: true`:
  - One `fm.teal.feed.play` is created, with `submissionClientAgent … (…; auto-post)`.
  - No share is created.
  - The play was deleted afterwards.
- `skipPost: false`, run with the maintainer's go-ahead:
  - The Bluesky post `…/app.bsky.feed.post/3n3y7bfi3sd2k` is created.
  - One play is created.
  - One share is created with `subject` pointing at that play, plus `postUri` and the resolved `img`.
  - The play and the share were deleted through `DELETE /api/history`.
  - The post could not be deleted by the app, because the OAuth scope only grants `app.bsky.feed.post?action=create`. The maintainer deleted it by hand.

## Stats scan (4.4, 5.4)

Dry runs without pushing to KV:
- Legacy total 42,132, against 42,131 `totalPlays` in production; the one-record difference is a new play between the two scans.
- Adding teal plays (other clients included) raises the total to 73,119.
- Genre cache:
  - The first scan seeded 3,312 artists from the legacy genres.
  - The second scan counted teal plays too (genre total 88,771 → 91,901).
