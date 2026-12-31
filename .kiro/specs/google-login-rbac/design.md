# Design Document: google-login-rbac

## Overview

**Purpose**: 荒牧祭 CMS、公開フロントの `/staff/`、Cloudflare Access で保護している画面のログインと権限判定を、Zitadel から委員会 Google Workspace テナント(aramakisai.com)の Google ログインと Google グループに置き換える。

**Users**: 実行委員は大学アカウントで CMS・`/staff/`・PR プレビュー・dev・cms-dev・サイネージ管理に入る。出展者は招待されたメールアドレスで、Google またはパスワードで CMS に入る。サイネージ端末は専用の Google アカウントでサイネージを表示する。

**Impact**: 委員全員のグループへの所属を判定するのは CMS だけにする。Cloudflare Access は External Evaluation で CMS に判定を問い合わせる。`/staff/` は Access で保護せず、CMS の Google ログインで判定し、CMS が署名したトークンを Worker が検証する。旧実行委員アカウントは切り替え時に一括削除する。

### Goals
- 3 つの入口(CMS、`/staff/`、Access)が、同じ 1 つの所属判定で実行委員を判定する
- Cloudflare Access の利用者数(Free プランの上限 50 人、現在 18 seat)を増やさずに `/staff/` を保護する
- サービスアカウントの鍵を発行しない
- CMS・`/staff/`・Access から Zitadel の設定を取り除き、legacy-infra-decommission が Zitadel を撤去できる状態にする

### Non-Goals
- Zitadel 本体の撤去と、ArgoCD・運用ポータル・Vaultwarden・Roundcube・メールサーバーの移行
- ロールごとの権限範囲(`access/policy.ts`)の変更
- ログインできない障害時に CMS を操作する手段(gcp-cms-platform の DB 経路)
- PR プレビューで `/staff/` を認証しない現行の扱いの変更

## Boundary Commitments

### This Spec Owns
- CMS の Google ログイン(`/api/auth/google`、`/api/auth/google/callback`)と、ログイン時のロール決定
- 委員全員のグループへの所属判定(`CommitteeMembership`)と、External Evaluation のエンドポイント(`/api/access/evaluate`、`/api/access/keys`)
- `users.google_sub` 列と、旧実行委員アカウントを削除するマイグレーション
- `/staff/` のログインの流れ(CMS 側の `flow=staff` と、Worker 側のトークン検証・cookie 発行)
- aramakisai-infra の Google IdP、Access ポリシー、Secret Manager のキー、Admin SDK API の有効化、`mask.sql` の列の追従
- Terraform で管理できないリソースの作成手順の運用文書

### Out of Boundary
- 出展者の招待の仕組み(トークン、ジョブ、`activated_at` の hook)。本 spec が変えるのはメール本文だけ
- Service Token の 4 経路(変更なし)
- cms-dev の `access-guard.ts`(Access の JWT 検証。IdP には依存しない)

### Allowed Dependencies
- gcp-cms-platform: Secret Manager の器、`cms-prod-runtime`、Cloud Run の `cms_prod`
- Google: OIDC(accounts.google.com)、Admin SDK Directory API(members.get)、Cloud Run のメタデータサーバー
- Cloudflare Access: `google` 型 IdP、External Evaluation
- 既存ライブラリ: `jose` 6.3.1(CMS)。frontend にも同じバージョンを追加する

### Revalidation Triggers
- 委員全員のグループのアドレスを変更したとき(CMS の env)
- `users` の列を追加したとき(`mask.sql` の期待値)
- Access のチームドメインを変えたとき(Evaluate の検証)
- Evaluate の鍵を変えたとき(Worker の `/staff/` のトークン検証)
- CMS の公開 URL を変えたとき(Evaluate URL、OAuth のリダイレクト URI、`STAFF_AUTH_ORIGIN`)
- `/staff/auth/callback` の URL(提供するオリジンやパス)を変えたとき(CMS の `STAFF_CALLBACK_URLS`)

## Architecture

### Existing Architecture Analysis
- CMS: `auth/authentik-endpoints.ts` が自前の OIDC を実装している。`addSessionToUser` → `jwtSign` で Payload の cookie を発行する流れはそのまま使う
- `/staff/`: `lib/staff-auth.ts` が Workers 上で OIDC を実装し、`staff-session.ts` が HMAC 署名の cookie(12 時間)を発行している。`requireStaff` を呼んでいるのは `staff-page.ts` と `staff-api.ts`
- Access: `access.tf` の IdP は Zitadel の 1 つだけ。ポリシーは `login_method` だけで、グループで絞っていない

