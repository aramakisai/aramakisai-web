# Requirements Document

## Project Description (Input)
インフラ簡略化の一部。Hetzner・K3s を廃止し、Zitadel・docker-mailserver・CloudNativePG・CMS の Docker ホスティングを外部サービスへ移す。目的は、他の人が運用できる基盤、統合された監視、統合されたダッシュボードでのアプリ管理、簡単な引き継ぎ、Web サイトだけを考えればよい環境。期限は 2027-03-31。GCP を採用（asia-northeast1）。公開 Web サイト（Next.js on Cloudflare Workers）と DNS は Cloudflare のまま。CDN（Cloudflare プロキシ）を使わない判断はしない。GCP リソースは既存 aramakisai-infra の Terraform（HCP Terraform）で管理。CMS の GCP 移行は 2027 年度の年度切替より先に行う。

## S-4 cms-jobs-cloud-run（aramakisai-web）
現行の cms-worker（Payload の autoRun を 10 秒ごと）が担うジョブを Cloud Run 上へ移す。
- キューに入るジョブ（招待メール等）はキューに入れたリクエストの処理内で実行
- 失敗したジョブの再実行と定期ジョブは Cloud Scheduler から認証付きの入口を呼ぶ（現行のジョブ API は access.run: () => false で閉じている）
- 駐車場関連のジョブ（カメラ取り込み・判定・監視）は移行後の構成に持ち込まない（2027 年度から駐車場の空き情報を廃止）
- 緊急地震速報（サイネージ）は discontinued-features-removal でコードごと撤去するため、移行後の構成に持ち込まない
- キャッシュ purge 等、残るジョブの棚卸し
- Discord への通知（地震速報リレー等）の扱い（監視アラートは Google Chat に寄せる決定との整合）
- Cloud Run は既定でリクエスト処理中しか CPU が割り当てられない

## Introduction

荒牧祭 CMS (Payload 3) のジョブは、K3s 上の cms-worker (1 Pod、`autoRun` を 10 秒ごと) が実行していた。gcp-cms-platform で CMS は Cloud Run のサービス `cms-prod`・`cms-staging` へ移り、`CMS_JOBS_AUTORUN=false` で動いている。cms-worker は撤去済みで、ジョブを実行する主体が無い。本 spec は、移行後も残るジョブを Cloud Run 上の CMS で実行できる状態にする。キューに入るジョブはキューに入れたリクエストの処理内で実行し、失敗したジョブの再実行と定期ジョブは Cloud Scheduler から認証付きの入口を呼んで実行する。Cloud Run は既定でリクエスト処理中しか CPU が割り当てられないため、リクエストの外で動く常駐の実行主体は前提にしない。

現行コードのジョブの棚卸し (`cms/src/payload.config.ts` の `jobs.tasks`):

| ジョブ | キュー投入元 | 移行後 |
|--------|--------------|--------|
| `sendInvitation` (招待メール) | `users` の afterChange (`cms/src/collections/users.ts`) | 持ち込む |
| `purgeMediaEdgeCache` (メディアのエッジキャッシュ purge) | `media` の afterChange・afterDelete (`cms/src/hooks/media-edge-purge.ts`) | 持ち込む |
| `ingestParkingSnapshot`・`judgeParkingSnapshot` (駐車場カメラの取り込み・判定) | 駐車場カメラの受信 API・取り込みジョブ | 持ち込まない |
| `checkParkingCameras` (駐車場カメラの毎分監視、Discord 通知) | `schedule` (毎分) | 持ち込まない |

駐車場のジョブを除くと `schedule` を持つジョブは無い。

## Boundary Context

- **In scope**: 招待メールとメディアのエッジキャッシュ purge のジョブを Cloud Run 上の CMS で実行すること、失敗したジョブの再実行を Cloud Scheduler から呼ぶ認証付きの入口、Cloud Scheduler の定義、実行の対象を招待メールとメディアのエッジキャッシュ purge のジョブに限ること
- **Out of scope**: 駐車場のジョブ・コレクションと緊急地震速報のコード撤去 (discontinued-features-removal)、Cloud Run サービス・Cloud SQL・Secret Manager・接続予算の表 (gcp-cms-platform)、SMTP の接続先 (mail-workspace-migration)、監視・アラートと Google Chat への通知 (cloud-monitoring-migration)
- **Adjacent expectations**: 本番は切替済みで、本 spec が入るまでジョブは実行されずキューに残る。駐車場のジョブのコードは discontinued-features-removal が撤去するが、本 spec と前後どちらが先に入ってもよい。CMS は `CMS_JOBS_AUTORUN=false` で動き、`cms-prod` は複数インスタンスで動きうる
- **Dependencies**: gcp-cms-platform で作成済みの Cloud Run サービス・Cloud SQL・Secret Manager。gcp-cms-platform の完了は待たない

## Requirements

