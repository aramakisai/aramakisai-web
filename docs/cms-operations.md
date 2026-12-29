# CMS 運用手順

Payload CMS (`cms/`) の運用手順。Directus からの移行に伴い、コンテンツモデルの変更経路が
管理画面から Git 管理下のコードへ移る。

## 旧ワークフローの撤去対象と後継

| 撤去対象 | 役割 | 後継 | 撤去時期 |
|---|---|---|---|
| `.github/workflows/directus-schema-sync.yml` | snapshot.yaml と custom migration を infra へ同期 | `.github/workflows/cms-ci.yml` の `release` ジョブ | Directus 撤去時 (タスク 9.2) |
| `.github/workflows/additive-schema-check.yml` | snapshot.yaml の破壊的変更検出 (`if: false` で停止中) | `.github/workflows/cms-schema-check.yml` | Directus 撤去時 (タスク 9.2) |
| `frontend/scripts/check-additive-schema.ts` | 上記の検出ロジック (YAML 比較) | `cms/scripts/check-schema-changes.ts` (TypeScript 定義の比較) | Directus 撤去時 (タスク 9.2) |
| `frontend/additive-schema-check*.workflow.test.ts` | 上記の構造テスト | `frontend/cms-schema-check.workflow.test.ts` | Directus 撤去時 (タスク 9.2) |
| `frontend/directus-schema-sync.workflow.test.ts` | 同期ワークフローの構造テスト | `frontend/cms-ci.workflow.test.ts` | Directus 撤去時 (タスク 9.2) |
| `directus/schema/snapshot.yaml` | Directus のスキーマ定義 | `cms/src/collections/` / `cms/src/globals/` | Directus 撤去時 (タスク 9.2) |
| `directus/migrations/*-rbac-*.js` | Directus の権限定義 | `cms/src/access/policy.ts` | Directus 撤去時 (タスク 9.2) |

撤去は Payload への切り替え (タスク 7.2) と稼働リソース削除 (タスク 9.1) の完了後に行う。
ロールバック可能期間中は Directus 側の資産を残す。

## コンテンツモデルの変更手順

非開発者からの要求が本番へ反映されるまでの経路。

1. **要求** — 実行委員が変更内容 (どのコレクションに何のフィールドが必要か、必須か、選択肢は何か) を
   開発者へ伝える
2. **定義の変更** — 開発者が `cms/src/collections/<slug>.ts` または `cms/src/globals/<slug>.ts` を編集する
3. **マイグレーション生成** — `cd cms && pnpm migrate:create <name>` で差分マイグレーションを生成し、
   `cms/src/migrations/index.ts` に登録されていることを確認する。`migrate:create` / `generate:importmap` /
   `generate:types` は S3 と Authentik をダミー値で常に有効化した状態で実行される
   (`cms/package.json` 参照)。これらのプラグインは本番で有効なため、実行者の環境変数の有無で
   スキーマ・生成物が変わらないようにしている
4. **型の再生成** — `pnpm generate:types` を実行する。`frontend/src/cms-types.ts` も同時に更新される
5. **PR** — 上記の差分を含む PR を出す。`cms-ci` の検証と `cms-schema-check` の破壊的変更検出が走る
6. **ローカル確認** — 本番同等イメージをローカルで起動し、管理画面の表示と REST の応答を確認する
7. **マージ** — `main` へマージすると `cms-ci` の `release` ジョブがイメージを push し、
   `aramakisai-infra` へタグ更新の PR を作る
8. **適用** — infra の PR をマージすると ArgoCD が同期する。PreSync Job が `payload migrate` を
   実行し、成功後に Deployment が新しいイメージへ切り替わる

## 開発者の介在が必要になった操作

Directus では管理画面で完結していたが、Payload では開発者によるコード変更と PR が必要になる。

- コレクションの追加・削除
- フィールドの追加・削除・型変更・必須化
- 選択肢 (ドロップダウンの `options`) の追加・変更
- 既定値の変更
- リレーションの追加・変更
- 権限 (どのロールがどのコレクションを操作できるか) の変更
- 管理画面の表示設定 (一覧のカラム、表示名に使うフィールド、並び順の既定)

管理画面だけで完結する操作は以下に限られる。

- レコードの作成・編集・削除
- メディアのアップロードと差し替え

学生団体ロールは荒牧祭SSO (OIDC) からは発行されず、ローカル認証アカウントとしてのみ存在する
(「学生団体ローカルアカウントの発行」参照)。ロールの変更は実行委員による `ユーザー` の編集で行う。

## ローカル開発

```bash
cd cms
pnpm install
pnpm db:up                      # ローカル Postgres (localhost:5433)
pnpm migrate                    # スキーマを適用する。起動前に必ず実行する
cd ..
make cms                        # 3100 番固定で起動 (共有 CMS は1つだけ)
```

自動スキーマ同期 (dev push) は無効にしてある。コレクション定義に存在しない
DB 制約 (手書きマイグレーションが入れた CHECK と複合 UNIQUE) を接続のたびに
削除してしまうため。定義を変えたら `pnpm migrate:create` でマイグレーションを
作り、`pnpm migrate` で適用する。

