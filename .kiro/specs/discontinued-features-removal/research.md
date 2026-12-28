# Research & Design Decisions: discontinued-features-removal

## Summary

- **Feature**: `discontinued-features-removal`
- **Discovery Scope**: Complex Integration (CMS・フロントエンドからの撤去)
- **Key Findings**:
  - サイネージのタッチ画面と緊急地震速報も撤去する (ユーザーの決定)。撤去の範囲は現行のコードで確かめた。実装済みの spec は当時の前提として読む
  - 駐車場空き情報は 2027 年度から廃止するため、上記の稼働期間・失敗の原因への対応は不要になった。空き情報の機能を撤去し、`/parking` と導線は画面の枠として残す

## Research Log

### 駐車場 (要件 1)

- **Context**: 閉幕後も状況が更新される原因
- **Sources Consulted**: `cms/src/payload.config.ts`、`cms/src/lib/parking-camera-watch.ts`、`cms/src/endpoints/parking-ingest.ts`
- **Findings**: 通知は開催期間で絞っているが、画像受信は監視時間 (時刻) だけで判定し、日付を見ていない。スケジュールのジョブは通年で毎分動く
- **Findings (散発的な失敗)**: 本番のジョブ記録とログで原因を特定した
  - 判定ジョブの `Not Found` と `'_rels' in undefined`: 判定 (Gemini の再試行を含め 1〜2 分) の最中に同じカメラから次の画像が届き、取り込み側の「最新以外の snapshot を削除」が判定中の snapshot を消す。判定後の `record()` の更新が、存在確認後なら NotFound、存在確認と更新の間なら再読込が空になり例外になる。`isCurrent` の確認は再試行の合間だけで、最後の試行の後には行っていない。各ジョブは 1 回だけ実行されており、二重実行ではない
  - 取り込みジョブの「ファイルのアップロード中に問題が発生しました」: S3 ではなく、中身の壊れた JPEG を imageSizes 生成時に sharp がデコードできなかったもの。受信時の JPEG 検査は先頭バイトとメタデータしか見ていない
  - 確定できなかった点: 当時のアクセスログと該当 snapshot は残っておらず、判定中に実際に次の画像が届いたことはコード経路と実行時間からの推定。壊れた JPEG が生じた端末側の原因は不明
- **Implications**: 駐車場空き情報は 2027 年度から廃止するため、上記の稼働期間・失敗の原因への対応は不要になった。空き情報の機能を撤去し、`/parking` と導線は画面の枠として残す
- **Findings (撤去範囲)**: 駐車場の参照は CMS (コレクション 4 つ、エンドポイント 3 つ、`lib/parking-*`、ジョブ、サイト設定の監視時間、サイネージの種別)、フロントエンド (ページ・API・サイネージのスライドとタッチ画面・ナビゲーション・sitemap・フェーズの公開パス) にある。infra 側の駐車場向けの設定は K3s の廃止に伴い CMS の GCP 移行のときに消える。snapshot の画像はメディア保存先に置かれている

### サイネージのタッチ画面 (要件 2)

- **Context**: 駐車場のタッチ画面だけでなく、タッチ画面全体を撤去する
- **Sources Consulted**: `frontend/src/app/(fullscreen)/signage/touch/`、`components/signage/` の `signage-touch-layer.tsx`・`touch/`・`use-touch-session.ts`・`signage-screen.tsx`、`middleware.ts`、`lib/crawl-targets.ts`、`.kiro/specs/signage-touch-navigation/`
- **Findings**: タッチ画面は frontend だけにあり、CMS・infra には無い。タッチ画面の中の駐車場の画面 (`touch/parking`) は `/api/parking` を取得しており、タッチ画面の撤去でまとめて消える。`signage-touch-qr.ts` の `buildOfficialSiteQrUrl` は通常画面の `signage-parts.tsx` が使うため残す。`primary-nav-card.tsx` の `DESTINATIONS`・`PRIMARY_NAV_DESTINATIONS`・`THEME_COLORS` はトップページと共有で、`topics` の項目と `SignageNavDestination` はタッチ専用
- **Implications**: frontend の変更だけで済み、順序・本番の資源の制約は無い

### 緊急地震速報 (要件 3)

