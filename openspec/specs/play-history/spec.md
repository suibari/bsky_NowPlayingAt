# play-history Specification

## Purpose
利用者の再生履歴を利用者自身の PDS に保存し、プロフィール・タイムライン・Hot ランキング・統計の元データとして提供する。

## Requirements

### Requirement: 再生履歴レコードの保存先
システムは新しい再生記録を、利用者の PDS の `fm.teal.feed.play` コレクションに teal.fm lexicon の形式で保存 SHALL する。曲名 (`trackName`)、アーティスト (`artists[].artistName`)、アルバム (`releaseName`)、再生日時 (`playedTime`)、楽曲リンク (`originUri`、ある場合)、送信クライアント (`submissionClientAgent`、なうぷれあっとの識別子とバージョン) を含める。`com.suibari.nowplayingat.history` には新しいレコードを作成してはならない (MUST NOT)。

#### Scenario: 自動取り込みによる記録
- **WHEN** 自動取り込みで曲が記録される
- **THEN** `fm.teal.feed.play` レコードが作成され、`com.suibari.nowplayingat.history` レコードは作成されない

#### Scenario: 手動記録
- **WHEN** 利用者が検索結果から曲を選んで記録する
- **THEN** 楽曲リンクを `originUri` に持つ `fm.teal.feed.play` レコードと、それを参照する共有情報レコードが作成される

### Requirement: 再生履歴の削除
システムはログイン中の利用者が自分の再生を削除できるようにする SHALL。削除対象が teal の再生レコード (`fm.teal.feed.play` または `fm.teal.alpha.feed.play`) であれば、それを参照する `com.suibari.nowplayingat.share` レコードもあわせて削除する。削除対象が旧 `com.suibari.nowplayingat.history` であれば、そのレコードを削除する。

#### Scenario: 共有情報つきの再生を削除
- **WHEN** 利用者が、共有情報レコードから参照されている自分の teal 再生を削除する
- **THEN** 該当する `fm.teal.feed.play` レコードと、それを参照する `com.suibari.nowplayingat.share` レコードが PDS から削除される

#### Scenario: 自分の履歴を削除
- **WHEN** 利用者が自分の旧形式の履歴を 1 件削除する
- **THEN** 該当する `com.suibari.nowplayingat.history` レコードが PDS から削除される

### Requirement: 再生履歴の閲覧
システムは任意の利用者の再生履歴を、その利用者の PDS の `fm.teal.feed.play`、`fm.teal.alpha.feed.play`、`com.suibari.nowplayingat.history` から取得し、1 つの再生一覧として再生日時の新しい順に、ページ単位で表示 SHALL する。ログインは不要とする。共有情報レコードがある再生には、コメント・Bluesky 投稿・楽曲リンク・ジャケット画像を重ねて表示する。

#### Scenario: 他の利用者のプロフィールを開く
- **WHEN** 誰かがある利用者のプロフィールを開く
- **THEN** その利用者の teal 再生(新旧 namespace)と旧履歴が、再生日時の新しい順に 1 つの一覧で表示される

#### Scenario: 他の scrobbler で記録された再生
- **WHEN** 利用者がなうぷれあっと以外のクライアントで `fm.teal.feed.play` を記録している
- **THEN** その再生もなうぷれあっとの再生一覧に表示される

#### Scenario: ページ送り
- **WHEN** 利用者が再生一覧の続きを読み込む
- **THEN** 3 つのコレクションをまたいで、前ページの最後より古い再生が重複も欠落もなく返る

### Requirement: 履歴を元にした集計
システムは登録利用者全員の統合された再生一覧(teal 再生の新旧 namespace と旧履歴を重複除去したもの)を定期的に走査し、全体の再生数、日別再生数、アーティスト索引、利用者ごとの集計(曲・アーティスト・時間帯・ジャンル)、Hot ランキング、フォロー中ユーザーのタイムラインを生成 SHALL する。曲の同一性はアーティストと曲名を正規化した組で判定し、どちらも空の場合のみ楽曲リンクで判定する。

#### Scenario: 同じ曲の異なる取得元
- **WHEN** 同じアーティスト・曲名の再生が、楽曲リンクのない記録とリンクのある記録の両方にある
- **THEN** 集計上は同じ 1 曲として数える

#### Scenario: 移行コピー済みの旧履歴
- **WHEN** 旧履歴と、それを teal 形式にコピーした再生の両方が PDS にある
- **THEN** 集計では 1 回の再生として数える