`.env` は作らない。接続情報は Infisical からシェルの環境変数として渡す。

型の自動生成は無効にしてある。`dev` / `test` / `build` は S3 を無効にした状態で走るため、
自動生成に任せると `media.prefix` を欠いた型が書き戻される。型は `pnpm generate:types` で更新する。
S3 の接続情報 (`S3_BUCKET` 等) が未設定の場合はディスク保存へフォールバックする。

必要な環境変数:

| 変数 | 用途 | 必須 |
|---|---|---|
| `DATABASE_URL` | Postgres 接続文字列 | 必須 |
| `DATABASE_REPLICA_URL` | 読み取りレプリカの接続文字列。トランザクション外の読み取りだけがここへ向く。未設定または空なら primary のみ | 任意 (本番のみ設定) |
| `PAYLOAD_SECRET` | セッション署名鍵 | 必須 |
| `CMS_PUBLIC_URL` | 公開 URL (Payload の `serverURL`・OIDC リダイレクト先・招待メールのリンクに使う。cookie 認証の許可オリジンにもなるため、管理画面を開くオリジンと一致させる) | 本番 |
| `S3_BUCKET` / `S3_ENDPOINT` / `S3_REGION` / `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | メディア保存先 | 本番 |
| `S3_PREFIX` | メディアのキー接頭辞 (既定 `payload-uploads`) | 任意 |
| `CLOUDFLARE_ZONE_ID` / `CLOUDFLARE_PURGE_TOKEN` | 画像の非公開化・削除・差し替え時に `cms.aramakisai.com` のエッジキャッシュを purge する (zone の Cache Purge 権限だけのトークン)。`CMS_PUBLIC_URL` と合わせて 3 つ揃わないと purge せず、起動時に警告を 1 回出す | 本番 |
| `SIGNAGE_NOTIFY_URL` / `SIGNAGE_NOTIFY_ACCESS_CLIENT_ID` / `SIGNAGE_NOTIFY_ACCESS_CLIENT_SECRET` | サイネージのデータを保存したときに、サイトのWorkerの`/api/signage/notify`へ通知する。3つ揃わないと送らず、起動後の最初の保存で警告を1回出す。送信の失敗は保存を妨げない | 本番 |
| `SIGNAGE_QUAKE_URL` / `SIGNAGE_QUAKE_TOKEN` | 緊急地震速報のリレー(Worker `aramakisai-signage-quake`)のURLと、リレーのHTTPの口へのBearerの共有秘密。管理画面のパネルの状態表示と解除が、CMSのエンドポイントを経由してリレーを呼ぶ。どちらかが欠けるとパネルは「未設定」を出す | 本番 |
| `AUTHENTIK_ISSUER_URL` / `AUTHENTIK_CLIENT_ID` / `AUTHENTIK_CLIENT_SECRET` | Authentik OIDC | 本番 |
| `CMS_JOBS_INVOKER` | ジョブ実行の入口 `POST /api/jobs/run` を呼べるサービスアカウントのメール。未設定 (または `CMS_PUBLIC_URL` が未設定) なら入口は 503 を返す | 本番 |
| `CMS_CORS_ORIGINS` | CORS 許可オリジン (カンマ区切り) | 本番 |
| `SMTP_HOST` | 招待メール送信先 (docker-mailserver)。設定時だけ SMTP アダプタを有効化する | 任意 (本番のみ設定) |
| `NOREPLY_SMTP_PASSWORD` | 送信専用アカウント `noreply@aramakisai.com` のパスワード | `SMTP_HOST` 設定時は必須 |

読み取りレプリカ (`DATABASE_REPLICA_URL`) の挙動:

- 書き込みとトランザクションは primary へ向く。書き込んだ Pod は、その後 2 秒間は読み取りも primary で行う (Pod 単位)
- 起動時に TCP で到達できなければ警告を出してレプリカなしで起動する。起動後にレプリカが全滅しても primary へのフォールバックはなく、読み取りがエラーになる
- `payload migrate` はレプリカを使わない。migrate ジョブでは空にしておく

`infisical run --env=prod` には `SMTP_HOST` が入らないため、ローカルはメール送信が無効
のままで起動し、送信は Payload 既定のコンソール adapter (宛先と件名だけを出力) になる。
招待メールのパスワード設定リンクを確かめるには、ローカル DB からトークンを直接引く。

```sql
SELECT reset_password_token FROM users WHERE email = '<宛先のメールアドレス>';
```

得られたトークンで `http://localhost:3000/admin/reset/<トークン>` を開く。

## ジョブの実行

招待メール (`sendInvitation`) とメディアのエッジキャッシュ purge (`purgeMediaEdgeCache`) は Payload のジョブキューで実行する。常駐の実行プロセスは無い。

| 経路 | 対象 | 打ち切り |
|---|---|---|
| 管理画面・API のリクエスト内 | そのリクエストがキューに入れたジョブ。保存の確定後、応答を返す前に実行する | 30 秒 |
| Cloud Scheduler (毎分) が呼ぶ `POST /api/jobs/run` | 実行予定時刻を過ぎたジョブ。10 分以上更新の無い処理中のジョブは処理前に戻してから実行する | 60 秒 |