### Architecture Pattern & Boundary Map

```mermaid
graph LR
  User[利用者のブラウザ]
  Google[Google OIDC]
  Dir[Admin SDK Directory API]
  Meta[Cloud Run メタデータサーバー]
  subgraph CMS[荒牧祭 CMS on Cloud Run]
    Login[GoogleLoginEndpoints]
    Resolve[LoginResolver]
    Member[CommitteeMembership]
    Eval[AccessEvaluationEndpoints]
  end
  subgraph CF[Cloudflare Access]
    IdP[Google IdP]
    Policy[人間向けポリシー]
  end
  Worker[公開フロント Worker の staff]
  User --> Worker
  Worker -->|リダイレクト| Login
  Login -->|署名した JWT| Worker
  Worker -->|JWKS 取得| Eval
  User --> Login
  Login --> Google
  Login --> Resolve
  Resolve --> Member
  Eval --> Member
  Member --> Meta
  Member --> Dir
  User --> IdP
  IdP --> Google
  Policy --> Eval
```

**Architecture Integration**:
- 採用したパターン: 所属判定を CMS に集約する(research.md の選択肢 C)。判定を 1 つにまとめ、鍵を発行しないため
- 依存の方向: `types` → `CommitteeMembership` → `LoginResolver` → エンドポイント。逆向きの import はしない
- 既存のまま使うもの: Payload のセッション発行、出展者の招待の仕組み、`access/policy.ts`、`jose`
- steering との整合: env は `cms/src/env.ts` に集約する。秘密値は Secret Manager から渡す

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|---|---|---|---|
| CMS | Payload 3.88.0、jose 6.3.1 | Google ログイン、所属判定、Evaluate の署名と検証 | 新しい依存はなし |
| Frontend | Next.js 16 on Workers、jose 6.3.1 | `/staff/` で CMS が署名した JWT の検証(JWKS) | jose を追加する。手書きの JWT 検証を避けるため |
| Infra | cloudflare provider 4.52.9、google provider 8.12.0、`tls` provider | IdP、ポリシー、Evaluate の鍵、Secret Manager | Evaluate の RSA 鍵は `tls_private_key` で作る |
| External | Google OIDC、Admin SDK Directory API v1 | ログインと所属判定 | scope は `admin.directory.group.member.readonly` |

## File Structure Plan

### Directory Structure
```
cms/src/auth/
├── google-endpoints.ts         # /api/auth/google と callback(flow=staff を含む)。authentik-endpoints.ts を置き換える
├── login-resolver.ts           # Google の利用者と所属判定の結果から、ログインの可否とロールを決める
├── committee-membership.ts     # メタデータサーバーのトークンで members.get を呼ぶ
├── access-evaluation.ts        # /api/access/evaluate と /api/access/keys
├── identity.ts                 # userinfo を GoogleIdentity に変換する(既存を改修)
cms/src/components/
└── GoogleLoginButton.tsx       # ZitadelLoginButton.tsx を置き換える。?error= の文言も表示する
cms/src/migrations/
└── <timestamp>_google_login.ts # google_sub 列を足す。role=executive を削除する。authentik_sub 列は残す
```

