# Proposal

## Why

Last.fm API の有料化(2026-12-01)により、自動取り込みの前提が崩れた。今後の再生記録は teal.fm の lexicon を正本とし、なうぷれあっとは「teal のデータを Bluesky 上の会話に変えるアプリ」として振る舞う。そのために、teal レコードと既存の独自履歴レコードを同じ形で扱える読み書きの層が必要になる。ほかの 3 つの change(`add-listenbrainz-ingest` / `migrate-history-to-teal` / `remove-lastfm`)はこの層の上に乗る。

## What Changes

- 新しい再生記録は、利用者の PDS に `fm.teal.feed.play` として書き込む。手動記録(検索から選んだ曲)も対象とする。
- Bluesky 投稿の AT-URI やコメントなど、teal play に入らない情報は、teal play を参照する新しい独自レコード `com.suibari.nowplayingat.share` に保存する。
- **BREAKING(データ形式)**: 新規の `com.suibari.nowplayingat.history` レコードは作らない。既存レコードは削除せず、読み取り専用の旧データとして扱う。
- 再生履歴を読む処理は、次の 3 つを 1 つの「再生」の形にまとめ、新しい順に返す。
  - `fm.teal.feed.play`
  - `fm.teal.alpha.feed.play`(旧 namespace)
  - 旧 `com.suibari.nowplayingat.history`
- 同じ再生が複数の形で存在する場合(移行コピー済みの旧履歴など)は、重複を除いて 1 件として返す。
- プロフィール、タイムライン、Hot ランキング、統計の各集計は、この統合された再生一覧を元データとする。
- teal の lexicon のフィールド対応(読み書き・変換)は 1 か所に集約し、lexicon が変わったときの修正範囲を限定する。

## Capabilities

### New Capabilities

なし(再生記録の保存と読み取りは既存の `play-history` が担う)。

### Modified Capabilities

- `play-history`: 保存先を `fm.teal.feed.play` と `com.suibari.nowplayingat.share` に変える。読み取りを teal(新旧 namespace)と旧 history の統合・重複除去に変える。集計の元データも統合された再生一覧に変える。

## Out of Scope

- 再生の取り込み経路(ListenBrainz 互換の受け口、自動投稿の Workers への移設)→ `add-listenbrainz-ingest`
- OAuth スコープの追加、利用者の再認可、旧履歴を teal へコピーするジョブ → `migrate-history-to-teal`
- Last.fm 関連のコード・設定・文面の削除、ジャンル取得元の置き換え → `remove-lastfm`
- Jetstream による他の scrobbler の teal 書き込みのリアルタイム購読(フェーズ 2)
- リアクションの参照キー(`subjectUri`)の見直し。この change では今の楽曲リンク基準を維持する
- teal.fm 側の now playing 用 status レコード(`add-listenbrainz-ingest` で扱う)

## Impact

- **既存利用者への影響**:
  - この change 単体では再認可は不要。teal への書き込みに必要なスコープは `migrate-history-to-teal` で追加する。
  - 4 つの change は同じ切替日に一括でリリースするので、利用者からは一度の変更に見える。
  - 過去の履歴は旧レコードのまま変換して表示されるため、切替直後から欠けずに見える。
  - 他の teal 対応 scrobbler で記録した再生も、なうぷれあっとのプロフィールや集計に現れるようになる。
- **コード**:
  - `src/lib/schema.ts` / `server/src/schema.ts`(NSID と型の追加)
  - `src/lib/bsky.ts`(`getHistory` と全件走査)
  - `src/lib/userStats.ts`
  - `src/routes/api/history/+server.ts`(手動記録・削除)
  - `src/routes/api/auto-post/+server.ts`(記録の書き込み先)
  - `server/src/bsky.ts`(Hot・タイムライン・統計の走査)
  - タイムラインやプロフィールの表示コンポーネント(レコード形の参照箇所)
- **データ**: 利用者の PDS に `fm.teal.feed.play` と `com.suibari.nowplayingat.share` が増える。旧 `com.suibari.nowplayingat.history` は残す。
- **運用**: 全件走査で読むコレクションが最大 4 種類に増えるため、PDS への問い合わせ回数と走査時間が増える。
