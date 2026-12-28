# Design Document: discontinued-features-removal

## Overview

**Purpose**: 2027 年度の荒牧祭に向けて、2026 年の本番運用で判明した課題を解消する。

**Users**: 実行委員、来場者 (公式サイト・サイネージの閲覧)。

**Impact**: 駐車場空き情報の機能、サイネージのタッチ画面、緊急地震速報は CMS・フロントエンド・Worker から撤去する。駐車場の `/parking` と導線は画面の枠として残す。

## Boundary Commitments

### This Spec Owns

- 本 spec が追加・変更・撤去する CMS のコレクション・フィールド・カスタム部品・ビュー・マイグレーション (要件 1〜3 の対象)

### Allowed Dependencies

- フロントエンド: Next.js 16.4.2 (`next build --webpack`)
- CMS: Payload 3.88.0 (`@payloadcms/db-postgres`、`@payloadcms/ui`、`@payloadcms/next` 同版)、`@payloadcms/storage-s3`
- annual-archive-rollover の 2026 年度アーカイブの manifest ができるまで、2026 年度の画面が書き出し時に読む CMS のコレクション・列・API を削除・型変更しない (追加は可)。画面の改修は main へマージしてよい
- 駐車場の 3 コレクション (`parking_cameras`・`parking_snapshots`・`parking_statuses`) と `site_settings` の `parking_monitor` の削除だけが、annual-archive-rollover の 2026 年度アーカイブの manifest に依存する
- 本 spec の変更を最初に main へマージする前に、annual-archive-rollover が定めるタグ `archive-base-2026` がリモートにあることを確かめる。無ければマージしない (3 つの撤去に共通)
- 駐車場は 2026 年度アーカイブにだけ、機能ではなく画面の枠として残す。アーカイブの `/parking` は書き出した時点の静的な「非公開」の表示で、空き情報の取得・更新をしない
- 本体のサイトも `/parking` を画面の枠として残す。表示は CMS の `parking_lots` の駐車場名と「非公開」だけで、空き状況・画像の取得と更新をしない。下部ナビゲーション、トップのカード、サイトマップからの導線を持つ

## Architecture

### Existing Architecture Analysis

- CMS は `cms/src/collections/*` の定義 + `cms/src/access/policy.ts` の公開判定 + `cms/src/components/*` のカスタム管理画面部品 + マイグレーションの既存パターンを持つ。本 spec の CMS 側変更はすべてこのパターンに従う

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Backend | Payload 3.88.0 | 既存コレクション・ジョブ・エンドポイントの撤去 | 既存パターンを踏襲 |
| Data | Postgres 16 (Payload) | 駐車場の 3 コレクションとサイト設定の列、サイネージのグループの速報用の列と行の削除 | |

## File Structure Plan

### Modified Files

- `cms/src/collections/signage-slides.ts` / `cms/src/globals/site-settings.ts` — 各要件のフィールド追加・変更
- 駐車場関連のファイル — `parking_lots` と画面の枠を除いて撤去する (対象は ParkingRemoval の節に列挙)

## Requirements Traceability

| Requirement | Summary | Components | Interfaces | Flows |
|-------------|---------|------------|------------|-------|
| 1.1 | 駐車場の空き情報を提供しない | ParkingRemoval | 空き状況の経路・スライド種別の削除 | 撤去 |
| 1.2 | 画像受信・判定ジョブを行わない | ParkingRemoval | エンドポイント・ジョブの削除 | 撤去 |
| 1.3 | `parking_lots` を除く駐車場のコレクションと監視時間を持たない | ParkingRemoval | 削除マイグレーション | 撤去 |
| 1.4 | `/parking` と導線を画面の枠として残す | ParkingRemoval | 駐車場名だけを読む静的な画面 | - |
| 2.1 | タップでタッチ画面を開かない | TouchRemoval | タップの購読・タッチ層の削除 | 撤去 |
| 2.2 | `/signage/touch/` 配下の画面を提供しない | TouchRemoval | 経路・ミドルウェアの振り分け・クロール対象の削除 | 撤去 |
| 3.1 | 緊急地震速報を表示しない | QuakeRemoval | オーバーレイ・速報の購読・取得の削除 | 撤去 |
| 3.2 | 地震情報の受信・中継を行わない | QuakeRemoval | リレー Worker・ハブの `publish`・CI のデプロイの削除 | 撤去 |
| 3.3 | 速報グループ・速報スライド・パネルと操作の経路を持たない | QuakeRemoval | エンドポイント・パネル・列と行の削除マイグレーション | 撤去 |