### Requirement: 共有情報レコード
システムは、teal の再生に含められない共有情報を、利用者の PDS の `com.suibari.nowplayingat.share` に保存 SHALL する。共有情報は、参照先の再生 (`fm.teal.feed.play` の URI と CID)、Bluesky 投稿の AT-URI、コメント、楽曲リンク (Spotify / YouTube)、ジャケット画像の URL または blob、作成日時を持つ。共有情報レコードは、Bluesky に投稿した再生と手動記録した再生についてのみ作成する。

#### Scenario: 自動取り込みで Bluesky に投稿した
- **WHEN** 自動取り込みの再生が投稿確率に当たり、Bluesky に投稿される
- **THEN** 再生を参照し、投稿の AT-URI とジャケット画像を持つ `com.suibari.nowplayingat.share` レコードが作成される

#### Scenario: 自動取り込みで投稿しなかった
- **WHEN** 自動取り込みの再生が投稿確率に外れる
- **THEN** `fm.teal.feed.play` のみ作成され、`com.suibari.nowplayingat.share` は作成されない

### Requirement: 旧履歴の変換表示
システムは旧 `com.suibari.nowplayingat.history` レコードを、teal の再生と同じ項目(曲名、アーティスト、アルバム、再生日時、楽曲リンク)と共有情報(コメント、Bluesky 投稿、ジャケット画像、Spotify / YouTube リンク)に変換して表示 SHALL する。再生日時には旧レコードの `postedAt` を用いる。旧レコードは書き換えも削除もしてはならない (MUST NOT)。

#### Scenario: 移行前の利用者のプロフィール
- **WHEN** 旧履歴しか持たない利用者のプロフィールを開く
- **THEN** 旧履歴が欠けることなく、コメントや投稿へのいいねを含めて従来どおり表示される

### Requirement: 重複する再生の除去
システムは統合された再生一覧で、次の再生を同一とみなし 1 件だけ返す SHALL。teal 再生が優先される。1 の組では、teal 再生に共有情報レコードがなければ、旧履歴のコメント・Bluesky 投稿・ジャケット画像・楽曲リンク・ジャンルを引き継いで表示する。
1. 旧履歴と、アーティスト・曲名(正規化後)が同じで、`playedTime` が旧履歴の `postedAt` と秒単位で一致する teal 再生
2. 異なるクライアントが記録した teal 再生のうち、アーティスト・曲名(正規化後)が同じで、再生日時の差が 120 秒以内のもの
3. 同じクライアントが記録した teal 再生のうち、アーティスト・曲名(正規化後)と `playedTime` が完全に一致するもの(再送による重複)

#### Scenario: コピー済みの旧履歴
- **WHEN** 旧履歴と、同じ曲で `playedTime` が `postedAt` と一致する teal 再生がある
- **THEN** 一覧には teal 再生のみが表示され、旧履歴のコメント・投稿へのいいね・ジャケット画像はそのまま表示される

#### Scenario: 2 つの scrobbler が同じ再生を記録
- **WHEN** なうぷれあっとと他のクライアントが、同じ曲を 30 秒差で `fm.teal.feed.play` に記録した
- **THEN** 一覧には 1 件だけ表示される

#### Scenario: 一括取り込みの再送
- **WHEN** 同じクライアントが同じ曲・同じ `playedTime` の teal 再生を 2 件作成した
- **THEN** 一覧には 1 件だけ表示される

#### Scenario: 同じ曲を続けて 2 回聴いた
- **WHEN** 同じクライアントが同じ曲を 4 分差で 2 回記録した
- **THEN** 2 件の再生として表示される

### Requirement: ジャケット画像とジャンルの補完
システムは、ジャケット画像を持たない再生(共有情報レコードのない teal 再生)について、アーティスト・曲名・アルバムから画像を解決して表示 SHALL する。teal 再生にはジャンルがないため、集計に用いるジャンルはアーティスト・曲単位でサービス側にキャッシュした値から補完 SHALL する。補完に失敗しても再生の表示や集計を妨げてはならない (MUST NOT)。

#### Scenario: 画像のない teal 再生を表示
- **WHEN** 共有情報のない teal 再生を一覧に表示する
- **THEN** アーティスト・曲名・アルバムから解決したジャケット画像が表示され、解決できなければ既定の画像が表示される

#### Scenario: ジャンルが未取得のアーティスト
- **WHEN** 集計時に、ジャンルのキャッシュがないアーティストの再生がある
- **THEN** その再生はジャンルなしで集計され、ジャンルは後から取得してキャッシュされる
