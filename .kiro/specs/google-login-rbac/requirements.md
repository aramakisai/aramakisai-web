# Requirements Document

## Project Description (Input)
インフラ簡略化の一部。Hetzner・K3s を廃止し、Zitadel・docker-mailserver・CloudNativePG・CMS の Docker ホスティングを外部サービスへ移す。目的は、他の人が運用できる基盤、統合された監視、統合されたダッシュボードでのアプリ管理、簡単な引き継ぎ、Web サイトだけを考えればよい環境。期限は 2027-03-31。GCP を採用（asia-northeast1）。公開 Web サイト（Next.js on Cloudflare Workers）と DNS は Cloudflare のまま。CDN（Cloudflare プロキシ）を使わない判断はしない。GCP リソースは既存 aramakisai-infra の Terraform（HCP Terraform）で管理。CMS の GCP 移行は 2027 年度の年度切替より先に行う。

## S-2 google-login-rbac（aramakisai-web）
Zitadel を使っているログインと権限判定をすべて Google に置き換える。正本の spec（web 側の Google ログイン要件はここに統合）。
- 権限の正本: 委員会 Workspace テナント（aramakisai.com）の Google グループ。委員の大学アカウントは外部メンバー
- ログイン: 委員会テナントの OAuth（External、scope は openid/email/profile）で大学アカウントの Google ログイン
- CMS の executive: 委員全員のグループに所属していれば付与。所属は Admin SDK Directory API の members.hasMember で判定し、サービスアカウントに読み取り専用の管理者ロールを直接付与。Google は groups クレームを返さない
- グループから外れた人のアクセス停止は次回ログイン時
- 実行委員の CMS アカウントは大学アカウントで初回ログイン時に作り直し、旧アカウントは削除
- 出展者（student_exhibitor）のログイン: aramakisai-web の要件15「実行委員と出展者が Google でログインする」を引き継ぐ。出展者はグループに入らないため、CMS 側で招待済みの email と照合して判定
- 公開フロントの /staff/（スタンプラリー景品交換）も Zitadel の groups 判定から置き換える
- Cloudflare Access の IdP（現在 Zitadel のみ。PR プレビュー、dev、サイネージ等）を置き換える。インフラ側の作業（OAuth クライアント、GCP 権限、Access）は aramakisai-infra の Terraform で行う
- 未検証: hasMember が外部の直接メンバーで true を返すか（検証用テナントで確認）
- 既存の考慮漏れ指摘: G-1、G-2、G-11、G-15、G-20
- aramakisai-web の旧 spec prepare-for-2027 から引き継ぐ要件（原文）:
  - ユーザーの原文: 「GoogleのSSOでログインできるようにしたい(別セッションで検討中)」
  - Requirement 15: Google アカウントでのログイン。Objective: As a CMS 利用者, I want Google アカウントでログインする, so that 個別のパスワードを管理せずに済む
    1. Where aramakisai-infra 側で決定したログイン方式が Google アカウント連携を含むとき, the 荒牧祭 CMS shall その方式で実行委員と出展者のログインを受け付ける
    2. When Google アカウントでログインした利用者がいるとき, the 荒牧祭 CMS shall 既存のロール (実行委員・出展者) と権限範囲を維持する
  - 旧 spec 時点の調査: 実行委員は OIDC、出展者はローカルのパスワードと招待メールでログイン（cms/src/auth/authentik-endpoints.ts、role-mapping.ts、collections/users.ts）
- 依存: gcp-cms-platform で作成済みの Secret Manager の器と `cms-prod`（gcp-cms-platform の完了は待たない）
- CMS の `users` に外部 IdP の ID の列を追加するときは、gcp-cms-platform のステージング更新のマスク定義（aramakisai-infra の `scripts/cms-db/mask.sql`）にその列の NULL 化を加える

## Introduction

荒牧祭 CMS、公開フロントの `/staff/`(スタンプラリー景品交換)、Cloudflare Access で保護している画面のログインと権限判定を、Zitadel から委員会 Google Workspace テナント(aramakisai.com)の Google ログインと Google グループに置き換える。権限の正本は委員全員の Google グループで、委員の大学アカウントは外部メンバーとして所属している。出展者はグループに入らず、CMS で招待済みのメールアドレスとの照合で判定する。Google 側の構成(OAuth クライアント、サービスアカウントの権限、Cloudflare Access)は aramakisai-infra の Terraform で管理する。

## Boundary Context