## Components and Interfaces

| Component | Domain/Layer | Intent | Req Coverage | Key Dependencies (P0/P1) | Contracts |
|-----------|--------------|--------|--------------|--------------------------|-----------|
| ParkingRemoval | CMS + Frontend | 駐車場空き情報の機能の撤去と画面の枠 | 1.1, 1.2, 1.3, 1.4 | タグ `archive-base-2026` (P0)、2026 年度アーカイブの manifest (P0: 第 2 段階だけ) | Batch |
| TouchRemoval | Frontend | サイネージのタッチ画面の撤去 | 2.1, 2.2 | タグ `archive-base-2026` (P0)、ParkingRemoval (P1: タッチ画面内の駐車場の画面は本節で消える) | Batch |
| QuakeRemoval | CMS + Frontend | 緊急地震速報 (表示・リレー Worker・CMS の列とパネル) の撤去 | 3.1, 3.2, 3.3 | タグ `archive-base-2026` (P0)、本番の Worker・秘密値の撤去の承認 (P0) | Batch |

### CMS Operations

#### ParkingRemoval

| Field | Detail |
|-------|--------|
| Intent | 駐車場空き情報の機能 (表示・画像受信・判定ジョブ・コレクション) を撤去し、画面の枠を残す |
| Requirements | 1.1, 1.2, 1.3, 1.4 |

**Contracts**: Batch [x]

