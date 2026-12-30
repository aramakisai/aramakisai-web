# Research & Design Decisions: google-login-rbac

## Summary
- **Feature**: `google-login-rbac`
- **Discovery Scope**: Complex Integration(CMS・Workers・Cloudflare Access・Google Workspace にまたがる)
- **Key Findings**:
  - OAuth の同意画面・クライアントと、Workspace の管理者ロールの割り当ては、コードで管理できない。google provider 8.x では `google_iap_brand` / `google_iap_client` が削除されており、googleworkspace provider はアーカイブ済みのため
  - Cloudflare Access の `google` 型 IdP ではグループを判定できない。`google-apps` 型は Internal 前提で、外部ドメインのアカウントを通せない。外部メンバーを含むグループで絞る手段は External Evaluation(ログイン時の評価)だけ
  - Cloud Run のメタデータサーバーは `?scopes=` に対応している。管理者ロールを割り当てた実行 SA であれば、鍵も委任も使わずに Directory API を呼べる(公式の記述どおり。実測はまだ)

## Research Log

### OAuth クライアントのコード管理
- **Sources**: hashicorp/terraform-provider-google v8.12.0 `website/docs/guides/version_8_upgrade.html.markdown:278-282`、https://docs.cloud.google.com/iap/docs/deprecations/migrate-oauth-client
- **Findings**: IAP OAuth Admin API が廃止され、`google_iap_brand` / `google_iap_client` も削除された。同意画面とクライアントは Cloud Console でしか作れない。`google_iam_oauth_client` は Workforce Identity Federation 用で、今回の用途とは別物
- **Implications**: 2 つのクライアント(CMS 用、Access 用)は Console で手作業で作る。作成手順と設定値は運用文書に記録する(7.5)。client_id / secret は Secret Manager に手で登録し、Terraform は読み込むだけにする

### OAuth の公開ステータス
- **Sources**: https://support.google.com/cloud/answer/15549945 、https://support.google.com/cloud/answer/13463073
- **Findings**: Testing 状態ではテストユーザーが 100 人まで。scope が openid/email/profile だけなら 7 日での失効は起きず、本番公開に審査も要らない。アプリ名とロゴを表示するときだけ brand verification を受ける
- **Implications**: 7.1 は「In production」にするだけで満たせる。約 80 人なので Testing のままでは足りなくなる

### グループ所属の判定 API
- **Sources**: https://developers.google.com/workspace/admin/directory/reference/rest/v1/members/hasMember 、https://docs.cloud.google.com/identity/docs/reference/rest/v1/groups.memberships/checkTransitiveMembership
- **Findings**: hasMember は入れ子のグループを判定できるが、外部ドメインが入れ子に含まれると `Invalid input` を返す。実測では、直接メンバーが外部・Gmail のアカウントでも hasMember は `400 InvalidInput:memberKey` を返した。members.get は外部・Gmail・同一ドメインの直接メンバーで 200、非メンバーで `400 Missing required field: memberKey` を返し、エイリアスは本体のアカウントに解決された。checkTransitiveMembership は Enterprise 以上が対象で、Business Standard では 403 になる
- **Implications**: 委員の大学アカウントは、委員全員のグループに**直接**入れる運用を前提にする。判定には members.get を使う(直接メンバーだけを判定する)

### 鍵なしでの Directory API 呼び出し
- **Sources**: https://workspaceupdates.googleblog.com/2020/08/use-service-accounts-google-groups-without-domain-wide-delegation.html 、https://support.google.com/a/answer/9807615 、https://docs.cloud.google.com/kubernetes-engine/enterprise/knative-serving/docs/securing/service-identity 、https://docs.cloud.google.com/iam/docs/service-account-creds#self-impersonation
- **Findings**: 管理者ロール(特権管理者以外)を SA に割り当てると、SA 自身のトークンで Groups API を呼べる。Groups Reader が最小のロール。Cloud Run のメタデータサーバーは `?scopes=` を受け付ける。generateAccessToken で自分自身を借用することは禁止されている
- **Implications**: `cms-prod-runtime` に Groups Reader を割り当て、メタデータサーバーから `admin.directory.group.member.readonly` 付きのトークンを取る。専用 SA と鍵は作らない。Cloud Run Job で実測し、認可されることを確かめた。割り当て直後は 403 で、反映まで数分かかった。プロジェクトでは `admin.googleapis.com` がまだ有効になっていない(`gcp_project.tf:23-33`)

