# Verification

## 1.2 権限不足のガード(2026-12-06)

検証用に、本番 DB の自分の OAuth セッションの `tokenSet.scope` から `repo:fm.teal.*` を一時的に外して確認し、終了後に元の scope に戻した。

| 操作 | 結果 |
|---|---|
| `POST /api/history`(手動記録) | 403 `{"message":"REAUTH_REQUIRED"}`、play は作られない |
| `POST /1/submit-listens`(single) | 401 `なうぷれあっとに再ログインしてください / Please sign in to NowPlayingAt again: …` |
| `GET /1/validate-token` | 200(トークン自体は有効。記録だけが止まる) |

## 1.3 再サインイン案内

- 上と同じ状態で `/api/me` が `needsReauth: true` を返し、トップに全画面の案内が出ることをスマホ幅のスクリーンショットで確認した。
- scope を戻すと `needsReauth: false` になり、案内は出なくなる。
- 実際の OAuth の再サインイン(案内のボタン → 認可 → 戻る)は、本番デプロイ後に利用者のブラウザで確認する。

## 2.1 DDL

`db/history_migrations.sql` を本番 DB に適用した。直接接続(pg)で列を確認し、PostgREST から insert / delete できることを確認した。

## 2.2 予約時の状態の移り変わり

架空の DID で `reserveMigration` を呼んだ結果(Decision 4 どおり):

| 元の状態 | 結果 |
|---|---|
| 行なし | `pending` |
| 行なし + 辞退を選んだ | `declined` |
| `pending` / `running` | そのまま |
| `failed` | `pending`(辞退を選んでいれば `declined`) |
| `declined` / `done` | そのまま |

## 2.3 進捗・辞退・再開の API

`running`(400 / 1230)の行で、`decline` → `declined`、`resume` → `pending` になり、件数がそのまま返ることを確認した。不正な action は 400、未ログインは 401。

## 3.1–3.3 コピーの実行

- `shared/migration.test.ts`(11 件)で、決定的な rkey、`playedTime` と `postedAt` の一致、コピーと旧履歴が 1 件にまとまること、250 件 → 200 + 50 → 何もしない、書き込み失敗後の再実行で二重にならない、古い cursor からの再実行でコピー済みを飛ばす、他クライアントの play を巻き込まない、を確認した。
- 本番 PDS の自分の旧履歴 1230 件に対し、書き込みをしない形でバッチを最後まで通した。7 バッチ(200 × 6 + 30)、rkey は 1230 件すべて別、rkey の時刻と `playedTime` はすべて一致、listRecords 33 回、所要約 10 秒。
- 実際に PDS へ書き込むコピー(3.2 / 3.3 の確認、5.1 / 5.2)は未実施。利用者の同意を得てから行う。

## 3.4 スケジューラ

架空の DID 4 件を `pending` にして、ローカルの dev サーバーに向けてスケジューラを 135 秒動かした。1 回目の tick で 3 件、2 回目で残り 1 件が呼ばれ、3 回目は 0 件だった。各行の次回実行時刻は呼ばれた時刻の 12 分後になった。OAuth セッションのない DID は `failed`(`session expired`)になる。

## 4.1 設定画面

`/api/migration` の応答を差し替えて、未開始・コピー中・完了・停止中・中断の 5 状態の表示をスクリーンショットで確認した。
