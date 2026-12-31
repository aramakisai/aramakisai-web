# ギャップ分析: google-login-rbac

## 1. 現状

### CMS(`cms/`、本番は Cloud Run `cms_prod`)
- OIDC ログインは自前で実装している: `cms/src/auth/authentik-endpoints.ts`。PKCE S256 で scope は `openid email groups`。userinfo の `groups` を `role-mapping.ts` の静的な対応表でロールに変換し、`addSessionToUser` → `jwtSign` で Payload の cookie を発行する。
- 利用者の特定は、まず `authentik_sub` で引き、引けなければ email で引いて sub を張り替える。`email_verified !== true` なら 403 にする。新規に作るのは実行委員だけ。既存ユーザーは、ログインのたびに email と role を IdP の値で上書きする。
- OIDC を使うかどうかは `AUTHENTIK_ISSUER_URL` の有無で決まる(`cms/src/env.ts:22-25`)。ログインボタンは `components/ZitadelLoginButton.tsx`。
- 実行委員のパスワードログインとパスワード再設定は、OIDC が有効なときだけ拒否する(`collections/users.ts:71-100`、`auth/forgot-password.ts:30-31`)。
- 出展者の招待: `auth/invitation.ts` が `forgotPassword(disableEmail)` でトークンを発行し、`/admin/reset/<token>` へのリンクを nodemailer で送る。有効期限は実質無期限の定数。`activated_at` はパスワード設定またはログインの時点で記録する。メール本文は `auth/email-templates.ts`。
- `users` の外部 IdP ID 列は `authentik_sub`(text、unique。migration `20260828_134029_authentik_sub.ts`)。ステージングでマスクする対象は aramakisai-infra の `scripts/cms-db/mask.sql`。未知の列があると中止する。
- `media.owner` などの所有者の外部キーは `ON DELETE SET NULL`(`migrations/20260924_130150_exhibitor_admin_ui.ts:55`)。
- 権限範囲は `access/policy.ts`。ロールは executive と student_exhibitor の 2 つ。
- ステージング `cms_staging` は OIDC が無効で、Cloudflare Access の JWT を検証している(`cms/src/proxy.ts`、`auth/access-guard.ts`)。

### `/staff/`(`frontend/`、Workers)
- Workers 上で OIDC を自前実装している: `frontend/src/lib/staff-auth.ts`。`groups` に `executive` を含む人だけを通し、HMAC 署名の cookie `aramakisai_staff`(12 時間)を発行する。`STAMP_ENV === 'preview'` のときは認証しない。
- 設定値は `wrangler.toml` の `STAFF_OIDC_ISSUER` / `STAFF_OIDC_CLIENT_ID` と、secret の `STAFF_OIDC_CLIENT_SECRET`(Infisical `prod`)。検証は `lib/cloudflare-env.ts`。
- `crypto.subtle` の使用は HMAC だけで、RSA 署名の前例はない。

### Cloudflare Access(aramakisai-infra `terraform/access.tf`)
- IdP は `type = "oidc"` の Zitadel の 1 つだけ。人間向けの 6 アプリには、Zitadel でログインした人を全員通す `allow_zitadel` を付けている。グループでの絞り込みはない。
- サイネージは Zitadel の専用ユーザー `signage` でログインし、セッションは 730h。
- Service Token は 4 つ(e2e_ci、signage_notify、collector_signage_stats、cms_dev_preview)。いずれも IdP に依存しない。
- provider: cloudflare 4.52.9、google 8.12.0。

## 2. 要件と既存資産の対応

