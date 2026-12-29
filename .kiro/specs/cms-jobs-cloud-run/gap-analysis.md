# Gap Analysis: cms-jobs-cloud-run

## 前提の注意

- requirements.md は `phase: requirements-generated`、未承認の状態で分析した。
- 確認した版: `payload`・`@payloadcms/next`・`@payloadcms/db-postgres`・`@payloadcms/drizzle` 3.88.0、`next` 16.4.2 (`cms/package.json`、`cms/node_modules` の実体も同じ版)。Payload の挙動は GitHub `payloadcms/payload` の `v3.88.0` タグのソースで読み、`packages/...` はそのリポジトリ内のパス。
- aramakisai-infra は `origin/main` の `terraform/` を根拠にする。`aramakisai-infra:` を付けたパスは infra リポジトリ相対、無印は本リポジトリ相対。
- 実測は 2 種類。ローカル: (a) Next.js 16.4.2 の standalone `server.js` での `after()` の動作と SIGTERM 時の挙動、(b) ローカル Postgres (postgres:16-alpine) 上での `runByID`・`jobs.run` の失敗・並行実行時の挙動 (接続数は `pg_stat_activity` で計測)。GCP 上 (プロジェクト `aramakisai-home-page`、`asia-northeast1`): (c) Cloud Scheduler から `cms-prod` のカスタムドメインへの GET、(d) invoker IAM を無効にした使い捨ての Cloud Run サービス (計測後に削除済み) での `Authorization` ヘッダの到達と、`cpu_idle = true` 下の `after()` の進み方。
- 実測していないもの: Cloud Run のインスタンスの強制終了 (SIGTERM 後 10 秒の SIGKILL)、`cpu_idle = false` での挙動、カスタムドメイン経由で `Authorization` が届くこと、Scheduler からの POST と `/api/health` 以外のパス、I/O 待ち中心の `after()` の進み方。ソース読解による結論はその旨を書く。
- 本番 `payload_jobs` の読み取りは、運用者本人の IAM ユーザーで Cloud SQL Auth Proxy 経由で接続し、READ ONLY トランザクション内の SELECT だけで行った (1.12)。
- 実装済みの spec (gcp-cms-platform) の記述は当時の判断として引用し、本 spec の制約としては扱わない。

## 分析サマリ

- ジョブを実行する主体が無い。`cms-prod`・`cms-staging` は `CMS_JOBS_AUTORUN=false` で動き、cms-worker は infra から削除済み。`sendInvitation`・`purgeMediaEdgeCache` はキューに積まれるだけになっている。
- Payload 3.88.0 には「保存の確定後に同じリクエスト内でジョブを実行する」仕組みが無い。ジョブ行は保存と同じトランザクションに入り、commit はレスポンス直前に行われる。commit 後に呼ばれるフックは無い。確定後に実行できる位置は「REST ハンドラが Response を返した後で、クライアントへ返す前」か「`after()` (レスポンス後)」のどちらか。
- `after()` は standalone `server.js` で動き、SIGTERM を受けても完了を待ってから終了することをローカルで実測した。`cms-prod` は `cpu_idle = true` (request-based) で、レスポンス後の CPU は「disabled or severely limited」と公式ドキュメントにある。GCP 上の実測 (`cpu_idle = true`、使い捨てサービス): レスポンス後も `after()` は止まらないが CPU がほぼ 0 に絞られ、200ms 相当の計算に 32〜38 秒かかった。別リクエストの処理中だけ 1 tick 全速になり、60 秒のループは約 5 分の観測中に完了しなかった (1.7)。`cpu_idle = false` は未実測。
- Payload のジョブ取得は行ロックを使わず、重複実行を防げない (ローカル実測で `jobs.run` の同時 2 回呼び出しはジョブ 1 件で 30 回中 29 回二重実行)。招待メールは `claimSend` で送信の重複を防げるが、送信に失敗しても再試行されない (要件 1.4・2.3 と食い違う)。
- `runByID`・`jobs.run` は、対象行が無い・並行実行で行が先に削除されると TypeError を投げ、`idle in transaction` の接続がプールに戻らない (ローカル実測)。Cloud SQL に `idle_in_transaction_session_timeout` の定義が無く、漏れた接続は DB 側で自動解放されない。`cms-prod` のプールは 5 本で、数回の失敗でプールが埋まる。
- `cms-prod` は `invoker_iam_disabled = true` で、Cloud Run の IAM で Scheduler を検証する構成は取れない。アプリ内で OIDC トークンを検証する必要がある。GCP 上の実測では、invoker IAM 無効のサービスに Scheduler の `Authorization: Bearer` (Google 署名の JWT) が署名付きのまま届き、`cms.aramakisai.com` (Cloudflare proxied) 宛ての Scheduler の GET も 200 で `cms-prod` に届いた (3.5)。terraform には Cloud Scheduler の API 有効化・SA・ジョブ定義が無く、DB の接続予算は残り 0。
- 本番 `payload_jobs` に残っているのは駐車場のジョブだけで、本 spec の対象 (`sendInvitation`・`purgeMediaEdgeCache`) の滞留も、処理中のまま止まったジョブも無い (1.12)。

## 1. 現状調査

### 1.1 ジョブの設定 (`cms/src/payload.config.ts:93-192`)

| ジョブ | 定義 | 再試行 | キュー投入元 |
|--------|------|--------|--------------|
| `sendInvitation` | `:95-103` | `2` (backoff 無し) | `cms/src/collections/users.ts:151-164` の afterChange (`req` 付き) |
| `purgeMediaEdgeCache` | `:104-117` | `{ attempts: 8, backoff: fixed 60_000 }` | `cms/src/hooks/media-edge-purge.ts:22-27` の afterChange・afterDelete (`req` 付き、`waitUntil: now + 10s`) |
| `ingestParkingSnapshot` | `:118-141` | `0` | `cms/src/endpoints/parking-ingest.ts:132` (`req` 無し) |
| `judgeParkingSnapshot` | `:142-160` | `0` | `cms/src/lib/parking-ingest-task.ts:64` (`req` 無し) |
| `checkParkingCameras` | `:161-175` | `0` | `schedule: [{ cron: '0 * * * * *', queue: 'default' }]` (`:165`) |