### Modified Files
- `cms/src/collections/users.ts` — `authentik_sub` フィールドを外し、`google_sub` を足す。実行委員のパスワード拒否の条件を「Google ログインが有効」にする
- `cms/src/auth/forgot-password.ts` — 同じ条件で実行委員のトークン発行を拒否する
- `cms/src/auth/email-templates.ts` — 招待メールに Google ログインの手順を加える(3.7)
- `cms/src/env.ts`、`cms/src/payload.config.ts` — env の差し替え(`STAFF_CALLBACK_URLS` を足す)と、エンドポイント・ボタンの登録。`payload.config.ts` の 52 行のコメント(「Authentik OIDC を認証の一次経路とする」)は、改修後の実態(ローカル認証は出展者と、Google ログインを無効にした環境の開発用)に書き直す
- `cms/package.json`、`.github/workflows/cms-ci.yml` — ダミーの `AUTHENTIK_ISSUER_URL` を Google の env に差し替える
- 削除: `cms/src/auth/authentik-endpoints.ts`、`role-mapping.ts`(とそれぞれのテスト)、`cms/src/components/ZitadelLoginButton.tsx`
- `frontend/src/lib/staff-auth.ts` — `startStaffLogin` を CMS の Google ログインへのリダイレクトに、`handleStaffCallback` を CMS が署名した JWT の検証に書き換える。`requireStaff`(HMAC cookie の検証だけ)、`sanitizeReturnTo`、`StaffAuthResult` は変更しない
- `frontend/src/components/staff/staff-notice.tsx` — `StaffLoginFailed` に「時間をおいて再度お試しください」を足す(5.3)。今の文言は「もう一度ログインしてください」だけ
- `frontend/src/app/(staff)/staff/auth/{login,callback}/route.ts` は、`staff-auth.ts` の戻り値の形が変わらない範囲で今のまま使う。cookie は今と同じ HMAC 署名(12 時間)
- `frontend/src/lib/staff-session.ts`、`frontend/src/lib/staff-page.ts` は変更しない
- `frontend/src/lib/cloudflare-env.ts`、`frontend/wrangler.toml`、`.github/workflows/frontend-ci.yml` — `STAFF_OIDC_*` を消し(P5)、`STAFF_AUTH_ORIGIN` を足す。Access 用の env は frontend に持たない
- `docs/cms-operations.md` — ログイン、ロール、招待、委員の追加と削除の手順を書き換える
- aramakisai-infra:
  - `terraform/access.tf` — IdP を Google に置き換える(P6 で `aramakisai_signage_stats` の `allowed_idps` から Zitadel も外す)。人間向けポリシーを「google かつ External Evaluation」に、サイネージに専用アカウントのポリシーを足す。`/staff/` の Access アプリは作らない。Access で保護するのは、PR プレビュー・`dev.aramakisai.com`・dev の workers.dev・cms-dev・サイネージ・2025 年版 wp-admin だけ
  - `terraform/gcp_project.tf` — `admin.googleapis.com` を有効にする
  - `terraform/gcp_secrets.tf`、`gcp_tf_inputs.tf`、`gcp_run.tf` — P2 で Google の値と Evaluate の鍵を足す。Zitadel と OIDC の値は、旧イメージに戻せるよう P6 で消す
  - `scripts/cms-db/mask.sql` — 期待値に `google_sub` を足し、`authentik_sub` と `google_sub` の両方を NULL にする。P6 の後は `authentik_sub` を外す
  - `docs/` に Google 構成の運用文書を新設する(7.5)

## System Flows

### CMS の Google ログイン

```mermaid
sequenceDiagram
  participant B as ブラウザ
  participant E as GoogleLoginEndpoints
  participant G as Google
  participant R as LoginResolver
  participant M as CommitteeMembership
  B->>E: GET /api/auth/google
  E->>B: 302 accounts.google.com(state、PKCE)
  B->>G: 認可
  G->>B: 302 callback?code
  B->>E: GET /api/auth/google/callback
  E->>G: token と userinfo
  E->>R: resolve(identity)
  R->>M: isMember(email)
  M-->>R: member / not_member / unavailable
  R-->>E: LoginDecision
  E->>B: cookie を発行して /admin へ、または /admin/login?error=
```

### ロール決定

```mermaid
flowchart TD
  S[GoogleIdentity] --> V{email_verified}
  V -- false --> D1[拒否 unverified]
  V -- true --> M{所属判定}
  M -- unavailable --> D2[拒否 retry]
  M -- member --> U1{google_sub か email で users を照合}
  U1 -- 見つかった --> X1[role を executive にして google_sub を保存]
  U1 -- 無い --> X2[executive を新規作成]
  M -- not_member --> U2{email で users を照合}
  U2 -- student_exhibitor --> X3[出展者としてログイン、google_sub と activated_at を保存]
  U2 -- executive --> D3[拒否 not_member]
  U2 -- 無い --> D3
```

- 実行委員(`member`)の照合はまず `google_sub` で行い、見つからなければ email(小文字に揃えて比較)で行う
- 出展者(`not_member`)の照合は email だけで行い、`google_sub` は上書きする。招待先の email を書き換えたとき、前の担当者が `google_sub` でログインし続けないようにするため
- `google_sub` を保存する前に、同じ値を持つ他の行の `google_sub` を NULL にする(unique 制約との衝突を避ける。同じトランザクションで行う)
- 実行委員の照合で `google_sub` または email が出展者の行に当たった場合は、その行を実行委員に変える(下の行の扱い)
- 出展者から実行委員に変わったときは、今の実装と同じくパスワードを乱数にし、他のセッションを無効にする

### `/staff/` のログイン