- 撤去対象 (web リポジトリ・CMS): `cms/src/collections/` の `parking-cameras.ts`・`parking-snapshots.ts`・`parking-statuses.ts` (と各テスト)、`cms/src/endpoints/` の `parking-ingest.ts`・`parking-camera-token.ts`・`ops-parking-health.ts`、`cms/src/lib/parking-*` (`parking-camera-watch.ts`・`parking-db.ts`・`parking-ingest-task.ts`・`parking-judge*.ts`・`parking-monitor.ts`)、`cms/src/components/ParkingCameraTokenField.tsx`、`payload.config.ts` のエンドポイント・ジョブ (`ingestParkingSnapshot`・`judgeParkingSnapshot`・`checkParkingCameras` のスケジュール)、`collections/index.ts`・`nav-groups.ts`・`access/policy.ts`・`access/payload-access.ts` の撤去する 3 コレクションの記述、`globals/site-settings.ts` の `parking_monitor`、`signage-slides.ts` の種別 `parking`、`importMap.js` の該当エントリ。`parking-lots.ts` は残し、`parking_cameras` を参照する join フィールド `camera` を外す
- 撤去対象 (web リポジトリ・フロントエンド): `app/api/parking`、`app/(fullscreen)/signage/touch/parking`、`components/parking-*`・`components/signage/slides/parking-slide.tsx`・`components/signage/touch/touch-parking-*`、`lib/parking.ts`・`lib/parking-data.ts`、および `lib/analytics.ts`・サイネージ系 (`slide-renderers.tsx`・`signage-touch-layer.tsx`・`lib/signage*.ts`・`signage-touch-qr.ts`) の駐車場の参照。theme-separation の移設対象からも外す
- 残すもの (画面の枠): `app/(site)/parking/page.tsx` (サーバーコンポーネントだけで、`parking_lots` の駐車場名を `_order` 順に「非公開」の表示で並べる。描画方式は `/faq` と同じ)、`bottom-navigation.tsx`・`primary-nav-card.tsx`・`lib/navigation.ts`・`app/sitemap.ts`・`lib/phase.ts`・`lib/route-metadata.ts`・`app/layout.tsx` の `/parking` の導線と定義
- 移行後の構成 (infra の S-1 と、CMS のジョブを Cloud Run へ移す spec `cms-jobs-cloud-run`) に駐車場の受信・判定を持ち込まない
- DB (第 1 段階): `payload_jobs_log`・`payload_jobs` から `task_slug` が `ingestParkingSnapshot`・`judgeParkingSnapshot`・`checkParkingCameras` の行を削除し、そのあとで `enum_payload_jobs_log_task_slug`・`enum_payload_jobs_task_slug` からこの 3 つの値を除く。Payload が自動で消すのは成功したジョブだけで、失敗・未実行の行が残っていると enum の型変換が失敗するため、行の削除を先に行う。スケジュールを持つジョブが `checkParkingCameras` だけだったため、Payload のスケジューラの内部状態である `payload_jobs_stats` テーブルと `payload_jobs` の `meta` 列も同じマイグレーションで落とす。適用から新しい CMS の起動までの間は旧 CMS のジョブの投入と実行が失敗しうるため、招待メールを送っていない時間に反映する
- DB (第 2 段階): `kind = parking` のスライドを削除してから `signage_slides` の種別 `parking` を除き、`parking_statuses`・`parking_cameras`・`parking_snapshots` のテーブルと `site_settings` の `parking_monitor` の列を落とす。行の削除は SQL で行う。コレクション定義を消した後のマイグレーションでは、Local API の `payload.delete` が未知のコレクションとして失敗するため使わない
- 本番データの削除を伴うため、どちらの段階もマイグレーションの適用は実装とは別に承認を得る
- 画像の削除 (本番の資源の撤去。実装・マージとは別のステップで、承認を得てから行う): 第 2 段階が本番に反映された後に、R2 `aramakisai-cms-media` と旧 Hetzner Object Storage の `payload-uploads/parking-snapshots/` を対象に、残っているオブジェクトを確かめて削除する。移行手順ではこの配下を R2 へのコピーから除いているため、移行前の画像は旧 Hetzner 側にある
- `cms-schema-check.yml` が破壊的変更として検出する。`breaking-change-acknowledged` は、撤去するコレクションと列を参照しないフロントエンドが本番にデプロイされ安定稼働していることを確認してから付ける
- 順序: 2 段階で出す
  - 第 1 段階 (タグの確認後すぐに main へ入れてよい): フロントエンドの撤去、CMS のジョブ・エンドポイント・`parking-camera-watch.ts` などジョブとエンドポイントだけが使う `lib/parking-*` の撤去、ジョブの行と enum のマイグレーション。残す `parking-cameras.ts` からは `parkingCameraTokenEndpoints` の import・`endpoints` の指定・`ParkingCameraTokenField` のトークン欄を外す。`site-settings.ts` が使う `parking-monitor.ts` は残す
  - 第 2 段階 (2026 年度アーカイブの manifest ができ、第 1 段階のフロントエンドが本番で安定稼働した後): 3 コレクション・`parking_monitor`・`parking-monitor.ts`・種別 `parking` と、`collections/index.ts`・`nav-groups.ts`・`access/*` の 3 コレクションの記述を撤去し、`parking-lots.ts` の join フィールド `camera` を外して、第 2 段階のマイグレーションを出す。アーカイブの `/parking` は、画面の枠を書き出すときにこれらを読む
- 文書と秘密値: `docs/cms-operations.md` の駐車場カメラの節と環境変数の記述、`.kiro/steering/product.md`・`.kiro/steering/tech.md` の駐車場の記述を、対象のコードを撤去する段階で同時に直す。Infisical `prod` の `GEMINI_API_KEY`・`OPS_PARKING_HEALTH_TOKEN` は、第 1 段階が本番で安定稼働し、ほかの利用が無いことを確かめた後に、承認を得て削除する

