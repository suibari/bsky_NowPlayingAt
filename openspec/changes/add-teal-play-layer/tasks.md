# Tasks

## 1. 下準備

- [x] 1.1 vitest を devDependency に追加し、`npm test` で `shared/**/*.test.ts` が走るようにする(確認: 空のテストを 1 本置いて `npm test` が成功する)
- [x] 1.2 `src/lib/schema.ts` と `server/src/schema.ts` に NSID 定数を追加する(`fm.teal.feed.play` / `fm.teal.alpha.feed.play` / `com.suibari.nowplayingat.share`)。teal play と share の型も追加する(確認: `npm run check` と `server` の `tsc --noEmit` が通る)

## 2. 共通の変換層 `shared/plays.ts`

- [x] 2.1 TID と時刻を相互に変換する関数を実装する。不正な rkey の場合は `playedTime` にフォールバックする(確認: 既知の TID と時刻の組、不正な rkey の単体テスト)
- [x] 2.2 teal play(新旧 namespace)→ `PlayView` の変換を実装する。`artists` がなければ `artistNames` を使い、未知のフィールドは無視し、`originUri` から Spotify/YouTube リンクを判定する(確認: design の対応表の各行に対応する単体テスト)
- [x] 2.3 旧 history → `PlayView` の変換を実装する(確認: 実在する旧レコードの形をもとにした fixture で、全フィールドが保たれる単体テスト)
- [x] 2.4 share による上書きを実装する。`subject.uri` で突き合わせ、参照先のない share は無視する(確認: 一致・不一致・参照先なしの単体テスト)
- [x] 2.5 重複除去を実装する。旧履歴の `postedAt` と teal の `playedTime` が秒単位で一致する組、異なるクライアントの再生で 120 秒以内の組、同じクライアントで `playedTime` が完全一致する組を 1 件にまとめる。同じクライアントで時刻が違う再生はまとめない。旧履歴との組では、share のない teal 再生に旧履歴のコメント・postUri・画像・リンク・ジャンルを引き継ぐ(確認: spec の重複除去の 4 シナリオの単体テスト)
- [x] 2.6 時刻境界を cursor にする k-way マージを実装する。取得関数を引数で受け取り、境界の 120 秒前まで余分に取得して重複を判定する(確認: 3 コレクション分のフェイク取得関数で、全件をページ送りしたとき重複も欠落もないことの単体テスト)
- [x] 2.7 `submissionClientAgent` の組み立てと、teal play・share レコードの組み立て関数を実装する(確認: 出力が lexicon の必須項目と最大長を満たす単体テスト)

## 3. 書き込みの経路

- [ ] 3.1 `src/routes/api/history/+server.ts` の POST を、`fm.teal.feed.play` + share の作成に変える(確認: ローカル環境で検索から手動記録し、PDS に 2 レコードができ、share の `subject` が play を指している)
- [ ] 3.2 `src/routes/api/history/+server.ts` の DELETE を、`source` に応じて share → play の順、または旧 history の削除に分岐させる(確認: ローカル環境で teal の再生と旧履歴をそれぞれ削除し、PDS から消えている)
- [ ] 3.3 `src/routes/api/auto-post/+server.ts` の記録処理を、play の作成と、投稿した場合のみの share 作成に変える。share の作成に失敗した場合は警告を返す(確認: `skipPost` の有無それぞれでレコードの作られ方が spec どおりになる)

## 4. 読み取りの経路

- [x] 4.1 `src/lib/bsky.ts` の `getHistory` と全件走査を、`shared/plays.ts` の統合一覧に置き換える(確認: 旧履歴だけの利用者・teal だけの利用者・両方の利用者のプロフィールが新しい順に表示される)
- [x] 4.2 `src/lib/userStats.ts` を `PlayView` ベースにする(確認: プロフィールの統計が、置き換え前と同じ利用者で同じ件数になる)
- [x] 4.3 表示コンポーネントの型を `PlayView` に差し替え、`source` が必要な箇所(削除ボタン、アイテムのキー)を直す(確認: `npm run check` が通り、トップ・プロフィール・レポートの各画面を目視で確認する)
- [x] 4.4 `server/src/bsky.ts` の Hot・タイムライン・統計の走査を統合一覧に置き換える(確認: `--stats-only` で走らせ、置き換え前と同じデータで `totalPlays` などが一致し、teal の再生を足すと増える)

## 5. 画像とジャンルの補完

- [x] 5.1 `GET /api/artwork` を実装する。既存の解決順を使い、302 でリダイレクトし、Cache API にキャッシュする(見つかった場合 30 日、なかった場合 1 日)(確認: 同じクエリを 2 回叩くと 2 回目がキャッシュから返り、存在しない曲では placeholder が返る)
- [x] 5.2 `PlayView` の変換で、画像のない再生の `img` に `/api/artwork` の URL を入れる(確認: 単体テストと、teal の再生のジャケット画像が画面に出ること)
- [ ] 5.3 `db/` に `nowplayingat.artist_genres` の DDL を追加する(確認: DDL を DB に適用し、PostgREST から読み書きできる)
- [ ] 5.4 自宅サーバーの統計走査に、ジャンルキャッシュの補充を組み込む。1 回あたりの上限件数、`status=error` の場合 24 時間後に再取得、取得元の差し替え口を備える。旧履歴の `genres` を初期値にする(確認: `--stats-only` を 2 回走らせると、2 回目にキャッシュが使われ、`user_stats` のジャンル集計に teal の再生分が反映される)

## 6. 結合確認

- [ ] 6.1 ローカル環境で、手動記録 → 表示 → リアクション → 削除の一連を、teal の再生と旧履歴の両方について確認する(確認: 手順と結果をこの change のディレクトリに `verification.md` として残す)

## Workflow follow-up

- 本番リリースは他の 3 つの change と同じ切替日に行う
- 切替後に `openspec archive add-teal-play-layer` で `play-history` の main spec に反映する
