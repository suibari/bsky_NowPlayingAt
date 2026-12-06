# Verification

## 1.1–1.3 ジャンルの取得元(2026-12-06)

`server/src/genreSource.ts` をスクリプトから実行し、Ollama での正規化まで通した結果:

| アーティスト | 取得元のタグ | 正規化後 |
|---|---|---|
| Radiohead | MusicBrainz: alternative rock, art rock, rock, electronic, experimental rock | Rock, Electronic |
| Taylor Swift | MusicBrainz: pop, country, country pop, singer-songwriter, pop rock | Pop, Country, Rock |
| 米津玄師 | MusicBrainz: j-pop, singer-songwriter, alternative rock, contemporary r&b, j-rock | J-Pop, Rock, R&B |
| BUMP OF CHICKEN | MusicBrainz: alternative rock, j-pop, j-rock, pop punk, pop rock | J-Pop, Rock, Punk |
| ずっと真夜中でいいのに。 | MusicBrainz: j-pop, yakousei, indie pop | J-Pop, Pop |
| ClariS | MusicBrainz: j-pop(Discogs 単独では Pop, J-pop, Anison, Stage & Screen, Theme) | J-Pop, Pop |
| 高坂穂乃果 (CV.新田恵海) | なし | なし |

- MusicBrainz は 1.1 秒間隔でも 503 を返すことがあったため、間隔を 1.5 秒にし、503 / 429 は待ってから最大 2 回再試行するようにした。
- CV 表記は、検証時に MusicBrainz が混雑していて声優名の個別確認ができなかった。声優名での再試行と Discogs への切り替えの流れは、fetch を差し替えた単体テスト(`server/src/genreSource.test.ts`)で確認した。取得できないアーティストはジャンルなしで集計を続ける(design の Risks のとおり)。
- 1 アーティストあたり 5〜17 秒かかるため、1 回の走査で補充する件数を 50 から 20 に下げた。

## 1.4 Last.fm の参照

`server/src/lastfm.ts` を削除した。`server` の `tsc --noEmit` が通り、`grep -r audioscrobbler server/ src/` は 0 件。

## 2.1–2.2 アートワーク

- `/api/artwork?artist=ClariS&title=irony&album=irony` と `artist=米津玄師&title=Lemon` が Deezer の画像に 302 で解決された(自動投稿も同じ `resolveArtworkUrl` を使う)。
- `server/scripts/evaluate_jackets.ts` は Last.fm なしで実行でき、MusicBrainz / Deezer の比較表が出た。

## 3.1–3.3 設定とバナー

- 現在の設定値をそのまま `POST /api/register` に送り、ユーザー名なしで 200 になり、値が変わらないことを確認した。Last.fm への通信はコードから消えている。
- バナーの判定(`GET /api/register` の `setup_needed`):

| 利用者 | トークン | 直近 30 日の他クライアントの teal 再生 | `setup_needed` |
|---|---|---|---|
| 自分(トークン未発行) | なし | なし | true |
| 自分(トークン発行後) | あり | なし | false |
| teal 対応クライアントの利用者 2 人 | なし | あり | false |

- 設定画面とバナーの表示をスクリーンショットで確認した。

## 3.4 対応クライアントの動作確認

- Web Scrobbler(Chrome、Spotify Web Player):送信先を完全な URL(`…/1/submit-listens`)にして記録できた(`add-listenbrainz-ingest` の verification 3.6)。
- multi-scrobbler・Navidrome:未確認。
- teal.fm に記録するクライアント:実アプリでは未確認。他クライアントの teal 再生を検知する処理は、`add-listenbrainz-ingest` 5.1 で他クライアントを装った play で確認済み。teal 対応クライアントで記録している利用者 2 人の再生が、バナー判定で検出されることは 3.3 で確認した。

以下は当初のメモ:未実施。Web Scrobbler の送信先変更(`add-listenbrainz-ingest` 3.6 と同じ確認)と、teal.fm に記録するクライアントでの検知を、利用者の環境で確認する。結果に応じて、3.5 のモーダルに載せるアプリ名を確定する。

## 4.x 文面

- `grep -i "last.fm" src/lib/i18n.ts` は 0 件。
- セットアップ方法のモーダル(日本語・英語)、プライバシーポリシーをスクリーンショットで確認した。改定日は 2026年12月6日 / December 6, 2026(切替日が決まったら合わせる)。
- `grep -rni "last\.\?fm" src server/src` は、画像プロキシの旧ホスト許可(`LAST_FM_HOSTS`)だけ。
- `LASTFM_` は README・`.env.example`・`server/.env.example` から消えた。

## 5.x データ

- `grep -rn lastfm_username src server/src` は 0 件。
- `db/drop_lastfm_username.sql` に、切替後に手動で適用する手順と DDL を置いた。列は NOT NULL(既定値 '')なので、null ではなく空文字にしてから列を削除する。
