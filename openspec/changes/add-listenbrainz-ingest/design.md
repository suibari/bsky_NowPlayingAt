# Design

## Context

- 今の自動投稿は 2 段構えになっている。
  - 自宅サーバーのポーラー(`server/src/index.ts`)が、確率判定と 1 時間ぶりの強制投稿の判定を行う。
  - 判定を通ったら、Workers の `/api/auto-post` を共有シークレット付きで呼び、Workers が OAuth セッションを復元して投稿と記録を行う。
- OAuth のトークン更新は DB のロック(`oauth_locks`)で、Workers のインスタンスや自宅サーバーをまたいで直列化されている。
- Web は SvelteKit を Cloudflare Pages Functions で動かしている。`event.platform.context.waitUntil` が使える。
- DB へは、Workers からは PostgREST、自宅サーバーからは Postgres に直接つないでいる。
- 再生レコードの組み立てと rkey(TID)の方針は `add-teal-play-layer` の `shared/plays.ts` に従う。
- PDS の書き込み上限は 1 時間 5000 ポイント(create は 1 件 3 ポイント)。`applyWrites` は 1 回 200 件まで。

## Goals / Non-Goals

**Goals:**
- 受け口と検知の 2 経路で、投稿の判定と投稿処理を 1 か所の実装で共有する。
- 受け口は scrobbler に素早く 200 を返す。「200 を返した = 記録済み」を保証する。
- 自宅サーバーが止まっていても、受け口経由の記録と投稿は動く。

**Non-Goals:**
- 受け口で ListenBrainz の読み取り API(`/1/user/...`)は提供しない。
- 同じ再生を別々のクライアントが二重に送ってきた場合の投稿抑止。記録の二重化は `add-teal-play-layer` の読み取り側の重複除去で吸収する。投稿は先に届いた方で行われる。

## Decisions

### 1. 投稿の判定と処理を `src/lib/server/autoPost.ts` に集約する
`maybeAutoPost({ did, play: { uri, cid, value }, receivedAt })` を作り、次の処理を行う。

1. 利用者設定を取得する。
2. 判定対象かを確認する(自動投稿が有効か、再生時刻が 1 時間以内か)。
3. 確率判定と強制投稿の判定を行う。
4. ジャケット画像を解決する。
5. Bluesky に投稿する。
6. share を作成する。
7. `last_scrobble_ts` を更新する。

呼び出し元は 2 つある。

- 受け口:同じ Worker 内から直接呼ぶ。
- `/api/auto-post`:共有シークレット付き。自宅サーバーの検知から、作成済みの play の URI / CID / 内容を受け取って呼ぶ。

判定を今の自宅サーバーから Workers に移すことで、自宅サーバーは「検知して知らせるだけ」になる。

- 検討した代替案: 判定を両方の経路に重複して持つ → 確率や強制投稿の規則がずれる危険があるため不採用。

### 2. 受け口は「記録は同期、投稿は waitUntil」にする
- `single`:play を作成し終えてから 200 を返す。投稿処理は `waitUntil` に回し、失敗はログに残すだけにする。投稿の再試行はしない。
  - 理由: scrobbler のタイムアウト(多くは 10〜30 秒)の中で、画像の取得・アップロード・投稿まで同期で待つと失敗しやすい。再送されると重複の原因にもなる。
- PDS への書き込みが失敗した場合:503 を返す。ListenBrainz のクライアントは 5xx なら再送するので、それに任せる。
- PDS がレート制限(429)を返した場合:429 と `Retry-After` をそのまま返す。
- `import`:`applyWrites` で 200 件ずつに分けて作成する。1000 件は 3000 ポイントなので、1 時間の上限に収まる。途中で失敗した場合は、作成済みの分を残して 503 を返す。再送された分は読み取り側の重複除去(同じクライアントでも `playedTime` が完全に一致するものは除去する)で吸収する。このため `add-teal-play-layer` の重複除去に「同じ曲で `playedTime` が完全一致するもの」を足す必要がある(tasks に追加済み)。
- 検討した代替案: Cloudflare Queues で投稿を再試行する → 構成が増える割に、投稿が漏れても再生記録は残るので、得られるものが小さいため不採用。

### 3. ListenBrainz → teal play のフィールド対応
| ListenBrainz | `fm.teal.feed.play` |
|---|---|
| `track_name` | `trackName`(256 文字で切る) |
| `artist_name` | `artists: [{ artistName }]`。`artist_mbids` が 1 件ならその `artistMbId` |
| `release_name` | `releaseName` |
| `listened_at` | `playedTime`(なければ受信時刻) |
| `duration_ms` / `duration` | `duration`(秒) |
| `recording_mbid` / `release_mbid` / `isrc` | `recordingMbId` / `releaseMbId` / `isrc` |
| `origin_url`、なければ `spotify_id` | `originUri` |
| `music_service` | `musicServiceUri`(`https://<domain>`) |
| `submission_client` | `submissionClientAgent` の括弧内に `via <client>` として残す |

