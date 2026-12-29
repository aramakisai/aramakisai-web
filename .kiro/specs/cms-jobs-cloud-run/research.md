# Research & Design Decisions: cms-jobs-cloud-run

## Summary
- **Feature**: `cms-jobs-cloud-run`
- **Discovery Scope**: Extension (既存の Payload ジョブ設定・フック・Cloud Run 構成への統合。外部連携とセキュリティを含むため full discovery の観点で調べた)
- **Key Findings**:
  - commit 後・同じリクエストの中でジョブを実行できる位置は、`route.ts` が Response を受け取ってから返すまでの間だけ。`after()` は `cpu_idle = true` の Cloud Run でほぼ進まない (gap-analysis.md 1.7)。
  - Payload 3.88.0 の `runByID` は `processing` を条件にせず、ジョブ取得に排他が無い。確保だけを条件付き UPDATE で自前に持てば、実行・再試行の記録は Payload に任せられる。3.94.0 以降は `runByID` 自身が `processing = false` のジョブだけを取得する。
  - nodemailer の接続確立後のタイムアウト・切断の Error は送信の段階を残さず、本文の送信後の失敗を区別できない。区別できるのは、サーバーの応答があった失敗と、接続段階・再キュー上限など送信前に確定する失敗だけ。

## Research Log

### Cloudflare 経由の Scheduler の POST と Authorization
- **Context**: gap-analysis.md 6.3 の 1・2。入口を `https://cms.aramakisai.com` の POST にするため。
- **Sources Consulted**: GCP 上の実測 (2026-12-29、プロジェクト `aramakisai-home-page`、使い捨ての SA と Scheduler ジョブ 2 つを作成し、計測後に削除)。https://developers.cloudflare.com/fundamentals/reference/http-request-headers/
- **Findings**:
  - `POST https://cms.aramakisai.com/api/payload-jobs/run` を OIDC あり (A)・なし (B) で各 3 回呼んだ。6 回とも Cloudflare に止められず `cms-prod` のコンテナに届き、`access-log.cjs` の行が残った。status は 404 (Payload 3.88.0 の `/payload-jobs/run` は GET だけを定義しており、POST はどのルートにも一致しない。ハンドラは動いていない)。
  - Cloud Run のリクエストログの `requestSize` は、A が B より 795〜796 バイト大きかった。本文と他のヘッダは同じで、差は `Authorization: Bearer <JWT>` 1 本の長さに当たる。Authorization は Cloudflare を通り、Google のフロントエンドまで届いている。
  - Google のフロントエンドから invoker IAM 無効のコンテナまで、Authorization が署名付きのまま届くことは前回の実測で確認済み (gap-analysis.md 3.5)。
  - Cloudflare の公式記述: 「Cloudflare passes all HTTP request headers to your origin web server」。削除・書き換えの一覧に Authorization は無い。
- **Implications**: 入口は `POST /api/jobs/run` をカスタムドメインで受け、アプリ内で Authorization を検証する構成で成立する。

