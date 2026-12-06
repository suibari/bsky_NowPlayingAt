# track-reactions Specification

## Purpose
利用者が他の利用者の再生した楽曲やプレイリストに絵文字でリアクションでき、誰がどの絵文字で反応したかを集計して表示することで、音楽をきっかけにした交流を生む。

## Requirements

### Requirement: リアクションレコード
システムはリアクションを利用者の PDS の `com.suibari.nowplayingat.reaction` コレクションに、対象 URI (`subjectUri`)、絵文字、種別(`track` / `playlist`)、楽曲またはプレイリストのメタデータ、作成日時とともに保存 SHALL する。

#### Scenario: 楽曲にリアクションする
- **WHEN** 利用者が楽曲リンクを持つ曲に絵文字でリアクションする
- **THEN** その楽曲リンクを `subjectUri` とするリアクションレコードが作成される

### Requirement: リアクションの集計
システムは対象 URI へのリアクションを backlink 索引 (Constellation) から集計し、絵文字ごとの件数と反応した利用者を表示 SHALL する。あわせて、その再生に Bluesky 投稿がある場合は投稿へのいいねも表示する。

#### Scenario: 楽曲リンクのない自動取り込みの曲
- **WHEN** 表示中の曲が楽曲リンクを持たず、Bluesky 投稿の AT-URI だけを持つ
- **THEN** 絵文字リアクションの集計は行わず、Bluesky 投稿へのいいねのみ表示する

#### Scenario: 楽曲リンクも投稿もない曲
- **WHEN** 表示中の曲が楽曲リンクも Bluesky 投稿も持たない
- **THEN** リアクション情報を読み込まない