### Requirement 1: キューに入れたリクエストの処理内でのジョブ実行
**Objective:** As a 実行委員, I want 招待やメディアの変更に伴うジョブが常駐の worker なしで実行される, so that Cloud Run へ移った後も招待メールとキャッシュの purge が止まらない

#### Acceptance Criteria
1. When 管理画面・API のリクエストが `sendInvitation` をキューに入れた, the 荒牧祭 CMS shall そのリクエストの処理内でジョブを実行する
2. When 管理画面・API のリクエストが `purgeMediaEdgeCache` をキューに入れた, the 荒牧祭 CMS shall そのリクエストの処理内でジョブを実行するか、実行予定時刻が後のジョブは Requirement 2 の再実行の入口から実行できる状態で残す
3. The 荒牧祭 CMS shall リクエストの処理内のジョブを、キューに入れた保存が確定した後に実行する
4. If リクエストの処理内で実行したジョブが失敗した, the 荒牧祭 CMS shall 元のリクエストの保存を成功のまま返し、ジョブを再実行の対象として残す。招待メールの送信の失敗もこれに含む
5. While `CMS_JOBS_AUTORUN=false` で動いている, the 荒牧祭 CMS shall リクエストの外で動く常駐の実行主体に頼らずに Requirement 1 と Requirement 2 のジョブを実行する

### Requirement 2: Cloud Scheduler からの再実行
**Objective:** As a 実行委員, I want 失敗したジョブが Cloud Scheduler から再実行される, so that 一時的な障害で失敗したジョブが放置されない

#### Acceptance Criteria
1. When Cloud Scheduler が再実行の入口を呼んだ, the 荒牧祭 CMS shall 再試行回数が残っていて実行予定時刻を過ぎたジョブを実行する
2. If 実行中のインスタンスが停止し、処理中のまま一定時間を過ぎたジョブがある, the 荒牧祭 CMS shall そのジョブを再実行の対象に戻す。`sendInvitation` で招待メールを送ったかどうか判別できない場合は、再送せずに失敗として記録する
3. The 荒牧祭 CMS shall 各ジョブに定義された再試行回数と待ち時間 (`sendInvitation` は 2 回、`purgeMediaEdgeCache` は 60 秒間隔で 8 回) を超えて再実行しない
4. If ジョブが再試行回数を使い切って失敗した, the 荒牧祭 CMS shall 失敗したことと原因をジョブの記録に残す。`sendInvitation` は、管理画面に表示している `users` の招待メールの状態 (`invite_status`・`invite_error`) にも残す
5. The Cloud Scheduler の定義 shall aramakisai-infra の Terraform で管理する

### Requirement 3: 再実行の入口の認証
**Objective:** As a 実行委員, I want ジョブを実行する入口を許可した呼び出し元だけが使える, so that 匿名の利用者がジョブを実行できない

#### Acceptance Criteria
1. When Cloud Scheduler が認証情報を付けて再実行の入口を呼んだ, the 荒牧祭 CMS shall 呼び出しを受け付けてジョブを実行する
2. If 認証情報の無い呼び出し、または許可した呼び出し元以外の認証情報による呼び出しが再実行の入口に来た, the 荒牧祭 CMS shall ジョブを実行せずに拒否する
3. The 荒牧祭 CMS shall Payload のジョブ API (`/api/payload-jobs/run` 等) を匿名の利用者に対して閉じたままにする

### Requirement 4: 複数インスタンスでの重複実行の防止
**Objective:** As a 学生団体の担当者, I want 招待メールが 1 通だけ届く, so that 同じ招待が重複して届いて混乱しない

#### Acceptance Criteria
1. If 同じ `sendInvitation` のジョブが複数のインスタンス、またはリクエストの処理内と再実行の入口から同時に実行された, the 荒牧祭 CMS shall 招待メールを 1 回だけ送る
2. If 同じ `purgeMediaEdgeCache` のジョブが複数の実行主体から同時に実行された, the 荒牧祭 CMS shall purge の結果を 1 回実行した場合と同じにする
3. The 荒牧祭 CMS shall ジョブを `cms-prod` の既存の DB 接続の範囲で実行し、gcp-cms-platform の接続予算の合計を増やさない

### Requirement 5: 実行の対象
**Objective:** As a 運用者, I want 廃止する機能のジョブと Discord への通知を実行しない, so that 使わない機能の実行と監視通知の送り先の食い違いが残らない

#### Acceptance Criteria
1. The 荒牧祭 CMS shall リクエストの処理内と再実行の入口で、`sendInvitation` と `purgeMediaEdgeCache` だけを実行し、駐車場のジョブ (`ingestParkingSnapshot`・`judgeParkingSnapshot`・`checkParkingCameras`) を実行もキューへの投入もしない
2. The Cloud Scheduler の定義 shall 再実行の入口の呼び出しだけを含む
