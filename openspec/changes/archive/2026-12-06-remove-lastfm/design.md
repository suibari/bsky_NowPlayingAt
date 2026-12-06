# Design

## Context

- 今のジャンル取得は `server/src/lastfm.ts` の `getGenreTags` が担っている。
  - 探す順序は「曲のタグ → アーティストのタグ → CV 表記から取り出した声優名のタグ」。
  - 取得したタグは `server/src/ollama.ts` で正規の genre に変換している。
- `add-teal-play-layer` で、ジャンルはアーティスト単位のキャッシュ(`nowplayingat.artist_genres`)に移り、取得元は差し替えられる形になる。
- Discogs のトークン(`DISCOGS_TOKEN`)は検索ですでに使っているが、Workers 側の環境変数にある。
- アートワークの解決順は「Last.fm → Deezer → MusicBrainz + CAA → YouTube」。
- 旧履歴には `lastfm.freetls.fastly.net` の画像 URL を持つものが多い。

## Goals / Non-Goals

**Goals:**
- コードと設定から、Last.fm API への依存をなくす(`ws.audioscrobbler.com` の参照を 0 件にする)。
- 旧履歴の表示を損なわない。

**Non-Goals:**
- ジャンルの精度を Last.fm 並みに保証すること。

## Decisions

### 1. ジャンルの取得元は MusicBrainz を主、Discogs を従にする
自宅サーバーの `GenreSource` を次の実装に差し替える。

1. MusicBrainz でアーティストを検索する(`/ws/2/artist?query=artist:"<name>"&fmt=json`)。スコアが 90 以上の 1 件目を採用する。
2. 採用したアーティストを詳しく引いて(`/ws/2/artist/<mbid>?inc=genres+tags&fmt=json`)、genres を優先し、なければ count の多い順に tags を最大 5 件取る。
3. 見つからない場合、CV 表記があれば声優名で 1〜2 を再試行する。
4. それでもなければ Discogs でアーティスト名検索し、上位のリリースの `genre` / `style` を使う。
5. 取得したタグは、これまでどおり Ollama で正規化する。

補足:
- MusicBrainz は 1 秒 1 リクエストの制限を守る(自宅サーバー内で直列化して間隔を空ける)。User-Agent に `NowPlayingAt/<version> (https://nowplayingat.suibari.com)` を付ける。
- 結果はキャッシュの `status` に `ok` / `none` / `error` で記録する(`add-teal-play-layer` の Decision 7)。
- Discogs のトークンは自宅サーバーの環境変数にも追加する。
- 検討した代替案: ListenBrainz のメタデータ API(MBID からタグを引く)→ 結局 MBID の特定に MusicBrainz が必要で、得られるものが変わらないため不採用。

### 2. アートワークは Last.fm の段を外すだけにする
- `resolveArtworkUrl` の 1 段目を削除し、戻り値から `lastFmUrl` を外す。
- 画像プロキシの `LAST_FM_HOSTS` は、旧履歴の画像を表示するために残す(API ではなく静的な画像配信なので、有料化の対象外)。

### 3. 設定 API の整理
- `POST /api/register` から `lastfm_username` の必須チェックと存在確認を外し、「自動投稿設定の保存」だけを行う形にする(エンドポイント名は互換のため残す)。
- callback での upsert から `lastfm_username: ''` を外す。

### 4. Last.fm ユーザー名の破棄は 2 段階で行う
1. Workers と自宅サーバーをデプロイし、列を読み書きしない状態にする。
2. その後、`update sessions set lastfm_username = null` を実行し、続けて `alter table ... drop column` を実行する。

DDL は `db/` に残す。自宅サーバーの直接 SQL(`getAllEnabledUsers`)から、列の参照を先に外しておく。

### 5. 案内文の方針
- 設定方法のモーダルは 2 つの道筋で構成する。
  - **A. 送信先を変えられる scrobbler**:PC なら Web Scrobbler、自前サーバーなら multi-scrobbler / Navidrome。受け口の URL とトークンを設定する手順を書く。
  - **B. teal に記録するクライアント**:Pano Scrobbler の teal.fm 連携、piper など。なうぷれあっとが自動で検知することを書く。
- 具体的なアプリ名は、切替時点で動作を確認できたものだけを載せる(確認は tasks に含める)。
- 規約では、外部サービスの欄の「Last.fm」を「ListenBrainz 互換クライアント、teal.fm 対応クライアント、MusicBrainz、Discogs」に改める。取得する情報の欄から「Last.fm ユーザー名」を削除する。

### 実行場所のまとめ

| 構成要素 | 実行場所 |
|---|---|
| ジャンルの取得(MusicBrainz / Discogs / Ollama) | 自宅サーバー |
| アートワークの解決 | Workers |
| 設定 API・設定画面 | Workers / ブラウザ |
| `lastfm_username` の破棄 | DB(切替後に手動で実行) |

## Risks / Trade-offs

- [MusicBrainz では日本のアーティスト、特にアニメのキャラクター名義のジャンルが少ない] → Discogs と声優名での再検索で補う。取得できなかったものはジャンルなしで集計を続ける。
- [MusicBrainz の 1 秒 1 リクエストの制限で、ジャンルの補充に時間がかかる] → 1 回の走査あたりの補充件数に上限を設け、時間をかけて埋める。
- [同じ名前の別のアーティストに当たる] → スコア 90 未満は採用しない。誤りは許容し、キャッシュの再取得(30 日)で直る余地を残す。
- [規約の改定に、利用者が気づかない] → 切替日の告知に含める。

## Migration Plan

- 4 つの change を同じ切替日に一括でデプロイする。
- 列の破棄は、デプロイの動作確認後に行う(Decision 4)。
- ロールバック:列の削除までは、前の版に戻すことができる。削除した後のロールバックでは、Last.fm 欄が空の状態になる(Last.fm API はもう使えないので、実害はない)。
