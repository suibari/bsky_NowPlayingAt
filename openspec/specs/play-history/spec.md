# play-history Specification

## Purpose
利用者の再生履歴を利用者自身の PDS に保存し、プロフィール・タイムライン・Hot ランキング・統計の元データとして提供する。

## Requirements

### Requirement: 再生履歴レコードの保存先
システムは再生履歴を利用者の PDS の `com.suibari.nowplayingat.history` コレクションに保存 SHALL する。レコードはアーティスト、曲名、アルバム、取得元 (`provider`)、ジャケット画像 URL または blob、ジャンル、楽曲リンク (`trackUri`, Spotify / YouTube)、コメント、Bluesky 投稿の AT-URI (`postUri`)、記録日時 (`postedAt`) を持つ。

#### Scenario: 自動取り込みによる記録
- **WHEN** 自動取り込みで曲が記録される
- **THEN** `provider: "lastfm"` の履歴レコードが作成され、`trackUri` は持たない

#### Scenario: 手動記録
- **WHEN** 利用者が検索結果から曲を選んで記録する
- **THEN** 楽曲リンクとコメント(任意)を含む履歴レコードが作成される

### Requirement: 再生履歴の削除
システムはログイン中の利用者が自分の履歴レコードを削除できるようにする SHALL。

#### Scenario: 自分の履歴を削除
- **WHEN** 利用者が自分の履歴の 1 件を削除する
- **THEN** 該当する `com.suibari.nowplayingat.history` レコードが PDS から削除される

### Requirement: 再生履歴の閲覧
システムは任意の利用者の再生履歴を、その利用者の PDS から新しい順にページ単位で取得して表示 SHALL する。ログインは不要とする。

#### Scenario: 他の利用者のプロフィールを開く
- **WHEN** 誰かがある利用者のプロフィールを開く
- **THEN** その利用者の PDS の履歴レコードが新しい順に表示される

### Requirement: 履歴を元にした集計
システムは登録利用者全員の履歴を定期的に走査し、全体の再生数、日別再生数、アーティスト索引、利用者ごとの集計(曲・アーティスト・時間帯・ジャンル)、Hot ランキング、フォロー中ユーザーのタイムラインを生成 SHALL する。曲の同一性はアーティストと曲名を正規化した組で判定し、どちらも空の場合のみ楽曲リンクで判定する。

#### Scenario: 同じ曲の異なる取得元
- **WHEN** 同じアーティスト・曲名の履歴が、自動取り込み(リンクなし)と手動記録(リンクあり)の両方にある
- **THEN** 集計上は同じ 1 曲として数える
