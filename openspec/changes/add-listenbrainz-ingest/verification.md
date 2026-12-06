# Verification: add-listenbrainz-ingest

Run on 2026-12-06 against the local dev server (`vite dev`, http://127.0.0.1:5173).
Writes went to the maintainer's own PDS (`did:plc:uixgxpiqf4i63p6rgpu7ytmx`).
Every listen in the endpoint tests had `listened_at` two hours in the past, so
nothing was posted to Bluesky. All verification records were deleted afterwards.

## Tokens (1.2, 4.1)

- `POST /api/scrobble-token` returns an `npat_…` token once.
- `GET /api/scrobble-token` then shows `issued: true` and `createdAt`, never the token.
- After re-issuing, the old token gets 401 and the new one gets 200.
- After `DELETE`, the new token also gets 401.
- Without a session cookie, the API returns 401.

## validate-token (3.2)

| Request | Result |
|---|---|
| `Authorization: Token <t>` | `{"code":200,"message":"Token valid.","valid":true,"user_name":"suibari.com"}` |
| `?token=<t>` | same as above |
| unknown token | `{"code":200,"message":"Token invalid.","valid":false}` |
| no token | 400 `{"code":400,"error":"You need to provide an Authorization token."}` |

## submit-listens (3.3–3.5)

- **single:**
  - Returns 200 `{"status":"ok"}` in about 1.8 s, end to end against the real PDS.
  - The play has `playedTime` taken from `listened_at`, `duration` 250, `musicServiceUri https://spotify.com` and `submissionClientAgent nowplayingat/2 (+https://nowplayingat.suibari.com; via npat-verification)`.
- **Same body resent:** returns 200, and no second play is created.
- **Errors:**
  - Bad token: 401.
  - Missing `artist_name`: 400 with the field name.
  - Unparseable JSON: 400.
- **playing_now:**
  - Returns 200.
  - `fm.teal.actor.status/self` gets `time`, `expiry` (10 minutes later) and the item.
  - No play is created.
- **import of 300:**
  - Returns 200 in about 1.7 s, written in two `applyWrites` calls.
  - 300 plays were created.
  - The newest `app.bsky.feed.post` was unchanged afterwards, so nothing was posted.

## /api/auto-post de-duplication (2.2)

- The same play URI was sent twice:
  - 1st call: `{"ok":true,"decision":"stale","posted":false}`
  - 2nd call: `{"ok":true,"duplicate":true}`
- A play URI that does not belong to the given DID is rejected with 400.

## Jetstream detection (5.1–5.3)

Run with `JETSTREAM_WANTED_DIDS=<own did>` and `NOWPLAYINGAT_API_URL=http://127.0.0.1:5173`, so no real user was watched.

1. **Relay:**
   - Connected to `ws://192.168.1.200:8000`.
   - A play with `submissionClientAgent npat-verification-other/1.0` was forwarded within seconds (`skip (stale)`, as intended for a two-hour-old play).
   - A play with the `nowplayingat/2 …` agent was not forwarded.
2. **Restart:**
   - The detector was stopped, a play was created while it was down, and the detector was restarted.
   - The log showed `catching up 77s from wss://jetstream2.us-east.bsky.network/subscribe`, then the missed play was forwarded.
   - Afterwards the catch-up waited for a 3-minute timeout because the filtered replay is sparse. An idle finish (15 s) was added for this.
3. **Relay down:**
   - With `JETSTREAM_RELAY_URL=ws://127.0.0.1:1/subscribe`, the log showed `relay unreachable 5 times; using public Jetstream directly`, then `connected directly to …`.
   - A new play was forwarded once.
   - A play replayed from the saved cursor came back from `/api/auto-post` as `duplicate`.
   - Node's WebSocket reported the refused connection with `error` only and no `close`. Connection failures are now counted on either event or after a 15 s connect timeout.

Not run here: a normal poller start (`npm start`) writes the hot snapshot to production KV. Detection is the same `JetstreamDetector` used above, and `--stats-only` does not start it.

## Not yet verified

- 3.6: sending from Web Scrobbler itself needs the maintainer's browser.

## 3.6 Web Scrobbler からの送信(2026-12-06)

- 別の PC の Chrome の Web Scrobbler から、ローカルの dev サーバー(LAN 側に一時的に転送)へ送った。
- 「API URL」欄には `/1/submit-listens` まで含めた完全な URL が必要。ベース URL だけだと `POST /` になって 405 で失敗する。これを受けて、設定画面に完全な URL とサーバー URL を分けて表示するようにした。
- Spotify の Web Player で 1 曲再生し、再生時間の半分を過ぎた時点で single が届いた。PDS に `fm.teal.feed.play` が 1 件でき、`submissionClientAgent` は `nowplayingat/2 (+https://nowplayingat.suibari.com; via Web Scrobbler)`。トークンの最終利用日時が更新された。
- 投稿確率 0% の設定だったため、Bluesky への投稿は行われなかった(設定どおり)。
- playing_now(再生中ステータス)は、曲の開始時点ではまだ転送を立てる前だったため届いておらず、未確認(curl での確認は 3.5 で済んでいる)。
