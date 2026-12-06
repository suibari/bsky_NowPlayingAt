# Tasks

## 1. ジャンルの取得元

- [x] 1.1 自宅サーバーに MusicBrainz の `GenreSource` を実装する。アーティスト検索(スコア 90 以上)、genres/tags の取得、声優名での再試行、1 秒 1 リクエストの直列化、User-Agent の付与を含む(確認: 洋楽・邦楽・CV 表記の 3 種類のアーティストを対象にしたスクリプトで、取得結果をログで確認する)
- [x] 1.2 Discogs で補う処理を実装し、自宅サーバーの環境変数に `DISCOGS_TOKEN` を追加する(確認: MusicBrainz にないアーティストで、Discogs の genre/style が返る)
- [x] 1.3 `server/src/ollama.ts` のプロンプトから Last.fm 固有の記述を外し、取得元を問わないタグの説明にする(確認: 1.1 の結果を正規化して、既存の GENRES の値が返る)
- [x] 1.4 `server/src/lastfm.ts` を削除し、参照を `GenreSource` に置き換える(確認: `server` の `tsc --noEmit` が通り、`grep -r audioscrobbler server/` が 0 件になる)

## 2. アートワーク

- [x] 2.1 `src/lib/server/artwork.ts` から Last.fm の段と `lastFmUrl` を削除し、呼び出し元を直す(確認: `npm run check` が通り、`/api/artwork` と自動投稿でジャケット画像が解決される)
- [x] 2.2 `server/scripts/evaluate_jackets.ts` から Last.fm の比較を削除する(確認: スクリプトが Last.fm なしで実行できる)

## 3. 設定と案内

- [x] 3.1 `POST /api/register` から Last.fm の必須チェックと存在確認を外す。callback での upsert からも `lastfm_username` を外す(確認: ユーザー名なしで設定を保存でき、Last.fm への通信が発生しない)
- [x] 3.2 設定画面から Last.fm 欄と関連するエラー表示を削除する(確認: 設定画面を目視で確認する)
- [x] 3.3 案内バナーの表示条件を「トークンが未発行で、直近 30 日に他のクライアントの teal 再生がない」に変える。判定に必要な情報は `/api/register` の GET で返す(確認: 3 パターンの利用者で、表示・非表示が spec どおりになる)
- [x] 3.4 対応クライアントの実際の動作を確認する(Web Scrobbler の送信先変更、Pano Scrobbler の teal.fm 連携)(確認: 確認できたアプリと手順を `verification.md` に記録する)
- [x] 3.5 `SetupHelpModal` を、2 つの道筋(A: 送信先を変えられる scrobbler、B: teal に記録するクライアント)の案内に書き換える。載せるのは 3.4 で確認できたアプリだけにする(確認: 日本語・英語の両方を目視で確認する)

## 4. 文面

- [x] 4.1 `src/lib/i18n.ts` の Last.fm 関連の文言(banner / settings / setup / about)を新しい仕組みの説明に改め、使われなくなったキーを削除する(確認: `grep -i "last.fm" src/lib/i18n.ts` が 0 件になり、各画面を目視で確認する)
- [x] 4.2 `src/lib/legal.ts` の利用規約とプライバシーポリシーを、日本語・英語ともに改め、改定日を更新する(確認: 規約ページを目視で確認する)
- [x] 4.3 `README.md` と `.env.example` を更新する(確認: `LASTFM_` が 0 件になる)
- [x] 4.4 `TrackCard` / `ReactionBar` / `src/lib/bsky.ts` などのコメントにある「Last.fm 自動投稿」を、「楽曲リンクのない再生」などの中立な表現に改める(確認: `grep -rni "last\.\?fm" src server/src` の結果が、画像プロキシの旧ホスト許可だけになる)

## 5. データ

- [x] 5.1 `src/lib/server/db.ts` と `server/src/db.ts` から `lastfm_username` の読み書きを削除する(確認: 型チェックが通り、`grep -rn lastfm_username src server/src` が 0 件になる)
- [x] 5.2 `db/` に、`lastfm_username` を null にしてから列を削除する DDL を追加する。適用は切替後の手動作業として手順に記す(確認: DDL ファイルと手順が揃っている)

## Workflow follow-up

- 3.4 / 3.5:実機で確認できたのは Web Scrobbler だけ。multi-scrobbler・Navidrome は利用者の判断で「例」として案内に残す(2026-12-06)
- 自宅サーバーの環境変数に `DISCOGS_TOKEN` を追加する(`server/.env.example` に記載済み)

- 切替日のデプロイと動作確認の後、5.2 の DDL を本番に適用する
- 切替後に `openspec archive remove-lastfm` を行う
