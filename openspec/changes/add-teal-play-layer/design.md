# Design

## Context

- 再生履歴を読む処理は 3 か所にあり、それぞれが `com.suibari.nowplayingat.history` を直接 `listRecords` している。
  - ブラウザ: `src/lib/bsky.ts` の `getHistory` と全件走査、`src/lib/userStats.ts`
  - Workers: `src/routes/api/history/+server.ts`、`src/routes/api/auto-post/+server.ts`
  - 自宅サーバー: `server/src/bsky.ts`(Hot・タイムライン・統計の走査)
- 表示コンポーネントは約 15 ファイルあり、旧レコードの形(`track` / `artist` / `album` / `img` / `imgBlob` / `trackUri` / `links` / `genres` / `comment` / `postUri` / `postedAt`)を直接参照している。
- ブラウザ・Workers・自宅サーバーで共有するコードは `shared/` に置く運用がすでにある。参照の仕方は `$shared` エイリアスと、`server/` からの相対 import。
- teal の lexicon(2026-07 に alpha を廃止した版、"not officially released" 表記)の要点:
  - `fm.teal.feed.play` は key が `tid`、必須は `trackName` のみ。
  - 主なフィールドは `artists[] {artistName, artistMbId?}`、`releaseName`、`playedTime`、`originUri`、`musicServiceUri`、`submissionClientAgent`、`duration`、各種 MBID、`isrc`。
  - 旧 `artistNames[]` は非推奨。
  - **画像とジャンルのフィールドはない**。
  - `fm.teal.alpha.feed.play` は namespace 名と参照先が違うだけで、形は同じ。
- Workers KV の無料枠は書き込みが 1 日 1000 回まで。すでに Hot と統計の更新で消費している。

## Goals / Non-Goals

**Goals:**
- 表示コンポーネントの改修を最小にする。今の表示用の形を保ったまま、取得元だけを差し替える。
- teal の lexicon のフィールド対応を 1 か所に閉じ込め、lexicon の変更に備える。
- 3 つの実行環境(ブラウザ / Workers / 自宅サーバー)で同じ統合・重複除去のロジックを使う。

**Non-Goals:**
- 旧履歴を teal にコピーする処理。この change は、コピー済みかどうかに関係なく正しく表示できる状態までを扱う。
- 独自 lexicon の JSON 定義ファイルの公開。今も独自 lexicon の定義ファイルは公開していないので、それに合わせる。

## Decisions

### 1. 純粋関数の層を `shared/plays.ts` に置く
次の処理をすべて副作用のない関数として `shared/plays.ts` にまとめ、3 つの実行環境から使う。

- teal play(新旧 namespace)→ 表示用の再生
- 旧 history → 表示用の再生
- share による上書き
- マージと重複除去
- `submissionClientAgent` の組み立て

PDS への問い合わせ(`listRecords` / `createRecord`)は環境ごとに Agent が違うので、関数は「取得関数を受け取る」形にする。

- 検討した代替案: 環境ごとに実装する → 重複除去の結果が画面と集計でずれる危険があるため不採用。

### 2. 表示用の再生 `PlayView` は今の HistoryRecord 互換の形にする
`PlayView` は今のフィールド名(`track` / `artist` / `img` / `postedAt` …)をそのまま持ち、次の項目を足す。

- `source`: `teal` / `teal-alpha` / `legacy`
- `uri`、`cid`
- `shareUri?`
- `playedAt`(並べ替えと表示に使う ISO 時刻。teal は `playedTime`、なければ rkey の TID 時刻。legacy は `postedAt`)
- `sortTime`(rkey の TID 時刻)

表示コンポーネントは、型の差し替えと `source` を見るごく一部の箇所(削除処理など)を直すだけで済む。

- 検討した代替案: コンポーネントを teal の形(`trackName` / `artists[]`)に直接書き換える → 改修範囲が大きく、lexicon が変わるたびに UI まで直すことになるため不採用。

