# Tasks

## 1. DB

- [x] 1.1 `db/` に DDL を追加する。対象は `nowplayingat.scrobble_tokens`(did 主キー、token_hash unique、created_at、last_used_at)、`nowplayingat.jetstream_cursor`(1 行、time_us)、`sessions.last_detected_uri` 列、PostgREST ロールへの権限付与(確認: DDL を適用し、PostgREST から読み書きできる)
- [x] 1.2 `src/lib/server/db.ts` にトークンの upsert・削除・ハッシュ検索・`last_used_at` の間引き更新を追加し、`server/src/db.ts` に cursor の読み書きと有効な利用者の DID 一覧の取得を追加する(確認: 型チェックが通り、ローカル環境で発行したトークンを検索で取り出せる)

## 2. 投稿処理の集約

- [x] 2.1 `src/lib/server/autoPost.ts` に `maybeAutoPost` を実装する。判定対象の確認、確率判定、強制投稿、ジャケット画像、投稿、share の作成、`last_scrobble_ts` の更新を行う。確率判定と強制投稿の判定は副作用のない関数に分ける(確認: 判定関数の単体テストで、spec の強制投稿・判定対象の各シナリオを満たす)
- [x] 2.2 `/api/auto-post` を「作成済みの play の URI・CID・内容を受け取り `maybeAutoPost` を呼ぶ」形に変える。`last_detected_uri` で同じ URI の二重処理を防ぐ(確認: 同じ URI で 2 回呼ぶと、2 回目は投稿されない)

## 3. 受け口

- [x] 3.1 ListenBrainz の本文の検証と、teal play への変換を `shared/` に実装する。design の対応表と `submissionClientAgent` の形式に従う(確認: single / import / playing_now / 必須欠落 / 不正な listen_type / 1001 件の単体テスト)
- [x] 3.2 `GET /1/validate-token` を実装する。ヘッダーと `?token=` の両方に対応する(確認: 有効・無効・トークンなしで、spec どおりの JSON とステータスが返る)
- [x] 3.3 `POST /1/submit-listens` の `single` を実装する。トークン認証、重複送信の判定、play の同期作成、`waitUntil` での `maybeAutoPost`、セッション失効時の 401 と一時障害時の 503 を含む(確認: ローカル環境から curl で送り、PDS に play ができて 200 が返る。同じ本文の再送で 2 件目ができない)
- [x] 3.4 `import` を実装する。`applyWrites` で 200 件ずつ書き、投稿はしない。PDS が 429 を返したら `Retry-After` を付けて返す(確認: 300 件の import で 300 件作成され、投稿が 0 件)
- [x] 3.5 `playing_now` を実装し、`fm.teal.actor.status` を putRecord で更新する(確認: 送信後に PDS の status レコードが更新され、play は増えない)
- [ ] 3.6 Web Scrobbler(送信先 URL を変えられる)から実際に送り、記録と投稿まで通ることを確認する(確認: 結果を `verification.md` に記録する)

## 4. トークン管理の UI と API

- [x] 4.1 トークンの発行・再発行・失効・状態取得の API を実装する(ログイン必須)(確認: 再発行後、古いトークンでの送信が 401 になる)
- [ ] 4.2 設定画面にトークン欄を追加する。発行時に一度だけ表示し、受け口の URL と対応クライアントを案内する。日本語と英語の i18n も用意する(確認: 発行 → コピー → 再表示で伏せ字になり、最終利用日時が出ることを目視で確認する)
- [ ] 4.3 「自動投稿の有効・無効」の説明文を「Bluesky への投稿だけを制御する」という意味に改める(確認: 設定画面の文言を目視で確認する)

## 5. 検知(自宅サーバー)

- [ ] 5.1 `server/src/jetstream.ts` を実装する。中継への接続、受信側での DID の絞り込み(利用者の集合は 5 分ごとに更新)、create だけを拾う絞り込み、自分の `submissionClientAgent` の除外、`time_us` の 10 秒ごとの保存、起動時・再接続時の公開 Jetstream によるキャッチアップ(1 時間以内)、指数バックオフでの再接続、中継が使えない場合の公開 Jetstream への切り替え、接続先の設定化を含む(確認: ローカル環境で、他のクライアントを装って PDS に play を作ると `/api/auto-post` が呼ばれ、なうぷれあっとの識別子付きの play では呼ばれない。中継の URL を無効にすると公開 Jetstream に切り替わる)
- [ ] 5.2 `server/src/index.ts` から Last.fm のポーリング(`tick`)を外し、Jetstream の購読を起動する。Hot・統計キャッシュの更新は残す(確認: `--stats-only` の挙動が変わらず、通常起動で Jetstream に接続したことがログで分かる)
- [ ] 5.3 自宅サーバーを停止・再起動しても、停止中に作られた 1 時間以内の再生が判定されることを確認する(確認: 手順と結果を `verification.md` に記録する)

## Workflow follow-up

- 本番リリースは他の 3 つの change と同じ切替日に行う(OAuth スコープの追加は `migrate-history-to-teal`)
- 切替後に `openspec archive add-listenbrainz-ingest` を行う
