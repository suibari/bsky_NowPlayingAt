# user-settings Specification

## Purpose
自動取り込み・自動投稿に関する利用者ごとの設定(投稿確率、カスタム文、画像添付、フィード表示など)を保存し、再生の取り込み元となる外部アカウントとの連携を管理する。

## Requirements

### Requirement: 自動投稿設定の保存
システムはログイン中の利用者について、Last.fm ユーザー名、自動投稿の有効・無効、投稿確率(0〜100 の整数に丸める)、カスタム文、画像添付の有無、フィード非表示の設定をサービスの DB に保存 SHALL する。

#### Scenario: 設定を保存する
- **WHEN** 利用者が Last.fm ユーザー名を含む設定を保存する
- **THEN** 設定が DB に保存され、次回の取り込みから反映される

#### Scenario: ユーザー名が空
- **WHEN** Last.fm ユーザー名が空のまま保存しようとする
- **THEN** `LASTFM_USERNAME_REQUIRED` エラーで保存を拒否する

### Requirement: Last.fm ユーザー名の検証
システムは設定の保存時に Last.fm のユーザー情報 API で指定ユーザーの存在を確認し、確認できない場合は保存を拒否 SHALL する。

#### Scenario: 存在しないユーザー名
- **WHEN** Last.fm が指定ユーザーについてエラーを返す
- **THEN** `LASTFM_USER_NOT_FOUND` エラーで保存を拒否する

### Requirement: フィード非表示設定の単独保存
システムはフィード非表示の設定だけを、Last.fm の検証なしで更新できるようにする SHALL。

#### Scenario: フィード非表示を切り替える
- **WHEN** 利用者がフィード非表示だけを切り替える
- **THEN** Last.fm への問い合わせなしに設定が保存される

### Requirement: 未連携時の案内
システムは自動投稿が無効、または Last.fm ユーザー名が未登録の利用者に、設定を促すバナーを表示 SHALL する。

#### Scenario: 未連携の利用者がトップを開く
- **WHEN** Last.fm 未連携の利用者がトップページを開く
- **THEN** 設定ページへの案内バナーが表示される