待ち時間付きのジョブ (purge は 10 秒後) と失敗したジョブは、`/api/jobs/run` が実行する。再試行は `sendInvitation` が 2 回、`purgeMediaEdgeCache` が 60 秒間隔で 8 回まで。使い切ったジョブはエラーの状態で残り、管理画面のジョブ一覧で確認できる。

`/api/jobs/run` は Google の OIDC トークン (audience は `<CMS_PUBLIC_URL>/api/jobs/run`) を検証し、`CMS_JOBS_INVOKER` 以外の呼び出しを 401 にする。Payload のジョブ API (`/api/payload-jobs/run` 等) は閉じている。

## リソース実測値

`next build` した本番相当のサーバー (Node 26 / standalone) をローカルで起動し、
プロセスの RSS を計測した値。

| 状態 | RSS |
|---|---|
| 起動直後 (アイドル) | 144 MiB |
| 管理画面 15 回 + REST 30 回の連続アクセス後 | 192 MiB |

**判定**: Directus 撤去後のノード空き容量 (約 1.4 Gi) に十分収まる。
design.md の見込み (512Mi〜1Gi) より小さい。

**リソース設定の推奨値**: requests `memory: 256Mi` / `cpu: 250m`、
limits `memory: 512Mi` / `cpu: 500m`。Directus と同じ値。

**未計測の項目**: `sharp` による画像変換を HTTP 経由で走らせた際のピークは計測できていない
(ローカル計測では認証セッションを確立できなかった)。Directus でも同じ理由で
limits を 512Mi に据え置いていた経緯があるため、同値から始めて本番で
大きな画像の連続投入時のピークを確認すること。

## 本番の稼働構成 (aramakisai-infra)

| 対象 | 定義場所 |
|---|---|
| ArgoCD Application (本体) | `gitops/apps/prod/cms.yaml` (sync-wave 1) |
| ArgoCD Application (シークレット) | `gitops/apps/prod/cms-secrets.yaml` (sync-wave 0) |
| Deployment / Service / kustomization | `gitops/manifests/prod/cms/` |
| ExternalSecret | `gitops/manifests/prod/cms-secrets/external-secret.yaml` |
| DB ロール `payload` | `gitops/manifests/prod/cms/db-cluster.yaml` の `managed.roles` |
| OIDC プロバイダ / アプリケーション | `terraform/authentik_apps.tf` の `cms_prod` |
| DNS / トンネル | `terraform/dns.tf` / `terraform/tunnel.tf` の `cms.aramakisai.com` |
| 外形監視 | `terraform/uptimerobot.tf` の `cms` |

ExternalSecret を本体と別 Application に分けているのは、`cms` の PreSync Job が
`cms-secrets` Secret を参照して起動するため。同一 Application に置くと PreSync フックが
Sync フェーズの生成物を待つ形になり、初回同期が進まない。

データベースは Directus と同じ CNPG クラスタ `directus-db` 上の `payload` を使う。
稼働中の operator は 1.23.3 で `Database` CRD を持たないため、`CREATE DATABASE` は
PreSync Job (`cms-db-init`) が psql で冪等に実行する。そのために必要な `CREATEDB` 権限を
持つ `payload` ロールは CNPG の `managed.roles` が宣言的に作る。
Directus の `directus` データベースとロールには触れない。

Directus 撤去 (タスク 9.1) 完了済み。`db-cluster.yaml` と `payload` ロールの定義は
`gitops/manifests/prod/directus/` から `gitops/manifests/prod/cms/` へ移設した
(クラスタごと削除するとこの `payload` DB も失われるため、Directus の Deployment 等
とは分けて cms Application 側に残した)。

### イメージ

`cms-ci.yml` の `release` ジョブが同じコミットから 2 つのイメージを push する。

- `ghcr.io/aramakisai/aramakisai-cms` — Next の standalone 出力。Deployment が使う
- `ghcr.io/aramakisai/aramakisai-cms-migrate` — Dockerfile の `migrator` ステージ。
  `payload migrate` を実行する PreSync Job が使う。Payload CLI と TypeScript の
  マイグレーションは standalone 出力に含まれないため分けている

既存ワークロードはすべて公開レジストリから pull しており `imagePullSecrets` の実績がない。
これに合わせ、GHCR の 2 パッケージはいずれも **public** に設定する
(GitHub の Packages 設定 → Change visibility)。初回 push 後に一度だけ行う手作業。

### Infisical に登録が必要なシークレット (prod)