- **In scope**: CMS の実行委員と出展者のログイン、実行委員ロールの判定、実行委員アカウントの作り直しと旧アカウントの削除、`/staff/` のログインと判定、Cloudflare Access の IdP の置き換え、これらに必要な Google 側の構成、CMS・`/staff/`・Cloudflare Access からの Zitadel 参照の撤去
- **Out of scope**: Zitadel 本体の撤去と、Zitadel に依存する他のシステム(ArgoCD、運用ポータル、Vaultwarden、Roundcube、メールサーバーの SMTP 認証)の移行。ロールごとの権限範囲の変更。ログインできない障害時に CMS を操作する手段(gcp-cms-platform で提供済み)
- **Adjacent expectations**: Secret Manager の器と本番 CMS の実行環境 `cms-prod` は gcp-cms-platform が用意する。Zitadel の撤去は legacy-infra-decommission が本 spec の完了後に行う。年度替わりで退任した実行委員の停止は、本 spec のグループ所属の判定で行う(annual-archive-rollover)

## Requirements

### Requirement 1: 実行委員の CMS ログイン
**Objective:** As a 実行委員, I want 大学アカウントの Google ログインで CMS に入る, so that CMS 専用のパスワードを管理せずに済む

#### Acceptance Criteria
1. The 荒牧祭 CMS shall ログイン画面に Google ログインの入口を表示する
2. When 利用者が Google ログインを完了したとき, the 荒牧祭 CMS shall Google が確認済みとしたメールアドレスと Google のユーザー ID で利用者を特定する
3. If Google がメールアドレスを確認済みとしていないとき, then the 荒牧祭 CMS shall ログインを拒否する
4. Where Google ログインを有効にした環境では, the 荒牧祭 CMS shall 実行委員ロールのアカウントへのパスワードによるログインとパスワード再設定を受け付けない
5. The 荒牧祭 CMS shall Google ログインで要求する権限を openid・email・profile に限る

### Requirement 2: 実行委員ロールの判定
**Objective:** As a 実行委員会, I want CMS の実行委員ロールを委員全員の Google グループへの所属で決める, so that 委員の入退会をグループの管理だけで CMS に反映できる

#### Acceptance Criteria
1. When 利用者が Google ログインしたとき, the 荒牧祭 CMS shall その利用者が委員全員の Google グループに所属しているかを、外部メンバー(大学アカウント)を含めてログインのたびに確かめる
2. When 利用者がグループに所属しているとき, the 荒牧祭 CMS shall その利用者に実行委員ロールを与える
3. When 実行委員ロールを持っていた利用者がグループから外れた後にログインしたとき, the 荒牧祭 CMS shall その利用者に実行委員ロールを与えない
4. If グループへの所属を確かめられないとき, then the 荒牧祭 CMS shall 実行委員ロールを与えずにログインを拒否し、時間をおいて再試行するよう表示する
5. The 荒牧祭 CMS shall 判定に使うグループを設定値で与える
6. Where 利用者がグループに所属し、かつ出展者として招待されているとき, the 荒牧祭 CMS shall 実行委員ロールを与える

### Requirement 3: 出展者の CMS ログイン
**Objective:** As a 出展者(学生団体の担当者), I want Google アカウントで CMS に入る, so that 個別のパスワードを管理せずに済む

#### Acceptance Criteria
1. When 委員全員の Google グループに所属していない利用者が Google ログインし、そのメールアドレスが CMS で招待済みの出展者アカウントのメールアドレスと一致するとき, the 荒牧祭 CMS shall その出展者アカウントとしてログインさせる
2. The 荒牧祭 CMS shall メールアドレスの照合で大文字と小文字を区別しない
3. If グループに所属せず、招待済みの出展者アカウントとも一致しない利用者が Google ログインしたとき, then the 荒牧祭 CMS shall アカウントを作らずにログインを拒否する
4. When 出展者が Google ログインしたとき, the 荒牧祭 CMS shall その出展者に既存の出展者ロールと権限範囲をそのまま適用する
5. When 出展者が初めて Google ログインしたとき, the 荒牧祭 CMS shall そのアカウントを利用開始済みとして記録する
6. The 荒牧祭 CMS shall 出展者アカウントへのパスワードによるログイン、招待メールによるパスワード設定、パスワード再設定を現在どおり受け付ける
7. The 荒牧祭 CMS shall 出展者への招待メールに、Google でログインする手順とパスワードを設定する手順の両方を載せる

### Requirement 4: 実行委員アカウントの作り直し
**Objective:** As a 実行委員会, I want Zitadel 時代の実行委員アカウントを大学アカウントのものに置き換える, so that Zitadel の撤去後に使われないアカウントを残さない

