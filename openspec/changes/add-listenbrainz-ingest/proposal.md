# Proposal

## Why

Last.fm のポーリングが使えなくなり、自動投稿は止まっている。代わりに、利用者側から再生を「送ってもらう」経路と、利用者がほかの teal 対応クライアントで記録した再生を「見つける」経路が必要になる。

調べたところ、ListenBrainz の送信先 URL を変えられる scrobbler は、PC ブラウザの Web Scrobbler と、自前サーバー向けの multi-scrobbler / Navidrome にほぼ限られていた。スマホ利用者を取りこぼさないためには、Pano Scrobbler や piper など、teal に直接書くクライアントの再生も拾う必要がある。

## What Changes

- **受け口**:Cloudflare 上に ListenBrainz 互換の `POST /1/submit-listens` と `GET /1/validate-token` を追加する。
  - 受け取った `single` / `import` は `fm.teal.feed.play` として利用者の PDS に記録する。
  - `playing_now` は `fm.teal.actor.status` を更新する。
- **検知**:自宅サーバーで Jetstream を購読し、登録利用者の PDS に他のクライアントが作成した `fm.teal.feed.play` を検知して、自動投稿の判定にかける。
- **自動投稿**:判定(投稿確率、1 時間ぶりの強制投稿)は両方の経路で共通にする。古い再生・一括取り込み・再生中の通知は投稿しない。
- **トークン**:設定画面に、受け口用トークンの発行・再発行・失効を追加する。DB にはハッシュのみ保存する。
- **BREAKING(挙動)**:「自動投稿の有効・無効」は Bluesky 投稿だけを制御するものになる。トークンが有効なら、再生の記録は常に行う。
- **BREAKING(挙動)**:同じ曲を続けて聴いた場合も、別々の再生として記録する(今の「同じ曲の連続は除外」を廃止)。
- Last.fm のポーリングを撤去し、自宅サーバーのポーラーは Jetstream の購読と、今ある Hot・統計キャッシュの更新を担う。

## Capabilities

### New Capabilities

なし

### Modified Capabilities

- `play-ingestion`: 取り込み元を Last.fm のポーリングから、ListenBrainz 互換の受け口と teal 再生の検知に置き換える。重複の扱いと古い再生の扱いも変える。
- `bluesky-auto-post`: 判定対象の再生を定義し直す。強制投稿の時刻基準を変える。失敗時の応答を受け口・検知の経路別に定める。
- `user-settings`: 受け口用トークンの発行と失効を追加する。自動投稿の有効・無効の意味を変える。

## Out of Scope

- OAuth スコープの追加(`fm.teal.feed.play` / `fm.teal.actor.status` / `com.suibari.nowplayingat.share` への書き込み)と再認可 → `migrate-history-to-teal` でまとめて行う
- Last.fm 互換の受け口(`/2.0/`)。必要になれば別の change で扱う
- 再生記録の形式・読み取り・重複除去 → `add-teal-play-layer`
- Last.fm ユーザー名の設定項目と検証の削除 → `remove-lastfm`
- 「いま聴いている人」表示の `fm.teal.actor.status` 対応(今は直近 10 分の履歴で判定している)
- 各 scrobbler アプリ向けの詳しい設定ガイド。この change では設定画面での簡単な案内までにする

## Impact

- **既存利用者への影響**:
  - 自動投稿を再開するには、なうぷれあっと側の操作(切替日の再ログイン、トークンの発行)に加えて、次のどちらかが必要になる。
    - 手元の scrobbler の送信先を変える。
    - teal に記録するクライアントを使う。
  - Last.fm だけで記録していた利用者は、何もしなければ自動投稿が止まったままになる。告知と設定画面の案内で移行を促す。
- **コード**:
  - 新規: `src/routes/1/submit-listens/+server.ts`、`src/routes/1/validate-token/+server.ts`、トークン管理の API と設定 UI。
  - 投稿処理: `src/routes/api/auto-post/+server.ts` の投稿部分を、両方の経路から使える形に切り出す。
  - 自宅サーバー: `server/src/index.ts` のポーリングを Jetstream の購読に置き換え、`server/src/lastfm.ts` の取得処理を外す。
- **DB**:
  - 受け口用トークンのテーブルを追加する。
  - `sessions` の `last_scrobble_key` / `last_scrobble_ts` を、重複送信の判定と前回投稿時刻として使い続ける。
  - Jetstream の再開位置(cursor)を保存する。
- **依存**:自宅サーバーに Jetstream の WebSocket 接続が増える(新しい有料サービスはない)。
