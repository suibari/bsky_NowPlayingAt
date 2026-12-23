# Tasks

- [x] 1. `getHotContent()` のタイムラインから非表示の利用者を除く(確認: `server/src/hotContent.test.ts`)
- [x] 2. 設定を読めない回は失敗として扱い、KV を更新しない(確認: `server/src/hotContent.test.ts` で例外になる)
- [x] 3. 「おすすめ」の PDS 直接取得を廃止する
- [x] 4. 使われていない `getGlobalTimeline()` を削除する

## Workflow follow-up

- Workers とポーラーをデプロイした後、設定をオンにしたアカウントが `/api/timeline` に出ないことを確認する