| キー | 用途 |
|---|---|
| `PAYLOAD_SECRET` | Payload のセッション署名鍵 |
| `PAYLOAD_DB_PASSWORD` | `payload` ロールのパスワード。CNPG の `managed.roles` と接続文字列の両方が使う |
| `CMS_PROD_OIDC_CLIENT_SECRET` | Authentik `cms-prod` プロバイダのクライアントシークレット |
| `TF_VAR_cms_prod_oidc_client_secret` | 同じ値。Terraform が Authentik 側の定義に使う |
| `NOREPLY_SMTP_PASSWORD` | 送信専用アカウント `noreply@aramakisai.com` の SMTP パスワード |
| `SIGNAGE_NOTIFY_ACCESS_CLIENT_ID` | サイネージ通知用Access Service Tokenの`client_id`(`aramakisai-infra`の`terraform output`) |
| `SIGNAGE_NOTIFY_ACCESS_CLIENT_SECRET` | 同じ`client_secret`(sensitive) |
| `SIGNAGE_QUAKE_TOKEN` | 緊急地震速報のリレーの`/status`・`/dismiss`のBearerトークン。リレーのデプロイ(`frontend-ci.yml`)とCMSの`cms-secrets`が同じ値を使う |
| `DISCORD_QUAKE_WEBHOOK_URL` | 緊急地震速報の通知先(実行委員用チャンネル)のDiscord Webhook。リレーのデプロイだけが使う |
| `GEMINI_API_KEY` | 駐車場カメラの画像の判定に使うGemini APIのキー |
| `DISCORD_OPS_WEBHOOK_URL` | 既存のキー。`aramakisai-infra`の`cms-secrets`のExternalSecretが`PARKING_CAMERA_DISCORD_WEBHOOK_URL`としてCMSへ渡す(駐車場カメラの停止通知) |

`SIGNAGE_NOTIFY_URL`(`https://aramakisai.com/api/signage/notify`)と`SIGNAGE_QUAKE_URL`(`https://aramakisai-signage-quake.aramakisai.workers.dev`)は秘密ではないため、Infisicalには登録せず、CMSのDeploymentのenvに直接書く。

`S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` は既存の `HETZNER_OS_*` を再利用する。
`SMTP_HOST` は Infisical に登録せず、`cms-secrets` の ExternalSecret に固定値
`mailserver.prod.svc.cluster.local` を直接書く。

### Authentik

`cms-prod` プロバイダのリダイレクト URI は本番 (`https://cms.aramakisai.com/...`) と
ローカル開発 (`http://localhost:3000/...`) の 2 つ。CMS は staging を持たないため
プロバイダを分けない。ロール写像 (`src/auth/role-mapping.ts`) が参照するグループは
`管理者` / `executive` のみで、いずれも既存のものを再利用する。学生団体ロールは
荒牧祭SSO からは発行されず、`student_exhibitor` グループだけを持つ利用者はロール無しとして
ログインを拒否される (「学生団体ローカルアカウントの発行」参照)。

### 監視

外形監視は UptimeRobot に `https://cms.aramakisai.com/admin/login` を追加する。
Falco の許可リストには Payload 用のエントリを追加しない。現行の許可リストは
`/etc` への書き込み・k8s API への定常アクセス・標準ストリームの張り替えを行う
ワークロードだけを対象にしており、Payload はいずれにも該当しないため。
実際に発報が出た時点で、鳴っているルール名を根拠に追加する。

## 緊急地震速報の運用

緊急地震速報のリレー(`frontend/workers/signage-quake/`)は、稼働期間の 2026-10-23 9:00〜2026-11-22 0:00 (日本時間、終端を含まない) に Cron (5 分ごと) で上流へ自動接続する。期間外は接続せず、パネルは「停止中(稼働期間: 10/23 9:00〜11/22 0:00)」を出す。

### 管理画面のパネル

スライドの一覧の上に出る。

- 表示中は段階 (訓練なら「(訓練)」付き)・表示開始・最終更新を出す。「解除」を押して確認すると、全端末の速報の表示が消える。解除した実行委員は Discord の通知に載る
- 稼働期間内は系統 (P2P地震情報・Wolfx の緊急地震速報・Wolfx の地震情報) ごとに「接続中 / 未接続」と最終受信の時刻を出す。受信できていない系統は赤字になる。「緊急地震速報を受信できていません」はどの系統も受信できていないとき
- 「緊急地震速報のリレーに届きません」はリレーの停止か `SIGNAGE_QUAKE_URL` の誤り。「未設定」は環境変数の欠け

### Discord 通知

リレーの Worker の秘密 `DISCORD_QUAKE_WEBHOOK_URL` (Infisical `prod`) の Webhook へ、受信・段階の移行・解除・系統の受信状態を投稿する。「公式の警報ではない」旨は付けない。試験の投稿も同じチャンネルへ出て、先頭行の【訓練】で本番と区別する。未登録なら通知なしで動き、パネルに「Discord通知: 未設定」を出す。

### 開催前の試験

ローカルで次の順に起動する。

```bash
make signage-dev      # サイネージ(ハブ込み)
make quake-dev        # リレー。ポートは signage-dev+2000。Infisical prod から SIGNAGE_QUAKE_TOKEN と DISCORD_QUAKE_WEBHOOK_URL を取得する
make cms-worktree     # CMS。SIGNAGE_QUAKE_URL を quake-dev へ、SIGNAGE_NOTIFY_URL を signage-dev へ向けて起動する
```

`quake-dev` は稼働期間を現在の前後 1 日にし (`QUAKE_DEV_FROM` / `QUAKE_DEV_UNTIL` で上書き)、P2P はサンドボックスへ接続する。保存した JSON は `frontend/scripts/quake-inject.ts` で投入する。