#### TouchRemoval

| Field | Detail |
|-------|--------|
| Intent | サイネージのタッチ画面 (タップで開く操作用の画面と、その経路) を撤去する |
| Requirements | 2.1, 2.2 |

**Contracts**: Batch [x]

- 撤去対象 (frontend のみ。CMS・infra には無い):
  - 画面: `app/(fullscreen)/signage/touch/` 配下のすべて (`touch/parking` を含む)
  - 部品: `components/signage/signage-touch-layer.tsx`、`components/signage/touch/` 配下のすべて (`touch-parking-card`・`touch-parking-list` を含む)、`components/signage/use-touch-session.ts`
  - lib: `lib/use-touch-clock-shift.ts`、`lib/signage-touch.ts`、`lib/signage-touch-message.ts`
  - 上のそれぞれのテスト、`signage-screen-touch.test.tsx`
  - `signage-screen.tsx` の `useTouchSession`・ルートの `onPointerDown`・`<SignageTouchLayer>`・`noticeTelops` を使う部分 (`lib/signage-stage-notice.ts` の `noticeTelops` は、ほかの利用が無ければ関数ごと撤去する)
  - `middleware.ts` の `/signage/touch/*` を `/signage/touch/gated` へ振り分ける処理、`lib/crawl-targets.ts` の `/signage/touch/gated`、`lib/route-classification.test.ts` の touch ルートの一覧
  - `app/globals.css` の `a[data-touch-blocked]`
  - `lib/signage-trial.ts` の `SignageTouchClockMessage` と `isTouchClockMessage`
  - `components/primary-nav-card.tsx` の `SignageNavDestination` と `DESTINATIONS` の `topics` の項目 (どちらもタッチ専用)
  - `signage-screen-install-area.test.tsx` の touch の検証
- 残すもの:
  - `lib/signage-touch-qr.ts` の `buildOfficialSiteQrUrl` (通常画面の `signage-parts.tsx` が使う)。タッチ専用の関数を削り、ファイルを `lib/signage-official-qr.ts` に改名して残す (テストも同じく改名する)
  - `lib/signage-trial.ts` の `trialShiftMs`
  - `components/primary-nav-card.tsx` の `DESTINATIONS`・`PRIMARY_NAV_DESTINATIONS`・`THEME_COLORS` (トップページと共有)
  - 通常画面の部品 (`signage-bus-info`・`signage-clock`・`signage-parts`・`signage-telop`・`use-qr-src`・`cross-fade` など)
  - `app/(fullscreen)/signage/layout.tsx` の `user-select` の無効化 (サイネージ全体に効く)
  - 駐車場の部品 (`parking-row`・`lib/parking`) は要件 1 の撤去で扱う。`lib/event-day` は残す
- ParkingRemoval との境界: タッチ画面の中の駐車場の画面 (`touch/parking`・`touch-parking-card`・`touch-parking-list`、`/api/parking` の取得) は本節でまとめて消える。ParkingRemoval の撤去対象のうち同じファイルは、どちらの節で先に消えても足りるようにする
- DB・infra・本番の資源への変更は無い
- 順序: frontend のみの変更で、CMS・マイグレーションとの前後関係は無い。`(fullscreen)/signage` は annual-archive-rollover のアーカイブの書き出し対象から外れているため、manifest を待つ必要は無い
- リスク: `buildOfficialSiteQrUrl` の移設漏れで通常画面の QR が壊れる。`DESTINATIONS` の `topics` の削除でトップページの導線が欠けないこと

#### QuakeRemoval

| Field | Detail |
|-------|--------|
| Intent | サイネージの緊急地震速報 (表示・リレー Worker・CMS の列とパネルとエンドポイント) を撤去する |
| Requirements | 3.1, 3.2, 3.3 |