### 3. フィールドの対応

| PlayView | teal play | 旧 history | share による上書き |
|---|---|---|---|
| `track` | `trackName` | `track` | - |
| `artist` | `artists[].artistName` を「, 」で連結(なければ `artistNames`) | `artist` | - |
| `album` | `releaseName` | `album` | - |
| `trackUri` | `originUri` | `trackUri` | - |
| `links.spotify/youtube` | `originUri` が該当サービスならそれ | `links` | `links` |
| `img` / `imgBlob` | なし(Decision 6 で補完) | `img` / `imgBlob` | `img` / `imgBlob` |
| `genres` | なし(Decision 7 で補完) | `genres` | - |
| `comment` / `postUri` | なし | 同名 | 同名 |
| `provider` | `musicServiceUri` のドメイン、または `submissionClientAgent` | `provider` | - |

### 4. `com.suibari.nowplayingat.share` の形
```
{ $type, subject: { uri, cid },        // com.atproto.repo.strongRef → fm.teal.feed.play
  postUri?, comment?, links?: { spotify?, youtube? },
  img?, imgBlob?, createdAt }
```
- key は `tid` にする。
- share から再生への対応は、共有と同じ時間範囲の share を一緒に取得し、`subject.uri` を手がかりにメモリ上で突き合わせる。share は投稿した再生と手動記録した再生にしかないので件数は少なく、一緒に取得しても負担は小さい。
- 書き込みは「play を作る → share を作る」の順にする。share の作成に失敗しても play は残し、警告を返す。今の auto-post で、履歴の書き込みが失敗しても致命的にしない扱いと同じ方針にする。
- 削除は「share を消す → play を消す」の順にする。share が残って参照先がない状態は、表示時に無視する。

### 5. マージとページ送りは「TID 時刻の境界」を cursor にする
- 3 つのコレクションはどれも key が `tid` なので、rkey の時刻順はおおよそ記録時刻の順になる。
- cursor は「この時刻より前」を表す ISO 時刻 1 つにする。各コレクションへの `listRecords` には、その時刻から作った TID を `cursor` として渡す。
- 1 ページの組み立て手順:
  1. 各コレクションから N 件ずつ取得する。
  2. まだ続きがあるコレクションの「最後に取得した記録時刻」のうち、最も新しいものを境界にする。境界より新しいものだけを確定させる(k-way マージ)。
  3. 重複除去のために、境界より 120 秒古い分まで余分に取得して比較に使う。
- 並べ替えのキーは `sortTime`(rkey の TID 時刻)にする。表示する時刻は `playedAt`。
- 前提: migrate change で旧履歴を teal にコピーする際は、rkey を元の `postedAt` から作った TID にする(コピーした再生が先頭に固まらないようにするため)。これは `migrate-history-to-teal` で必須の要件として明記する。
- 検討した代替案: 各コレクションの cursor をまとめて cursor に詰める → 状態を持つ cursor になり、ブラウザ・Workers・自宅サーバーで使い回しにくい。重複除去の境界も扱いにくいため不採用。

### 6. 画像のない再生は、遅延して解決するエンドポイントを使う
- 新しく Workers に `GET /api/artwork?artist=&title=&album=` を作る。既存の `src/lib/server/artwork.ts` の解決順で画像を決め、302 で画像 URL にリダイレクトする。見つからなければ placeholder にリダイレクトする。
- 結果は Workers の Cache API(`caches.default`)にキャッシュする。期間は、見つかった場合 30 日、見つからなかった場合 1 日。KV は書き込み回数の上限があるので使わない。
- `PlayView` を作る段階で、画像のない再生の `img` にこの URL を入れる。こうすればコンポーネント側は変更不要になる。
- 失敗時は、外部 API ごとに今の try/catch によるフォールバックをそのまま使う。全滅した場合は placeholder にする。再試行はしない(次回の表示で、キャッシュがなければもう一度解決する)。