```bash
cd frontend
infisical run --env=prod -- pnpm exec tsx scripts/quake-inject.ts \
  --url http://localhost:<quake-dev のポート> --channel <p2p|wolfxEew|wolfxEqlist> [--interval 秒] <JSONファイル>...
```

投入口は `QUAKE_DEV_INJECT` を持つ `quake-dev` だけにあり、本番には存在しない。

### デプロイ

リレーは `frontend-ci.yml` の `deploy-prod` が、`frontend/workers/signage-quake/` に差分があるときだけ、サイトの後に `wrangler deploy` で出す。デプロイのたびに上流の接続が最大 30 秒切れるため、稼働期間中は `frontend/workers/signage-quake/`・`frontend/src/lib/signage-quake.ts`・`frontend/src/lib/signage-channel.ts` を変える PR を main へマージしない。

## 駐車場カメラの運用

駐車場ごとに置いた撮影端末(カメラ)が画像を受信エンドポイントへ送り、CMSがGeminiで空き状況を判定して駐車場の空き状況を更新する。

### 環境変数

| 変数 | 意味 | 未設定のとき |
|---|---|---|
| `GEMINI_API_KEY` | 画像の判定に使うGemini APIのキー | 起動時に警告を出す。画像は保存されるが、判定は`not_configured`の失敗として記録され、空き状況は更新されない |
| `PARKING_CAMERA_DISCORD_WEBHOOK_URL` | カメラの停止・復旧の通知先のDiscord Webhook | 起動時に警告を出す。停止は通知されない |
| `PARKING_JUDGE_WINDOW_SECONDS` | 判定の間隔(秒)。同じカメラは撮影時刻をこの秒数で区切った枠ごとに1回だけ判定する | 300。正の整数以外も300 |

本番ではInfisical `prod`の`GEMINI_API_KEY`を`cms-secrets`のExternalSecretで渡す。Webhookは既存の`DISCORD_OPS_WEBHOOK_URL`を同じExternalSecretで`PARKING_CAMERA_DISCORD_WEBHOOK_URL`として参照する。

### カメラの登録とトークンの発行

1. 管理画面のナビ「会場・マップ」→「カメラ」で作成し、名前と割り当て先の駐車場を入れて保存する
2. 編集画面の「トークンを発行」を押し、表示された値を端末に書き込む。画面を離れると再表示できない
3. 発行し直し・無効化も同じ画面で行う

### 監視時間

サイト設定の「駐車場カメラ」→「監視時間」(日本時間、既定9:00〜17:30)で変えられる。この時間内に撮影された画像だけを受け付け、稼働の監視もこの時間内に行う。

## ロールごとの見え方

`src/access/policy.ts` の判定 (REST・管理画面共通)。学生団体の管理画面ナビには
学生企画とメディア以外のコレクション・グローバルが出ない (`isHiddenInAdmin`)。

| 操作 | 実行委員 | 学生団体 | 未認証 |
|---|---|---|---|
| 学生企画の一覧・件数 | 全件 | 自分の企画のみ | 公開済みのみ |
| 他者の学生企画の単体取得 (公開・下書き問わず) | 取得できる | 404 | 公開済みなら 200、下書きは 404 |
| 学生企画の作成 | 作成できる | 403 (受け皿レコード方式。実行委員が作成する) | 403 |
| 自分の企画の更新・公開状態の変更 | 更新できる | 200 | — |
| 公開済みの自分の企画の更新 | 更新できる | 200 | — |
| 他者の企画の更新 | 更新できる | 403 | 403 |
| カテゴリ・マップ配置エリア・ブース番号・マップ表示ラベルの変更 | 変更できる | 値を送っても保存されない (捨てられる) | — |
| メディアの一覧・件数 | 全件 | 自分が所有者のメディアのみ | 所有者なし・所有者が実行委員・公開企画で使用中のいずれか |
| 使用中の自分のメディアの更新・削除 | 可能 | 403 (M-E05) | — |
| 他人の画像 ID を自分の企画に指定して保存 | — | 400 (M-E17) | — |
| お知らせの作成 | 作成できる | 403 | 403 |
| ユーザーの一覧 | 全件 | 自分のレコードのみ | 403 |
| ユーザーのロール・メールアドレスの変更 | 変更できる | 値を送っても保存されない (捨てられる) | — |

学生企画の `owner` は unique であり、1 学生団体につき 1 企画しか作れない。

## 実行委員の緊急用ローカルアカウント

荒牧祭SSO (Zitadel) が停止したときに、実行委員が CMS 管理画面へ入るための緊急用アカウントを 1 つ持つ。平常時は使わない。

### 認証情報の保管

Infisical の prod 環境の `CMS_BREAKGLASS_EMAIL` と `CMS_BREAKGLASS_PASSWORD` に保存する。Infisical のログインは荒牧祭SSOに依存しない。Vaultwarden は SSO 必須のため保管先にしない。

### 作成手順

実行委員でログインした管理画面で行う。

