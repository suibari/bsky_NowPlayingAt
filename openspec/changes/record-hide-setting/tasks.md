# Tasks

- [x] 1. レコードの値の読み取りと、値が無い・読めない・不正な値の区別を作る(確認: `shared/hideSetting.test.ts`)
- [x] 2. 設定の書き込みと、DB の値の移行を、同時の書き込みに負けない形で作る(確認: `src/lib/server/configRecord.test.ts`)
- [x] 3. `/api/register` を、PDS 優先の読み取りと、PDS に先に書く保存に変える(確認: `src/lib/server/hideSettingApi.test.ts`)
- [x] 4. ポーラーの公開タイムラインとリスナー一覧を、レコード優先で除外する(確認: `server/src/hotContent.test.ts`)
- [x] 5. 設定画面の説明と、値が分からないときの表示、プライバシーポリシーを日英で直す(確認: PC 幅とモバイル幅の目視)

## Workflow follow-up

- #49 をマージし、Workers とポーラーをデプロイした後、設定を切り替えて `config` レコードの `hideFromFeed` が変わることを確認する
- DB にだけ設定があるアカウントでサイトを開き、同じ値がレコードに入ることを確認する
