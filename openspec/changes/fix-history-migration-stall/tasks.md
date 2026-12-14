# Tasks

## 1. 全件数えの廃止(Workers)

- [x] 1.1 `shared/migration.ts` から `countLegacy` を削除する(確認: `shared/migration.test.ts` で、旧履歴 5,622 件の利用者の 1 バッチの PDS 呼び出し数が 250 件の利用者と同じで、全バッチが 4 回以内)
- [x] 1.2 バッチ後の進捗保存を `src/lib/server/migrationBatch.ts` の `runMigrationStep` に切り出し、`pending` → `running` の書き込みをまとめる。`total` は完了時に確定する(確認: `migrationBatch.test.ts` で、詰まっている行と同じ状態から DB 書き込み 1 回で始まり、29 バッチで `total` = 5622 の `done` になる)
- [x] 1.3 失敗の記録に失敗しても 502 を返す(確認: `migrationBatch.test.ts` で、記録の更新が例外を投げても 502 の応答になる)

## 2. 再試行の間隔と対象の回転(自宅サーバー)

- [x] 2.1 `server/src/db.ts` に `claimDueMigrations` を追加し、対象を選ぶと同時に `next_run_at` を 12 分後にする(確認: `server/src/migration.test.ts` で、500 を返し続ける利用者が 60 分で 5 回だけ、12 分以上の間隔で呼ばれる)
- [x] 2.2 スケジューラを `claimDueMigrations` で動かす(確認: `server/src/migration.test.ts` で、失敗し続ける 3 人がいても、次の tick で待っている 2 人が選ばれる)

## 3. 設定画面

- [x] 3.1 全件数が未確定の間は「N 件コピー済み」を表示する。i18n も用意する(確認: 進行中・全件数あり・完了の各表示を PC 幅とモバイル幅で目視確認する)

## Workflow follow-up

- Workers と自宅サーバーをデプロイし、詰まっていた 3 人の行が `running` になって `copied` が増えること、ポーラーのログから毎分の `500` が消えることを確認する
- 確認後に `openspec archive fix-history-migration-stall` を行う
