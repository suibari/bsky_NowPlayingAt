# Design

## Context

- OAuth のスコープ文字列は `src/lib/server/oauth.ts` と `src/routes/api/auth/login/+server.ts` に重複して書かれている。
- 過去にもプロフィール機能でスコープを追加しており、そのときは「再サインインしてください」というエラー文言(`profile.edit.error.reauth`)で個別に対処した。
- OAuth セッションの復元は Workers 専用の実装になっている(DPoP 鍵に JoseKey を使うため)。自宅サーバーからの書き込みは、共有シークレット付きで Workers のエンドポイントを呼ぶ形が確立している(`/api/auto-post`)。
- 保存済みのセッションは、トークンの組(`tokenSet`)とともに、付与されたスコープ(`scope`)を持つ。
- PDS の書き込み上限は 1 時間 5000 ポイント(create は 1 件 3 ポイント)。`applyWrites` は 1 回 200 件まで。
- 重複除去・引き継ぎ表示・TID の生成は `add-teal-play-layer` の `shared/plays.ts` を使う。

## Goals / Non-Goals

**Goals:**
- 再サインインした瞬間から、コピーの途中でも、過去の履歴が欠けず二重にもならずに表示される。
- コピーは何度中断・再実行しても結果が同じになる(冪等)。

**Non-Goals:**
- 全利用者のコピーを最短で終わらせること。PDS と自宅サーバーの負荷を平準化することを優先する。

## Decisions

### 1. スコープを `shared/oauthScope.ts` に一元化し、不足を判定する関数を置く
- `REQUIRED_SCOPE`(文字列)と `missingScopes(granted: string): string[]` を置く。
- `restoreOAuthSession` の後、またはセッション取得時に `tokenSet.scope` を見て判定する。
- `/api/me` が `needsReauth: boolean` を返し、ルートレイアウトの全画面案内コンポーネントがそれを見て表示する。
- 書き込みを伴う API は、共通のガード `requireScopes(session)` を通す。足りなければ 403 と `REAUTH_REQUIRED` を返す。受け口は 401 を返す(ListenBrainz のクライアントにトークンの再設定を促すため)。
- 検討した代替案: 書き込みを試して PDS のエラーで判定する → PDS ごとにエラーの形が違ううえ、利用者に分かるのが失敗した後になるため不採用。

### 2. コピーは「Workers が 1 バッチ実行、自宅サーバーが日程を管理」に分担する
- Workers に `POST /api/migration/batch` を作る(共有シークレット付き)。中身は `{ did }`。1 回の呼び出しで最大 200 件をコピーし、`{ copied, remaining, done, retryAfter? }` を返す。
- 自宅サーバーは 1 分ごとに、DB から処理対象を選んでバッチを呼ぶ。処理対象は、状態が `pending` / `running` で、次回の実行時刻を過ぎた利用者。
- 1 利用者あたり、1 時間に最大 5 バッチ(1000 件)までにする。次回の実行時刻は 12 分後にする。
- 全体の同時実行数は、自宅サーバー側で最大 3 利用者までにする。
- 検討した代替案:
  - Workers の Cron Trigger だけで回す → 長時間の状態管理と PostgREST 越しのロックが複雑になるため不採用。
  - 自宅サーバーで OAuth セッションを直接復元する → 既存の Workers 専用の実装と二重管理になるため不採用。

### 3. 冪等性は「旧 rkey から決まる TID」と、書き込み前の存在確認で保証する
- コピー先の rkey は TID にする。時刻部分は `postedAt`(マイクロ秒)、clock id(10 ビット)は旧履歴の rkey のハッシュ値から決める。こうすると、同じ旧履歴からは常に同じ rkey が作られる。
- 1 バッチの手順:
  1. 旧履歴を cursor から古い順に最大 200 件読む。
  2. コピー先の rkey を計算する。
  3. その時間範囲の `fm.teal.feed.play` を `listRecords` で取得し、すでにある rkey を除く。
  4. 残りを `applyWrites` の create でまとめて作成する。
  5. cursor を進める。
- 同じ rkey で create すると PDS がエラーにするので、存在確認は必須にする。
- 検討した代替案: DB に「コピー済みの旧 rkey」の一覧を持つ → 件数が多く、PDS 上の実態とずれる可能性があるため不採用。

### 4. 状態を管理するテーブル
`nowplayingat.history_migrations`:

| 列 | 内容 |
|---|---|
| `did` | 主キー |
| `status` | `pending` / `running` / `done` / `declined` / `failed` |
| `cursor` | 旧履歴の rkey |
| `copied`、`total` | コピー済み件数 / 全件数 |
| `next_run_at` | 次回の実行時刻 |
| `last_error` | 失敗の理由 |
| `created_at`、`updated_at` | 作成・更新日時 |

状態の移り変わり:
- 再サインイン時(callback で、必要なスコープがそろっていれば):行がなければ `pending` で作る。`failed` なら `pending` に戻す。`declined` / `done` はそのままにする。
- バッチ実行中は `running`。全件処理したら `done`。セッション失効は `failed`。PDS の 429 は `retryAfter` を `next_run_at` に反映し、状態は `running` のままにする。
- 辞退で `declined`、再開で `pending` に戻す。

### 5. 引き継ぎ表示はコピーの進み具合に関係なく成り立つ
- 読み取り側(`add-teal-play-layer`)は、旧履歴と、それをコピーした再生を「曲が同じで `playedTime` と `postedAt` が秒単位で一致する」という規則で突き合わせる。
- そのため、コピーの途中でも、コピー済みの分は teal の再生として、未コピーの分は旧履歴として表示され、欠けも重複もない。
- コピーした再生の `submissionClientAgent` は `nowplayingat/<version> (+https://nowplayingat.suibari.com; migrated)` にする。Jetstream の検知は、この接頭辞で除外される。

### 実行場所のまとめ

| 構成要素 | 実行場所 |
|---|---|
| スコープの判定・全画面の案内 | Workers / ブラウザ |
| `/api/migration/batch`(1 バッチのコピー) | Workers → 利用者の PDS |
| コピーの日程管理 | 自宅サーバー → PostgreSQL(直接) |
| 進捗表示・辞退・再開の API | Workers → PostgREST |

## Risks / Trade-offs

- [切替日の直後に、再サインインとコピーが集中する] → 同時実行数とペースを制限する。全員が終わるまでに時間がかかるが、表示は欠けない。
- [PDS によって、レート制限の値が既定と違う] → 429 と `Retry-After` に従う。利用者ごとに次回の実行時刻を後ろへずらす。
- [ほぼ同じ時刻の旧履歴が、別々の再生として TID の順序で並ぶ] → 時刻部分はマイクロ秒単位、clock id はハッシュなので、衝突は事実上起きない。万一衝突したら、そのバッチの後続の存在確認で検出し、スキップしてログに残す。
- [teal の lexicon が変わり、コピー済みの再生が古い形になる] → 読み取り側の変換層で吸収する。コピーのやり直しは行わない。
- [利用者が再サインインしないままになる] → 旧履歴は表示され続けるので、データは失われない。再サインインまでは記録できないことを案内に明記する。

## Migration Plan

- 4 つの change を同じ切替日に一括でデプロイする。
- デプロイ順:
  1. DB に `history_migrations` を作成する。
  2. Workers をデプロイする(この時点から、既存のセッションは再認可が必要と判定される)。
  3. 自宅サーバーでコピーのスケジューラを有効にする。
- ロールバック:スケジューラを止め、Workers を前の版に戻す。コピー済みの `fm.teal.feed.play` は PDS に残るが、旧版は読まないので表示に影響はない。