| 要件 | 既存資産 | ギャップ |
|---|---|---|
| 1.1 Google ログインの入口 | `ZitadelLoginButton.tsx` | Missing: 文言と遷移先を Google 用にする |
| 1.2〜1.3 確認済み email と ID で特定 | `authentik-endpoints.ts` の突合ロジック | Missing: Google のエンドポイントと `sub` の扱い。突合の流れはそのまま使える |
| 1.4 実行委員のパスワードを拒否 | `users.ts:71-100` | Constraint: 今は OIDC が有効なときだけ拒否している。常に拒否するよう条件を変える |
| 1.5 scope を openid/email/profile に限定 | `SCOPE` 定数 | Missing: `groups` を外す |
| 2.1〜2.4 hasMember で毎回判定し、失敗時は拒否 | `role-mapping.ts`(groups の対応表) | Missing: Directory API の呼び出し、サービスアカウントの認証、失敗時の表示。**Unknown: 外部メンバーが直接所属している場合の hasMember の結果** |
| 2.5 グループを設定値で与える | `env.ts` | Missing: 環境変数の追加 |
| 2.6 兼務時は実行委員を優先 | `role-mapping.ts:13`(広い方を採る) | 考え方はそのまま使える |
| 3.1〜3.3 出展者を招待済みの email と照合 | 突合ロジック(既存ユーザーの email 検索) | Missing: 今は出展者を SSO で受け付けていない(新規作成は実行委員だけ、出展者は role を上書きする)。分岐を新しく作る |
| 3.4〜3.5 権限範囲の維持と利用開始の記録 | `policy.ts`、`activated_at` の hook | 既存のまま使える |
| 3.6 出展者のパスワードを維持 | `users.ts`、`invitation.ts`、`forgot-password.ts` | 現状のまま |
| 3.7 招待メールに 2 つの手順を載せる | `email-templates.ts` | Missing: 本文の改訂 |
| 4.1 初回ログイン時に作り直す | 新規作成の分岐 | Constraint: 旧アカウントと email が同じ場合に unique 制約とぶつかる。email で引いて張り替える今の挙動は「作り直し」と合わない |
| 4.2〜4.4 旧アカウントの削除 | なし | Missing: 削除の手段(管理画面の操作、またはスクリプト)。所有者の外部キーは SET NULL なのでコンテンツは残る |
| 5.1〜5.4 `/staff/` | `staff-auth.ts` | Missing: Google の OIDC と、Workers からの hasMember 呼び出し(サービスアカウント JWT の RS256 署名)。**Unknown: 外部メンバーの判定(2.1 と同じ)** |
| 6.1〜6.3 Access の IdP とグループの限定 | `access.tf` | Missing: Google IdP と、グループで絞るポリシー。**Constraint: Access の `google` 型ではグループ条件を使えない。`google-apps` 型は外部ドメインを通せない(公式手順では Internal)** |
| 6.4〜6.5 サイネージ専用の資格 | Zitadel の `signage` ユーザー | Missing: 代わりの資格と、それを通すポリシー |
| 6.6 Service Token | 4 トークン | 変更なし |
| 7.1 OAuth の公開 | なし | 審査は不要(scope が non-sensitive だけのため)。Testing のままだと 100 人上限 |
| 7.2 Groups Reader をサービスアカウントへ | なし | Missing: Admin console(または Roles API)での割り当て |
| 7.3 資格情報を Secret Manager へ | gcp-cms-platform の器 | Missing: キーの追加と受け渡し(Cloud Run の env、Workers の `--secrets-file`) |
| 7.4 Terraform で管理 | `gcp_*.tf` | **Constraint: google provider 8.x では `google_iap_brand` / `google_iap_client` が削除済みで、OAuth の同意画面とクライアントは Cloud Console からしか作れない** |
| 8.1〜8.3 Zitadel 参照の撤去 | `AUTHENTIK_*`、`STAFF_OIDC_*`、`access.tf`、`gcp_secrets.tf`、`gcp_tf_inputs.tf` | Missing: 削除と命名の整理 |
| 8.4 マスク定義 | `mask.sql`(`authentik_sub` を NULL にする) | 列を改名・追加するなら `mask.sql` と期待値リストも同時に更新する |

## 3. 実装方針の選択肢

### 方針 A: 既存の実装を Google 用に書き換える
- `authentik-endpoints.ts` と `staff-auth.ts` のエンドポイント、scope、ロール判定を Google 用に書き換える。所属の判定は CMS と Workers のそれぞれに直接書く。
- ✅ 新しいファイルが少ない。突合と cookie 発行の流れをそのまま使える
- ❌ hasMember の呼び出しとサービスアカウントの認証を 2 か所(Node と Workers)に重複して実装することになる。ファイル名と変数名に Authentik が残る

### 方針 B: 所属判定を独立させる
- 「メールアドレス → 委員全員のグループに所属しているか」を返す判定を 1 か所に置く(例: Workers の小さなエンドポイント)。CMS、`/staff/`、Access の External Evaluation が同じ判定を使う。
- ✅ 判定とサービスアカウント鍵が 1 か所にまとまる。Access でグループ条件を使えない制約も External Evaluation で同じ判定によって解消できる
- ❌ 新しいデプロイ単位と、それ自体の認証(呼び出し元の検証)が要る。この判定が落ちると 3 か所すべてが止まる

### 方針 C: 混合
- CMS と `/staff/` のログイン処理は既存の実装を改修する(A)。所属の判定は共通の関数に切り出す。CMS では Node の `googleapis` またはそれと同等の実装、Workers では WebCrypto で実装する。Access は、`google` 型の IdP に加えて、メールアドレスのリスト(`email_list`、グループから同期する)か External Evaluation のどちらかで絞る。
- ✅ デプロイ単位を増やさずに済む。Access 側の方式を design で選べる
- ❌ メールアドレスのリストを使う場合は、グループとの同期の仕組みが別に要る(同期が遅れるとリストとグループが食い違う)

## 4. 規模とリスク

- **規模: L(1〜2 週間)**。対象が 3 システム(CMS、Workers、Access)と、Google 側の手作業の構成にまたがる。アカウントの移行もある。
- **リスク: High**。外部メンバーに対する hasMember の挙動が未確認で、判定方式全体の前提になっている。Access で外部メンバーをグループで絞る公式の方法もない。

## 5. design への持ち越し

### 決めること
- 所属判定を置く場所(方針 A/B/C)
- Access の絞り込み方式(External Evaluation か、グループから同期する `email_list` か)と、サイネージの資格の種類
- 実行委員アカウントの作り直しで、email が同じ旧アカウントとの衝突をどう避けるか。旧アカウントを削除する手段とその時期
- `authentik_sub` を Google の `sub` に使い回すか、新しい列を足すか(`mask.sql` に影響する)
- OAuth クライアントと同意画面を手作業で作る手順と、その記録先(Terraform の管理外になるため)

### Research Needed(design の段階で実機・一次情報で確定させる)
- 外部メンバーが直接所属している場合に `members.hasMember` が true を返すか(検証用テナントで確かめる)。false の場合の代わり(`members.get` 等)。Business Standard では `checkTransitiveMembership` を使えない
- Access の External Evaluation の、タイムアウト時とキャッシュの挙動
- Workers で pkcs8 の RSA 鍵を `importKey` できるか(公式の対応表に鍵形式の明記がない)
- 管理者ロールをサービスアカウントへ割り当てる操作を、Terraform などのコードで管理できるか