- 5 件とも queue は `default`。`autoRun: [{ cron: '*/10 * * * * *' }]` (`:177`) は `shouldAutoRun` (`cms/src/lib/jobs-autorun.ts:4-5`) が `CMS_JOBS_AUTORUN === 'false'` で止める。autoRun の Cron は `cms/src/instrumentation.ts:5-12` で登録する。
- `access: { run: () => false }` (`:180`) により、HTTP の `/api/payload-jobs/run`・`/handle-schedules` は全員に 401 を返す (`cms/src/access/hardening.int.test.ts:40-59`)。Local API の `jobs.run`・`runByID` は `overrideAccess` が既定で true なので、この設定に止められない (`packages/payload/src/queues/localAPI.ts:307,342`)。
- `payload-jobs` コレクションの read/create/update/delete は実行委員に限定 (`:183-191`)。
- `purgeMediaEdgeCache` の 10 秒待ち (`REPLICA_LAG_GRACE_MS`、`cms/src/hooks/media-edge-purge.ts:16`) はレプリカ遅延のためだが、`CLOUD_SQL_INSTANCE` 設定時はレプリカを使わない (`cms/src/db/read-replica.ts:36-41`)。

### 1.2 招待メールの処理 (`cms/src/auth/invitation.ts:87-123`)

- `activated_at` があれば `skipped` (`:104`)。
- `claimSend` (`:26-32`) は `users.invite_claimed_job` への条件付き UPDATE を、ジョブのトランザクション外の接続で即 commit する。同じジョブ ID の 2 回目以降は 0 行で `skipped` (`:107`)。
- `attemptSend` (`:34-80`) は送信・トークン発行の失敗を catch して `{ kind: 'failed' }` を返す。production で `SMTP_HOST` が無いのも失敗扱い (`:38-40`)。結果は `users.invite_status`・`invite_sent_at`・`invite_error` に書く (`:111-120`)。
- ハンドラは常に `{ output: {} }` を返す (`cms/src/payload.config.ts:99-102`)。送信に失敗してもジョブは成功で終わり、再試行されない。
- 一括送信は `cms/src/components/SendInviteBulkButton.tsx:22-27` の `PATCH /api/users?where[...]` 1 回で行う。一括更新は全件を 1 トランザクションで処理し、最後に commit する (`packages/payload/src/collections/operations/update.ts:355-357`、`bulkOperationsSingleTransaction` は既定 false)。

### 1.3 保存経路とトランザクション

- 管理画面の保存 (作成・更新・アップロード・一括編集・一括アップロード) はすべて REST への fetch。Server Function は保存に使われない (`packages/ui/src/forms/Form/index.tsx:397-403`、`packages/next/src/utilities/handleServerFunctions.ts:17-30`)。
- REST の入口は Payload 自動生成の `cms/src/app/(payload)/api/[...slug]/route.ts` (冒頭に「自動生成・変更禁止」)。`handleEndpoints` が `createPayloadRequest` で `PayloadRequest` を作る (`packages/payload/src/utilities/handleEndpoints.ts:136`)。`route.ts` の外側からは `Request`・`Response` しか見えず、`PayloadRequest` (`req.context` 等) に触れない。
- `jobs.queue({ req })` は、`jobs.runHooks`・`jobs.depth` が未設定 (cms の設定) なら `payload.db.create({ req })` で req のトランザクション内に挿入する (`packages/payload/src/queues/localAPI.ts:230-246`)。
- commit はオペレーション末尾で行う。afterChange・afterOperation の後に `commitTransaction` (`packages/payload/src/collections/operations/create.ts:450-452`、`updateByID.ts:260-262`、`update.ts:355-357`、`deleteByID.ts:283`)。レスポンスは commit の後に返す (`packages/payload/src/collections/endpoints/create.ts:18-45`)。保存が失敗すればジョブ行も rollback される (`cms/src/auth/invitation.int.test.ts:285`)。
- commit 後のフック・コールバックの仕組みは Payload に無い (`packages/payload`・`drizzle`・`db-postgres`・`next` の各 `src` を検索して該当なし)。
- `jobs.run`・`runByID` のジョブ取得 (`processing: true` への更新) は、渡された req に関係なく新しいトランザクションを begin して即 commit する (`packages/payload/src/queues/utilities/updateJob.ts:80-112`)。トランザクションの分離レベルは既定の READ COMMITTED (`cms/src/payload.config.ts:201-210` は `transactionOptions` を指定していない)。このため、フック内 (commit 前) で queue 直後に run・runByID を呼んでも、未 commit のジョブ行は見えない。

### 1.4 ジョブ取得と重複実行

- `run` は `findMany` で SELECT してから、行ごとに `id` だけを条件に UPDATE する (`packages/drizzle/src/updateJobs.ts:55-97`、`upsertRow/index.ts:154-156`)。`FOR UPDATE`・`SKIP LOCKED` は無い。2 つの実行主体が同じジョブを取りうる。Payload のコメントも「reduce the chance」に留まる (`packages/payload/src/queues/operations/runJobs/index.ts:195-196`)。
- `runByID` は `completedAt`・`hasError`・`processing`・`waitUntil` を見ずに id で `processing: true` にして実行する (`runJobs/index.ts:200-214`)。
- 処理中のまま止まったジョブを回収する処理は Payload に無い。`processing` を書くのは取得時と完了・失敗・取消時だけ。
- 再取得の条件は `completedAt` 無し、`hasError != true`、`processing = false`、`waitUntil` 無しか過去 (`runJobs/index.ts:112-150`)。`retries: 2` は初回と再試行 2 回で最大 3 回試す (`errors/handleTaskError.ts:107-134`)。
- 成功したジョブは削除する (`deleteJobOnComplete` 既定 true、`runJobs/index.ts:509-532`)。
- ローカル実測 (`jobs.run` を同時に 2 回): ジョブ 1 件で 30 回中 29 回、ハンドラが同じジョブ ID で 2 回呼ばれた。ジョブ 5 件では 1 回目で 5 件すべてが二重に実行された。`runByID` は `processing=false` を条件にしないため、`processing` 中のジョブも取得できる。二重実行中に片方が先に完了してジョブ行を削除すると、もう片方の書き込みが TypeError になる (3.2)。
- 二重実行時の副作用:
  - `sendInvitation`: `claimSend` によりトークン再発行・送信・`invite_*` の更新は 1 回だけ。
  - `purgeMediaEdgeCache`: DB を書かず、Cloudflare の purge を送るだけで冪等 (`cms/src/lib/edge-purge.ts:62`)。ただし Free プランのプレフィックス purge 上限 (1 分 5 リクエスト、`cms/src/lib/edge-purge.ts:7-11`) を 2 倍消費する。超えた側は例外になり、60 秒後の再試行に回る。