#### Acceptance Criteria
1. When 実行委員が初めて Google ログインしたとき, the 荒牧祭 CMS shall その大学アカウントの実行委員アカウントを新しく作る
2. The 荒牧祭 CMS shall Google ログインで作られていない実行委員アカウントを削除する手段を提供する
3. When 旧実行委員アカウントを削除するとき, the 荒牧祭 CMS shall 出展者アカウントを削除しない
4. When 旧実行委員アカウントを削除するとき, the 荒牧祭 CMS shall そのアカウントが作成・所有していたコンテンツを削除しない

### Requirement 5: `/staff/` 画面のログイン
**Objective:** As a 景品交換を担当する実行委員, I want 大学アカウントの Google ログインで `/staff/` に入る, so that Zitadel が無くなっても景品交換を続けられる

#### Acceptance Criteria
1. When 利用者が `/staff/` に Google ログインしたとき, the 公開フロント shall 委員全員の Google グループに所属している場合だけ `/staff/` の画面と API を使わせる
2. If 利用者がグループに所属していないとき, then the 公開フロント shall `/staff/` の画面と API の利用を拒否する
3. If グループへの所属を確かめられないとき, then the 公開フロント shall `/staff/` の利用を拒否し、時間をおいて再試行するよう表示する
4. The 公開フロント shall 本番と dev の `/staff/` で同じ判定を行う

### Requirement 6: Cloudflare Access の IdP
**Objective:** As a 実行委員, I want Cloudflare Access で保護された画面に Google ログインで入る, so that Zitadel が無くなっても PR プレビュー・dev・サイネージ等を使い続けられる

#### Acceptance Criteria
1. The インフラ構成 shall 現在 Zitadel でログインさせている Cloudflare Access のアプリケーション(PR プレビュー、`dev.aramakisai.com`、dev の workers.dev、`cms-dev.aramakisai.com`、サイネージ、2025 年版 wp-admin)すべてで Google ログインを受け付ける
2. The インフラ構成 shall Cloudflare Access の人間向けの通過を委員全員の Google グループのメンバーに限る
3. If グループのメンバーでない Google アカウントでログインしたとき, then the インフラ構成 shall アクセスを拒否する
4. Where サイネージ端末がログインするとき, the インフラ構成 shall 委員個人のアカウントを使わずに、現在と同程度のセッション期間でサイネージを表示させる
5. The インフラ構成 shall サイネージ端末用の資格では CMS の実行委員ロール、`/staff/`、サイネージ以外の保護対象を使わせない
6. The インフラ構成 shall Service Token による人間以外の経路(E2E CI、サイネージ通知、サイネージ統計、cms-dev のプレビュー)を現在どおり通す

### Requirement 7: Google 側の構成
**Objective:** As a インフラ運用者, I want ログインと所属判定に必要な Google 側の構成をコードで管理する, so that 他の人が構成を読んで引き継げる

#### Acceptance Criteria
1. The インフラ構成 shall 委員会テナントの OAuth クライアント(External)を、テストユーザー以外の大学アカウントがログインできる公開状態にする
2. The インフラ構成 shall グループ所属の判定に使うサービスアカウントに、グループの読み取りに限った管理者権限だけを与える
3. The インフラ構成 shall OAuth クライアントの資格情報と External Evaluation の署名鍵を Secret Manager に置き、CMS と Cloudflare Access へ渡す
4. The インフラ構成 shall 本 spec で使う Google 側のリソースのうち Terraform で管理できるものを aramakisai-infra の Terraform で管理する
5. Where Terraform で管理できないリソース(OAuth 同意画面、OAuth クライアント、サービスアカウントへの Workspace 管理者ロールの割り当て、サイネージ端末用のアカウント)を作るとき, the インフラ構成 shall その作成手順と設定値を aramakisai-infra の運用文書に記録する

### Requirement 8: Zitadel 参照の撤去とデータの扱い
**Objective:** As a インフラ運用者, I want CMS・`/staff/`・Cloudflare Access から Zitadel への依存をなくす, so that legacy-infra-decommission で Zitadel を撤去できる

#### Acceptance Criteria
1. When 本 spec の切り替えが完了したとき, the 荒牧祭 CMS shall Zitadel の発行者・クライアントの設定なしで動作する
2. When 本 spec の切り替えが完了したとき, the 公開フロント shall Zitadel の発行者・クライアントの設定なしで `/staff/` を動作させる
3. When 本 spec の切り替えが完了したとき, the インフラ構成 shall Cloudflare Access の IdP と Secret Manager から Zitadel 用の設定を取り除く
4. Where CMS の `users` に Google のユーザー ID の列を追加するとき, the インフラ構成 shall ステージング更新のマスク定義(`scripts/cms-db/mask.sql`)でその列を NULL にする