- rkey は `playedTime` から作った TID にする(`add-teal-play-layer` の Decision 5 に合わせる)。
- `submissionClientAgent` は `nowplayingat/<version> (+https://nowplayingat.suibari.com; via <client>)` にする。検知の経路は、この接頭辞で自分が書いた再生を除外する。

### 4. 重複送信の判定
- `sessions.last_scrobble_key` に `artist::title::listened_at` を保存し、同じ値が来たら何もせず 200 を返す。
- `listened_at` を含めることで、同じ曲を続けて聴いた場合は別の再生になる。

### 5. トークン
- テーブル `nowplayingat.scrobble_tokens` を追加する。列は `did`(主キー、1 利用者 1 トークン)、`token_hash`(unique)、`created_at`、`last_used_at`。
- トークンは `npat_` + 32 バイトの乱数を base64url にしたもの。十分に推測困難なので、ハッシュは SHA-256 で足りる(遅いハッシュ関数は使わない)。
- 再発行は upsert で、古いハッシュを上書きする。失効は行を削除する。
- `last_used_at` の更新は、前回から 1 時間以上たっているときだけ行い、DB への書き込みを抑える。
- 認証には `Authorization: Token <token>` を使う。`validate-token` だけは、ListenBrainz 互換のため `?token=` も受け付ける。

### 6. 再生中ステータス
- `playing_now` を受け取ったら、`fm.teal.actor.status`(rkey `self`)を `putRecord` で更新する。
- 内容は `{ time: 受信時刻, expiry: +10 分, item: playView }`。playView には `trackName` と `artists` が必須。
- 失敗しても 200 を返す(一時的な情報なので、再送させる価値が低い)。

### 7. 検知:自宅サーバーで Jetstream を購読する
- 平常時は、自宅 LAN の Jetstream 中継(`ws://192.168.1.200:8000`、他の bot と共有)に `wantedCollections=fm.teal.feed.play` で接続する。
  - 公開 Jetstream への接続を自宅の中で 1 本にまとめられ、外向きの通信と公開インスタンスへの負荷が増えない。
  - 2026-12-06 に実測した中継の挙動:
    - `wantedCollections` は効く。
    - `wantedDids` と `cursor` は無視され、常に最新から全利用者分が届く。
    - 遅延は公開 Jetstream と同程度(約 0.14 秒)。
    - teal play の create は数秒に 1 件程度。
- 利用者の絞り込みは受信側で行う。
  - 自動投稿が有効な利用者の DID の集合を 5 分ごとに DB から読み直す。
  - 集合に含まれない DID のイベントは捨てる。
  - 中継は `wantedDids` を無視するので、`options_update` は送らない。
- `commit.operation === "create"` で、`submissionClientAgent` がなうぷれあっとの接頭辞で始まらないものだけを、`/api/auto-post` に送る。
- 再開位置:
  - 受信したイベントの `time_us` を 10 秒ごとに DB(`nowplayingat.jetstream_cursor`)へ保存する。
  - 中継が付ける独自の `cursor` 欄は使わない。
- 取りこぼしの補填(キャッチアップ):中継は過去分を再送できないため、起動時と再接続時は次のように補う。
  - 保存済みの `time_us` から現在までの空きが 5 秒を超え、1 時間以内なら、公開 Jetstream に次の条件で一時的に接続する。
    - `wantedCollections=fm.teal.feed.play`
    - `wantedDids` = 対象の利用者
    - `cursor` = 保存値 − 5 秒
  - 届くイベントの `time_us` が現在時刻の 5 秒以内に追いついたら、公開 Jetstream を切断する。
    - `wantedDids` で絞るとイベントがほとんど届かないため、15 秒間何も届かない場合も追いついたとみなす。
    - 3 分たっても終わらない場合は打ち切る。
  - 中継の受信はキャッチアップと並行して始めておく。重なった区間の重複は、`/api/auto-post` 側で play の URI ごとに一度だけ処理する。
    - 受け口の重複判定と混ざらないよう、`sessions` に別の列 `last_detected_uri` を追加して使う。
  - 空きが 1 時間を超える場合は、直近 1 時間分だけを補う。1 時間より前の再生は投稿の対象外なので、それより前を補っても意味がない。
  - 中継と補填が同じ再生を届けることがあるので、自宅サーバーのプロセス内でも、処理した URI を直近 2000 件まで覚えて二重に送らない。