### 1.5 認証の既存パターン

| パターン | 場所 | 内容 |
|----------|------|------|
| Bearer 共有シークレット | `cms/src/endpoints/ops-parking-health.ts:9-10,20-24` | 環境変数と `Authorization: Bearer` を sha256 同士で `timingSafeEqual`。未設定は 503、不一致は 401 |
| JWT 検証 (jose、JWKS) | `cms/src/auth/access-guard.ts:13-29` | Cloudflare Access 用。`createRemoteJWKSet` と `jwtVerify(token, keys, { issuer, audience })`。戻り値は真偽値だけ |
| Next.js proxy | `cms/src/proxy.ts:41-60` | Access の JWT を全経路で検証 (staging のみ有効)、`/api/health` だけ除外。内部 API を 404 にする |

- Google の OIDC トークンを検証するコードは無い。
- Payload の JWT 戦略は `Authorization: Bearer` を `PAYLOAD_SECRET` で検証し、失敗しても例外を投げず未ログイン扱いにする (`packages/payload/src/auth/strategies/jwt.ts:83-132`)。Scheduler の OIDC トークンを Bearer で送っても Payload は干渉せず、custom endpoint が自分でヘッダーを読める。
- ルートの endpoints は `cms/src/payload.config.ts:61` で登録し、置き場所は `cms/src/endpoints/`。

### 1.6 リクエスト後の処理の既存例

- `after()`・`waitUntil` (Web の意味) を使う箇所は cms に無い。フック内の非同期処理はすべて `await` で直列に実行している。
- `after()` は Next.js の request scope (workStore) が無いと例外を投げる (`cms/node_modules/next/dist/server/after/after.js:13-21`)。REST 由来のフックは Route Handler の中で await 連鎖で呼ばれるので scope 内と読める (実測なし)。autoRun の Cron・CLI・ジョブのハンドラから発火するフックは scope 外で、`after()` は例外になる。

### 1.7 `after()` の実測 (ローカルのみ)

next 16.4.2、`output: 'standalone'` の検証アプリで、`after()` 内で 3 秒待つ Route Handler を `server.js` で起動して確かめた。

- レスポンスは `after()` を待たずに返った (24ms・2.7ms)。
- `after()` の処理は 2 リクエストともレスポンスの約 3.0 秒後に完了した。
- SIGTERM 時 (`after()` 内で 10 秒待つ版、ローカル実測): レスポンスの 1 秒後に SIGTERM を送ると、サーバーは即終了せず、`after()` の完了 (レスポンスの約 10 秒後) の約 30〜50ms 後に終了コード 143 で終了した。`after()` の書き込みは完了した。本番と同じ `--require ./access-log.cjs` 付きの起動でも同じ。
- 上の挙動はソースでも確認した (next 16.4.2)。SIGTERM のハンドラは新規接続を止めて処理中のリクエストを待った後、`nextServer.close()` で `after()` の waitUntil を待つ (`dist/server/lib/start-server.js:306-333`、`dist/server/next-server.js:1433-1449`)。待ちにタイムアウトは無い (`dist/server/after/awaiter.js:41-67`)。`next-server.js:1447` に「プロセスが待たずに終了したときの警告は TODO」とのコメントがある。
- 待ちの上限は Next 側に無く、実行基盤の猶予時間で決まる。Cloud Run は SIGTERM の 10 秒後に SIGKILL する (container contract) ため、10 秒を超える `after()` は打ち切られる (ソースと公式ドキュメントからの帰結、Cloud Run 上では未実測)。
- 確かめていないこと: `next start` との比較、keep-alive 接続が残る場合の `server.close()` の待ち。

#### GCP 上の実測 (`cpu_idle = true`)

使い捨ての Cloud Run サービス (invoker IAM 無効、ingress all、`cpu_idle = true`、min 0・max 1、cpu 1・512Mi、startup CPU boost あり) に、Next.js 16.4.2 の standalone (`node:22` 上で `node server.js`) を載せて計測した。`after()` は 1 秒ごとに「タイマー発火後に 200ms 相当の CPU ループ」を最大 60 回繰り返す。`Date.now()` は実時間どおり進み、時計は止まらない。約 5 分の観測中、インスタンスは停止しなかった。

- 1 回叩いて 90 秒放置: 1 tick (200ms 相当) の所要が 32,294ms・35,598ms・35,091ms・33,499ms。通常の約 0.6% の速度 (試算上)。放置中の途中に別リクエスト 1 回が入ると、進行中のループが一瞬で片付き (19,505ms で完了)、その後すぐ絞られた状態に戻った。
- 5 秒おきに別リクエスト 14 回: リクエストの直後に 1 tick だけ全速 (193〜225ms) で進み、リクエスト間の約 5 秒は進まなかった。計測終了時点で 60 tick のうち 15 tick (busy)・21 tick (idle) までで、どちらも完了しなかった。
- 計測は CPU ループだけで、SMTP・HTTP 呼び出しのような I/O 待ち中心の処理が同じ速度になるかは未計測。`cpu_idle = false` も未計測。

### 1.8 Cloud Run の構成 (`aramakisai-infra:terraform/gcp_run.tf`)

