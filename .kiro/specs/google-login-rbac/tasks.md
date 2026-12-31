# Implementation Plan

- 対象リポジトリは各タスクの見出しに `[web]`(aramakisai-web)または `[infra]`(aramakisai-infra)で示す
- 1〜7 は実装(PR の作成まで)、8 は本番への適用とリリース。8 の各タスクは実行のたびにユーザーの確認を取ってから行う
- design の Migration Strategy との対応: P2 = 6.2 → 8.1、P3 = 1〜4 → 8.2、P3b = 6.5 → 8.3、P4a = 6.3 → 8.4、P4b = 6.4 → 8.5、P5 = 5 → 8.6、P6 = 7 → 8.7。P1 の手作業は 6.1 の運用文書に従って委員会が行い、8.1 の前提とする

- [ ] 1. [web] CMS の Google ログインの基盤
- [x] 1.1 CMS の環境変数に Google ログイン・所属判定・Evaluate・`/staff/` 用の設定を加える
  - OAuth クライアントの ID と secret、委員全員のグループのアドレス、Access のチームドメイン、Evaluate の秘密鍵(PKCS#8 の RSA 2048)、`/staff/` のコールバック URL の一覧(カンマ区切り)を、既存の env の集約先から読めるようにする
  - 「Google ログインが有効」は委員全員のグループのアドレスが設定されていることで判定する。未設定のローカル環境では Google ログインを無効にし、今と同じくパスワードでログインできる
  - Zitadel 用の env はこの時点では残す(撤去は 4.1)
  - 完了時: グループのアドレスの有無で「Google ログインが有効」の判定が切り替わることを単体テストで確かめられ、既存の type-check とテストが通る
  - _Requirements: 2.5_

- [x] 1.2 `users` に Google のユーザー ID の列を足し、旧実行委員アカウントを削除するマイグレーションを作る
  - `users` に Google のユーザー ID のフィールドを足す(unique、index。読み書きとも実行委員だけに許す)
  - 差分マイグレーションを生成し、同じマイグレーションに実行委員ロールの行を一括削除する処理を加える。`authentik_sub` 列はこのマイグレーションで落とさない
  - 型を再生成する
  - 統合テストで、マイグレーション後に実行委員の行が消え、出展者の行と出展者が所有する出展情報が残り、実行委員が所有していたメディアが残って所有者が空になることを確かめる
  - 完了時: ローカル Postgres でマイグレーションが適用でき、上記の統合テストが通る
  - _Requirements: 4.2, 4.3, 4.4_

- [ ] 2. [web] CMS の所属判定・ロール決定・周辺の部品
- [x] 2.1 (P) 委員全員のグループへの所属判定を実装する
  - Cloud Run のメタデータサーバーから、グループメンバーの読み取り scope を付けたトークンを取り、Directory API の members.get で直接メンバーかを判定する(hasMember は使わない)
  - 200 を所属、400 と 404 を非所属、トークン取得の失敗・5 秒のタイムアウト・その他の HTTP 失敗を判定不能に分類する。結果はキャッシュしない
  - 判定不能のときは理由と HTTP ステータスを構造化ログに出し、メールアドレスは出さない
  - 完了時: 200・400・404・5xx・タイムアウト・トークン取得の失敗の各ケースで分類が正しいことを単体テストで確かめられる
  - _Boundary: CommitteeMembership_
  - _Requirements: 2.1, 2.4, 5.3, 6.2_

- [ ] 2.2 (P) Google の利用者と所属判定の結果から、ログインの可否とロールを決める処理を実装する
  - メールアドレス未確認は拒否(unverified)、判定不能は拒否(retry)にする
  - 所属している利用者は Google のユーザー ID、次にメールアドレス(大文字小文字を区別しない)で照合し、見つかれば実行委員にして ID とメールアドレスを Google の値で更新し、無ければ実行委員アカウントを新しく作る。出展者として招待済みでも実行委員にする
  - 出展者の行を実行委員に変えたときは、パスワードを乱数にし、他のセッションを無効にする
  - 所属していない利用者はメールアドレスだけで照合し、出展者なら Google のユーザー ID を上書きし、初回なら利用開始済みとして記録してログインさせる。実行委員の行に当たった場合と、該当が無い場合は、アカウントを作らずに拒否(not_member)する
  - Google のユーザー ID を保存する前に、同じ値を持つ他の行の値を同じトランザクションで空にする
  - 所属判定は design のインターフェースに従い、テストでは差し替える
  - 完了時: ロール決定の図の 7 つの終端すべてを単体テストで確かめられる
  - _Boundary: LoginResolver_
  - _Depends: 1.2_
  - _Requirements: 1.2, 1.3, 2.2, 2.3, 2.6, 3.1, 3.2, 3.3, 3.4, 3.5, 4.1_

- [x] 2.3 (P) Cloudflare Access の External Evaluation のエンドポイントと公開鍵の配布を実装する
  - Access から届いた JWT を、Access チームの証明書から kid で選んだ公開鍵で RS256 検証し、期限を確かめる。検証に失敗したら判定結果を返さずに 400 を返す
  - JWT のメールアドレス(小文字に揃える)で所属を判定し、所属のときだけ成功にする。判定不能は失敗にする
  - 応答は nonce を引き継ぎ、有効期間 60 秒で Evaluate の秘密鍵で署名する。`aud` は付けない
  - 公開鍵のエンドポイントは、秘密鍵から導出した kid 付きの公開鍵を JWKS で返す(`/staff/` のトークン検証にも使う)
  - 完了時: 署名不正・期限切れで 400、nonce の引き継ぎ、応答に `aud` が無いこと、JWKS で応答の署名を検証できることを単体テストで確かめられる
  - _Boundary: AccessEvaluationEndpoints_
  - _Requirements: 6.2, 6.3_

- [x] 2.4 (P) Google ログインが有効な環境で、実行委員アカウントのパスワードログインとパスワード再設定を拒否する
  - 拒否の条件を、今の Zitadel の設定の有無から「Google ログインが有効」に置き換える。ログインと、パスワード再設定のトークン発行の両方に適用する
  - 出展者のパスワードログイン、招待メールによるパスワード設定、パスワード再設定は今どおり受け付ける
  - 完了時: 有効・無効の各環境で、実行委員は拒否され、出展者は通ることを単体テストで確かめられる
  - _Boundary: users の認証フック、forgot-password_
  - _Depends: 1.1_
  - _Requirements: 1.4, 3.6_

- [x] 2.5 (P) 出展者への招待メールに、Google でログインする手順とパスワードを設定する手順の両方を載せる
  - 完了時: 招待メールの本文に両方の手順が含まれることを既存の招待メールのテストで確かめられる
  - _Boundary: email-templates_
  - _Requirements: 3.7_

- [x] 2.6 (P) CMS のログイン画面に Google ログインの入口と拒否理由の表示を加える
  - Zitadel のログインボタンを置き換え、Google ログインのエンドポイントへ遷移させる。Google ログインが無効な環境では表示しない
  - ログイン画面のクエリの拒否理由ごとに、design の Error Handling の文言を表示する(メールアドレス未確認、ログインできないアカウント、時間をおいて再度お試しください、state 不一致)
  - 完了時: 拒否理由ごとの文言の表示と、無効な環境で入口が出ないことをコンポーネントのテストで確かめられる
  - _Boundary: GoogleLoginButton_
  - _Requirements: 1.1, 2.4, 3.3_

- [ ] 3. [web] CMS の Google ログインのエンドポイント
- [ ] 3.1 管理画面向けの Google ログインの開始とコールバックを実装する
  - 開始では Google の Discovery を使い、scope を openid・email・profile に限り、state と PKCE を付けて Google へリダイレクトする。Google ログインが無効なら 503 を返す
  - コールバックでは state と PKCE を検証し、トークンと userinfo から Google の利用者(ユーザー ID、小文字に揃えたメールアドレス、確認済みかどうか)を作り、2.2 のロール決定に渡す
  - 許可なら今と同じ Payload のセッション発行で cookie を出して管理画面へ、拒否なら理由付きでログイン画面へリダイレクトする
  - 完了時: scope、state 不一致、拒否理由ごとのリダイレクト先、許可時の cookie 発行を単体テストで確かめられる
  - _Requirements: 1.2, 1.3, 1.5, 2.4_

- [ ] 3.2 `/staff/` 向けの Google ログイン(`flow=staff`)を実装する
  - 開始では `return_to` がコールバック URL の一覧のどれかと完全一致しなければ 400 を返す。一致すれば `flow`・`return_to`・Worker の state・PKCE の verifier・Google 向けの state を、CMS ドメインの署名付き HttpOnly cookie(10 分)に入れて Google へリダイレクトする
  - コールバックではこの cookie を読み、Google の state を照合し、`return_to` をもう一度照合してから、所属判定だけで結果を決める。cookie は使ったら消す。users の行も CMS のセッションも作らない
  - 所属なら Evaluate の秘密鍵で JWT(`iss` = CMS のオリジン、`aud` = `staff`、Google のユーザー ID、小文字のメールアドレス、Worker の state、有効期間 60 秒)を署名して `return_to` へ渡す。非所属・未確認・判定不能は `return_to` へ対応する `error` を付けて返す
  - 完了時: `return_to` の完全一致の検証(開始時と callback での再照合)、JWT のクレーム、各 `error` のリダイレクト、users とセッションが作られないことを単体テストで確かめられる
  - _Depends: 2.3_
  - _Requirements: 5.1, 5.2, 5.3, 5.4_

- [ ] 4. [web] CMS の結線と Zitadel 参照の撤去
- [ ] 4.1 Google ログインのエンドポイントとボタンを CMS に登録し、Zitadel の実装と設定を取り除く
  - 3.1・3.2・2.3 のエンドポイントと 2.6 のボタンを CMS の設定に登録する
  - Zitadel の OIDC の実装・ロールの写像・ログインボタンとそれぞれのテスト、Zitadel 用の env を削除する。CI とパッケージスクリプトのダミーの Zitadel の env を Google の env に差し替える
  - `users` の定義から `authentik_sub` を外す。列は DB に残す(差分マイグレーションに出る DROP は採用しない。落とすのは 7.1)
  - CMS の設定の、Zitadel を一次経路とするコメントを、改修後の実態(ローカル認証は出展者と、Google ログインを無効にした環境の開発用)に書き直す
  - 型と importMap を再生成する。フィールドの削除で `cms-schema-check.yml` が検出するため、PR に `breaking-change-acknowledged` を付ける根拠(frontend は `users` を読まない)を PR 本文に書く
  - 完了時: Zitadel の発行者・クライアントの env なしで CMS の type-check・テスト・ビルドが通り、ローカルの CMS のログイン画面に Google ログインの入口が出る
  - _Requirements: 1.1, 8.1_

- [ ] 4.2 (P) Google ログイン後の `users` の更新を実 DB の統合テストで確かめる
  - 実行委員の新規作成と再ログイン時の照合、グループから外れた実行委員の拒否、出展者の初回ログインでの利用開始の記録、兼務の利用者が実行委員になること、出展者から実行委員への変更でパスワードとセッションが無効になること、Google のユーザー ID の重複の解消を対象にする
  - 完了時: 上記の統合テストが `pnpm test:int` で通る
  - _Boundary: LoginResolver の統合テスト_
  - _Depends: 2.2_
  - _Requirements: 2.2, 2.3, 2.6, 3.1, 3.2, 3.3, 3.4, 3.5, 4.1_

- [x] 4.3 (P) CMS の運用文書のログイン・ロール・招待・委員の追加と削除の手順を Google ログインに書き換える
  - 委員は委員全員のグループに直接メンバーとして追加し、外すと次回ログインから実行委員ロールを失うこと、出展者は招待済みのメールアドレスで Google またはパスワードでログインすることを書く
  - 完了時: CMS の運用文書から Zitadel のログイン手順が無くなり、上記の手順が載っている
  - _Boundary: CMS の運用文書_
  - _Requirements: 2.1, 2.3, 2.5, 3.6_

- [ ] 5. [web] 公開フロントの `/staff/` を CMS の Google ログインに切り替える
- [x] 5.1 (P) frontend に JWT 検証ライブラリと CMS のオリジンの設定を加え、Zitadel の設定を取り除く
  - CMS と同じバージョンの `jose` を frontend に追加する
  - Worker の env に CMS のオリジン(本番と dev で同じ本番 CMS のオリジン)を足し、Zitadel の発行者・クライアント ID・secret を Worker の env 定義、`wrangler.toml`、frontend の CI のデプロイ時の秘密値から取り除く
  - CMS の作業(1〜4)と独立して始められる
  - 完了時: frontend の env の単体テストとワークフローの構造テストが新しい設定に追従して通り、Zitadel の設定がどこにも残っていない
  - _Boundary: frontend の env と CI 設定_
  - _Requirements: 5.4, 8.2_

- [x] 5.2 `/staff/` のログインの開始とコールバックを、CMS の Google ログインと CMS が署名した JWT の検証に書き換える
  - 開始では今と同じく state と戻り先を Worker の cookie に保存し、CMS の `flow=staff` へリダイレクトする
  - コールバックでは、`not_member`・`unverified` を拒否ページへ、`retry` を失敗ページへリダイレクトする。トークンは CMS の JWKS で検証し、`iss`・`aud` = `staff`・期限と、cookie の state との一致を確かめる。失敗したら失敗ページへリダイレクトする
  - 検証が通れば既存の HMAC 署名の cookie(12 時間)を発行し、交換用 QR の署名付きクエリを保った戻り先へリダイレクトする。state の cookie は処理後に消す
  - cookie の検証、PR プレビューで検証しない扱い、戻り値の形は変えない
  - 完了時: cookie の有効・無効、preview の扱い、`error` の各値、`iss`・`aud`・期限の違い、state の不一致、Evaluate の応答(`aud` 無し)の拒否、拒否時のリダイレクト先、検証後の戻り先を単体テストで確かめられる
  - _Requirements: 5.1, 5.2, 5.3, 5.4_

- [x] 5.3 (P) `/staff/` のログイン失敗の画面に「時間をおいて再度お試しください」を加える
  - 完了時: 失敗の画面にその文言が表示されることをコンポーネントのテストで確かめられる
  - _Boundary: staff-notice_
  - _Requirements: 5.3_

- [ ] 6. [infra] Google 側の構成と Cloudflare Access の切り替え
- [ ] 6.1 (P) Terraform で管理できない Google 側の構成の作成手順と設定値を運用文書に新しく書く
  - OAuth 同意画面(External、scope は openid・email・profile)を In production にする手順
  - OAuth クライアント 2 つ(CMS 用と Access 用)の作成手順と、それぞれのリダイレクト URI。client ID と secret を Secret Manager に手で登録する手順(値は文書に書かない)
  - `cms-prod-runtime` に Groups Reader の管理者ロールを割り当てる手順(対象を委員全員のグループに限定できる場合は限定する)と、反映まで数分は 403 になること
  - サイネージ端末用の専用 Google アカウントの作成と保管の手順。委員全員のグループには入れないこと
  - 委員は委員全員のグループに直接メンバーとして追加する運用(入れ子のグループは判定されない)。CMS の待機明けに Access のログインが拒否されたらログインし直す手順
  - 完了時: aramakisai-infra の `docs/` に上記を載せた運用文書がある
  - _Boundary: infra の運用文書_
  - _Requirements: 6.4, 7.1, 7.2, 7.5_

- [ ] 6.2 (P) GCP の Terraform に Admin SDK の有効化、Google の資格情報、Evaluate の鍵、本番 CMS の env を加える(P2)
  - プロジェクトで `admin.googleapis.com` を有効にする
  - CMS 用の OAuth クライアントの ID・secret を Secret Manager に置き、本番 CMS の実行 SA に読ませる。Access 用の OAuth クライアントの ID・secret を、既存の Terraform 入力と同じ経路で Terraform に渡す(値は手で登録し、Terraform は読むだけ)
  - Evaluate の RSA 2048 の秘密鍵を Terraform で作り、PKCS#8 で Secret Manager に置く
  - 本番 CMS(`cms_prod`)に、OAuth クライアント、委員全員のグループのアドレス、Access のチームドメイン、Evaluate の秘密鍵、`/staff/` のコールバック URL の一覧(本番サイト、`dev.aramakisai.com`、dev の workers.dev の `/staff/auth/callback`)の env を足す
  - Zitadel と OIDC の値は旧イメージに戻せるよう残す(撤去は 7.2)
  - 完了時: `terraform validate` が通り、対象を絞った plan で差分が上記の追加だけになっている
  - _Boundary: gcp_project.tf、gcp_secrets.tf、gcp_tf_inputs.tf、gcp_run.tf_
  - _Requirements: 2.5, 7.3, 7.4_

- [ ] 6.3 Cloudflare Access に Google の IdP と人間向け・サイネージ向けのポリシーを加え、2025 年版 wp-admin のアプリだけ切り替える(P4a)
  - `google` 型の IdP を Access 用の OAuth クライアントで作る
  - 人間向けのポリシーを「Google でログイン」かつ「External Evaluation(Evaluate URL と Keys URL は本番 CMS)が true」にする
  - サイネージのアプリ用に、専用アカウントのメールアドレスだけを許可するポリシーを用意する。サイネージのセッション期間は今の値を保つ
  - この変更で切り替えるのは 2025 年版 wp-admin のアプリだけにする。Service Token のポリシーは変えない。`/staff/` の Access アプリは作らない
  - 完了時: `terraform validate` が通り、対象を絞った plan で、IdP とポリシーの追加と wp-admin のアプリの変更だけが差分になっている
  - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 7.3, 7.4_

- [ ] 6.4 残りの人間向けアプリを Google の IdP と External Evaluation に切り替える(P4b)
  - PR プレビュー、`dev.aramakisai.com`、dev の workers.dev、cms-dev、サイネージを、6.3 の IdP と人間向けのポリシーに切り替える。サイネージには専用アカウントのポリシーも付ける
  - Service Token による経路(E2E CI、サイネージ通知、サイネージ統計、cms-dev のプレビュー)のポリシーは変えない
  - 6.3 と別の変更にして、8.4 の確認の後に適用できるようにする
  - 完了時: 対象を絞った plan で、上記のアプリの IdP とポリシーの変更だけが差分になっている
  - _Requirements: 6.1, 6.2, 6.4, 6.5, 6.6_

- [ ] 6.5 (P) ステージング更新のマスク定義を `google_sub` に追従させる(P3b)
  - 期待する列に `google_sub` を足し、`authentik_sub` と `google_sub` の両方を NULL にする
  - 本番 CMS に `google_sub` 列が入る前にマージするとマスクが失敗するため、マージは 8.3 で行う
  - 完了時: 1.2 のマイグレーションを適用したローカル Postgres でマスク定義を流すと、中止されずに両方の列が NULL になる
  - _Boundary: scripts/cms-db/mask.sql_
  - _Depends: 1.2_
  - _Requirements: 8.4_

- [ ] 7. Zitadel の残りの撤去(P6)
- [ ] 7.1 (P) [web] `users` の `authentik_sub` 列を落とすマイグレーションを手で書く
  - 差分マイグレーションでは生成されない(4.1 で DROP を採用しないため)ので手で書き、登録する
  - 完了時: ローカル Postgres でマイグレーションが適用でき、`authentik_sub` 列が無くなり、CMS の統合テストが通る
  - _Boundary: CMS のマイグレーション_
  - _Depends: 4.1_
  - _Requirements: 8.1_

- [ ] 7.2 (P) [infra] Cloudflare Access と Secret Manager から Zitadel 用の設定を取り除く
  - Zitadel の IdP と、サイネージ統計のアプリの許可 IdP にある Zitadel を外す
  - Zitadel の Access クライアントの Terraform 入力、本番 CMS の OIDC の値と Zitadel 用の env、`/staff/` の Zitadel の secret を Secret Manager と本番 CMS の env から削除する
  - 完了時: aramakisai-infra の Terraform に Zitadel への参照が残らず、対象を絞った plan で上記の削除だけが差分になっている
  - _Boundary: access.tf、gcp_secrets.tf、gcp_tf_inputs.tf、gcp_run.tf_
  - _Depends: 6.4_
  - _Requirements: 8.3_

- [ ] 7.3 [infra] マスク定義から `authentik_sub` を外す
  - 7.1 のマイグレーションの適用と同時にマージしないとマスクが中止されるため、マージは 8.7 で 7.1 のリリースに合わせる
  - 完了時: 7.1 のマイグレーションを適用したローカル Postgres でマスク定義が中止されずに流れる
  - _Depends: 6.5, 7.1_
  - _Requirements: 8.4_

- [ ] 8. 本番への適用とリリース(各タスクの実行前にユーザーの確認を取る)
- [ ] 8.1 P2 の Terraform を本番に適用する
  - 前提: 6.1 の運用文書に従った P1 の手作業(同意画面の公開、OAuth クライアント 2 つ、Groups Reader の割り当て、サイネージ専用アカウント、資格情報の登録)が済んでいる
  - 既存のドリフトがあるため、6.2 の対象に絞って適用する
  - 完了時: Secret Manager に必要なキーがそろい(キー名だけ確認する)、本番 CMS のリビジョンに新しい env が入っている
  - _Depends: 6.1, 6.2_
  - _Requirements: 7.1, 7.2, 7.3, 7.4_

- [ ] 8.2 P3 として CMS をリリースし、本番で Google ログインを確かめる
  - 1〜4 を dev に統合し、dev から main へのリリースで本番 CMS に反映する(マイグレーションで旧実行委員アカウントが削除される)
  - 本番で、実行委員・出展者・グループ外の Google アカウントでそれぞれログインし、実行委員ロールの付与、出展者のログイン、グループ外の拒否、実行委員のパスワードログインの拒否を確かめる
  - 完了時: 上記の確認がすべて期待どおりで、Zitadel のログインの入口が本番 CMS に無い
  - _Depends: 4.1, 4.2, 4.3, 8.1_
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 2.1, 2.2, 2.3, 3.1, 3.3, 3.4, 4.1, 4.2, 4.3, 4.4, 8.1_

- [ ] 8.3 P3b としてマスク定義の追従をマージする
  - 完了時: 6.5 がマージされ、次のステージング更新が中止されずに完了している
  - _Depends: 6.5, 8.2_
  - _Requirements: 8.4_

- [ ] 8.4 P4a として 2025 年版 wp-admin のアプリの切り替えを本番に適用する
  - 委員全員のグループのメンバーで通り、非メンバーで拒否されることを実際のトークンで確かめる
  - 完了時: 上記の確認が期待どおりで、他のアプリは今までどおり Zitadel でログインできる
  - _Depends: 6.3, 8.2_
  - _Requirements: 6.1, 6.2, 6.3_

- [ ] 8.5 P4b として残りの人間向けアプリの切り替えを本番に適用する
  - 各アプリでグループ外のアカウントが拒否されること、サイネージ専用アカウントがサイネージで表示でき、サイネージ以外のアプリと CMS で拒否されること、Service Token の 4 経路が通ることを確かめる
  - 完了時: 上記の確認がすべて期待どおり
  - _Depends: 6.4, 8.4_
  - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6_

- [ ] 8.6 P5 として frontend をリリースし、本番と dev の `/staff/` を確かめる
  - 5 を dev に統合し、dev の `/staff/` で確かめた後、dev から main へのリリースで本番に反映する
  - 本番と dev で、グループのメンバーが景品交換の画面と API を使え、非メンバーが拒否されることを確かめる
  - 完了時: 上記の確認が本番と dev の両方で期待どおり
  - _Depends: 5.2, 5.3, 8.2_
  - _Requirements: 5.1, 5.2, 5.4, 8.2_

- [ ] 8.7 P6 として Zitadel の残りの撤去を本番に適用する
  - 7.2 の Terraform を対象を絞って適用し、7.1 のマイグレーションを含む CMS のリリースと同時に 7.3 をマージする
  - 完了時: Cloudflare Access の IdP が Google だけになり、Secret Manager と本番 CMS の env に Zitadel 用の値が無く、本番 CMS と `/staff/` が今までどおりログインできる
  - _Depends: 7.1, 7.2, 7.3, 8.3, 8.5, 8.6_
  - _Requirements: 8.1, 8.2, 8.3, 8.4_