- **Context**: 表示・リレー Worker・CMS のグループ・パネル・エンドポイントを含めた撤去の範囲
- **Sources Consulted**: `frontend/workers/signage-quake/`・`workers/signage-hub/`、`components/signage/signage-main.tsx`、`lib/use-signage-channel.ts`、`.github/workflows/frontend-ci.yml`、`cms/src/collections/signage-groups.ts`・`lib/signage-visibility.ts`・`endpoints/signage-quake.ts`、`cms/src/migrations/20261013_150312_signage_quake.ts`、`docs/cms-operations.md`、`.kiro/steering/tech.md`、`.kiro/specs/signage-earthquake-alert/`
- **Findings**:
  - ハブの `publish` RPC を呼ぶのは signage-quake だけ (grep で確認)。`SignageMain` に `transition={false}` を渡すのも、`useSignageFeature` を呼ぶのも速報だけ。signage-hub と `SIGNAGE_HUB` binding は pin と snapshot が使うため残す
  - 既存のマイグレーション `20261013_150312_signage_quake` の `up` は、`signage_groups` に `is_quake` と段階ごとのスライドの 4 列 (FK は `ON DELETE set null`、各 index) を加え、速報グループを 1 行挿入する
  - 速報グループの所属スライド・テロップは `lib/signage-visibility.ts` で巡回・固定から除外されている。グループを消すと除外が無くなる
  - 開発用に `Makefile` の `quake-dev` と `scripts/dev.sh` の注入がある。`.kiro/steering/tech.md`・`docs/cms-operations.md` に速報の記述がある。`aramakisai-infra` の steering にも `SIGNAGE_QUAKE_STATUS_TOKEN` の説明がある
  - infra の CMS の環境変数と ExternalSecret は K3s の廃止で消える。ops-dashboard の `festival_quake` は infra の S-6 で廃止される
- **Implications**: 表示とリレーの購読を先に撤去し、CMS の列の削除を後にする。本番の Worker・Durable Object・秘密値の削除は承認を得て別に行う

## Design Decisions

### Decision: 駐車場空き情報は撤去する
- **Context**: 要件 1
- **Selected Approach**: CMS・フロントエンドから機能一式を撤去し、テーブルを削除マイグレーションで落とす。空き情報の表示・ジョブ・エンドポイントはタグ `archive-base-2026` を付けた後すぐに撤去し、`parking_lots` を除くコレクションと監視時間の列は 2026 年度アーカイブの manifest ができた後に撤去する
- **Rationale**: 2027 年度から廃止する (ユーザーの決定)。駐車場は、機能ではなく画面の枠として残す (ユーザーの決定)。表示は開催当時の「非公開」のままで、空き情報の取得・更新はしない

### Decision: サイネージのタッチ画面は撤去する
- **Context**: 要件 2
- **Selected Approach**: `signage/touch/` の画面、タッチ層、セッション、ミドルウェアの振り分け、クロール対象を撤去する。通常画面が使う `buildOfficialSiteQrUrl` は移して残す
- **Rationale**: 駐車場と同じく撤去する (ユーザーの決定)。タッチ画面内の駐車場の画面はこの撤去で消える

### Decision: 緊急地震速報は撤去する
- **Context**: 要件 3
- **Selected Approach**: 表示・リレー Worker・CMS のグループ・パネル・エンドポイント・CI のデプロイ・開発用のコマンドを撤去し、速報用の列と行を削除マイグレーションで落とす。呼び出し元が速報だけだったハブの `publish`・`transition`・`useSignageFeature` も撤去する。本番の Worker・秘密値の削除は承認を得て別に行う
- **Rationale**: 駐車場と同じく撤去する (ユーザーの決定: コード・CMS の列・Worker・CI・infra の設定を削除)

## Risks & Mitigations

- 破壊的変更 (駐車場のコレクション、速報用の列) — 移行とフロント対応を先に出し、確認後に削除する 2 段階で行う
- 本番の Worker・秘密値を frontend・CMS の撤去より先に消す — 旧版のパネルが失敗する。撤去が安定稼働してから消す
- 速報グループの所属スライドを残したままグループを消す — 「すべて」の巡回に混ざる。グループの削除前に、速報グループだけに属するスライド・テロップを削除する