### 7. ジャンルはアーティスト単位で DB にキャッシュする
- PostgREST 経由の DB に `nowplayingat.artist_genres` を追加する。列は `artist_key`(正規化したアーティスト名)、`genres text[]`、`fetched_at`、`status`(`ok` / `none` / `error`)。
- 自宅サーバーの統計走査(1 時間ごと)で、キャッシュのないアーティストを 1 回の走査あたり最大 M 件まで取得する。取得には今のタグ取得 → Ollama による正規化を使う。結果を保存し、`user_stats` のジャンル集計に反映する。
- 取得元は差し替えられるようにしておく(`remove-lastfm` で MusicBrainz に替える)。
- 旧 history が持つ `genres` は、それ自体を集計に使うとともに、キャッシュの初期値にもする。
- 失敗した場合は `status=error` を記録し、24 時間後に再取得する。取得できなかった分の集計はジャンルなしで続ける。
- 検討した代替案: 再生ごとに独自レコードでジャンルを持つ → 再生のたびに PDS への書き込みが倍になり、「再生記録の正本は teal」という方針とも矛盾するため不採用。

### 8. 送信クライアントの識別子
`submissionClientAgent` は `nowplayingat/<version> (+https://nowplayingat.suibari.com)` にする。手動記録と自動取り込みの区別は、share の有無と `provider` で表現する。識別子は分けない。

### 実行場所のまとめ

| 構成要素 | 実行場所 |
|---|---|
| `shared/plays.ts`(変換・マージ・重複除去) | ブラウザ / Workers / 自宅サーバー |
| 再生の書き込み・削除(手動記録・auto-post) | Workers → 利用者の PDS |
| `/api/artwork` | Workers(Cache API) |
| ジャンルキャッシュの取得・更新 | 自宅サーバー → PostgREST |
| 統合一覧の読み取り(プロフィール) | ブラウザ → 利用者の PDS |
| Hot・統計の走査 | 自宅サーバー → 利用者の PDS |

## Risks / Trade-offs

- [teal の lexicon が正式リリース前で、まだ変わる] → 対応は `shared/plays.ts` に集約する。読むときは未知のフィールドを無視し、`artists` がなければ `artistNames` を見る。
- [他のクライアントがまとめて取り込んだ再生は、rkey 時刻と再生時刻が大きくずれ、一覧の並びが不自然になる] → 並びの基準は rkey 時刻と割り切り、表示には `playedAt` を出す。問題が大きければフェーズ 2 で見直す。
- [全件走査で読むコレクションが 1 種類から最大 4 種類に増え、PDS への負荷と走査時間が増える] → 新旧 teal と share は、記録がなければ 1 回の問い合わせで終わる。走査の利用者ごとの待ち時間は今の値を維持し、所要時間をログで監視する。
- [120 秒以内の重複除去で、2 分未満の短い曲を同じクライアントが繰り返し聴いた場合は誤ってまとめない] → 120 秒の幅での除去は「異なるクライアント」同士に限定する。同じクライアント同士は、`playedTime` が完全に一致する場合(再送)だけ除去する。
- [`/api/artwork` が外部 API を叩く回数が増える] → Cache API でキャッシュし、見つからなかった場合も 1 日キャッシュする。
- [share が残って参照先の play がない、またはその逆] → 表示時に参照先のない share は無視する。参照先がない share の掃除は今回は行わない。

## Migration Plan

- 4 つの change を同じ切替日に一括でデプロイする。この change 単体では利用者の操作は不要。
- デプロイ順:
  1. DB に `artist_genres` を作成する。
  2. Workers をデプロイする。
  3. 自宅サーバーを更新する。
- ロールバック: 旧 history は書き換えも削除もしないので、Workers と自宅サーバーを前の版に戻せば旧表示に戻る。切替後に作られた teal play と share は旧版には表示されないが、PDS には残る。