- `cms-prod` (`:252-366`): `ingress = INGRESS_TRAFFIC_ALL`、`default_uri_disabled = true` (run.app の URL は無効)、`invoker_iam_disabled = true`、min 0・max 2、cpu 1・memory 512Mi、`cpu_idle = true`、`DB_POOL_MAX = "5"`、`CMS_JOBS_AUTORUN = "false"`、`SMTP_HOST=mail.aramakisai.com`。公開経路は `cms.aramakisai.com` のドメインマッピング (`google_cloud_run_domain_mapping.cms_prod`)。concurrency・timeout は未指定。
- `cms-staging` (`:50-161`): max 1、`cpu_idle = true`、`invoker_iam_disabled = true`。公開は `cms-dev.aramakisai.com` のドメインマッピングと Cloudflare Access。`SMTP_HOST`・`NOREPLY_SMTP_PASSWORD`・`CLOUDFLARE_PURGE_TOKEN` を渡していないため、招待は必ず失敗と記録され、purge は投入されない。
- `cpu_idle = true` は request-based billing に当たる。公式ドキュメントは request-based について、リクエストの処理が終わると「the instance's access to CPU will be disabled or severely limited」、「You shouldn't start background threads or routines that run outside the scope of the request handlers」、「any subsequent request to the same container instance resumes any suspended background activity」と書く (https://docs.cloud.google.com/run/docs/tips/general)。instance-based billing はレスポンス後の短い処理に CPU を割り当てるが、最小インスタンスで保持しない限りアイドルなインスタンスはいつでも停止されうる (https://docs.cloud.google.com/run/docs/configuring/billing-settings)。停止時は SIGTERM 後 10 秒の猶予がある (https://docs.cloud.google.com/run/docs/container-contract)。
- GCP 上の実測の対象サービスは `cms-prod` と同一構成ではない (default URL 有効、SA は既定)。`cpu_idle = true`・invoker IAM 無効・min 0 は `cms-prod` と同じ。結果は 1.7、1.9、3.5。
- `invoker_iam_disabled = true` の理由は、組織ポリシー `iam.allowedPolicyMemberDomains` が `allUsers` への `run.invoker` 付与を拒否するため (`:261-262`)。Cloud Run は呼び出し元を検査しないので、Scheduler の OIDC トークンを Cloud Run の IAM で検証する構成は取れない。IAM Conditions のパス条件は `allUsers` への付与と組み合わせられない (https://docs.cloud.google.com/iam/docs/conditions-overview)。パス単位で Invoker IAM チェックを切り替える設定は公式ドキュメントに無い。

### 1.9 Cloud Scheduler と周辺 (`aramakisai-infra:terraform/`)

- `google_cloud_scheduler_job` は無い。`cloudscheduler.googleapis.com` は有効化 API の一覧 (`gcp_project.tf:24-39`) に無い (プロジェクト上は GCP 上の実測のために有効化済みで、terraform の管理外)。Scheduler 用の SA も無い (`gcp_iam.tf:2-11`)。入口の認証に使うシークレット・env (許可する SA のメール、audience 等) も無い。
- 定期実行の前例は GitHub Actions の cron (`.github/workflows/cms-db-export.yml:5-7`)。gcp-cms-platform の `research.md:172-175` は、DB エクスポートを Scheduler と Cloud Run Job で組むより GitHub Actions の cron にする判断を記録している。料金は 1 ジョブ 31 日 0.10 USD、請求先アカウントごとに 3 ジョブ無料。
- infra の規約: 単一ルートモジュール、GCP はサービス別の `gcp_<service>.tf`。リソース名は `cms-<env>-<用途>`、Terraform 名は `cms_<env>_<用途>`。SA は `local.cms_service_accounts` に名前を足して for_each で作る。Secret Manager の読み取り権限は `gcp_secrets.tf` の `local.secrets` で宣言する。SA キーは発行しない (`gcp_iam.tf:24`)。
- Scheduler の仕様 (https://docs.cloud.google.com/scheduler/docs/reference/rest/v1/projects.locations.jobs、https://docs.cloud.google.com/scheduler/docs/http-target-auth):
  - HTTP メソッドは POST・GET・PUT 等を指定できる。既定は POST。
  - `oidc_token` は `service_account_email` (ジョブと同じプロジェクト) と `audience` (省略時は target の URI)。作成者には対象 SA の `iam.serviceAccounts.actAs` が要る。
  - attempt deadline は既定 3 分 (15 秒〜30 分)。`retryCount` は既定 0 (最大 5)。
  - `X-CloudScheduler*` ヘッダーは誰でも付けられ、認証に使えない。
- `cms.aramakisai.com` は Cloudflare の proxied な CNAME (`ghs.googlehosted.com` 向け、`aramakisai-infra:terraform/dns.tf:89-96`)。cms ホストに効く遮断ルールは、ログイン系 4 パス (`/api/users/login`・`forgot-password`・`reset-password`・`unlock`) への POST のレート制限 (IP ごとに 10 秒あたり 5 件、超えると 10 秒遮断、`cloudflare_cms_login_ratelimit.tf:6-30`) だけ。WAF のカスタムルールは apex (`aramakisai.com`) に限定され cms に効かない (`cloudflare_waf_scanners.tf:8-27`)。cms ホストを対象にする Access アプリ、bot 対策、旧 firewall ルールは terraform に無い。Scheduler の呼び出しがこれらに止められる経路は terraform 上には無い。GCP 上の実測では、Scheduler の GET が Cloudflare に止められず `cms-prod` に届いた (下記)。terraform 外の設定 (ダッシュボードでの手動設定、Free プランの既定の保護) が効いていても、この GET は通っている。未実測: POST、`/api/health` 以外のパス。
- default URL を無効にすると、Cloud Scheduler は「期待どおり動かなくなる」サービスとして列挙されている (https://docs.cloud.google.com/run/docs/securing/ingress)。GCP 上の実測では、default URL を無効にした `cms-prod` のカスタムドメイン `https://cms.aramakisai.com/api/health` を target にした GET ジョブ (`oidc_token` 付き、`audience` 未指定、`retryCount` 0) の手動実行が成功した。Scheduler のログは `httpRequest.status=200`・`URL_CRAWLED`、ジョブの `status` は `{}`、`cms-prod` のリクエストログに 200・UA `Google-Cloud-Scheduler`・レイテンシ 4.7ms が残った。ドメインマッピングは Preview で、「not production-ready」とされている (https://docs.cloud.google.com/run/docs/mapping-custom-domains)。
- Cloud Run の IAM で検証する場合、ID トークンの `aud` にカスタムドメインは使えず、サービス URL かカスタムオーディエンスを使う (https://docs.cloud.google.com/run/docs/authenticating/service-to-service)。本構成は invoker IAM を使わずアプリで検証するため、`aud` は Scheduler 側で決めた値と突き合わせればよい (実測値は 3.5)。`aud` は呼び出し側が自由に決められるため、issuer・`aud` に加えて SA の `email`・`email_verified` の照合が要る。

### 1.10 DB 接続予算

- gcp-cms-platform の ConnectionBudget (`aramakisai-infra:.kiro/specs/gcp-cms-platform/design.md:494-515`): `max_connections` 25、利用可能 22。`cms-staging` 5、`cms-prod` 2×5=10、migrate ジョブ 4、db-export・staging-refresh・運用者の手元接続 3。合計 22 で残りは 0。
- 「S-4 のジョブ | S-4 の design で決める | 未定」の行がある (`:509`)。
- Cloud SQL インスタンス (`google_sql_database_instance.cms`) の `database_flags` は `cloudsql.iam_authentication = on` だけで、`idle_in_transaction_session_timeout` は定義が無い (`aramakisai-infra:terraform/gcp_sql.tf:23-26`)。アプリ側で漏れた `idle in transaction` の接続は DB 側で自動解放されず、プロセスの再起動まで残る (3.2)。

### 1.11 K8s 前提の記述が残る箇所

本 spec でジョブの実行方式が変わると、次の記述は現状と合わなくなる。本 spec の範囲で更新対象になりうる。

- `docs/cms-operations.md:138-199`「本番の稼働構成」: ArgoCD・K8s・CNPG・ExternalSecret 前提。Cloud Run・Cloud SQL・Secret Manager の記述は無い。`SMTP_HOST` を `mailserver.prod.svc.cluster.local` としている (`:198-199`)。
- `docs/cms-operations.md:83-100` の環境変数一覧: `CMS_JOBS_AUTORUN`・`DB_POOL_MAX`・`CLOUD_SQL_INSTANCE` 等が無い。
- `.kiro/steering/tech.md:5`「Payload CMS (Postgres) を K8s 上で運用」、`:91`「ArgoCD が PreSync Job で `payload migrate`」(`cms-ci.yml` の現行の実装は Cloud Run Job で migrate してから `gcloud run deploy`)。`.kiro/steering/structure.md:7` も K3s/ArgoCD を前提にしている。
- コード内のコメント: `cms/src/lib/jobs-autorun.ts:1-2`、`cms/src/instrumentation.ts:3-4`、`cms/src/payload.config.ts:178-179` (「worker の autoRun だけが担う」)、`cms/Dockerfile:30`。

### 1.12 本番 `payload_jobs` の滞留

- 本 spec の対象 (`sendInvitation`・`purgeMediaEdgeCache`) の滞留は無い。残っているのは駐車場のジョブだけで、本 spec の対象外 (discontinued-features-removal が撤去する)。
- 処理中のまま止まったジョブ (`processing = true`) は無い。
- 対象ジョブの滞留が無いため、導入直後の最初の Scheduler 実行で捌く本 spec 対象ジョブは無い。件数が積まれる経路は、一括招待 (3.1) と media の連続保存・削除に限られる。

## 2. Requirement-to-Asset Map

| 要件 | 現状の資産 | ギャップ | 区分 |
|------|------------|----------|------|
| 1.1 `sendInvitation` をリクエストの処理内で実行 | 投入は `users.ts:151-164` | 実行する処理が無い | Missing |
| 1.2 `purgeMediaEdgeCache` を処理内で実行、または再実行の入口で拾える状態で残す | 投入は `media-edge-purge.ts:22-27`。`waitUntil` 10 秒 | 実行する処理が無い。10 秒待ちのジョブは処理内では拾えない | Missing |
| 1.3 保存の確定後に実行 | 無し | commit 後のフックが無い。フック内で run しても未 commit 行は見えない。確定後の位置は REST ハンドラの外側か `after()` だけ | Missing / Constraint |
| 1.4 ジョブの失敗で保存は成功のまま、再実行の対象に残す | purge は例外で再試行に回る | 招待は送信失敗を握りつぶし、ジョブが成功で終わる。例外にしても再試行は `claimSend` で `skipped` になる | Missing / Constraint |
| 1.5 常駐の実行主体に頼らない | `CMS_JOBS_AUTORUN=false` 設定済み | `after()` を使う場合、`cpu_idle = true` ではレスポンス後の CPU がほぼ 0 に絞られる (GCP 上の実測、1.7)。`cpu_idle = false` は未実測 | Constraint |
| 2.1 Scheduler の呼び出しで、再試行が残り予定時刻を過ぎたジョブを実行 | `jobs.run` の取得条件がこれに当たる | 入口が無い。絞り込みなしの run は駐車場のジョブも実行する | Missing |
| 2.2 処理中のまま止まったジョブを戻す。招待は送信の有無が分からなければ失敗として記録 | `updatedAt` は取得時に更新される。`invite_claimed_job` で送信を試みたかは分かる | 回収処理が Payload に無い。招待は `claimSend` 後に止まると、戻しても `skipped` で成功扱いになる | Missing |
| 2.3 定義された再試行回数と待ち時間を超えない | purge は Payload が管理 | 招待は再試行が働かない (1.4 と同じ原因) | Missing |
| 2.4 再試行を使い切った失敗をジョブの記録に残す。招待は `invite_status`・`invite_error` にも | purge はジョブに `hasError`・`error` が残る。招待は `users` 側だけに残る | 招待がジョブに失敗を残さない | Missing |
| 2.5 Scheduler の定義を infra の Terraform で管理 | 無し | API 有効化・SA・Scheduler ジョブ・入口の認証に使う値が無い | Missing |
| 3.1・3.2 認証情報付きの Scheduler だけを受け付ける | jose (`access-guard.ts`)、Bearer 比較 (`ops-parking-health.ts`) | Cloud Run の IAM は使えない。Google の OIDC トークンを検証するコードが無い | Missing / Constraint |
| 3.3 Payload のジョブ API を匿名に閉じたまま | `access.run: () => false` とテスト | 標準の入口を使って `access.run` を開く案では、テストの書き換えが要る | 充足 |
| 4.1 同じ招待ジョブの同時実行で送信は 1 回 | `claimSend` | 再試行のために `claimSend` を変えると、この保証を崩さない設計が要る | 充足 / Constraint |
| 4.2 同じ purge の同時実行で結果は 1 回と同じ | purge は冪等 | Cloudflare のレート上限を倍消費する | 充足 / Constraint |
| 4.3 `cms-prod` の既存の接続の範囲で実行 | `DB_POOL_MAX=5` のプール | 予算の残り 0。S-4 の行は未定。下記 3.2 の接続リークの経路がある | Constraint |
| 5.1 処理内と入口で 2 つのジョブだけを実行、駐車場のジョブを投入しない | 全ジョブが `default` queue | 絞り込みなしの `jobs.run` と、`/api/payload-jobs/run` の `handleSchedules` (`disableScheduling` 未指定時) が駐車場のジョブを実行・投入する | Missing |
| 5.2 Scheduler の定義は再実行の入口の呼び出しだけ | 無し | 新規に作るジョブを 1 つに限ればよい | Missing |

## 3. 設計に効く制約

### 3.1 確定後に実行できる位置

| 位置 | 確定後か | CPU | `PayloadRequest` に触れるか |
|------|----------|-----|-----------------------------|
| フック内 (afterChange 等) | いいえ。未 commit 行は run から見えない | 処理中 | はい |
| `route.ts` の REST ハンドラの外側 (Response を受け取ってから返すまで) | はい | 処理中 | いいえ。キューに入れたジョブ ID を渡すには、AsyncLocalStorage 等でハンドラの内外をつなぐ必要がある |
| フックから登録する `after()` | はい (レスポンス後) | `cpu_idle = true` ではほぼ 0 に絞られる (実測、1.7) | はい (クロージャでジョブ ID を渡せる) |

- `route.ts` は自動生成ファイルで、Payload の再生成で上書きされうる。
- `after()` はレスポンス後に走るため、要件 1.1 の「リクエストの処理内」に当たるかは要件の解釈による (下記 6)。
- `after()` の処理中にインスタンスが止まると、ジョブは `processing=true` のまま残る。要件 2.2 の回収がこれを拾う。`cpu_idle = true` では `after()` の処理が CPU を絞られたまま長く続くため、この状態になる時間が長い (実測、1.7)。
- 一括招待では、未設定の学生団体全員のジョブが 1 リクエストに積まれる。処理内で全件実行すると、応答時間が件数に比例して延びる。`jobs.run` の既定は 1 回 10 件を `Promise.all` で並列実行する (`runJobs/index.ts:494-507`)。プールは 5 本。

### 3.2 `runByID` と並行更新の挙動 (ローカル実測で確認済み)

ローカル Postgres (payload 3.88.0、プール max 5) で、既存の `purgeMediaEdgeCache` のハンドラだけを差し替えて実測した。以下の「実測」は、その結果を指す。

対象行が見えない (未 commit・削除済み・存在しない) ときの `runByID`。実測では、存在しない id でも、queue 後に削除した id でも、同じ例外になった:

```
TypeError: Cannot use 'in' operator to search for '_rels' in undefined
    at transform (@payloadcms/drizzle/dist/transform/read/index.js:10:17)
    at upsertRow (@payloadcms/drizzle/dist/upsertRow/index.js:122:20)
    at Object.updateMany (@payloadcms/drizzle/dist/updateJobs.js:26:24)
    at updateJobs (payload/dist/queues/utilities/updateJob.js:58:25)
```

`{ noJobsRemaining: true }` は返らない。実在するジョブへの `runByID` は正常に `success` を返した。経路は次のとおり。

1. `updateJob({ id, data: { processing: true } })` は単純な列だけの更新なので、最適化経路の `upsertRow` を通る (`packages/drizzle/src/updateJobs.ts:36-52`、`upsertRow/shouldUseOptimizedUpsertRow.ts`)。
2. `UPDATE ... WHERE id = ?` は 0 行になり、`transform` に `undefined` を渡す (`upsertRow/index.ts:153-165`)。`transform` の先頭の `'_rels' in data` が TypeError を投げる (`packages/drizzle/src/transform/read/index.ts`。インストール済みの `dist/transform/read/index.js:10` も同じ)。`handleUpsertError` は一意制約違反以外をそのまま投げ直す。
3. 例外は `runByID` の呼び出し元まで伝わる。`{ noJobsRemaining: true }` は返らない。
4. `updateJobs` (`packages/payload/src/queues/utilities/updateJob.ts:80-112`) は begin したトランザクションを例外時に commit も rollback もしない。drizzle のトランザクションは commit か rollback まで解決しない Promise で接続を保持する (`packages/drizzle/src/transactions/beginTransaction.ts`)。このため、この経路を通るたびにプールの接続が 1 本戻らなくなる。`cms-prod` のプールは 5 本。

実測した接続の状態 (`pg_stat_activity`):

| 時点 | `idle in transaction` |
|------|-----------------------|
| 存在しない id の失敗後 | 1 本 |
| 削除済み id の失敗後 | 2 本 (累計) |
| 正常な `runByID` の後 (対照) | 増えない (接続は戻る) |

失敗 1 回につき 1 本が `idle in transaction` のままプールに戻らない。Cloud SQL には `idle_in_transaction_session_timeout` が無い (1.10) ため、漏れた接続は DB 側で自動解放されない。

同じジョブを 2 つの実行主体が並行して扱ったときの挙動 (実測):

- `runByID` は `processing=false` を条件にしないため、処理中のジョブも 2 つ目の呼び出しが取得できる。ハンドラは 2 回呼ばれた。
- 2 つ目が先に完了してジョブ行を削除した後、1 つ目が完了を書き込むと、まず `payload_jobs_log` への insert が失敗し (`_parent_id` は `payload_jobs(id)` への外部キー)、続くエラー処理の更新が上の TypeError を投げて `runByID` が reject する。1 回で接続が 2 本戻らなくなった (insert 失敗で `idle in transaction (aborted)` が 1 本、TypeError で放置されたものが 1 本)。この時点でプール (max 5) が埋まり、後続のクエリが接続待ちで停止した。
- `jobs.run` を同時に 2 回呼ぶ実測 (ハンドラは即座に返す):
  - ジョブ 1 件で、30 回中 29 回、ハンドラが同じジョブ ID で 2 回呼ばれた。この 30 回は reject もリークも無かった (両方の完了書き込みが削除より先に終わるタイミングのため)。
  - ジョブ 5 件では、1 回目は 5 件すべてが二重に実行され、reject・リークは無かった。2 回目は二重実行 3 件の途中で片方の `run` が上と同じ TypeError で reject し、`idle in transaction` が 4 本残ってプールが埋まり、以降は接続待ちで進まなくなった。`runSingleJob` を `Promise.all` で並行させているため、複数ジョブが同時に失敗すると 1 回の reject で複数本が漏れる。
- ジョブ行の更新は毎回、id だけを条件にした別トランザクションの UPDATE。READ COMMITTED では後から commit した側の値が残り、`totalTried` などは各主体が手元のコピーから計算した絶対値を書くので合算されない (ソース読解、実測なし)。`log` は行の追加なので、両方の記録が残る (ソース読解、実測なし)。
- 招待の二重実行では、後の主体は `claimSend` で `skipped` になり、すぐ成功で終わる。このため上の削除との競合が起きうる (ソース読解、実測なし)。

要件 4.3 の接続予算と、要件 2.1 の入口の応答に影響する。`cms-prod` はプールが 5 本で、漏れた接続は DB 側で解放されないため、数回の失敗で Pod 内の DB アクセスがすべて止まる。再起動で解消する (プロセスが終われば接続は切れる)。`runByID` を見えない行に向けて呼ばない設計と、同じジョブの並行実行を減らす設計が要る。

### 3.3 招待メールの再試行と `claimSend`

- 送信の失敗を例外に変えるだけでは再試行にならない。同じジョブ ID は 2 回目以降 `claimSend` で `skipped` になり、送信しないまま成功で削除される。
- 送信の失敗が確定したときに印を戻すなど、再試行と重複防止を両立させる変更が要る。
- SMTP が受理した後に応答を失った場合や、`claimSend` の後にインスタンスが止まった場合は、送信したか判別できない。要件 2.2 はこの場合に再送せず失敗として記録することを求めている。

### 3.4 駐車場のジョブの除外

- 駐車場のコード撤去 (discontinued-features-removal) との前後は決まっていない。撤去までは、絞り込みなしの `jobs.run` が駐車場のジョブを実行し、`handleSchedules` が `checkParkingCameras` を投入する。
- `jobs.run` は `where` を AND で追加できる (`runJobs/index.ts:152-154`)。`taskSlug` での絞り込みか、2 つのジョブを専用の queue に分けることで避けられる。queue を分ける場合、`default` に投入済みのジョブの扱いを決める必要がある。

### 3.5 入口の認証

- アプリ内で OIDC トークンを検証する。jose は導入済みで依存の追加は要らない。`access-guard.ts` は真偽値しか返さないので、`email` の照合には拡張か別の関数が要る。
- 比較対象として、`ops-parking-health.ts` の Bearer 共有シークレットのパターンもある。Scheduler は任意のヘッダーを付けられるが、`oidc_token` を指定すると `Authorization` は上書きされる。
- staging では `cms/src/proxy.ts` が Access の JWT の無い要求を 403 にする。staging で Scheduler から呼ぶなら除外の経路が要る (要件は staging の Scheduler を求めていない)。
- 新しい入口のパスは `proxy.ts` が 404 にする内部 API (`:14-39`) と重ならないようにする必要がある。
- GCP 上の実測 (invoker IAM 無効の使い捨てサービス、Scheduler の `oidc_token`):
  - `Authorization: Bearer <Google 署名の JWT>` が Cloud Run に剥がされず、署名付きのままコンテナに届く (RS256、`iss=https://accounts.google.com`、3 部構成、署名部あり、SA の `email` を含む)。`X-Serverless-Authorization` は付かない。Scheduler が付けるヘッダーは `authorization` と `x-cloudscheduler*` (ジョブ名・予定時刻)。
  - `audience` を省略すると `aud` は宛先 URL 全体になる。指定すると任意の文字列になる (実測値 `cms-jobs-exp`)。
  - カスタムドメインを宛先にする場合 (`cms-prod` の `https://cms.aramakisai.com/api/health` で実測)、`audience` 省略時の `aud` は `https://cms.aramakisai.com/api/health` (パスを含む URL 全体)。custom `audience` を指定すれば、パスに依存しない固定値にできる。
  - カスタムドメイン宛ての Scheduler の GET は 200 で届くが、`/api/health` はヘッダーを出力しないため、Cloudflare proxied の経路で `Authorization` が届くことは未確認。

## 4. 実装方針の選択肢

3 案とも `cms-prod` のプロセス内で実行し、DB 接続を増やさない。Cloud Tasks や Cloud Run Job で実行する案は、要件の「キューに入れたリクエストの処理内で実行し、再実行を Scheduler から呼ぶ」と異なるため比較に含めない。どの案でも次は共通で要る。

- 招待の再試行と `claimSend` の両立 (3.3)
- 処理中のまま止まったジョブの回収 (要件 2.2)
- infra の Terraform: `cloudscheduler.googleapis.com` の有効化、Scheduler 用 SA、Scheduler ジョブ、入口の認証に使う値 (許可する SA のメール・audience) の env
- ConnectionBudget の S-4 の行の確定 (infra の gcp-cms-platform の design.md)
- 1.11 の記述の更新

### Option A: 既存の仕組みを拡張する

- 処理内の実行: 既存のフック (`users.ts` の `queueInvitationEmail`、`media-edge-purge.ts` の `queuePurge`) から `after()` を登録し、キューに入れたジョブ ID を `runByID` で実行する。
- 再実行の入口: 標準の `/api/payload-jobs/run` を使い、`jobs.access.run` で OIDC トークンを検証する。Scheduler は GET で `queue`・`disableScheduling=true` を付けて呼ぶ。
- ✅ 新しいファイルが最も少ない
- ✅ `after()` はコミット後に走るので、未 commit 行の問題が起きない
- ❌ `cpu_idle = true` のまま `after()` に頼る。実測 (1.7) では、`after()` は止まらないが CPU がほぼ 0 に絞られ、200ms 相当の計算に 32〜38 秒かかり、別リクエストの処理中だけ 1 tick 進む。処理が長いと完了せず、インスタンスが先に消えうる。SIGTERM 時に `after()` の完了を待つ挙動 (1.7) は、停止の猶予 10 秒以内に限って損失を減らすだけで、CPU が絞られている間の停止は防げない
- ❌ 標準の入口は駐車場のジョブの除外と `handleSchedules` の抑止を呼び出し側のクエリに頼る。回収処理を置く場所が無い
- ❌ `access.run` を開けるので、`hardening.int.test.ts` の 401 のテストを書き換える

### Option B: 専用の部品を新設する

- 処理内の実行: REST ハンドラを包む関数を `cms/src/` 配下の自前のファイルに置き、`route.ts` からはそれを呼ぶ。フックはキューに入れたジョブ ID を AsyncLocalStorage 経由で渡し、ラッパーは Response を受け取った後、返す前に実行する。
- 再実行の入口: `cms/src/endpoints/` に custom endpoint を新設し、OIDC の検証、回収、`taskSlug` での絞り込み、実行をまとめる。`access.run` は閉じたまま。
- ✅ 処理中の CPU で実行するので、`cpu_idle = true` のままでよい
- ✅ 実行対象をサーバー側で固定でき、要件 5.1 を呼び出し側に頼らずに満たせる。既存の 401 のテストがそのまま有効
- ❌ 自動生成の `route.ts` に手を入れる。Payload の更新で再生成されたら付け直す必要がある
- ❌ 一括招待では応答時間が件数に比例して延びる。処理内で実行する件数の上限と、残りを Scheduler に回す条件が要る

### Option C: ハイブリッド

- 処理内の実行は Option A (`after()`)、再実行の入口は Option B の custom endpoint。
- 派生案として、`cms-prod` を `cpu_idle = false` (instance-based billing) にして `after()` の CPU を確保する。infra の Terraform の変更で、アイドル中のインスタンスも課金される。最小 0 のままなので、インスタンスがいつ止まるかは変わらない。`cpu_idle = false` での `after()` の進み方は未実測で、公式ドキュメントの記述 (レスポンス後も CPU を割り当てる) だけが根拠。
- ✅ `route.ts` を触らない。入口は B と同じく実行対象・回収・認証を 1 か所に置ける
- ✅ 一括招待でも応答時間が延びない
- ❌ `cpu_idle = true` のままなら A と同じく、`after()` がほぼ進まない (実測、1.7)。この場合の処理内の実行は事実上、Scheduler の次の呼び出しまで進まない。`cpu_idle = false` にすると費用の構造が gcp-cms-platform の前提 (request-based) から変わる
- ❌ `after()` の実行が遅れたり失われたりした分は Scheduler の間隔だけ遅れる

## 5. 工数とリスク

| 案 | Effort | Risk | 理由 |
|----|--------|------|------|
| A | M | High | 変更は少ないが、Cloud Run 上で `after()` の CPU がほぼ 0 に絞られ (実測、1.7)、回収処理の置き場所も無い |
| B | L | Medium | ラッパー・入口・回収・招待の再試行・Terraform と部品が多いが、どれも処理中の CPU で動き、既存のパターン (custom endpoint、jose) を使える |
| C | M | High | `route.ts` を触らない分 B より軽いが、`cpu_idle = true` のままでは `after()` がほぼ進まない (実測、1.7)。`cpu_idle = false` にした場合の Medium は、`after()` の進み方が未実測のため仮 |

リスク評価の根拠の変化: A・C (`cpu_idle = true`) の High は変えない。根拠が「CPU が保証されない」(未実測) から「CPU がほぼ 0 に絞られ、200ms 相当の計算に 32〜38 秒かかる」(実測、CPU ループのみ) になった。C の `cpu_idle = false` 時の Medium は未実測のまま。

共通部分 (Terraform、招待の再試行、回収) はどの案でも同じ量が要る。

## 6. 設計フェーズへの推奨

### 6.1 方針

- 処理内の実行を「処理中の CPU で動かす (B)」か「`after()` に頼る (A・C)」かが最初の分岐。後者を選ぶなら `cpu_idle` の扱いを同時に決める。`cpu_idle = true` のままでは `after()` がほぼ進まない (実測)。
- 再実行の入口は custom endpoint (B・C) のほうが、要件 2.2 の回収と 5.1 の絞り込みをサーバー側に置ける。

### 6.2 設計で決める点

- 招待の再試行と `claimSend` を両立させる方式。送信の有無が判別できないときの記録 (要件 2.2)。
- 処理中のまま止まったとみなす時間。`updatedAt` は取得時に更新されるので基準に使える。
- 処理内で実行する件数の上限と、残りを Scheduler に回す条件。
- runByID を見えない行に向けて呼ばないこと、同じジョブの並行実行を減らすこと (3.2 の接続リーク)。
- `purgeMediaEdgeCache` の 10 秒待ちを残すか。残すと処理内では実行されない (要件 1.2 はそれを許している)。
- 駐車場のジョブの除外を `taskSlug` の絞り込みにするか、queue を分けるか。
- Scheduler の間隔。短いと最小 0 の `cms-prod` を起動し続ける。
- OIDC の検証に照合する値 (issuer、`aud`、SA の `email`、`email_verified`) と、その値を渡す env。`aud` は URL 全体 (省略時) か custom `audience` (3.5)。
- 本番の対象ジョブの滞留は 0 件 (1.12)。初回の `limit` の設計に滞留件数を使うかどうか。
- ConnectionBudget の S-4 の行を「追加 0 (`cms-prod` のプールを共用)」で確定させること。
- 1.11 の記述を本 spec で更新するか。

### 6.3 Research Needed

1. カスタムドメイン (Cloudflare proxied) 経由で `Authorization` ヘッダが署名付きのまま届くか。`/api/health` はヘッダーを出力せず、`run.app` の URL での実測 (3.5) と経路が異なる。
2. Scheduler からの POST と `/api/health` 以外のパスが Cloudflare に止められないか。実測は GET の `/api/health` だけ。
3. `cpu_idle = false` での `after()` の進み方と、`cpu_idle = true` 下での I/O 待ち中心の処理 (SMTP・HTTP) の進み方。実測は CPU ループだけ。
4. Cloud Run のインスタンス停止時に、SIGTERM 後 10 秒で `after()` が打ち切られること (ソースと公式ドキュメントからの帰結で、未実測)。
5. 招待メール 1 通の処理時間。処理内で実行する件数の上限を決めるのに要る。

## 7. requirements.md との突合

- 要件 1.1 の「リクエストの処理内」に、レスポンス後に走る `after()` を含めるかが書かれていない。含めるかどうかで A・C が要件を満たすかが変わる。事実: `after()` はレスポンス後に走るが、`cpu_idle = true` の Cloud Run では CPU がほぼ 0 に絞られ、200ms 相当の計算に 32〜38 秒かかる (1.7、CPU ループのみの実測)。`cpu_idle = false` は未実測。
- 要件 2.3 の「`sendInvitation` は 2 回」は、Payload の `retries: 2` (初回と再試行 2 回、最大 3 回) と一致する。「2 回」を試行の総数と読むと食い違う。
- 要件 4.3 は接続予算を増やさないことを求める一方、予算の表は infra の gcp-cms-platform の design.md にあり、S-4 の行は「未定」のまま。本 spec の design で確定させた値を infra 側に反映する必要がある。
- Project Description は「Discord への通知の扱い」を挙げるが、受け入れ基準では要件 5.1 (駐車場のジョブを実行しない) に含まれる形でしか扱っていない。cms で Discord に送るのは `checkParkingCameras` だけ (`cms/src/payload.config.ts:170`)。