1. `ユーザー` > 新規作成を開く
2. メールアドレスを入力する。**荒牧祭SSOのどのユーザーとも一致しないものにする** — 一致すると SSO ログイン時にそのユーザーと紐付き、ロールが IdP のグループで決め直される
3. ロールで「実行委員」を選ぶ
4. **ロールを実行委員に切り替えてから、パスワード欄と確認欄を自分で上書きして保存する** — 学生団体を選んでいる間は乱数が自動入力され、ロールを切り替えてもその値が残る
5. 入力したメールアドレスとパスワードを Infisical の上記キーに保存する

### 緊急時のログイン

`/admin/login` のメールアドレスとパスワードのフォームから入る。「荒牧祭SSOでログイン」ボタンは使わない。権限はロールだけで決まるため、お知らせ・テロップ・サイネージ固定を含む全機能を使える。

Payload の既定値として、ログインに 5 回失敗すると 10 分間ロックされ、セッションは 2 時間で切れる。

## 学生団体ローカルアカウントの発行

学生団体ロールは荒牧祭SSOからは発行されないため、実行委員が管理画面または API でローカル
認証アカウントを作成する。

### 管理画面での作成

1. `ユーザー` > 新規作成を開く
2. メールアドレスを入力する (ロールは既定で「学生団体」が選ばれている)
3. **パスワード欄・確認欄には何も入力せず、そのまま保存する** — 新規作成画面ではこの 2 欄に
   サーバー側で推測できない乱数が自動入力される (`AutoFillInitialPassword.tsx`)。入力しても
   保存時にサーバー側の乱数へ差し替えられるため、内容を書いても意味がない

実行委員が「招待メールを送信」にチェックして保存すると招待メールが送信される (下記)。

### API での作成

実行委員としてログインし、`POST /api/users/login` で得たトークンを使う。

```bash
curl -X POST https://cms.aramakisai.com/api/users \
  -H "Authorization: JWT <実行委員のトークン>" \
  -H "Content-Type: application/json" \
  -d '{"email": "example-team@aramakisai.example"}'  # confidential:allow
```

`role` は省略すると学生団体になる。`password` を指定しても無視され、サーバー側の乱数に
差し替えられる。

Local API (サーバー内スクリプト) から行う場合も同様に、`password` は指定しても差し替えられる。

```ts
await payload.create({
  collection: 'users',
  data: { email: 'example-team@aramakisai.example' },  // confidential:allow
});
```

### 招待メールの送信

アカウントを作成しただけでは招待メールは送信されない。実行委員がユーザー編集画面の「招待メールを送信」
ボタンを押すと、フォームが保存され、その直後 (`afterChange`) にジョブキューに積まれ、
保存のリクエストの中で送信される (「ジョブの実行」参照)。作成画面でボタンを押した場合は、アカウント作成と同時に送信される
(ローカルは `SMTP_HOST` 未設定のためコンソール出力になる。「ローカル開発」参照)。
送信元は `noreply@aramakisai.com`、件名は M-01、本文にパスワード設定リンク・ログイン画面の
URLを含む。パスワード設定リンクに有効期限はない (再送すると以前のリンクは無効になる)。

問い合わせ先 URL は「サイト設定」の「学生団体向け問い合わせ先URL」に設定した値を本文に
差し込む。未設定の場合は招待メールに問い合わせ先の記載自体が載らない。

パスワード設定済みのアカウントには招待メールを送らない。ユーザーの「アカウント設定日時」
(`activated_at`、読み取り専用・サイドバー表示) は、学生団体が resetPassword に成功した時、または
ログインに成功した時に一度だけ記録される。値が入ったユーザーは編集画面の「招待メールを送信」が
非表示になり、API 経由などで `resend_invite` が付いてもジョブは積まれない。ジョブ実行側
(`sendInvitation`) も `activated_at` を確認して、トークン発行・送信・`invite_*` の更新をいずれも行わない。

### 「招待メール」列の見方

ユーザー一覧の「招待メール」列 (`invite_status`) は次のいずれかになる。

| 表示 | 意味 |
|---|---|
| (空欄) | 招待メールをまだ送信していない (送信の指示前、ジョブ実行前、または学生団体でない) |
| 送信済み | 招待メールを送信できた |
| 送信失敗 | 送信に失敗した。対象ユーザーの「送信エラー」欄 (`invite_error`) に理由が入る |

送信エラーが「メール送信の設定がありません」の場合は cms-secrets の SMTP 設定 (`SMTP_HOST` 等) を確認する。

「招待送信日時」欄 (`invite_sent_at`) には最後に送信を試みた日時が入る。

### 送信・再送 (送信失敗・期限切れ・紛失時)

対象ユーザーの編集画面を開き、「招待メールを送信」ボタンを押す。新しい
パスワード設定トークンが発行され (有効期限なし)、以前のリンクは
無効になる (開くと M-E06 の案内が出る)。

## 受け皿レコードの作成と割当

次の順序で行う。ステージ出演枠は、企画がステージに出演する場合だけ作成する。

1. アカウント作成 (上記)
2. 企画作成 (所有者・カテゴリ・該当すればカテゴリごとのマップ配置エリア・ブース番号・マップ表示ラベル)
3. ステージ出演枠の作成

