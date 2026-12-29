# Design Document: cms-jobs-cloud-run

## Overview

**Purpose**: 招待メール (`sendInvitation`) とメディアのエッジキャッシュ purge (`purgeMediaEdgeCache`) のジョブを、常駐の worker なしで Cloud Run 上の CMS が実行する。

**Users**: 実行委員 (招待の送信・メディアの更新)、学生団体の担当者 (招待メールの受信者)、運用者 (失敗したジョブの確認)。

**Impact**: 現在はジョブを実行する主体が無く、キューに積まれるだけになっている。本 spec で次の 2 経路を足す。

- REST のリクエストが自分でキューに入れたジョブを、保存の commit 後・レスポンスを返す前に同じリクエストの中で実行する
- Cloud Scheduler が 1 分ごとに認証付きの入口を呼び、再試行の対象になったジョブと、処理中のまま止まったジョブを実行する

Payload の autoRun は撤去する。

### Goals

- 招待とメディアの更新の直後に、同じリクエストの中でジョブが実行される (1.1, 1.2)
- 一時的な失敗は、定義された回数まで Scheduler 経由で再実行される (2.1, 2.3)
- 複数インスタンス・複数経路から同時に実行されても、招待メールは 1 通だけ送られる (4.1)
- DB 接続は `cms-prod` の既存のプール (5 本) の中で賄い、接続予算を増やさない (4.3)

### Non-Goals

- Payload のアップグレード (3.94 以降はジョブ取得の排他が入る。研究ログ参照)
- 駐車場のジョブ・残存するジョブ行の削除 (discontinued-features-removal)
- `cms-staging` の Scheduler (staging は SMTP と purge のトークンを持たず、ジョブは必ず失敗する)
- 監視・アラート (cloud-monitoring-migration)

## Boundary Commitments

### This Spec Owns

- `sendInvitation`・`purgeMediaEdgeCache` の実行経路 (リクエスト内の実行と、Scheduler からの入口)
- ジョブの確保 (claim)・処理中のまま止まったジョブの回収・実行対象のタスクの限定
- 招待メールの送信結果の分類 (再試行する失敗 / 送ったか分からない失敗) と、`users.invite_*` への記録
- 入口 `POST /api/jobs/run` の契約と、Scheduler の OIDC トークンの検証
- aramakisai-infra の Scheduler ジョブ・Scheduler 用 SA・API の有効化・`cms-prod` の環境変数 `CMS_JOBS_INVOKER`
- autoRun の撤去 (`CMS_JOBS_AUTORUN` を含む)
- Payload 3.88.0 の `updateJobs` の接続リークを直す pnpm patch

### Out of Boundary

- ジョブの定義 (タスクの slug・入力・再試行回数・待ち時間) の変更。既存の値をそのまま使う
- 招待メールの本文・トークン発行の仕組み・SMTP の接続先 (mail-workspace-migration)
- Cloud Run サービス・Cloud SQL・Secret Manager の構成と、gcp-cms-platform の ConnectionBudget の表の書き換え
- Payload の `/api/payload-jobs/run`・`/handle-schedules` (閉じたまま、`access.run: () => false`)
- `cms-staging` の Scheduler と、staging の SMTP 設定

### Allowed Dependencies

- Payload Local API (`payload.jobs.queue`・`payload.jobs.runByID`)、`payload.db.drizzle` での生 SQL (既存の `claimSend` と同じ使い方)
- `jose` (導入済み) と Google の公開鍵 (`https://www.googleapis.com/oauth2/v3/certs`)
- `node:async_hooks` の `AsyncLocalStorage` (既存の `cms/src/lib/file-response-headers.ts` と同じ)
- nodemailer の SMTP pool (既存の設定に `maxRequeues` を足す)
- aramakisai-infra の Terraform (既存の `google_service_account.cms`・`google_project_service.apis`・`google_cloud_run_v2_service.cms_prod`)

### Revalidation Triggers

