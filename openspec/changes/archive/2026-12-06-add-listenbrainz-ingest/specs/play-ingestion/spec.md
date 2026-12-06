# Spec Delta

## ADDED Requirements

### Requirement: ListenBrainz 互換の再生受け口
システムは ListenBrainz API 互換の `POST /1/submit-listens` を提供し、`listen_type` が `single` / `import` / `playing_now` の送信を受け付け SHALL する。必須項目は `track_metadata.artist_name` と `track_metadata.track_name`、任意項目は `release_name` と `additional_info`(`origin_url`、`spotify_id`、`music_service`、`duration_ms`、`duration`、`recording_mbid`、`release_mbid`、`artist_mbids`、`isrc`、`submission_client`)とする。受理すると HTTP 200 と `{"status": "ok"}` を返す。

#### Scenario: 1 曲の再生完了を受け取る
- **WHEN** 有効なトークンで `listen_type: "single"` の再生が 1 件送られる
- **THEN** HTTP 200 を返し、その再生を利用者の PDS に `fm.teal.feed.play` として記録する

#### Scenario: 必須項目が欠けている
- **WHEN** `artist_name` または `track_name` のない再生が送られる
- **THEN** HTTP 400 とエラー内容を返し、何も記録しない

#### Scenario: 不正な JSON
- **WHEN** JSON として解釈できない本文、または `listen_type` が不正な本文が送られる
- **THEN** HTTP 400 を返す

### Requirement: 受け口のトークン認証
システムは `Authorization: Token <token>` ヘッダーのトークンで送信者を識別 SHALL する。トークンは利用者ごとに発行したものとし、無効または失効したトークンには HTTP 401 を返す。互換のため `GET /1/validate-token` を提供し、有効なら `{"code": 200, "message": "Token valid.", "valid": true, "user_name": <ハンドル>}`、無効なら `{"code": 200, "message": "Token invalid.", "valid": false}` を返す。

#### Scenario: 無効なトークンで送信
- **WHEN** 登録されていないトークンで `submit-listens` が呼ばれる
- **THEN** HTTP 401 を返し、何も記録しない

#### Scenario: クライアントがトークンを検証
- **WHEN** scrobbler アプリが有効なトークンで `GET /1/validate-token` を呼ぶ
- **THEN** `valid: true` と利用者のハンドルを返す

#### Scenario: トークンがない
- **WHEN** トークンなしで `GET /1/validate-token` が呼ばれる
- **THEN** HTTP 400 を返す

### Requirement: 再生中ステータスの更新
システムは `listen_type: "playing_now"` を受け取ったとき、利用者の PDS の `fm.teal.actor.status`(rkey `self`)を、その曲と受信時刻、10 分後の有効期限で更新 SHALL する。再生記録 (`fm.teal.feed.play`) は作成してはならず (MUST NOT)、Bluesky 投稿も行わない。

#### Scenario: 再生開始の通知
- **WHEN** `playing_now` が送られる
- **THEN** `fm.teal.actor.status` が更新され、`fm.teal.feed.play` は作成されない

### Requirement: 古い再生と一括取り込みの扱い
システムは `listen_type: "import"` の再生、および `listened_at` が受信時刻より 1 時間以上前の再生を、`fm.teal.feed.play` として記録するが Bluesky には投稿してはならない (MUST NOT)。`import` は 1 リクエストあたり最大 1000 件とする。

#### Scenario: オフライン再生のまとめ送信
- **WHEN** 端末がオフライン中に貯めた 2 時間前の再生を `single` で送る
- **THEN** 再生は記録されるが、Bluesky には投稿されない

#### Scenario: 一括取り込み
- **WHEN** `import` で 300 件の再生が送られる
- **THEN** 300 件すべてが記録され、Bluesky 投稿は 1 件も行われない

#### Scenario: 一括取り込みの上限超過
- **WHEN** `import` で 1001 件以上が送られる
- **THEN** HTTP 400 を返し、何も記録しない

### Requirement: 重複送信の無視
システムは同じ利用者から、直前に記録した再生とアーティスト・曲名・`listened_at` がすべて同じ再生が送られた場合、記録も投稿もせずに HTTP 200 を返さなければならない (MUST)。

#### Scenario: タイムアウト後の再送
- **WHEN** scrobbler アプリがタイムアウトを理由に同じ再生をもう一度送る
- **THEN** HTTP 200 を返し、2 件目の記録や投稿は行わない

### Requirement: 他クライアントの teal 再生の検知
システムは登録利用者の PDS に、なうぷれあっと以外のクライアントが `fm.teal.feed.play` を作成したことを、作成からおおむね 1 分以内に検知 SHALL する。検知した再生は、受け口で受け取った再生と同じ規則で Bluesky 自動投稿の判定にかける。なうぷれあっと自身が書いた再生(`submissionClientAgent` がなうぷれあっとの識別子で始まるもの)は対象にしてはならない (MUST NOT)。

#### Scenario: Pano Scrobbler などが teal に記録
- **WHEN** 登録利用者が他のクライアントで新しい `fm.teal.feed.play` を作成した
- **THEN** システムはそれを検知し、投稿確率に従って Bluesky に投稿する。再生レコードを新たに作成することはない

#### Scenario: なうぷれあっと自身が書いた再生
- **WHEN** 受け口経由でなうぷれあっとが `fm.teal.feed.play` を作成した
- **THEN** 検知の経路では投稿判定を行わず、二重投稿しない

#### Scenario: 検知が一時的に止まっていた
- **WHEN** 検知処理が停止・再起動し、その間に作成された再生がある
- **THEN** 停止前の位置から再開して取りこぼした再生も判定する。ただし再生時刻が 1 時間以上前のものは投稿しない

### Requirement: OAuth セッション失効時の応答
システムは利用者の OAuth セッションが復元できない場合、再生を記録せず HTTP 401 と再ログインを促すメッセージを返さなければならない (MUST)。一時的な障害で復元できない場合は HTTP 503 を返す。

#### Scenario: セッションが失効した利用者からの送信
- **WHEN** OAuth セッションが失効した利用者のトークンで再生が送られる
- **THEN** HTTP 401 と「なうぷれあっとに再ログインしてください」という趣旨のメッセージを返す

## REMOVED Requirements

### Requirement: Last.fm からの定期取得
**Reason**: Last.fm API が Pro 契約必須になり、サービスとして取得を続けない。再生は利用者側の scrobbler から受け口に送られる方式に変わる。
**Migration**: 利用者は設定画面でトークンを発行し、scrobbler アプリの送信先をなうぷれあっとの ListenBrainz 互換 URL に設定する。

### Requirement: 同一曲の重複取り込み防止
**Reason**: ポーリングで同じ最新曲を繰り返し取得する問題がなくなる。代わりに再送の重複を「重複送信の無視」で扱う。同じ曲を続けて聴いた場合は、それぞれ別の再生として記録する。
**Migration**: 不要。

### Requirement: 長時間ギャップ後の古い曲の除外
**Reason**: 送信時に再生時刻 (`listened_at`) が分かるため、古い再生は除外せず記録し、投稿だけを抑止する(「古い再生と一括取り込みの扱い」)。
**Migration**: 不要。