### Cloudflare Access の IdP と External Evaluation
- **Sources**: https://developers.cloudflare.com/cloudflare-one/identity/idp-integration/google/ 、…/google-workspace/ 、…/access-controls/policies/external-evaluation/ 、https://github.com/cloudflare/workers-access-external-auth-example 、provider v4.52.9 `schema_cloudflare_access_group.go:139-146,272-290`
- **Findings**:
  - `google` 型 IdP はどの Google アカウントでもログインできるが、グループを取得できない
  - External Evaluation の流れ: Access が `{token}` を POST する。中身はチーム鍵で RS256 署名した JWT で、`identity.email` と `nonce` を含む。応答は、Keys URL の RSA 鍵で署名した `{success, iat, exp, nonce}` の JWT。条件が 1 つでも崩れると false
  - 評価はログイン時だけで、継続評価はしない。タイムアウトの秒数は文書に書かれていない
  - provider 4.52.9 では、include の `login_method` と require の `external_evaluation` を同じ policy に書ける
- **Implications**: Access の人間向けポリシーは「Google でログイン」かつ「External Evaluation が true」にする。Evaluate URL と Keys URL は CMS に置き、判定ロジックを CMS のログインと共有する。サイネージは別のポリシーで専用アカウントのメールアドレスを許可する

### Google OIDC の claim
- **Sources**: https://accounts.google.com/.well-known/openid-configuration 、https://developers.google.com/identity/openid-connect/openid-connect
- **Findings**: issuer は `https://accounts.google.com`、userinfo は `https://openidconnect.googleapis.com/v1/userinfo`。利用者の識別には `sub` を使う(メールアドレスが変わっても変わらない)。email_verified は email スコープで返る
- **Implications**: CMS は `sub` を `users.google_sub` に保存して優先的に照合し、email は初回の照合にだけ使う

### users を参照する外部キー
- **Sources**: `cms/src/migrations/*.ts`
- **Findings**: `student_exhibitions.owner`、`_student_exhibitions_v.version_owner`、`media.owner` は SET NULL。`users_sessions`、`payload_locked_documents_rels`、`payload_preferences_rels` は CASCADE
- **Implications**: 旧実行委員アカウントを削除しても、コンテンツ本体は残る(4.4)

## Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations |
|---|---|---|---|
| A: 各所に直接実装 | CMS と Workers がそれぞれ Google OIDC と所属判定を持つ | 既存構造に近い | Workers に SA 鍵が要る(Workers ではメタデータサーバーを使えない)。判定が 2 つに分かれる。Access の絞り込みは解決しない |
| B: 判定を独立サービスにする | 判定専用の Worker やサービスを新設する | 判定が 1 か所にまとまる | デプロイ単位が増える。Workers に置くと結局 SA 鍵が要る |
| **C: 判定を CMS に集約する(採用)** | CMS が Google ログインと判定を持ち、External Evaluation の応答も CMS が返す。`/staff/` は Access を使わず、CMS が署名した JWT を Worker が検証する | SA 鍵が要らない。判定が 1 つ。Access の seat を増やさない | CMS が停止すると Access と `/staff/` の新規ログインもできない。セッション中の利用者には影響しない |

## Design Decisions

### Decision: 所属の判定は CMS(Cloud Run)だけで行う
- **Context**: 2.1、5.1、6.2 はどれも、委員全員のグループへの所属で判定する
- **Alternatives Considered**: 1) 判定を Workers にも実装する(SA 鍵が要る) 2) 判定を独立サービスにする
- **Selected Approach**: CMS の `CommitteeMembership` が判定する。CMS のログインと External Evaluation のエンドポイントがこれを使う
- **Rationale**: 鍵を発行しない方針(`gcp_iam.tf` のコメント)に沿い、判定を 1 つにまとめられる
- **Trade-offs**: CMS が停止すると Access と `/staff/` の新規ログインもできない