**Contracts**: Batch [x]

- 撤去対象 (frontend):
  - `components/signage/signage-quake-overlay.tsx`、`lib/signage-quake.ts` (と各テスト)
  - `lib/signage-channel.ts` の `SignageFeaturePayloads` の `quake` キー
  - `lib/signage.ts` の `SignageSnapshot.quakeSlides`
  - `lib/signage-data.ts` の `QUAKE_STAGES`・`NO_QUAKE_SLIDES`・`toQuakeSlides`、`is_quake` の条件での取得、巡回からの除外、`quakeSlides` を返す部分
  - `components/signage/signage-screen.tsx` の速報の購読 (`parseQuakePayload`・`useSignageFeature(channel, 'quake', ...)`) とオーバーレイの描画
  - `workers/signage-quake/` 全体 (リレー Worker、Durable Object `QuakeRelay`、wrangler.toml、テスト・fixtures)
  - `scripts/quake-inject.ts` (とテスト)
  - `package.json` の `types:workers` に含まれる `workers/signage-quake/wrangler.toml`
  - `Makefile` の `quake-dev` と、`scripts/dev.sh` の `cmd_quake_dev`・`quake-dev` の分岐・`cms-worktree` が注入する `SIGNAGE_QUAKE_URL`・`SIGNAGE_QUAKE_TOKEN`・使い方の表記
  - `.github/workflows/frontend-ci.yml` の signage-quake のデプロイ (`Detect signage relay changes`・`Write signage relay secrets file (prod)`・`Deploy signage relay to Cloudflare Workers (prod)`・`Remove signage relay secrets file` の 4 ステップ)、`frontend/frontend-ci.workflow.test.ts` の `deploy-prod signage relay` のテスト
  - `signage-screen.test.tsx` の速報のテスト、`signage-data.test.ts`・`signage.test.ts` の該当部分
  - `workers/signage-hub/index.ts` の `publish` RPC と `hub-core.ts` の `applyPublish` (と `hub-core.test.ts` の `applyPublish` の節)。外から `publish` を呼んでいたのは signage-quake だけで、撤去後は呼び出し元が無く、引数の型 (`pin`・`snapshot` を除いた機能) が空になるため
  - `components/signage/signage-main.tsx` の `transition` プロップ (`false` を渡していたのは速報のオーバーレイだけ。撤去後は常に遷移を付ける) と、`signage-main.test.tsx` の `transition=false` のテスト
  - `lib/use-signage-channel.ts` の `useSignageFeature` (呼び出し元が速報だけ)
- 残すもの: signage-hub (pin と snapshot の配信)、`wrangler.toml` の `SIGNAGE_HUB` binding、`signage-channel.ts` の `pin`・`snapshot`、`SignageBroadcast`
- 撤去対象 (CMS):
  - `collections/signage-groups.ts` の `is_quake`・`quake_slides`・速報グループで `visible` を隠す `condition`
  - `collections/signage-slides.ts` の `beforeListTable` の `SignageQuakePanel`、`components/SignageQuakePanel.tsx`・`useSignageQuake.ts`・`signage-quake.ts`、`importMap.js` の該当エントリ
  - `components/SignageGroupSwitches.tsx` と `components/signage-groups.ts` の `is_quake` の除外
  - `endpoints/signage-quake.ts` (GET `/signage-quake` と POST `/signage-quake/dismiss`) と `payload.config.ts` での `signageQuakeEndpoints` の登録
  - `lib/signage-quake-relay.ts`
  - `access/payload-access.ts` の速報グループの除外
  - `lib/signage-visibility.ts` の `quakeMembers`、巡回からの除外、未認証でも速報スライドを読める `publicFilter` の分岐
  - 上のそれぞれのテスト (`access.int.test.ts` を含む)
  - `payload-types.ts` と `frontend/src/cms-types.ts` の再生成
  - `docs/cms-operations.md` の速報の記述 (環境変数 `SIGNAGE_QUAKE_URL`・`SIGNAGE_QUAKE_TOKEN`、Infisical の `SIGNAGE_QUAKE_TOKEN`・`DISCORD_QUAKE_WEBHOOK_URL`、リレーの稼働期間・パネル・Discord 通知)