### Payload 3.88.0 のジョブ API
- **Context**: 確保の方式と、招待の「再試行しない失敗」の手段。
- **Sources Consulted**: `payloadcms/payload` の `v3.88.0` タグ。`packages/payload/src/queues/operations/runJobs/index.ts`・`errors/handleTaskError.ts`・`utilities/updateJob.ts`・`localAPI.ts`、`packages/drizzle/src/upsertRow/index.ts`。リリース v3.90.0・v3.94.0・v3.97.0 との比較。
- **Findings**:
  - `runByID` は id だけで `processing = true` に更新して実行し、`processing`・`waitUntil`・`completedAt`・`hasError` を条件にしない (`runJobs/index.ts:200-214`)。`handleSchedules` は呼ばない。`req` を渡さなければ、ジョブ行の更新は 1 回ごとに独立したトランザクションで commit される。
  - 再試行させずに失敗で終える手段は `JobCancelledError` だけ (`payload` から export)。`has_error = true`・`error = { cancelled: true, message }`・`processing = false` になり、行は削除されない。`{ state: 'failed' }` の返却や `TaskError` は通常の例外と同じく再試行される。
  - 普通の例外では、`retries: 2` は最大 3 回、待ち時間なし。最終失敗で `has_error = true`、`error.message` に元の例外の message が残る。
  - `jobs.queue` の戻り値は作成した行全体で、`id` を含む。
  - `payload_jobs` の列: `id`・`input`・`completed_at`・`total_tried`・`has_error`・`error`・`task_slug` (enum)・`queue`・`wait_until`・`processing`・`updated_at`・`created_at`。`updated_at` は取得時にも更新される。
  - 上流の修正: `updateJobs` の例外時に rollback しない件は v3.94.0 で修正 (PR #19543)。UPDATE が 0 行のときの `'_rels' in undefined` は v3.90.0 でガードが入った。v3.94.0 で `runByID` は `processing = false` のジョブだけを取得するようになった (PR #18709)。
- **Implications**: 3.88.0 のまま、確保 (条件付き UPDATE) → `runByID` の順で使う。接続リークは v3.94.0 と同じ修正を pnpm patch で当てる。アップグレード時は確保を `runByID` に任せる形へ置き換える。

### nodemailer 9.1.1 の失敗の分類
- **Context**: 要件 2.2 (送ったか分からないときは再送しない) と 2.3 (定義どおり再試行する) を両立させるため。
- **Sources Consulted**: `nodemailer/lib/smtp-connection/index.js` (`_formatError`、タイムアウト・切断の処理、DATA 後の応答処理)、`lib/smtp-pool/index.js`。ローカルのダミー SMTP サーバーでの実測 (外部サーバーには接続していない)。
- **Findings**:
  - 応答があった失敗は段階が分かる: `EAUTH` (AUTH)・`ETLS` (STARTTLS)・`EENVELOPE` (MAIL FROM・RCPT TO・DATA コマンド)・`EMESSAGE` (本文後の 4xx/5xx、受理されていない)。`EPROTOCOL`・`EDNS` も本文送信前。
  - 接続確立後のタイムアウトは `ETIMEDOUT`、切断は `ECONNECTION` で、どちらも `command: 'CONN'`。EHLO・MAIL・DATA・本文送信後のどの段階で止めても同じ Error になった (実測)。
  - 接続段階の失敗は区別できる (ソース): 接続のソケットエラーは元の Error に `code: 'ESOCKET'` を付けるだけで `syscall: 'connect'` が残る。接続のタイムアウトは message `Connection timeout`、greeting 待ちのタイムアウトは `Greeting never received`。pool の再キュー上限到達は `code` の無い `Reached maximum number of retries after connection was closed`。
  - pool (`maxConnections: 1`) では同時の `sendMail` がキューで直列になる。キュー待ちはタイムアウトの対象外。
  - `maxRequeues` 未設定だと、greeting 前に切断するサーバーに対して再接続を無制限に繰り返し、`sendMail` の Promise が終わらない (実測)。再キューは本文送信前の失敗に限られ、重複送信にはならない。
  - 1 通の失敗確定までの上限はソースから導けない (`socketTimeout` は無通信時間で、通信のたびにリセットされる)。応答が完全に止まった場合の目安は DNS 30 秒 + 接続 10 秒 + 止まった段階の 10 秒。
- **Implications**: 応答のあった失敗、接続段階の失敗、再キュー上限、`sendEmail` の前の失敗を「再試行する失敗」、それ以外を「送ったか分からない失敗」に分ける。`maxRequeues: 2` を設定する。

### タイムアウトと実行の重なり
- **Context**: リクエスト内の実行と入口の打ち切り時間、回収の閾値。
- **Sources Consulted**:
  - https://developers.cloudflare.com/fundamentals/reference/connection-limits/
  - https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-524/
  - https://docs.cloud.google.com/run/docs/configuring/request-timeout
  - https://docs.cloud.google.com/run/docs/container-contract
  - https://docs.cloud.google.com/scheduler/docs/reference/rest/v1/projects.locations.jobs
  - https://cloud.google.com/scheduler/pricing
- **Findings**:
  - Cloudflare のオリジン応答待ちの上限は 125 秒で、超えると 524 (変更は Enterprise のみ)。
  - Cloud Run のリクエストタイムアウトの既定は 300 秒。超えると 504 を返すが「The container might continue processing the aborted request」。request-based billing では「CPU is allocated when instances are processing requests」。例外的に処理中のインスタンスにも停止 (SIGTERM、10 秒後に SIGKILL) が起こりうる。
  - Scheduler の `attemptDeadline` は既定 3 分 (15 秒〜30 分)。「Cloud Scheduler will never allow two simultaneously outstanding executions」。料金はジョブ単位で 0.10 USD/31 日、請求先アカウントあたり 3 ジョブ無料。
  - `cms-prod` は `timeout`・`max_instance_request_concurrency` 未指定 (既定 300 秒・80)、`DB_POOL_MAX = 5`、min 0・max 2。
- **Implications**: リクエスト内は打ち切り 30 秒 (125 秒の内側に保存の処理時間と 1 件分の所要時間を収める)、入口は 60 秒 (180 秒の attempt deadline の内側)。回収の閾値 10 分は Cloud Run のリクエストタイムアウト 300 秒の 2 倍。入口どうしは重ならない。

### aramakisai-infra の規約
- **Context**: Scheduler・SA・env の追加箇所。
- **Sources Consulted**: aramakisai-infra `origin/main` の `terraform/gcp_project.tf:24-41`・`gcp_iam.tf:1-41,61-74`・`gcp_run.tf:252-366`、`CLAUDE.md`、`.kiro/specs/gcp-cms-platform/design.md` (ConnectionBudget)。
- **Findings**:
  - API は `google_project_service.apis` の `toset([...])` に 1 行で足す。SA は `local.cms_service_accounts` に名前を足す。既存の名前は `cms-<env>-<役割>` (`cms-prod-runtime` 等) と `cms-<用途>`。
  - `terraform-apply` SA はプロジェクトの `roles/owner` を持つ。`cms-prod` の平文 env は `merge(..., {...})` の map に足し、SA のメールは `google_service_account.cms[...]` で参照できる (`DB_USER` の前例)。`CMS_PUBLIC_URL` は `https://cms.aramakisai.com`。
  - main への push で自動 plan し、作成・更新だけなら自動 apply、削除・置換があれば止まる。PR では plan が出ない。
  - gcp-cms-platform は実装済み (phase `completed`)。ConnectionBudget の「S-4 のジョブ」の行は「S-4 の design で決める / 未定」で、他の合計 22 が利用可能 22 にちょうど収まる。
- **Implications**: 新規ファイル `gcp_scheduler.tf`、SA `cms-prod-scheduler`。本 spec の接続数は追加 0。

## Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations | Notes |
|--------|-------------|-----------|---------------------|-------|
| A: フックから `after()` + 標準の `/api/payload-jobs/run` | 既存の仕組みの拡張 | 変更が少ない | `cpu_idle = true` で `after()` がほぼ進まない (実測)。標準の入口は排他・回収・対象の限定が無く、`access.run` を開ける | 不採用 |
| B: route ラッパー + 専用の入口 | commit 後・応答前に実行、入口で再実行と回収 | 処理中の CPU で動く。対象・認証・回収をサーバー側に集められる | 自動生成の `route.ts` を包む。一括招待で応答が延びる | 採用 |
| C: `after()` + 専用の入口 (`cpu_idle = false`) | 費用構造を変えて `after()` の CPU を確保 | `route.ts` を触らない | レスポンス後の実行で要件 1.1 の「リクエストの処理内」に当たらない。費用構造が変わる。`cpu_idle = false` は未実測 | 不採用 |

## Design Decisions

### Decision: リクエスト内の実行は route ラッパーで行う
- **Context**: 要件 1.1・1.3。commit 後のフックが Payload に無い。
- **Alternatives Considered**:
  1. `after()` — レスポンス後で要件に当たらず、`cpu_idle = true` では進まない
  2. `cpu_idle = false` にして `after()` — 要件に当たらず、費用構造が変わる
- **Selected Approach**: `route.ts` の export を `withRequestJobs` で包み、AsyncLocalStorage で記録したジョブ ID を Response 受け取り後に実行する。
- **Rationale**: 確定後かつ応答前で、CPU が割り当てられている唯一の位置。
- **Trade-offs**: 自動生成ファイルへの 1 か所の変更。再生成は単体テストで検知する。一括招待の応答が最大で約 30 秒と 1 件分延びる。
- **Follow-up**: Payload の更新時に `route.ts` の差分を確認する。

### Decision: 確保は自前、実行は `runByID`
- **Context**: 要件 4.1・4.2・4.3。3.88.0 の取得に排他が無い。
- **Alternatives Considered**:
  1. `jobs.run` をそのまま使う — 二重実行と接続リークを実測で確認
  2. Postgres の advisory lock — ジョブの実行中、接続を 1 本余分に保持する
  3. Payload を 3.94 以降へ上げる — 本 spec の範囲を超える依存の更新
- **Selected Approach**: 条件付き UPDATE (`processing = false → true`、`RETURNING id`) で確保し、取れた行だけを `runByID` に渡す。
- **Rationale**: 追加の接続を使わず、Payload の再試行・記録・削除をそのまま使える。
- **Trade-offs**: 3.94 以降の `runByID` と衝突する。アップグレード時に置き換える (Revalidation Trigger)。
- **Follow-up**: 統合テスト「確保済みのジョブを runByID が実行する」でアップグレード時に検知する。

### Decision: 接続リークは pnpm patch で直す
- **Context**: `updateJobs` が例外時に rollback せず、プール 5 本が埋まると CMS の DB アクセスが止まる。
- **Alternatives Considered**:
  1. 確保で対象行の欠落を避けるだけ — 管理画面からのジョブ削除・回収後の競合では起こりうる
- **Selected Approach**: v3.94.0 の修正 (PR #19543) と同じく、`payload/dist/queues/utilities/updateJob.js` の `db.updateJobs` と commit を try で包み、例外時に rollback して投げ直す。
- **Rationale**: 根本原因の修正。`cms/patches/` に前例がある。バージョンが変わればパッチは適用されず、更新時に見直せる。
- **Trade-offs**: `TypeError` 自体は残る (`runByID` の reject として扱う)。

### Decision: 招待の失敗を 3 つに分類する
- **Context**: 要件 1.4・2.2・2.3・2.4。現行は送信の失敗を握りつぶしてジョブが成功で終わる。
- **Selected Approach**: 確保時に `invite_status` を NULL にする。再試行する失敗は記録と確保の解放の後に例外、送ったか分からない失敗は記録の後に `JobCancelledError`。同じジョブの再実行で確保が取れず `invite_status` が NULL なら、送ったか分からない失敗として扱う。
- **Rationale**: スキーマを変えずに、送信中・記録済みを区別できる。
- **Trade-offs**: 接続確立後・本文送信前のタイムアウト・切断も再試行されない (nodemailer が段階を区別しないため)。管理画面に失敗として表示され、再送できる。

### Decision: autoRun を撤去する
- **Context**: 要件 1.5・5.1。autoRun は確保を通らずに `jobs.run` を呼ぶ唯一の経路で、本番では `CMS_JOBS_AUTORUN=false` で止めている。
- **Selected Approach**: `jobs.autoRun`・`shouldAutoRun`・`instrumentation.ts` を削除し、infra から `CMS_JOBS_AUTORUN` を除く (cms のデプロイ後)。
- **Rationale**: 確保を通らない経路を残さない。使わない設定を残さない。
- **Trade-offs**: ローカルの開発でも再試行は入口を呼ばない限り走らない。リクエスト内の実行は動く。

### Decision: 待ち時間 10 秒の purge は変えない
- **Context**: 要件 1.2。`REPLICA_LAG_GRACE_MS` は read replica のための待ちで、`CLOUD_SQL_INSTANCE` 設定時はレプリカを使わない。
- **Selected Approach**: フックの待ち時間はそのままにし、リクエスト内では実行せず Scheduler が拾う (要件 1.2 が認める形)。
- **Rationale**: 既存のフックの意味を変えない。purge の遅れは最大で約 70 秒。

## Risks & Mitigations
- Payload の更新で `route.ts` が再生成されラッパーが外れる — 単体テストで検知
- Payload 3.94 以降で確保と `runByID` が衝突する — Revalidation Trigger、統合テストで検知
- 一括招待で応答が延びる — 打ち切り 30 秒、残りは Scheduler
- 送信前の一時的な SMTP の失敗が再試行されない — 管理画面の失敗表示から再送
- 本番に残る駐車場のジョブ行 — `task_slug` の条件で触れない (削除は discontinued-features-removal)

## References
- [Cloudflare: HTTP request headers](https://developers.cloudflare.com/fundamentals/reference/http-request-headers/) — ヘッダの転送
- [Cloudflare: Connection limits](https://developers.cloudflare.com/fundamentals/reference/connection-limits/) — Proxy Read Timeout 125 秒
- [Cloud Run: Request timeout](https://docs.cloud.google.com/run/docs/configuring/request-timeout) — 既定 300 秒、超過後の処理
- [Cloud Run: Container runtime contract](https://docs.cloud.google.com/run/docs/container-contract) — CPU 割り当てと SIGTERM
- [Cloud Scheduler: REST v1 jobs](https://docs.cloud.google.com/scheduler/docs/reference/rest/v1/projects.locations.jobs) — attemptDeadline、実行の重なり
- [Cloud Scheduler: HTTP target auth](https://docs.cloud.google.com/scheduler/docs/http-target-auth) — OIDC トークン
- [Cloud Scheduler: Pricing](https://cloud.google.com/scheduler/pricing)
- payloadcms/payload PR #19543 (updateJobs の rollback)、PR #18709 (runByID の取得条件)