```mermaid
sequenceDiagram
  participant B as ブラウザ
  participant W as Worker の StaffAuthGuard
  participant E as GoogleLoginEndpoints
  participant G as Google
  participant M as CommitteeMembership
  B->>W: GET /staff/...(cookie が無効)
  W->>B: 302 /staff/auth/login?returnTo
  W->>B: 302 {STAFF_AUTH_ORIGIN}/api/auth/google?flow=staff&return_to&state(state と returnTo を cookie に保存)
  B->>E: GET /api/auth/google?flow=staff
  E->>B: return_to を STAFF_CALLBACK_URLS と完全一致で照合し、302 accounts.google.com(flow・return_to・state・PKCE を署名 cookie に保存)
  B->>G: 認可
  G->>B: 302 callback?code
  B->>E: GET /api/auth/google/callback
  E->>E: 署名 cookie を読み、Google の state を照合し、return_to を再照合
  E->>M: isMember(email)
  M-->>E: member / not_member / unavailable
  E->>B: 302 {return_to}?token=JWT、または ?error=not_member|unverified|retry
  B->>W: GET /staff/auth/callback
  W->>W: JWKS で JWT を検証し、state を cookie と照合して HMAC cookie を発行(state の cookie は消す)
  W->>B: 302 sanitizeReturnTo(returnTo)
  Note over W,B: 拒否時は error=not_member|unverified なら /staff/auth/forbidden、error=retry・JWT 検証失敗・state 不一致なら /staff/auth/failed へ 302
```

- staff の流れでは users の行も CMS のセッションも作らない
- 以降の `/staff/` は、cookie(12 時間)が有効な間は CMS を呼ばない

### Access の External Evaluation

```mermaid
sequenceDiagram
  participant B as ブラウザ
  participant A as Cloudflare Access
  participant G as Google
  participant E as AccessEvaluationEndpoints
  participant M as CommitteeMembership
  B->>A: 保護されたアプリにアクセス
  A->>G: Google ログイン
  A->>E: POST /api/access/evaluate(token)
  E->>E: チームの公開鍵(kid で選ぶ)で RS256 を検証し、exp を確認
  E->>M: isMember(identity.email)
  E-->>A: 署名した JWT(success、nonce、exp)
  A->>B: 許可または拒否
```

- 所属判定が `unavailable` のときは `success: false` を返す。Access は拒否に倒れる
- `cms_prod` は最小インスタンス数 0 のままにする。待機明けの起動(実測 5〜11 秒)が Access の待ち時間を超えると、その回のログインは拒否される。CMS の起動後にログインし直せば通るので、その旨を運用文書に書く
- 評価はログイン時だけ行われる。グループから外れた人は、Access のセッション(24h)が切れた後のログインで止まる

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|---|---|---|---|---|
| 1.1 | Google ログインの入口 | GoogleLoginButton | — | CMS ログイン |
| 1.2, 1.3 | 確認済み email と sub で特定 | GoogleLoginEndpoints、LoginResolver | `GoogleIdentity` | ロール決定 |
| 1.4 | 実行委員のパスワードを拒否 | users の beforeLogin、forgot-password | — | — |
| 1.5 | scope の限定 | GoogleLoginEndpoints | — | — |
| 2.1〜2.4 | ログインごとの所属判定と、失敗時の拒否 | CommitteeMembership、LoginResolver | `MembershipResult` | ロール決定 |
| 2.5 | グループを設定値で与える | env | `GOOGLE_COMMITTEE_GROUP` | — |
| 2.6 | 兼務時は実行委員 | LoginResolver | — | ロール決定 |
| 3.1〜3.5 | 出展者の照合と記録 | LoginResolver | — | ロール決定 |
| 3.6 | 出展者のパスワードを維持 | users(変更なし) | — | — |
| 3.7 | 招待メールの手順 | email-templates | — | — |
| 4.1 | 初回ログイン時の作成 | LoginResolver | — | ロール決定 |
| 4.2〜4.4 | 旧アカウントの削除 | google_login マイグレーション | — | Migration Strategy |
| 5.1〜5.4 | `/staff/` | StaffAuthGuard、GoogleLoginEndpoints(staff の流れ)、CommitteeMembership | `requireStaff`、`/api/auth/google?flow=staff` | `/staff/` のログイン |
| 6.1〜6.3 | Access の IdP とグループ | access.tf、AccessEvaluationEndpoints | Evaluate API | External Evaluation |
| 6.4, 6.5 | サイネージの専用アカウント | access.tf のサイネージポリシー | — | — |
| 6.6 | Service Token | access.tf(変更なし) | — | — |
| 7.1〜7.5 | Google 側の構成 | 運用文書、gcp_*.tf | — | Migration Strategy |
| 8.1〜8.3 | Zitadel 参照の撤去 | env、wrangler.toml、access.tf、gcp_secrets.tf | — | Migration Strategy |
| 8.4 | マスク定義 | mask.sql | — | — |