- DB: 削除マイグレーションで、既存のマイグレーション `20261013_150312_signage_quake` の `up` が加えたものを逆にする。速報グループの行を削除し、`signage_groups` の 4 つの FK 制約と 4 つの index、列 `is_quake`・`quake_slides_warning_id`・`quake_slides_calm_id`・`quake_slides_evacuate_id`・`quake_slides_cancelled_id` を落とす。速報グループの所属スライドとテロップ (`slides`・`telops`・`quake_slides` が指すもの) のうち、ほかのグループに属さないものは、グループの削除より前に削除する。ほかのグループにも属するものは残す。速報グループだけに属するものは巡回から除外されていたため、残すと、グループの削除後に「すべて」が表示中のとき巡回に混ざる。本番データの削除を伴うため、適用は実装とは別に承認を得る
- `cms-schema-check.yml` がフィールド削除として検出する。`breaking-change-acknowledged` は、速報を購読せず `is_quake` を読まない frontend が本番にデプロイされ安定稼働していることを確認してから付ける
- 未認証の読み取り: `lib/signage-visibility.ts` の `publicFilter` は、速報グループの所属スライド・テロップを未認証でも読めるようにしており、巡回からの除外はフロントエンドが `is_quake` を読んで行っている。フロントエンドが `is_quake` を読まなくなると所属スライドが巡回に混ざるため、`publicFilter` のこの分岐だけは第 1 段階で先に撤去し、未認証で読めるものを `visibleMemberIds` の結果 (速報グループの所属を除いたもの) に揃える。`visibleMemberIds` の `quakeMembers` による除外は、速報グループの行を消すまで残す
- 順序: CMS (`publicFilter` の分岐) → frontend (表示とリレーの購読、`signage-data.ts` の `is_quake` の取得) → CMS (パネル・エンドポイント・列の削除)。旧 frontend は段階のスライドを読めなくても既定の文言を表示するため、`publicFilter` を先に変えても壊れない。`(fullscreen)/signage` はアーカイブの書き出しから外れているため、annual-archive-rollover の manifest を待たずに CMS の列まで削除してよい
- 本番の資源の撤去 (実装・マージとは別のステップ。ユーザーの承認を得てから行う):
  - Cloudflare 上の Worker `aramakisai-signage-quake` と Durable Object `QuakeRelay` の削除
  - Infisical `prod` の `SIGNAGE_QUAKE_TOKEN`・`SIGNAGE_QUAKE_STATUS_TOKEN`・`DISCORD_QUAKE_WEBHOOK_URL` の削除
  - `aramakisai-infra` の `.kiro/steering/tech.md` の `SIGNAGE_QUAKE_STATUS_TOKEN` の説明 (273 行目付近) の削除。上の Worker と秘密値を撤去するのと同じときに、infra リポジトリへの PR に含める。infra の steering は現在の構成を書いたもので、地震リレーと ops-dashboard の当日監視は本番で動いているため、撤去までは消さない
  - 本リポジトリの `.kiro/steering/tech.md` の緊急地震速報の記述 (`SIGNAGE_QUAKE_TOKEN`・`DISCORD_QUAKE_WEBHOOK_URL`・`aramakisai-signage-quake`・`make quake-dev` の注入に触れる 1 項目。100 行目付近) の削除。タッチ画面・`signage/touch` に触れる steering の記述は無い。steering は現在の構成を書いたものなので、撤去のときに同時に直す (今は変更しない)