団体名と各カテゴリの企画内容 (企画名・紹介文・画像) は学生団体本人がログイン後に入力する。

### 管理画面

1. `学生企画` > 新規作成を開く
2. 所有者に手順 1 で作成したアカウントを選ぶ (学生団体ロールのユーザーしか選べない。同じ
   ユーザーを既に所有者に持つ企画があると M-E02 で拒否される)
3. カテゴリ (1 つ以上) を選ぶ
4. 「ステージ」以外のカテゴリ (展示・出店・その他) を含む場合は、そのカテゴリの企画内容欄で
   マップ配置エリア・ブース番号・マップ表示ラベルを設定する (カテゴリごとに別々に持つ。
   同じエリアの同じブース番号は他の企画・同じ企画の別カテゴリとも重複できない)。出店日は
   学生団体本人が入力する (学生団体は必須、実行委員は任意)
5. 保存する (公開状態は既定で「下書き」)
6. カテゴリに「ステージ」を含む場合、`ステージ出演枠` コレクションで新規作成し、ステージ・
   開催日・開始時刻・終了時刻 (日本時間)・団体 (`exhibition_id` に手順 5 の企画を指定) を
   設定する。開催日は「1日目(10/29)」形式の選択肢から選び (サイト設定の開催日程が元。未登録だと選べない)、終了は開始より後、同じステージ・同じ開催日の
   他の出演枠と時間が重ならないようにする。企画側の「ステージ出演枠」欄は読み取り専用の一覧で、
   ここでは作成できない

### API

```bash
# 企画作成 (所有者・カテゴリだけで作成できる。団体名・企画内容は学生団体が後から入力する)
curl -X POST https://cms.aramakisai.com/api/student_exhibitions \
  -H "Authorization: JWT <実行委員のトークン>" \
  -H "Content-Type: application/json" \
  -d '{
    "owner": "<学生団体ユーザーの ID>",
    "categories": ["vendor"],
    "vendor": {
      "area_id": "<マップエリアの ID>",
      "booth_number": "12",
      "booth_label": "○○部"
    }
  }'

# ステージ出演枠の作成 (ステージに出演する場合)
curl -X POST https://cms.aramakisai.com/api/performance_slots \
  -H "Authorization: JWT <実行委員のトークン>" \
  -H "Content-Type: application/json" \
  -d '{
    "stage_id": "<ステージの ID>",
    "event_date": "2026-09-19T12:00:00.000Z",
    "start_at": "2026-09-19T10:00:00+09:00",
    "end_at": "2026-09-19T10:30:00+09:00",
    "exhibition_id": "<企画の ID>"
  }'
```

Local API から行う場合は `payload.create({ collection: 'student_exhibitions', data: {...} })` /
`payload.create({ collection: 'performance_slots', data: {...} })` を、上記と同じフィールドで呼ぶ。

## 学生団体のパスワード再設定

学生団体本人が、ログイン画面の「パスワードをお忘れですか？」からメールアドレスを入力して
再設定メールを受け取る (Payload 標準の forgot-password。件名・本文は既定のまま)。
再設定リンクの有効期限は 1 時間。リンクは `CMS_PUBLIC_URL` を基にした絶対 URL で送られる。
期限切れ・使用済みのリンクは無効と表示されるため、もう一度「パスワードをお忘れですか？」から
やり直す。招待メールの再送は未設定の人にしか使えない。

本人がメールを受け取れない場合は、実行委員がユーザーの編集画面の「パスワードを変更」で
仮パスワードを設定し、本人へ伝える。

## 学生団体から見た操作範囲

**見える** (管理画面ナビに出るのはこの 2 つだけ):
- 学生企画: 自分の企画のみ
- メディア: 自分がアップロードした画像のみ

**編集できる** (下書き状態の自分の企画のみ): 団体名・各カテゴリの企画内容
(企画名・紹介文・画像)・リンク。団体名と、実行委員が選択したカテゴリごとの企画名・
紹介文・画像 (1 枚以上) は入力必須。画像は各カテゴリ 5 枚まで (6 枚以上は M-E07 で拒否)。
公開中の企画で使用中の画像は変更・削除できない (M-E05)。

**編集できない** (読み取り専用): カテゴリ・マップ配置エリア・ブース番号・マップ表示ラベル・
ステージ出演枠。いずれも実行委員が設定する。

**公開までの流れ**: 招待メールのリンクからパスワードを設定してログイン →
自分の企画を編集し、公開状態を「公開」に変更して保存 → 公式サイトに掲載される。
公開後も学生団体側で編集できる。誤った変更はバージョン履歴から復元できる。

## 確認と公開

`学生企画` の一覧を公開状態で絞り込み (例: 「下書き」だけ表示)、内容を確認する。
問題がなければ対象の企画を開き、公開状態を「公開」に変更して保存する。公開すると、
その企画が参照する画像が未認証 (公式サイト) からも読めるようになる。
公開するには団体名・選択済みカテゴリの企画名・紹介文・画像が入力済みである必要がある。

## 公開後の修正依頼