## Components and Interfaces

| Component | Layer | Intent | Req | Key Dependencies | Contracts |
|---|---|---|---|---|---|
| CommitteeMembership | CMS auth | 委員全員のグループへの所属を判定する | 2.1, 2.4, 5.1〜5.3, 6.2 | メタデータサーバー (P0)、Directory API (P0) | Service |
| LoginResolver | CMS auth | ログインの可否とロールを決め、users を更新する | 1.2, 1.3, 2.2, 2.3, 2.6, 3.1〜3.5, 4.1 | CommitteeMembership (P0)、Payload Local API (P0) | Service |
| GoogleLoginEndpoints | CMS auth | Google OIDC の認可とコールバック、`/staff/` 向けの JWT 発行 | 1.1〜1.5, 5.1〜5.4 | Google OIDC (P0)、LoginResolver (P0) | API |
| AccessEvaluationEndpoints | CMS auth | External Evaluation の判定と公開鍵 | 6.2, 6.3 | CommitteeMembership (P0)、Access の証明書 (P0) | API |
| StaffAuthGuard | Frontend lib | `/staff/` で HMAC cookie を検証し、ログインの往復を担う | 5.1〜5.4 | GoogleLoginEndpoints (P0)、CMS の JWKS (P0) | Service |
| GoogleLoginButton | CMS UI | 入口と拒否理由の表示 | 1.1, 2.4 | — | — |

### CMS auth

#### CommitteeMembership

| Field | Detail |
|---|---|
| Intent | メールアドレスが委員全員のグループの直接メンバーかを判定する |
| Requirements | 2.1, 2.4, 5.1〜5.3, 6.2 |

**Responsibilities & Constraints**
- メタデータサーバーの `/computeMetadata/v1/instance/service-accounts/default/token?scopes=https://www.googleapis.com/auth/admin.directory.group.member.readonly` からトークンを取り、`GET https://admin.googleapis.com/admin/directory/v1/groups/{GOOGLE_COMMITTEE_GROUP}/members/{email}` を呼ぶ。hasMember は外部ドメインのメンバーに `400 InvalidInput:memberKey` を返すため使わない
- エイリアスは本体のアカウントに解決される
- 結果をキャッシュしない(ログインのたびに判定する)
- 1 回の判定は 5 秒で打ち切る

##### Service Interface
```typescript
type MembershipResult =
  | { kind: 'member' }
  | { kind: 'not_member' }
  | { kind: 'unavailable'; reason: 'token' | 'timeout' | 'http'; status?: number };

interface CommitteeMembership {
  check(email: string): Promise<MembershipResult>;
}
```
- 200 は `member`、400 と 404 は `not_member`(非メンバーには `400 Missing required field: memberKey` が返る)、それ以外の失敗は `unavailable` にする

**Implementation Notes**
- ローカル開発ではメタデータサーバーに届かない。`GOOGLE_COMMITTEE_GROUP` が未設定なら Google ログイン全体を無効にし、今と同じくパスワードログインで開発する
- Groups Reader の割り当ては反映まで数分かかる。それまでは 403 が返る

#### LoginResolver

| Field | Detail |
|---|---|
| Intent | GoogleIdentity と所属判定から、ログインの可否・対象ユーザー・ロールを決める |
| Requirements | 1.2, 1.3, 2.2, 2.3, 2.6, 3.1〜3.5, 4.1 |

##### Service Interface
```typescript
interface GoogleIdentity {
  sub: string;
  email: string;
  emailVerified: boolean;
}

type LoginDenyReason = 'unverified' | 'not_member' | 'retry';

type LoginDecision =
  | { kind: 'allow'; userId: number; role: 'executive' | 'student_exhibitor' }
  | { kind: 'deny'; reason: LoginDenyReason };

interface LoginResolver {
  resolve(identity: GoogleIdentity): Promise<LoginDecision>;
}
```
- 前提: `identity.email` は小文字に揃えてある
- 事後条件: `allow` のとき、対象ユーザーの `google_sub` は `identity.sub` に等しい。実行委員の場合は email を Google の値で更新する。出展者の email は変更しない(照合に使った値のため)。出展者は email が一致しない限り `allow` にならない
- 不変条件: 出展者アカウントを新しく作ることはない。`not_member` の利用者に実行委員ロールを付けることはない

#### GoogleLoginEndpoints