- infra: CMS の環境変数 `SIGNAGE_QUAKE_URL`・`SIGNAGE_QUAKE_TOKEN` と ExternalSecret は K3s の廃止に伴い消える。移行後の構成 (infra の S-1 と `cms-jobs-cloud-run`) に持ち込まない。ops-dashboard の `festival_quake` は infra の S-6 で廃止される (本 spec の範囲外)
- リスク: 本番の Worker・秘密値を frontend と CMS の撤去より先に消すと、旧版のパネルがリレーへの接続に失敗する。撤去が本番で安定稼働してから消す。`is_quake` を読む旧 frontend が残る間は CMS の列を落とさない

## Data Models

### Logical Data Model (変更分)

| 対象 | 変更 | 要件 |
|------|------|------|
| `site_settings` | `parking_monitor` を削除 | 1.3 |
| `payload_jobs` / `payload_jobs_log` | 駐車場の 3 ジョブの行を削除し、`task_slug` の enum から 3 つの値を削除。`payload_jobs_stats` テーブルと `payload_jobs` の `meta` 列を削除 | 1.2 |
| `signage_slides` | `kind` から `parking` を削除 | 1.1 |
| `parking_cameras` / `parking_snapshots` / `parking_statuses` | コレクションを削除 | 1.3 |
| `parking_lots` | 残す。join フィールド `camera` を外す | 1.3, 1.4 |
| `signage_groups` | `is_quake` と `quake_slides` の 4 列 (`quake_slides_warning_id`・`_calm_id`・`_evacuate_id`・`_cancelled_id`) とその FK・index を削除。速報グループの行 1 件を削除 | 3.3 |
| 速報グループだけに属するスライド・テロップ | 行を削除 (削除の順序は QuakeRemoval の節の DB を参照) | 3.3 |

- 削除・型変更を伴う変更 (駐車場のコレクション・列・種別、速報用の列・行) は、データ移行のマイグレーションとフロント対応を先に出し、確認後に削除のマイグレーションを出す 2 段階で行う

## Testing Strategy

- Frontend: `/parking` が駐車場名を `_order` 順に「非公開」で表示し、0 件と取得失敗の表示を持ち、`/api/parking` を呼ばないこと
- Frontend: `/parking` の導線があること (sitemap・下部ナビゲーション・トップのカード)
- Frontend: `/signage/touch/` 配下がクロール対象・ルート分類・ミドルウェアに残っていないこと。サイネージ画面のタップで何も起きないこと
- Frontend: サイネージ画面が速報の購読をせず、巡回に速報用のスライドが混ざらないこと
- CMS: 駐車場の 3 ジョブの行が `payload_jobs`・`payload_jobs_log` に残っている DB に第 1 段階のマイグレーションを適用しても成功し、ほかのジョブの行が残ること (CI の空の DB では検出できない)
- CMS: `kind = parking` のスライドと snapshot の行がある DB に第 2 段階のマイグレーションを適用しても成功すること
- CMS: 速報グループを持たない状態で、サイネージのスライド・テロップの公開判定 (`signage-visibility`) とグループの管理画面が動くこと

## Migration Strategy

- 最初に main へマージする前に、タグ `archive-base-2026` がリモートにあることを確かめる (Boundary Commitments 参照)
- 駐車場・タッチ画面・緊急地震速報の撤去は、それぞれ ParkingRemoval・TouchRemoval・QuakeRemoval の節の順序で出す
- 本番の Worker・Durable Object・秘密値・駐車場の画像の削除は、上のデプロイとは別のステップで、ユーザーの承認を得てから行う (ParkingRemoval・QuakeRemoval の節)
- annual-archive-rollover の 2026 年度アーカイブの manifest ができるまで、2026 年度の画面が書き出し時に読む CMS のコレクション・列・API を削除・型変更しない (追加は可)。画面の改修は main へマージしてよい。アーカイブはタグ `archive-base-2026` を基点に書き出すため画面の改修は混ざらないが、CMS のデータは書き出し時に読むため