学生団体から修正の依頼を受けたら、対象の企画を開いて公開状態を「下書き」に戻して保存する。
**下書きに戻している間、その企画 (と参照する画像) は公式サイトから見えなくなる。**
学生団体が修正して保存した後、「確認と公開」の手順で再び公開する。

## 公開前の修正依頼の連絡手段

公開前の確認で修正が必要な場合、CMS 上に差し戻し機能は無い。実行委員会が団体との連絡に
普段使っている手段 (システム外、メール等) で直接修正を依頼する。

## 既存の荒牧祭SSO学生団体アカウントの移行

本変更より前に荒牧祭SSO (OIDC) のグループ写像で作成された、学生団体ロールかつ
`authentik_sub` を持つユーザーは、ロール写像から `student_exhibitor` グループが
外れたことで荒牧祭SSO からログインできなくなる。該当ユーザーには招待メールを再送し、
ローカル認証のパスワード設定へ移行してもらう。

## サイネージ端末のログイン

サイネージの画面(`aramakisai.com/signage`)とAPI(`aramakisai.com/api/signage`)はCloudflare Accessで保護され、ログインしていない端末の要求はWorkerに届かない。公式サイトの他のページはログイン不要。端末・配信PCは、サイネージ専用のZitadelアカウントで1回ログインする。アカウントのユーザー名は`signage`、パスワードはInfisicalのprod環境の`SIGNAGE_ZITADEL_PASSWORD`にある。セッションは730h(約1か月)で、切れると表示は直前のまま更新が止まる。

### 端末(キオスクのブラウザ)

1. 端末のブラウザで`https://aramakisai.com/signage`を開く。Accessのログイン画面でサイネージ専用アカウントを入力してログインし、画面が表示されることを確かめる
2. ブラウザは終了時にcookieを消さない設定にし、シークレットモード(プライベートウィンドウ)で開かない。cookieが消えるとセッションが失われ、再ログインが要る

### 配信PC(OBSのブラウザソース)

1. OBSのブラウザソースのURLに`https://aramakisai.com/signage`を指定し、「ブラウザソースのcookieを保持する」ような設定(OBSのCEF cookie保持)を有効のままにする
2. ソースのプロパティで「操作」を開き、表示されたログイン画面からサイネージ専用アカウントでログインする
3. ログイン後に画面が表示され、OBSを再起動してもログインが残ることを確かめる

### 開催前日の再ログイン

セッションの期限を開催期間の後にするため、開催前日に全端末・配信PCでログインし直す。ログイン済みの端末は一度ログアウトするか、cookieを消してから上記の手順でログインする。ログイン画面で期限が730hに更新される。

### 保存時通知の環境変数とService Tokenの更新

CMSはサイネージが参照するデータ(設定・グループ・スライド・テロップ・落とし物・協賛・ステージ・出演枠・駐車場・祭の基本情報)を保存すると、サイトのWorkerへ通知してハブに取り直しを促す。通知はCloudflare AccessのService Tokenで認証する。

| 値 | 置き場 |
|---|---|
| `SIGNAGE_NOTIFY_ACCESS_CLIENT_ID` / `SIGNAGE_NOTIFY_ACCESS_CLIENT_SECRET` | Infisical prod → ExternalSecret → `cms-secrets` → CMSのDeployment |
| `SIGNAGE_NOTIFY_URL` | CMSのDeploymentのenv(`aramakisai-infra`の`gitops/manifests/prod/cms/`) |

Service Tokenの更新手順(有効期間は8760h、期限の30日前以降の`terraform apply`で作り直される):

1. `aramakisai-infra`の`terraform`で、期限の30日前以降に通知用トークンを`-target`で絞って`terraform apply`する
2. `terraform output`の新しい`client_id`・`client_secret`で、Infisical prodの`SIGNAGE_NOTIFY_ACCESS_CLIENT_ID`・`SIGNAGE_NOTIFY_ACCESS_CLIENT_SECRET`を差し替える
3. ExternalSecretの同期を待ち、`cms-secrets`が更新されたことを確かめてから、CMSのDeploymentを再起動する(環境変数はPodの起動時にしか読まれない)
4. `gitops/manifests/prod/ops-dashboard/collector/dashboard.toml`の通知用トークンの期限日を更新する

差し替えが遅れて通知が拒否されても、固定はハブの60秒ごとの取り直し、表示内容は端末の2分ごとのポーリングで反映され続ける。

ハブのWorker(`aramakisai-signage-hub`)をデプロイするとDurableObjectが再起動し、全端末のWebSocketが切れる。本番デプロイ(`deploy-prod`)は、ハブのバンドルに入るファイル(`frontend/workers/signage-hub/wrangler.toml`と、`wrangler deploy --dry-run`が出すソースマップの入力一覧。現状は`frontend/workers/signage-hub/`の`index.ts`・`hub-core.ts`と`frontend/src/lib/signage-channel.ts`)に前回のpushからの差分があるときだけハブを出す。差分を取れないときは出す側に倒す。サイトのWorkerはハブを`script_name`で参照するだけなので、ハブを出さなくてもデプロイできる。

開催中(11/14〜15)は、上記のファイルを変更するPRを本番へ入れない。