##### API Contract
| Method | Endpoint | Request | Response | Errors |
|---|---|---|---|---|
| GET | /api/auth/google | — | 302 で Google へ(state と PKCE の cookie) | 503(Google ログインが無効) |
| GET | /api/auth/google/callback | `code`、`state` | 302 `/admin`(Payload の cookie) | 302 `/admin/login?error=unverified\|not_member\|retry\|state` |

- scope は `openid email profile`。Discovery は `https://accounts.google.com/.well-known/openid-configuration`
- 今のコールバックの state・PKCE の検証と cookie 発行の処理はそのまま使う

**`flow=staff`(`/staff/` 向け)**
- `GET /api/auth/google?flow=staff&return_to=<URL>&state=<state>`。`return_to` が env `STAFF_CALLBACK_URLS`(カンマ区切りの完全な URL。`https://<本番サイト>/staff/auth/callback`、`https://dev.aramakisai.com/staff/auth/callback`、dev の workers.dev の同じパス)のどれかと完全一致しない場合は 400
- Google との往復の間、`flow`・`return_to`・Worker の `state`・PKCE の verifier・Google 向けの state は、CMS ドメインの署名付き HttpOnly cookie(有効期間 10 分)に入れる。管理画面のログインと同じ仕組み。`/api/auth/google/callback` はこの cookie を読み、Google の state を照合し、`return_to` を `STAFF_CALLBACK_URLS` ともう一度照合してからリダイレクトする。cookie は使ったら消す
- Google ログイン後に `CommitteeMembership` だけで判定する。users の行も CMS のセッションも作らない
- `member`: Evaluate の鍵(`ACCESS_EVAL_PRIVATE_KEY`、RS256、kid 付き)で JWT を署名し、`{return_to}?token=<JWT>` へ 302 する。クレームは `iss` = CMS のオリジン、`aud` = `staff`、`sub` = Google の sub、`email` = 小文字の email、`state` = Worker の state、`exp` = 発行から 60 秒
- `not_member` / `unverified`: `{return_to}?error=not_member` または `error=unverified` へ 302 する
- `unavailable`: `{return_to}?error=retry` へ 302 する

#### AccessEvaluationEndpoints

##### API Contract
| Method | Endpoint | Request | Response | Errors |
|---|---|---|---|---|
| POST | /api/access/evaluate | `{ token: string }`(Access が RS256 署名した JWT) | `{ token: string }`(`success`、`nonce`、`iat`、`exp = iat + 60` を RS256 で署名) | 400(検証に失敗) |
| GET | /api/access/keys | — | `{ keys: [JWK] }`(`kid` 付きの公開鍵) | — |