- Payload を 3.94.0 以降に上げるとき: `runByID` が `processing = false` のジョブしか取得しなくなる (PR #18709)。自前の確保と衝突するため、確保を `runByID` 自身に任せる形へ置き換える。pnpm patch もバージョン不一致で適用されなくなる
- `route.ts` が Payload の更新で再生成されたとき (ラッパーが外れる。テストで検知する)
- `cms-prod` の `DB_POOL_MAX`・リクエストタイムアウト・`cpu_idle` を変えるとき (並列数・回収の閾値の前提)
- nodemailer を 9.1.1 から上げるとき (招待の失敗の分類が Error の message に依存する)
- Cloudflare をやめる、またはオリジンの応答待ちの上限が変わるとき (リクエスト内の実行の打ち切り時間の前提)
- `cms-prod` の公開 URL (`CMS_PUBLIC_URL`) を変えるとき (OIDC の audience が変わる)

## Architecture

### Existing Architecture Analysis

- REST の保存はすべて自動生成の `cms/src/app/(payload)/api/[...slug]/route.ts` を通る。ジョブ行は保存と同じトランザクションで挿入され、commit は Payload のオペレーションの末尾、Response を返す直前に行われる。commit 後に呼ばれるフックは Payload に無い。このため「保存の確定後、同じリクエストの中」で実行できる位置は、`route.ts` が受け取った Response をクライアントへ返すまでの間だけになる。
- `after()` (レスポンス後の処理) は採らない。`cms-prod` は `cpu_idle = true` で、GCP 上の実測ではレスポンス後の CPU がほぼ 0 に絞られ、200ms 相当の計算に 32〜38 秒かかった。要件 1.1 の「リクエストの処理内」にも当たらない。
- Payload 3.88.0 のジョブ取得には排他が無い。`jobs.run` を同時に 2 回呼ぶと、ジョブ 1 件が 30 回中 29 回二重に実行された (ローカル実測)。`runByID` は `processing` を条件にしない。
- `updateJobs` は例外時にトランザクションを rollback しない。対象行が無いと `TypeError` になり、接続が `idle in transaction` のままプールに戻らない (ローカル実測)。Cloud SQL には `idle_in_transaction_session_timeout` が無い。
- `cms-prod` は `invoker_iam_disabled = true` で、Cloud Run の IAM で呼び出し元を検証できない。Scheduler の OIDC トークンはアプリで検証する。

### Architecture Pattern & Boundary Map

```mermaid
graph TB
    Admin[管理画面とAPI] --> CF[Cloudflare]
    Scheduler[Cloud Scheduler 毎分] --> CF
    CF --> Route[REST route ラッパー]
    CF --> Endpoint[jobs run 入口]
    Route --> Hooks[users と media のフック]
    Hooks --> Context[リクエストのジョブ記録]
    Route --> Runner[JobRunner]
    Endpoint --> Verifier[Scheduler トークン検証]
    Endpoint --> Runner
    Runner --> Jobs[payload jobs テーブル]
    Runner --> RunByID[Payload runByID]
    RunByID --> Invitation[招待メール送信]
    RunByID --> Purge[エッジキャッシュ purge]
    Invitation --> SMTP[SMTP]
    Purge --> CFAPI[Cloudflare API]
```

**Architecture Integration**:
- 採用パターン: 「自前の確保 + Payload の `runByID`」。確保 (どのジョブを誰が実行するか) だけを条件付き UPDATE で自前に持ち、実行・再試行の記録・成功時の削除は Payload に任せる。
- 境界: 実行の起点は 2 つ (route ラッパー、入口) だが、確保と実行は `JobRunner` 1 か所に集める。起点は「どのジョブを対象にするか」と「打ち切り時間」だけを渡す。
- 維持する既存パターン: custom endpoint は `cms/src/endpoints/` に置き `payload.config.ts` の `endpoints` に登録する。JWT 検証は `cms/src/auth/access-guard.ts` と同じく `jose` の `createRemoteJWKSet` + `jwtVerify`。生 SQL は `invitation.ts` の `claimSend` と同じく `payload.db.drizzle.execute(sql...)`。依存の修正は `cms/patches/` の pnpm patch。
- 新しい部品の理由: route ラッパーは commit 後の実行位置がそこにしかないため。入口は再実行と回収をサーバー側で行い、実行対象を呼び出し側のクエリに頼らないため。
- steering との整合: Node ランタイムの `cms/` のみ。frontend の Edge 制約に触れない。新しい環境変数は名前だけを tech.md に記す。

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Backend | Payload 3.88.0 (`payload`・`@payloadcms/db-postgres`) | ジョブの実行・再試行の記録 (`runByID`) | `payload@3.88.0` に pnpm patch を 1 件足す |
| Backend | Next.js 16.4.2 (standalone) | REST の route ハンドラ | `route.ts` の export をラッパーで包む |
| Backend | jose (導入済みの版) | Google の OIDC トークン検証 | 依存の追加なし |
| Backend | nodemailer 9.1.1 (`@payloadcms/email-nodemailer` 経由) | 招待メールの送信 | `maxRequeues` を設定に足す |
| Data | Cloud SQL for PostgreSQL 16 (`payload_jobs`・`users`) | 確保・回収の条件付き UPDATE | スキーマ変更なし |
| Infrastructure | Cloud Scheduler (HTTP ターゲット、OIDC) | 入口を 1 分ごとに呼ぶ | 1 ジョブ。請求先アカウントあたり 3 ジョブまで無料 |
| Infrastructure | Cloud Run `cms-prod` | 実行環境 | 設定は環境変数 1 つの追加と `CMS_JOBS_AUTORUN` の削除だけ |

## File Structure Plan

### Directory Structure

```
cms/
├── src/
│   ├── jobs/
│   │   ├── runner.ts              # JobRunner: 対象タスクの定義、確保・回収・runByID の並列実行と打ち切り
│   │   ├── runner.int.test.ts
│   │   ├── request-jobs.ts        # RequestJobs: AsyncLocalStorage でリクエストが積んだジョブ ID を記録し、route ハンドラを包む
│   │   └── request-jobs.int.test.ts
│   ├── auth/
│   │   ├── scheduler-token.ts     # SchedulerTokenVerifier: Google の OIDC トークンの検証
│   │   └── scheduler-token.test.ts
│   └── endpoints/
│       ├── run-jobs.ts            # RunJobsEndpoint: POST /api/jobs/run
│       └── run-jobs.int.test.ts
└── patches/
    └── payload@3.88.0.patch       # updateJobs の例外時に rollback する (confidential:allow)
```

aramakisai-infra:

```
terraform/
└── gcp_scheduler.tf               # cms-prod-run-jobs の Scheduler ジョブ
```

### Modified Files

- `cms/src/app/(payload)/api/[...slug]/route.ts` — `GET`・`POST`・`PATCH`・`PUT`・`DELETE` を `withRequestJobs(...)` で包む。`OPTIONS` は包まない
- `cms/src/collections/users.ts` — `queueInvitationEmail` の `jobs.queue` を `queueRequestJob` に置き換える
- `cms/src/hooks/media-edge-purge.ts` — `queuePurge` の `jobs.queue` を `queueRequestJob` に置き換える (待ち時間 10 秒はそのまま)
- `cms/src/auth/invitation.ts` — 送信結果の分類、失敗時の確保の解放、送ったか分からない場合の `JobCancelledError`
- `cms/src/payload.config.ts` — `jobs.autoRun`・`shouldAutoRun` を削除、`endpoints` に `runJobsEndpoint` を追加、nodemailer の `transportOptions` に `maxRequeues: 2`。`jobs.access.run: () => false` は維持し、コメントを現状に合わせる
- `cms/src/instrumentation.ts`・`cms/src/lib/jobs-autorun.ts`・`cms/src/lib/jobs-autorun.test.ts` — 削除 (autoRun の起動にしか使っていない)
- `cms/pnpm-workspace.yaml` — `patchedDependencies` に `payload@3.88.0` を追加
- `cms/src/auth/invitation.int.test.ts` — 分類ごとの記録と再試行のテストを足す
- `docs/cms-operations.md` — 環境変数一覧に `CMS_JOBS_INVOKER` を足し、`CMS_JOBS_AUTORUN` を除く。ジョブの実行経路の説明を足す
- `.kiro/steering/tech.md` — 環境変数名 `CMS_JOBS_INVOKER` を記す
- aramakisai-infra `terraform/gcp_project.tf` — `google_project_service.apis` に `cloudscheduler.googleapis.com`
- aramakisai-infra `terraform/gcp_iam.tf` — `local.cms_service_accounts` に `cms-prod-scheduler`
- aramakisai-infra `terraform/gcp_run.tf` — `cms-prod` の env に `CMS_JOBS_INVOKER = google_service_account.cms["cms-prod-scheduler"].email`、`cms-prod`・`cms-staging` から `CMS_JOBS_AUTORUN` を削除

## System Flows

### リクエスト内の実行

```mermaid
sequenceDiagram
    participant C as 管理画面
    participant W as route ラッパー
    participant P as Payload REST
    participant H as フック
    participant R as JobRunner
    participant DB as Postgres
    C->>W: PATCH users など
    W->>P: AsyncLocalStorage の中で呼ぶ
    P->>H: afterChange
    H->>DB: jobs.queue を保存と同じトランザクションで挿入
    H->>W: ジョブ ID を記録
    P->>DB: commit
    P-->>W: Response
    W->>R: 記録した ID を打ち切り 30 秒で実行
    R->>DB: 確保 条件付き UPDATE
    R->>R: runByID を並列 2 で実行
    W-->>C: 元の Response
```

- ラッパーは Payload の Response を変更せずに返す。JobRunner の例外・失敗はログに出すだけで、応答の status に影響させない (1.4)。
- 保存が失敗して rollback された場合、記録した ID の行は存在しないため、確保が 0 行になり何も実行しない (1.3)。
- 確保の条件に `wait_until` が過去であることを含むため、待ち時間 10 秒の purge はここでは実行されず、Scheduler の次の呼び出しで拾われる (1.2)。
- ジョブのハンドラの中で積まれたジョブ (ジョブの処理中に発火したフック) は記録の外で実行されるため、リクエスト内では実行せず Scheduler に任せる。

### Scheduler からの再実行

```mermaid
sequenceDiagram
    participant S as Cloud Scheduler
    participant E as jobs run 入口
    participant V as トークン検証
    participant R as JobRunner
    participant DB as Postgres
    S->>E: POST api jobs run と OIDC トークン
    E->>V: Authorization を検証
    V-->>E: 不可なら 401
    E->>R: 回収
    R->>DB: 10 分更新の無い処理中ジョブを処理前に戻す
    E->>R: 期限到来のジョブを打ち切り 60 秒で実行
    loop 打ち切りまで
        R->>DB: 2 件を確保
        R->>R: runByID
    end
    E-->>S: 200 と件数
```

### 招待ジョブの状態

```mermaid
stateDiagram-v2
    [*] --> Claimed: 確保 invite_status を空にする
    Claimed --> Sent: 送信成功
    Claimed --> RetryableFailed: 送信前の失敗または受理されなかった
    Claimed --> Unknown: 送ったか分からない
    RetryableFailed --> [*]: 失敗を記録し確保を解放して例外 再試行へ
    Unknown --> [*]: 失敗を記録し JobCancelledError 再試行しない
    Sent --> [*]: sent を記録
```

- 同じジョブ ID の 2 回目以降の実行 (二重実行・回収後の再実行) で確保が取れない場合、`invite_status` が空なら前回は結果を記録する前に止まったと判断し、Unknown と同じ扱いにする。`invite_status` が空でなければ何もせずに終える (4.1, 2.2)。

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | 招待をリクエスト内で実行 | RequestJobs, JobRunner | `withRequestJobs`, `queueRequestJob`, `runJobs` | リクエスト内の実行 |
| 1.2 | purge をリクエスト内で実行、待ち時間付きは入口で拾える状態で残す | RequestJobs, JobRunner, RunJobsEndpoint | 確保の `wait_until` 条件 | 両フロー |
| 1.3 | 保存の確定後に実行 | RequestJobs | Response 受け取り後に実行 | リクエスト内の実行 |
| 1.4 | ジョブの失敗で保存は成功のまま、再実行の対象に残す | RequestJobs, InvitationSender | ラッパーの例外遮断、`RetryableInvitationError` | リクエスト内の実行、招待ジョブの状態 |
| 1.5 | 常駐の実行主体に頼らない | RequestJobs, RunJobsEndpoint, payload.config | autoRun の撤去 | 両フロー |
| 2.1 | 再試行が残り期限を過ぎたジョブを入口で実行 | RunJobsEndpoint, JobRunner | `runJobs` (ID 指定なし) | Scheduler からの再実行 |
| 2.2 | 処理中のまま止まったジョブを戻す、招待は送信不明なら失敗として記録 | JobRunner, InvitationSender | `recoverStale`, Unknown の扱い | Scheduler からの再実行、招待ジョブの状態 |
| 2.3 | 定義された回数と待ち時間を超えない | JobRunner, InvitationSender | Payload の `retries` に従う、Unknown は再試行しない | 招待ジョブの状態 |
| 2.4 | 使い切った失敗をジョブと `invite_status`・`invite_error` に残す | InvitationSender | 例外の message、`users` の更新 | 招待ジョブの状態 |
| 2.5 | Scheduler を infra の Terraform で管理 | SchedulerJob (infra) | `gcp_scheduler.tf` | — |
| 3.1 | 認証情報付きの Scheduler を受け付ける | SchedulerTokenVerifier, RunJobsEndpoint | `verify` | Scheduler からの再実行 |
| 3.2 | 認証情報なし・他の呼び出し元を拒否 | SchedulerTokenVerifier, RunJobsEndpoint | 401 / 503 | Scheduler からの再実行 |
| 3.3 | Payload のジョブ API を閉じたまま | payload.config | `access.run: () => false` (変更なし) | — |
| 4.1 | 同じ招待の同時実行で送信は 1 回 | JobRunner, InvitationSender | 確保、`claimSend` | 両フロー |
| 4.2 | 同じ purge の同時実行で結果は 1 回と同じ | JobRunner | 確保 | 両フロー |
| 4.3 | 既存の接続の範囲で実行 | JobRunner, payload パッチ | 並列 2、rollback | — |
| 5.1 | 2 つのジョブだけを実行、駐車場のジョブを実行・投入しない | JobRunner, payload.config | `TARGET_TASKS` の条件、autoRun の撤去 | 両フロー |
| 5.2 | Scheduler の定義は入口の呼び出しだけ | SchedulerJob (infra) | `gcp_scheduler.tf` のジョブ 1 つ | — |

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies (P0/P1) | Contracts |
|-----------|--------------|--------|--------------|--------------------------|-----------|
| JobRunner | cms jobs | 対象ジョブの確保・回収・実行 | 1.1, 1.2, 2.1, 2.2, 2.3, 4.1, 4.2, 4.3, 5.1 | Payload runByID (P0), Postgres (P0) | Service, State |
| RequestJobs | cms jobs | リクエストが積んだジョブを commit 後に同じリクエスト内で実行 | 1.1, 1.2, 1.3, 1.4, 1.5 | JobRunner (P0), route.ts (P0) | Service |
| SchedulerTokenVerifier | cms auth | Scheduler の OIDC トークンの検証 | 3.1, 3.2 | jose (P0), Google JWKS (P0) | Service |
| RunJobsEndpoint | cms endpoints | Scheduler の入口 | 1.2, 1.5, 2.1, 2.2, 3.1, 3.2 | SchedulerTokenVerifier (P0), JobRunner (P0) | API, Batch |
| InvitationSender | cms auth (既存の改修) | 送信結果の分類と記録 | 1.4, 2.2, 2.3, 2.4, 4.1 | nodemailer (P0), users (P0) | Service, State |
| payload パッチ | cms 依存 | `updateJobs` の例外時の rollback | 4.3 | payload 3.88.0 (P0) | — |
| SchedulerJob | infra | 入口を 1 分ごとに呼ぶ | 2.5, 5.2 | Cloud Scheduler (P0), cms-prod (P0) | Batch |

### cms jobs

#### JobRunner

| Field | Detail |
|-------|--------|
| Intent | 対象タスクのジョブを排他的に確保し、Payload の `runByID` で実行する |
| Requirements | 1.1, 1.2, 2.1, 2.2, 2.3, 4.1, 4.2, 4.3, 5.1 |

**Responsibilities & Constraints**
- 対象タスクは `sendInvitation`・`purgeMediaEdgeCache` に固定する (`TARGET_TASKS`)。確保・回収のすべての SQL に `task_slug` の条件を付け、それ以外のジョブ行 (本番に残る駐車場のジョブ行を含む) には触れない。
- 確保は 1 文の条件付き UPDATE で行い、`processing = true` と `updated_at = now()` を書いて `RETURNING id` で取れた行だけを実行する。条件は Payload の通常の取得と同じ (`completed_at IS NULL`、`has_error IS NOT TRUE`、`processing = false`、`wait_until` が無いか過去)。ID 指定なしのときは `created_at` の古い順に `LIMIT` 件を `FOR UPDATE SKIP LOCKED` の副問い合わせで選ぶ。READ COMMITTED で同じ行に 2 つの UPDATE が来ると、後の側は先の commit 後に条件を評価し直して 0 行になるため、1 つの行を確保できるのは 1 つの実行主体だけになる。
- 確保した行だけを `runByID` に渡す。存在しない行に `runByID` を向けない (3.88.0 は対象行が無いと TypeError になる)。
- 並列数 2 はプロセス全体の上限とし、モジュール単位のセマフォ (2) をリクエスト内の実行と入口で共有する。確保するのはセマフォの空きと同じ件数だけにし、空きが無ければ空くまで待つ。打ち切り時間を過ぎたら新たに確保しない。確保したまま実行しない行を作らない。
- 1 回の `runJobs` の中で試行したジョブ ID を集合に持ち、確保の条件に `id <> ALL(試行済み)` を足す。`sendInvitation` は backoff の無い `retries: 2` で、失敗すると Payload は `wait_until` を現在時刻、`processing = false`・`has_error = false` で記録する。除外しないと同じ呼び出しのループが直後に再び確保し、3 回の試行を数秒で使い切る。除外により、次の試行は Scheduler の次の呼び出し (1 分後) になる。
- `runByID` は RequestJobs の `AsyncLocalStorage` の外 (`exit`) で呼ぶ。入口も route ハンドラ経由で store の内側にあるため、こうしないとジョブのハンドラが積んだジョブが入口のリクエストに記録される。
- 回収は、`processing = true` のまま `updated_at` が 10 分以上前の対象ジョブを `processing = false` に戻す。`runByID` は取得時と試行の記録時に `updated_at` を更新するため、10 分更新が無い行は実行主体が止まったものとみなす。
- `runByID` は `req` を渡さずに呼ぶ。ジョブ行の更新とハンドラ内の操作は、それぞれ独立したトランザクションで commit される。

**Dependencies**
- Inbound: RequestJobs — ID 指定の実行 (P0)
- Inbound: RunJobsEndpoint — 回収と ID 指定なしの実行 (P0)
- Outbound: `payload.jobs.runByID` — 実行・再試行の記録・成功時の削除 (P0)
- External: Postgres `payload_jobs` — 確保・回収 (P0)

**Contracts**: Service [x] / API [ ] / Event [ ] / Batch [ ] / State [x]

##### Service Interface

```typescript
type TargetTask = 'sendInvitation' | 'purgeMediaEdgeCache';

interface RunJobsOptions {
  /** 指定時はこの ID のうち期限が到来したものだけを対象にする */
  readonly ids?: readonly number[];
  /** この時刻を過ぎたら新たに確保しない (Date.now() 基準のミリ秒) */
  readonly deadline: number;
}

interface RunSummary {
  readonly claimed: number;
  readonly succeeded: number;
  readonly failed: number;
}

interface JobRunner {
  recoverStale(payload: Payload): Promise<{ readonly recovered: number }>;
  runJobs(payload: Payload, options: RunJobsOptions): Promise<RunSummary>;
}
```

- Preconditions: `payload` は初期化済み。`ids` が空配列なら何もしない。
- Postconditions: 確保した行はすべて `runByID` に渡した。`runByID` の reject は `failed` に数え、例外として外へ投げない。
- Invariants: 対象外のタスクの行を更新しない。同じ行を同時に 2 つの実行主体が確保しない。

##### State Management

- State model: `payload_jobs.processing` を確保の印に使う。`false → true` は JobRunner の確保だけが行い、`true → false` は Payload (完了・失敗の記録) と JobRunner の回収が行う。
- Persistence & consistency: 確保・回収は自動 commit の 1 文。
- Concurrency strategy: 条件付き UPDATE による行単位の排他。プロセス全体の並列数はモジュール単位のセマフォで 2 (定数)。`DB_POOL_MAX = 5` のうち 3 本を通常のリクエストに残す。

**Implementation Notes**
- Integration: 生 SQL は `payload.db.drizzle.execute(sql...)` を使う (既存の `claimSend` と同じ)。列名は `payload_jobs` の `id`・`task_slug`・`processing`・`completed_at`・`has_error`・`wait_until`・`created_at`・`updated_at`。
- Validation: 同じ ID に対する 2 つの `runJobs` の同時呼び出しでハンドラが 1 回だけ呼ばれること、失敗したジョブが同じ呼び出しで再び確保されないことを統合テストで確かめる。
- Risks: Payload 3.94 以降の `runByID` は `processing = false` のジョブしか取得しない。アップグレード時は Revalidation Triggers に従って確保を置き換える。統合テスト「確保済みのジョブを runByID が実行する」がアップグレード時に失敗して検知する。

#### RequestJobs

| Field | Detail |
|-------|--------|
| Intent | リクエストが積んだジョブ ID を記録し、Response を受け取った後、返す前に JobRunner で実行する |
| Requirements | 1.1, 1.2, 1.3, 1.4, 1.5 |

**Responsibilities & Constraints**
- `withRequestJobs` は route ハンドラを `AsyncLocalStorage.run` の中で呼び、ID を入れる可変の集合を store に置く。ハンドラの Response を受け取った後、store に ID があれば `runJobs({ ids, deadline: 開始から 30 秒 })` を await してから、元の Response を返す。JobRunner はハンドラの `run` の外で呼び、JobRunner 自身も `runByID` を store の外で呼ぶため、ジョブの処理中に積まれたジョブは記録されない。
- `queueRequestJob` は `req.payload.jobs.queue` を呼び、戻り値の `id` を store に記録する。store の無い文脈 (ジョブのハンドラ・CLI・テスト) では記録せずに queue だけを行う。
- 打ち切り 30 秒は、Cloudflare のオリジン応答待ちの上限 (125 秒、超えると 524) から、保存そのものの処理時間と、打ち切り直前に始めたジョブの所要時間 (SMTP の各段階のタイムアウト 10 秒と DNS の既定 30 秒からの見積もり) を引いた余裕から決める。打ち切りで実行しなかったジョブは `processing = false` のまま残り、Scheduler の次の呼び出しで実行される。
- JobRunner の例外はすべて捕まえてログに出し、元の Response をそのまま返す。

**Dependencies**
- Inbound: `route.ts` の各メソッド (P0)、`users.ts`・`media-edge-purge.ts` のフック (P0)
- Outbound: JobRunner (P0)

**Contracts**: Service [x] / API [ ] / Event [ ] / Batch [ ] / State [ ]

##### Service Interface

```typescript
type RouteHandler = (request: Request, context: { params: Promise<{ slug: string[] }> }) => Promise<Response>;

interface RequestJobs {
  withRequestJobs(handler: RouteHandler): RouteHandler;
  queueRequestJob<T extends TargetTask>(
    req: PayloadRequest,
    args: { task: T; input: TaskInput<T>; waitUntil?: Date },
  ): Promise<void>;
}
```

- Preconditions: `queueRequestJob` の `req` は保存中のリクエストの `req` (保存と同じトランザクションに挿入するため)。
- Postconditions: ラッパーの戻り値は元の Response と同一。
- Invariants: ラッパーは Response の status・本文・ヘッダを変えない。

**Implementation Notes**
- Integration: `route.ts` は Payload の自動生成ファイルだが、変更は export を包む 1 か所に限る。再生成でラッパーが外れたことを検知するため、`route.ts` の各 export がラッパー経由であることを確かめる単体テストを置く。
- Validation: 統合テストで (a) フックが積んだジョブが応答前に実行される、(b) 保存が失敗すると何も実行されない、(c) ジョブが失敗しても応答は成功のまま、(d) 待ち時間付きの purge は実行されず残る、を確かめる。
- Risks: 一括招待では応答が最大で約 30 秒と 1 件分延びる。

### cms auth

#### SchedulerTokenVerifier

| Field | Detail |
|-------|--------|
| Intent | `Authorization: Bearer` の Google 署名の ID トークンが、許可した SA から本入口宛てに発行されたものか検証する |
| Requirements | 3.1, 3.2 |

**Responsibilities & Constraints**
- 照合する値: 署名 (Google の JWKS `https://www.googleapis.com/oauth2/v3/certs`)、`iss` が `https://accounts.google.com` または `accounts.google.com`、`aud` が `${CMS_PUBLIC_URL}/api/jobs/run`、`email` が `CMS_JOBS_INVOKER`、`email_verified` が true、有効期限。
- `aud` は呼び出し側が自由に決められる値のため、`email` と `email_verified` の照合を必須にする。
- 結果は真偽値。検証失敗の理由は外に返さない。

**Dependencies**
- External: jose `createRemoteJWKSet`・`jwtVerify` (P0)、Google の公開鍵 (P0)

**Contracts**: Service [x] / API [ ] / Event [ ] / Batch [ ] / State [ ]

##### Service Interface

```typescript
interface SchedulerTokenVerifierOptions {
  readonly audience: string;
  readonly invokerEmail: string;
  readonly keys?: JWTVerifyGetKey;
}

type SchedulerTokenVerifier = (authorization: string | null) => Promise<boolean>;

declare function createSchedulerTokenVerifier(options: SchedulerTokenVerifierOptions): SchedulerTokenVerifier;
```

- Preconditions: `audience`・`invokerEmail` は空でない。
- Postconditions: 照合する値のいずれかが一致しない、またはヘッダが `Bearer ` で始まらない場合は false。
- Invariants: 例外を投げない (JWKS の取得失敗も false)。

**Implementation Notes**
- Validation: 単体テストで、テスト用の鍵 (`keys` に注入) で署名したトークンについて、正常・`aud` 違い・`email` 違い・`email_verified` false・期限切れ・署名違い・ヘッダなしを確かめる。

#### InvitationSender (既存 `cms/src/auth/invitation.ts` の改修)

| Field | Detail |
|-------|--------|
| Intent | 招待メールの送信結果を 3 つに分類し、`users.invite_*` に記録して、再試行するかをジョブに伝える |
| Requirements | 1.4, 2.2, 2.3, 2.4, 4.1 |

**Responsibilities & Constraints**
- 確保 (`claimSend`) は `invite_claimed_job` にジョブ ID を書くと同時に `invite_status` を NULL にする。`invite_status` の NULL は「このジョブが送信中で、結果をまだ記録していない」を表す。
- 送信結果の分類:
  - 送信成功: `invite_status = 'sent'`・`invite_sent_at`・`invite_error = null` を記録して正常に返す。
  - 再試行する失敗: `sendEmail` を呼ぶ前の失敗 (SMTP 設定なし、ユーザー・設定の読み込み、トークン発行) と、本文が受理されていないと確定できる nodemailer の失敗。後者は次のとおり。
  - `code` が `EAUTH`・`ETLS`・`EPROTOCOL`・`EDNS`・`EENVELOPE`・`EMESSAGE`。
  - 接続段階の失敗: `code` が `ESOCKET` で `syscall` が `connect` (接続拒否・到達不能)、message が `Connection timeout` (接続のタイムアウト) または `Greeting never received` (greeting 待ちのタイムアウト)。
  - pool の再キューの上限到達: message が `Reached maximum number of retries after connection was closed`。再キューは greeting 待ちか切断処理中の close でだけ起きるため、本文送信前と確定できる。
  - message による判定は nodemailer 9.1.1 のソース (`smtp-connection/index.js`・`smtp-pool/index.js`) に依存するため、分類関数の単体テストで固定する。`invite_status = 'failed'`・`invite_error`・`invite_claimed_job = null` を 1 回の更新で記録し、確保を解放してから例外を投げる。Payload が `retries: 2` に従って再試行する。
  - 送ったか分からない失敗: 上記以外の `sendEmail` の失敗 (接続確立後の `ETIMEDOUT`・`ECONNECTION`・`ESOCKET` 等、`command` が `CONN`)。接続確立後のタイムアウト・切断は Error に段階が残らず、本文の送信後に起きたものを区別できない。`invite_status = 'failed'` と「送信できたか確認できませんでした」を含む `invite_error` を記録し、確保は解放せず、`JobCancelledError` を投げる。ジョブは再試行されず `has_error = true`・`error.cancelled = true` で残る。
- 同じジョブ ID の再実行で確保が取れない場合: `invite_status` が NULL なら「送ったか分からない失敗」と同じ記録と `JobCancelledError`、NULL でなければ何もせずに正常に返す。
- `activated_at` がある場合の扱い (何もしない) は変えない。
- 最後の試行の「再試行する失敗」は、Payload がジョブに `has_error = true` と例外の message を残し、`users` には同じ内容の `invite_status = 'failed'`・`invite_error` が残る (2.4)。

**Dependencies**
- Inbound: `sendInvitation` タスクのハンドラ (P0)
- External: nodemailer (P0)、`users` (P0)

**Contracts**: Service [x] / API [ ] / Event [ ] / Batch [ ] / State [x]

##### Service Interface

```typescript
type InvitationResult = { readonly kind: 'sent'; readonly expiresAt: Date } | { readonly kind: 'skipped' };

/** 送信結果を記録したうえで、再試行する失敗は Error、送ったか分からない失敗は JobCancelledError を投げる */
declare function sendInvitation(args: {
  readonly req: PayloadRequest;
  readonly userId: number;
  readonly jobId: number | string;
}): Promise<InvitationResult>;
```

##### State Management

- State model: 招待ジョブの状態図 (System Flows) のとおり。`users` の `invite_claimed_job`・`invite_status` の組で、どのジョブが送信中か・結果を記録したかを表す。
- Persistence & consistency: 確保は条件付き UPDATE で即 commit (既存)。結果の記録は `payload.update` 1 回。
- Concurrency strategy: 既存の `claimSend` を維持する。同じジョブ ID の 2 回目以降は確保が取れない。

**Implementation Notes**
- Integration: タスクのハンドラ (`payload.config.ts`) は `sendInvitation` の例外をそのまま投げる。`JobCancelledError` は `payload` から import する。
- Validation: 統合テストで、分類ごとの `users` の記録・確保の解放・ジョブ行の状態 (`total_tried`・`has_error`・`error.cancelled`) を確かめる。SMTP はテスト用のダミーに差し替え、本番の SMTP を使わない。
- Risks: 接続確立後、本文送信前に起きたタイムアウト・切断も「送ったか分からない」に分類され、再試行されない。管理画面に失敗として表示されるので、実行委員が再送できる。

### cms endpoints

#### RunJobsEndpoint

| Field | Detail |
|-------|--------|
| Intent | Scheduler の呼び出しを認証し、回収と期限到来ジョブの実行を行う |
| Requirements | 1.2, 1.5, 2.1, 2.2, 3.1, 3.2 |

**Contracts**: Service [ ] / API [x] / Event [ ] / Batch [x] / State [ ]

##### API Contract

| Method | Endpoint | Request | Response | Errors |
|--------|----------|---------|----------|--------|
| POST | /api/jobs/run | ヘッダ `Authorization: Bearer <Google ID トークン>`、本文なし | 200 `{ recovered: number, claimed: number, succeeded: number, failed: number }` | 401 (検証失敗)、503 (`CMS_JOBS_INVOKER` または `CMS_PUBLIC_URL` が未設定) |

- 検証に失敗した要求では、DB に一切触れない。
- 503 は既存の Bearer 認証の入口と同じく「設定が無い環境では入口を閉じる」扱い。`cms-staging` とローカルは `CMS_JOBS_INVOKER` を持たず 503 になる。
- パス `/api/jobs/run` は Payload のコレクション (`payload-jobs` 等) と `cms/src/proxy.ts` が 404 にする内部 API のパスと重ならない。

##### Batch / Job Contract

- Trigger: Cloud Scheduler `cms-prod-run-jobs` (毎分)。
- Input / validation: トークンの検証のみ。クエリ・本文は読まない (実行対象をサーバー側で固定する)。
- Output / destination: `payload_jobs` の更新・削除と、各ジョブの副作用 (招待メール・purge)。
- Idempotency & recovery: 回収 → `runJobs({ deadline: 開始から 60 秒 })`。打ち切り 60 秒と 1 件分の所要時間は、Scheduler の attempt deadline (180 秒) と Cloud Run のリクエストタイムアウト (既定 300 秒) に収まる。Scheduler は前回の実行が終わるまで次を始めないため、入口どうしは重ならない。入口とリクエスト内の実行が重なっても、確保によって同じジョブは 1 回だけ実行される。

### infra

#### SchedulerJob (aramakisai-infra)

| Field | Detail |
|-------|--------|
| Intent | `cms-prod` の入口を 1 分ごとに OIDC トークン付きで呼ぶ |
| Requirements | 2.5, 5.2 |

**Contracts**: Service [ ] / API [ ] / Event [ ] / Batch [x] / State [ ]

##### Batch / Job Contract

- Trigger: `google_cloud_scheduler_job.cms_prod_run_jobs` (名前 `cms-prod-run-jobs`、`region = var.gcp_region`、`schedule = "* * * * *"`、`time_zone = "Asia/Tokyo"`)。
- Input: `http_target` は `http_method = "POST"`、`uri = "https://cms.aramakisai.com/api/jobs/run"`、`oidc_token { service_account_email = google_service_account.cms["cms-prod-scheduler"].email, audience = 同じ URI }`。`attempt_deadline = "180s"`、`retry_config { retry_count = 0 }` (次の分の呼び出しが再試行を兼ねる)。
- Output / destination: `cms-prod` の入口。
- Idempotency & recovery: 入口側の確保で冪等。`depends_on = [google_project_service.apis]`。

**Implementation Notes**
- Integration: Scheduler 用 SA には IAM ロールを付けない (`cms-prod` は invoker IAM を使わず、OIDC トークンの発行だけに使う)。Terraform を実行する `terraform-apply` SA はプロジェクトの `roles/owner` を持ち、ジョブ作成に要る SA の `iam.serviceAccounts.actAs` を含む。
- Integration: `cms-prod` の env に `CMS_JOBS_INVOKER` を平文で足す (`DB_USER` と同じく `google_service_account.cms[...]` を参照)。
- Risks: 1 分ごとの呼び出しで `cms-prod` のインスタンスがアイドルのまま保持されやすくなる。`cpu_idle = true` (request-based) のため、課金はリクエスト処理中だけ。

## Data Models

スキーマ変更は無い。既存の列の使い方だけを定める。

- `payload_jobs.processing`: JobRunner の確保の印。Payload の取得条件と同じ意味を保つ。
- `payload_jobs.updated_at`: 回収の判定に使う (10 分)。
- `users.invite_claimed_job`: 送信中・送信済みのジョブ ID。再試行する失敗で NULL に戻す。
- `users.invite_status`: NULL を「確保後、結果の記録前」の意味でも使う。管理画面では空欄として表示される。

## Error Handling

### Error Strategy

| 事象 | 扱い |
|------|------|
| リクエスト内の実行で JobRunner が例外 | ログに出し、元の Response を返す。ジョブは確保できていれば Payload が記録、できていなければ未処理のまま残り Scheduler が拾う |
| `runByID` の reject (TypeError を含む) | `failed` に数えてログに出す。パッチによりトランザクションは rollback され、接続はプールに戻る |
| 実行主体の停止 (インスタンスの停止・リクエストの打ち切り) | ジョブは `processing = true` で残り、10 分後に回収される。招待は Unknown として失敗を記録し、再送しない |
| purge の失敗 (Cloudflare の 429 等) | 既存の定義どおり 60 秒間隔で 8 回まで再試行 |
| 入口の認証失敗 | 401。Scheduler のログに失敗として残る |
| 入口の設定不足 | 503 |
| SMTP サーバーが greeting 前に接続を切り続ける | `maxRequeues: 2` で送信の Promise を失敗させる (未設定だと無制限に再接続し、ジョブが終わらない) |

### Monitoring

- JobRunner は実行の要約 (`claimed`・`succeeded`・`failed`・`recovered`) と失敗したジョブの ID・タスク名を `payload.logger` に出す。Cloud Logging で読める。アラートの設定は cloud-monitoring-migration が担う。
- 失敗したジョブは `payload_jobs` に `has_error = true` で残り、実行委員が管理画面のジョブ一覧で確認できる。招待の失敗は `users` の一覧の「招待メール」列に表示される。

## Testing Strategy

### Unit Tests
- SchedulerTokenVerifier: 正常・`aud` 違い・`email` 違い・`email_verified` false・期限切れ・署名違い・ヘッダなし・`Bearer` 以外の形式
- `route.ts` の `GET`・`POST`・`PATCH`・`PUT`・`DELETE` が `withRequestJobs` を経由していること
- 招待の失敗の分類関数: nodemailer の `code`・`syscall`・message ごとの分類 (接続拒否・接続タイムアウト・greeting タイムアウト・再キュー上限は再試行、接続確立後の `ETIMEDOUT`・`ECONNECTION` は送ったか分からない)

### Integration Tests (ローカル Postgres、`*.int.test.ts`)
- JobRunner: 同じ ID への 2 つの同時 `runJobs` でハンドラが 1 回だけ呼ばれる / 対象外タスクの行に触れない / 期限前の行を確保しない / 10 分更新の無い処理中の行を回収する / 確保済みの行を `runByID` が実行する / 失敗したジョブを同じ呼び出しで再び確保しない / 同時の 2 呼び出しでも実行中が 2 件を超えない
- RequestJobs: フックが積んだジョブが応答前に実行される / 保存の失敗で何も実行されない / ジョブの失敗で応答が成功のまま / 待ち時間付き purge が残る
- RunJobsEndpoint: 認証なし 401・設定なし 503・正常時 200 と件数 (テスト用の鍵を注入)
- InvitationSender: 成功・再試行する失敗 (確保の解放と `total_tried`)・送ったか分からない失敗 (`error.cancelled`・再試行なし)・同じジョブ ID の再実行 (Unknown と skipped)
- payload パッチ: 存在しない ID への `runByID` の後に `pg_stat_activity` の `idle in transaction` が増えない
- 既存の `hardening.int.test.ts` の `/payload-jobs/run`・`/handle-schedules` の 401 がそのまま通る

### デプロイ後の確認 (本番)
- `gcloud scheduler jobs run cms-prod-run-jobs` の手動実行で、Scheduler のログが 200、`cms-prod` のアクセスログに `POST /api/jobs/run 200` が残る
- トークンなしの `curl -X POST https://cms.aramakisai.com/api/jobs/run` が 401
- 招待を 1 件送り、`users` の `invite_status` が `sent` になる (実行委員の通常操作として行う)

## Security Considerations

- 入口は OIDC トークンの署名・発行者・audience・SA のメール・`email_verified` をすべて照合する。`X-CloudScheduler*` ヘッダは誰でも付けられるため使わない。
- Cloud Run の invoker IAM を使えない構成 (組織ポリシーで `allUsers` への付与が拒否される) のため、アプリ内の検証が唯一の認可になる。
- 入口は実行対象をサーバー側で固定し、呼び出し側から対象・件数を指定させない。
- Payload の `/api/payload-jobs/run` は閉じたまま。

## Performance & Scalability

- 並列数はプロセス全体で 2 (リクエスト内の実行と入口で共有するセマフォ)。プール 5 本のうち 3 本を通常のリクエストに残す。
- 招待メールは SMTP pool の 1 接続で直列に送られる (既存の設定)。並列数を上げても送信は速くならない。
- 接続予算への追加は 0 本。gcp-cms-platform の ConnectionBudget の「S-4 のジョブ」の行に当たる値は「追加 0 (`cms-prod` のプールを共用)」。

## Migration Strategy

```mermaid
graph LR
    A[cms のデプロイ] --> B[infra の apply]
    B --> C[Scheduler の手動実行で確認]
```

- 1. cms: リクエスト内の実行・入口・招待の分類・autoRun の撤去・パッチ。デプロイ直後からリクエスト内の実行が動く。入口は `CMS_JOBS_INVOKER` が無いため 503。
- 2. infra: API の有効化・SA・`CMS_JOBS_INVOKER`・Scheduler ジョブ・`CMS_JOBS_AUTORUN` の削除。`CMS_JOBS_AUTORUN` の削除は cms のデプロイ後に行う (先に消すと、旧イメージで autoRun が有効になる)。main への push の自動 apply は作成・更新だけなので止まらない。
- 3. 確認: デプロイ後の確認 (Testing Strategy) を行う。
- 切り戻し: infra の Scheduler ジョブを削除すれば入口は呼ばれなくなる。cms は前のイメージへ戻せる (スキーマ変更なし)。
- 本番の `payload_jobs` には本 spec の対象ジョブの滞留が無いため、導入時に一括で捌くジョブは無い。