### Decision: `/staff/` は Cloudflare Access で保護せず、CMS の Google ログインで判定する
- **Context**: Workers で Directory API を呼ぶには SA 鍵が要る。一方、Cloudflare Zero Trust の Free プランは利用者が 50 人までで、現在すでに 18 seat を使っている(本番 API で確認)。景品交換の担当者を Access に載せると上限を超えうる。また Access の拒否画面では、要件 5.3 の「時間をおいて再試行」を表示できない
- **Alternatives Considered**: 1) Workers で Google OIDC と所属判定を実装する(SA 鍵が要る) 2) `/staff/` を Access のアプリにして Worker が `Cf-Access-Jwt-Assertion` を検証する
- **Selected Approach**: Worker は既存の HMAC 署名 cookie(12 時間)を検証し、無効なら CMS の `/api/auth/google?flow=staff` へリダイレクトする。CMS は Google ログイン後に `CommitteeMembership` で判定し、`member` なら Evaluate の鍵で署名した短命の JWT(`aud` = `staff`、`exp` 60 秒、`state` 付き)を `return_to` へ渡す。`return_to` は env `STAFF_RETURN_ORIGINS` に含まれるオリジンだけ受け付ける。Worker は `/api/access/keys` の JWKS で JWT を検証し、cookie を発行する。staff の流れでは users の行も CMS のセッションも作らない
- **Rationale**: seat の上限 50 に対して現在 18 seat を使っており、担当者を Access に載せると超えうる。Access の拒否画面では 5.3 を表示できないが、`error=retry` を Worker の画面で表示できる。判定は `CommitteeMembership` を共有するので、判定は 1 つのままになる。根拠: https://developers.cloudflare.com/cloudflare-one/team-and-resources/users/seat-management/ 、https://www.cloudflare.com/plans/zero-trust-services/
- **Trade-offs**: CMS が止まると `/staff/` の新規ログインもできない。既存の cookie は 12 時間有効。stamp-rally-server-record の当時の決定(「Access は使わない」)は置き換えない(当時と同じく Access を使わない)。PR プレビューでは認証しないという現行の扱いは変えない

### Decision: 旧実行委員アカウントはマイグレーションで一括削除する
- **Context**: 4.1〜4.4。旧アカウントが残っていると、作り直し時に email の unique 制約と衝突する
- **Selected Approach**: Google ログインを入れるリリースのマイグレーションで、`role = 'executive'` の `users` を削除する。同じマイグレーションで `google_sub` 列を足す。`authentik_sub` 列は旧イメージに戻せるよう P6 の後まで残す
- **Rationale**: 衝突を避ける分岐を作らずに済む。緊急用アカウントは gcp-cms-platform で廃止済みなので、巻き込むものはない
- **Trade-offs**: リリースの直後は、実行委員が 1 人も初回ログインしていない状態になる。障害時は gcp-cms-platform の DB 経路で対応する

### Decision: サイネージ端末には専用の Google アカウントを使う
- **Context**: 6.4、6.5
- **Selected Approach**: 委員会が専用の Google アカウントを作り、グループには入れない。サイネージのアプリにだけ、そのメールアドレスを許可するポリシーを付ける
- **Rationale**: 他のアプリは External Evaluation(グループ所属)を要求するので、専用アカウントは自然に拒否される。CMS でも招待されていないので拒否される
- **Trade-offs**: アカウントの作成と保管は手作業(7.5)

## Risks & Mitigations
- External Evaluation の応答が遅い、または失敗する → Access は false(拒否)に倒れる。CMS 側の判定は短いタイムアウトで打ち切る。`cms_prod` は最小インスタンス数 0 で、待機明けの初回リクエストは 5〜11 秒かかる(本番ログで実測)。待機明けの初回ログインが拒否されうることを受け入れ、ログインし直す手順を運用文書に書く
- members.get は入れ子のグループを解決しない → 委員全員のグループには直接メンバーとして追加する運用を、運用文書に書く

## References
- https://developers.google.com/workspace/admin/directory/reference/rest/v1/members/get
- https://developers.cloudflare.com/cloudflare-one/access-controls/policies/external-evaluation/
- https://github.com/cloudflare/workers-access-external-auth-example
- https://support.google.com/a/answer/9807615
- https://developers.google.com/identity/openid-connect/openid-connect