- 受け取った JWT は Access チームの公開鍵(`https://{CF_ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`、`kid` で選ぶ)で署名を検証し、`exp` を確認して、`identity.email` と `nonce` を使う。`iss` は検証しない(Cloudflare の公式の文書と例に記述が無く、署名がチームの鍵で検証できれば発行元は確定するため。https://developers.cloudflare.com/cloudflare-one/access-controls/policies/external-evaluation/、https://github.com/cloudflare/workers-access-external-auth-example)
- 応答の JWT には `aud` を付けない。Worker は `aud` = `staff` を必須にしているので、Evaluate の応答を `/staff/` に流用できない
- 判定対象は `identity.email`(小文字に揃える)。`member` のときだけ `success: true` を返す
- 署名鍵は `ACCESS_EVAL_PRIVATE_KEY`(PKCS#8 の RSA 2048)。公開鍵はそこから導出する
- `/api/access/keys` は、Worker が `/staff/` の JWT を検証する JWKS としても使う

### Frontend

#### StaffAuthGuard

| Field | Detail |
|---|---|
| Intent | `/staff/` のページと API で、CMS の Google ログインの結果から担当者を特定する |
| Requirements | 5.1〜5.4 |

##### Service Interface
```typescript
type StaffAuthResult =
  | { kind: 'allowed'; staff: string }
  | { kind: 'login_required' }
  | { kind: 'forbidden' };

declare function requireStaff(request: Request, env: StaffEnv): Promise<StaffAuthResult>;
```
- `requireStaff` は変更しない。既存の HMAC 署名 cookie(`staff-session.ts`、12 時間)が有効なら `allowed` を返し、無効なら `login_required`(`loginUrl` = `/staff/auth/login?returnTo=<元のパスとクエリ>`)を返す。ページは `staff-page.ts` が今と同じく `loginUrl` へリダイレクトする
- `STAMP_ENV === 'preview'` のときは、今と同じく検証せずに `allowed` を返す
- `startStaffLogin` は、今と同じく `state` と `returnTo`(`sanitizeReturnTo` を通した値)を Worker の cookie に保存し、`{STAFF_AUTH_ORIGIN}/api/auth/google?flow=staff&return_to=<Worker の /staff/auth/callback の URL>&state=<state>` へリダイレクトする。`STAFF_AUTH_ORIGIN` は本番 CMS のオリジン(`https://cms.aramakisai.com`)で、本番と dev の Worker で同じ値にする(5.4)
- `handleStaffCallback` は、`error` があれば拒否ページへリダイレクトする。`not_member`・`unverified` は `/staff/auth/forbidden`、`retry` は `/staff/auth/failed`(「時間をおいて再度お試しください」を表示する。5.3)。`token` があれば `{STAFF_AUTH_ORIGIN}/api/access/keys` の JWKS で `jose` の `createRemoteJWKSet` により検証し、`iss`・`aud` = `staff`・`exp` と、cookie の state との一致を確かめる。検証に失敗するか state が一致しなければ `/staff/auth/failed` へリダイレクトする。通れば既存の `issueStaffSession` に `{ subject: JWT の sub, email: JWT の email }` を渡して HMAC cookie を発行し、`sanitizeReturnTo(returnTo)` へリダイレクトする(交換用 QR の署名付きクエリを保つ)。state の cookie は処理後に消す

## Data Models

### Physical Data Model
- `users.google_sub`(text、unique、index)を足す。フィールドの access(読み書きとも実行委員だけ)は `authentik_sub` と同じ
- `users.authentik_sub` 列は P3 では落とさない(旧イメージに戻せるようにする)。`migrate:create` が生成する DROP は手で除く。P6 の後のリリースで落とす。この DROP のマイグレーションは `migrate:create` では生成されない(P3 で DROP を手で除くため)ので、手で書く
- 削除: `users` のうち `role = 'executive'` の行。外部キーにより `media.owner` は NULL になり、`users_sessions`・`payload_locked_documents_rels`・`payload_preferences_rels` は CASCADE で消える
- `student_exhibitions.owner` と `_student_exhibitions_v.version_owner` は NOT NULL のため、実行委員が所有する出展情報があると削除は失敗し、マイグレーション全体がロールバックされる(何も消えない)。`owner` は出展者ロールに限られるため、通常この状態は起きない
- フィールドの削除は `cms-schema-check.yml` で破壊的変更として検出される。frontend は `users` を読まないので、`breaking-change-acknowledged` を付ける

## Error Handling

| 状況 | 応答 | 要件 |
|---|---|---|
| email_verified が false | `/admin/login?error=unverified`「Google でメールアドレスが確認されていないアカウントです」 | 1.3 |
| グループ外で、招待もされていない | `/admin/login?error=not_member`「このアカウントではログインできません」 | 2.3, 3.3 |
| 所属判定が unavailable | `/admin/login?error=retry`「ただいまログインできません。時間をおいて再度お試しください」 | 2.4 |
| Evaluate で所属判定が unavailable | `success: false`(Access の拒否画面) | 6.3 |
| `/staff/` の cookie が無効 | `/staff/auth/login` へリダイレクト | 5.1 |
| `/staff/` でグループ外(`error=not_member`、`unverified`) | `/staff/auth/forbidden` へリダイレクト | 5.2 |
| `/staff/` で JWT・state の検証に失敗 | `/staff/auth/failed` へリダイレクト | 5.2 |
| `/staff/` で所属判定が unavailable(`error=retry`) | `/staff/auth/failed` へリダイレクト(「時間をおいて再度お試しください」を表示) | 5.3 |
| `flow=staff` の `return_to` が `STAFF_CALLBACK_URLS` のどれとも完全一致しない | 400 | 5.2 |

- 所属判定の `unavailable` は、理由と HTTP ステータスを構造化ログに出す。メールアドレスはログに出さない

## Security Considerations
- `/api/access/evaluate` は Cloudflare を通らずにも届く(Cloud Run のドメインマッピング)。Access の署名(チームの公開鍵)と `exp` を検証し、検証に失敗した要求には判定結果を返さない
- `cms-prod-runtime` に割り当てるのは Groups Reader だけにする。対象を委員全員のグループに限定できる場合は限定する
- Evaluate の秘密鍵は Terraform の `tls_private_key` で作り、Secret Manager に入れる。鍵は Terraform の state に載る。state を置いている HCP Terraform は、既存の Service Token の値も保持しており、同じ扱いにする
- Access の人間向けポリシーは「`login_method` が Google」かつ「External Evaluation が true」。サイネージのアプリだけ、追加で「専用アカウントのメールアドレス」のポリシーを持つ
- `/staff/` は Access で保護しない。Free プランの利用者数の上限(50 人)に、景品交換の担当者が収まらない可能性があるため
- `flow=staff` の JWT は `aud` = `staff`、`exp` 60 秒、`state` 付きで発行する。`return_to` は `STAFF_CALLBACK_URLS` のどれかと完全一致する URL だけ受け付け、任意の URL へ JWT を渡さない。Worker は cookie の state と照合して、他人のトークンの差し込みを拒否する
- Evaluate の応答 JWT には `aud` を付けない。Worker は `aud` = `staff` を必須にしているので、Evaluate の応答を `/staff/` のトークンとして使えない

## Testing Strategy
- Unit:
  - LoginResolver の全分岐(ロール決定の図の 7 つの終端)
  - CommitteeMembership の応答の分類(200、400、404、5xx、タイムアウト、トークン取得の失敗)
  - Evaluate の検証(署名不正、期限切れ、nonce の引き継ぎ)と、応答 JWT に `aud` が無く Worker の検証(`aud` = `staff` 必須)で拒否されること
  - StaffAuthGuard(cookie の有効・無効、preview の扱い、`error` の各値、JWT の `iss`・`aud`・`exp` 違い、state の不一致、拒否時のリダイレクト先、検証後の戻り先)
  - `flow=staff` の `return_to` の検証(`STAFF_CALLBACK_URLS` と完全一致しなければ 400。callback での再照合)と、JWT のクレーム
- Integration(`*.int.test.ts`): Google ログイン後の users の更新(google_sub、role、activated_at)。マイグレーションで実行委員が消え、コンテンツの owner が NULL になること
- 実環境での確認: 本番で、実行委員・出展者・グループ外の Google アカウントでそれぞれログインする。Access で保護する各アプリでグループ外のアカウントが拒否され、サイネージ専用アカウントがサイネージ以外で拒否されること

## Migration Strategy

```mermaid
flowchart TD
  P1[手作業: 同意画面を In production にする、OAuth クライアント 2 つ、Groups Reader の割り当て、サイネージ専用アカウント]
  P1 --> P2[infra: Admin SDK を有効化、Secret Manager の値、Evaluate の鍵、cms_prod の env]
  P2 --> P3[web: CMS のリリース。Google ログイン、Evaluate、マイグレーション]
  P3 --> P3b[infra: mask.sql を google_sub に追従]
  P3 --> P4a[infra: 2025 年版 wp-admin のアプリだけ Google と External Evaluation に切り替え、実トークンで確認]
  P4a --> P4b[infra: 残りの人間向けアプリを切り替え]
  P3 --> P5[web: frontend のリリース。staff を CMS の Google ログインに切り替える]
  P5 --> P6[infra: Zitadel の IdP・OIDC の値・STAFF_OIDC を削除し、aramakisai_signage_stats の allowed_idps から Zitadel を外す。web: authentik_sub 列を落とすマイグレーション]
  P4b --> P6
```

- P4a: 2025 年版 wp-admin のアプリだけを Google と External Evaluation に切り替える。グループのメンバーで通ること、非メンバーで拒否されることを、実際のトークンで確かめる
- P4b: 残りの人間向けアプリ(PR プレビュー、`dev.aramakisai.com`、dev の workers.dev、cms-dev、サイネージ)を切り替える
- P3 の後は、Access がまだ Zitadel を使い、`/staff/` も Zitadel の OIDC で動く。CMS だけが先に Google に切り替わる
- P5 は P3(CMS のリリース)に依存する。P5 で `/staff/` が CMS の Google ログインに切り替わる
- P3 で mask.sql の期待値に `google_sub` が無いと、ステージングの更新は中止する(安全側に倒れる)。P3b で追従させる
- P3 で削除した実行委員は戻らない。`authentik_sub` 列が残っているので、旧イメージに戻せば Zitadel のログインで実行委員アカウントが作り直される

### 事前実験の結果
- 委員会テナントの試験用グループ(外部ドメインと Gmail のアカウントを直接メンバーにしたもの)に対し、`cms-prod-runtime` で動く Cloud Run Job から、メタデータサーバーのトークンで Directory API を呼んだ
- members.get は外部・Gmail・同一ドメインの直接メンバーで 200、非メンバーで 400 を返した。hasMember は外部・Gmail のメンバーで 400 を返した
- メタデータサーバーの scope 付きトークンで認可される。Groups Reader の割り当て直後は 403 で、数分後に通った
