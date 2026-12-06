# Proposal

## Why

Last.fm API は 2026-12-01 から Pro 契約が必須になり、サービスとして使い続けない方針にした。ほかの 3 つの change で取り込みと記録の経路は置き換わるので、残った Last.fm への依存(タグ、アートワーク、ユーザー名の確認)、設定項目、案内文、規約の記述、保存しているユーザー名をすべて取り除く。

## What Changes

- **ジャンル**:取得元を Last.fm のタグから MusicBrainz(アーティストの genres / tags)に替える。見つからなければ Discogs(リリースの genre / style)で補う。CV 表記から声優名を取り出して再検索する処理は残す。Ollama による正規化も残す。
- **アートワーク**:Last.fm の段(`album.getInfo` / `track.getInfo`)を外し、Deezer → MusicBrainz + CAA → YouTube の順にする。画像プロキシで許可している Last.fm の画像ホストは、旧履歴の画像表示のために残す。
- **設定**:
  - **BREAKING**:設定画面と登録 API から Last.fm ユーザー名の入力と存在確認を削除する。
  - 設定方法のモーダル(`SetupHelpModal`)を、新しい自動記録の始め方の案内に書き換える。案内する方法は「送信先 URL を変更できる scrobbler」と「teal に直接記録するクライアント」の 2 つ。
  - 未連携の案内バナーの表示条件を、トークンと teal 再生の有無に変える。
- **データ**:DB の `sessions.lastfm_username` の値を全件消し、列を削除する。
- **文面**:i18n、利用規約・プライバシーポリシー(`src/lib/legal.ts`)、README、About ページから Last.fm 連携の記述を削除し、teal / ListenBrainz 互換の受け口の記述に改める。規約の改定日も更新する。
- **削除するもの**:`server/src/lastfm.ts`、`server/scripts/evaluate_jackets.ts` の Last.fm 部分、環境変数 `LASTFM_API_KEY` / `LASTFM_API_SECRET`。

## Capabilities

### New Capabilities

なし

### Modified Capabilities

- `play-ingestion`: Last.fm のタグによるジャンル付与の要件を削除する。
- `user-settings`: Last.fm ユーザー名の保存と検証を削除する。未連携の案内の条件を変える。保存していた Last.fm ユーザー名を破棄する要件を追加する。

## Out of Scope

- 旧履歴の `provider: "lastfm"` や、Last.fm の画像 URL の書き換え(旧履歴は書き換えない方針)
- Last.fm への scrobble 送信(なうぷれあっとから Last.fm へ転送する機能)
- 各 scrobbler アプリ向けの詳しい画面付きガイド(案内モーダルでの要点説明までにする)

## Impact

- **既存利用者への影響**:
  - 設定画面から Last.fm 欄がなくなる。
  - 保存していた Last.fm ユーザー名は削除される。利用規約とプライバシーポリシーが改定される。
  - アニソンなど、MusicBrainz に情報が少ない曲では、ジャンルの付き方が変わる可能性がある。
- **コード**:
  - `src/lib/server/artwork.ts`、`src/routes/api/register/+server.ts`、`src/routes/settings/+page.svelte`
  - `src/lib/components/{PromotionBanner,SetupHelpModal,TrackCard,ReactionBar}.svelte`
  - `src/lib/i18n.ts`、`src/lib/legal.ts`、`src/lib/server/db.ts`、`src/routes/oauth/callback/+server.ts`
  - `server/src/{index,db,ollama,lastfm}.ts`、`server/scripts/evaluate_jackets.ts`、`README.md`、`.env.example`
- **DB**:`sessions.lastfm_username` 列を削除する。
- **依存**:MusicBrainz API(1 秒 1 リクエスト、User-Agent の指定が必須)を自宅サーバーから使う。