- 切断されたら、指数バックオフ(最大 60 秒)で再接続する。
  - 中継に 5 回続けて接続できない場合は、中継が復旧するまで公開 Jetstream に直接つなぐ。
  - 直接つなぐ間は `wantedDids` で絞り込み、利用者の集合が変わったら `options_update` を送る。
  - 直接つないでいる間も、5 分ごとに中継への再接続を試す。
- 接続の失敗は、`error` と `close` のどちらで知らされても 1 回として数える。
  - Node の WebSocket は、接続を拒否されたとき `error` だけを発火し、`close` を発火しないことがある(2026-12-06 に確認)。
  - 15 秒以内につながらない場合も失敗とする。
- 接続先は環境変数で設定できるようにする。
  - `JETSTREAM_RELAY_URL`:中継
  - `JETSTREAM_PUBLIC_URLS`:公開 Jetstream。カンマ区切りで並べた順に試す。
  - `JETSTREAM_WANTED_DIDS`:検証用。DB の代わりに、この DID だけを監視する。ローカルで動かしても、本物の利用者の再生を拾って投稿しないようにするため。
- 旧 namespace の `fm.teal.alpha.feed.play` は、2026-07 以降に新しく作られることはほぼないので購読しない。
- 検討した代替案:
  - 公開 Jetstream に常時直接つなぐ → 自宅の外向き接続が bot ごとに増えるため、中継を優先する。
  - 中継に `wantedDids` と `cursor` を実装してもらう → 中継は他の bot と共有しているので、変更の影響範囲を広げない。
  - 自宅サーバーで、各利用者の PDS を 1 分ごとに `listRecords` する → 利用者数に比例して PDS への問い合わせが増えるため不採用。
  - Durable Object で WebSocket を張る → 自宅サーバーはすでに常時動いているので、費用と複雑さが増えるだけになり不採用。

### 実行場所のまとめ

| 構成要素 | 実行場所 |
|---|---|
| `/1/submit-listens`、`/1/validate-token` | Workers(Pages Functions)→ 利用者の PDS |
| `maybeAutoPost`(判定・投稿・share 作成) | Workers → 利用者の PDS / Bluesky |
| トークンの管理 | Workers → PostgREST |
| Jetstream の購読 | 自宅サーバー(平常時は LAN の中継、補填と非常時は公開 Jetstream)→ Workers の `/api/auto-post` |
| Hot・統計キャッシュの更新 | 自宅サーバー(変更なし) |

## Risks / Trade-offs

- [`waitUntil` の中で投稿が失敗すると再試行されない] → 再生記録は残るので、データは失われない。失敗はログで把握する。
- [自宅サーバーが止まると、検知経由の自動投稿が止まる] → 受け口経由は影響を受けない。再起動時は cursor から再開し、1 時間以内の再生は取りこぼさない。
- [中継(192.168.1.200)が止まる] → 公開 Jetstream への直接接続に自動で切り替える。中継は他の bot と共有しているので、止まれば他の bot の監視でも気づける。
- [中継が「接続は生きているのに遅れて配る」状態になる] → 自動投稿が遅れるだけで、記録は失われない。気づいた時点で再起動すれば、キャッチアップで補われる。
- [公開 Jetstream の提供が止まる、または仕様が変わる] → 接続先を設定で切り替えられるようにする。
- [受け口にトークンを総当たりで試される] → トークンは 32 バイトの乱数なので総当たりは現実的でない。必要になれば Cloudflare の WAF でレート制限をかける。
- [`import` で他人の過去データを大量に送られる] → トークンを持つ本人の PDS にしか書けず、PDS 自体のレート制限もかかる。
- [スマホ利用者の多くは、送信先を変えられる scrobbler を持たない] → 検知の経路(teal に直接書くクライアント)で補う。どのアプリが使えるかは、設定画面と告知で案内する。

## Migration Plan

- 4 つの change を同じ切替日に一括でデプロイする。
- デプロイ順:
  1. DB に `scrobble_tokens` と `jetstream_cursor` を作成する。
  2. Workers をデプロイする。
  3. 自宅サーバーを Jetstream 版に更新し、再起動する。
- ロールバック:
  - Workers と自宅サーバーを前の版に戻す。ただし Last.fm ポーラーに戻しても Last.fm API はもう使えないので、実質は自動投稿の停止状態に戻るだけになる。
  - 発行済みのトークンは、テーブルに残しておけば再デプロイ時にそのまま使える。

## Open Questions

- 公開 Jetstream の候補の並び順(us-east と us-west)は、自宅サーバーからの遅延を見て実装時に決める。
- 中継の独自 `cursor` 欄で再送できるかは未確認。できると分かれば、キャッチアップを中継に寄せられる。
