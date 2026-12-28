# Requirements Document

## Project Description (Input)
- 駐車場の取込・判定が閉幕後も動き続け、ジョブが散発的に失敗している
駐車場の空き情報は来年度から廃止する
- parking-removalにサイネージのタッチ画面、緊急地震速報の無効化もいれること

## Introduction

2027 年度の荒牧祭に向けて、2026 年の本番運用で判明した課題を解消する。対象は荒牧祭 Web サイト (frontend)、荒牧祭 CMS (Payload 管理画面)、サイネージ。

## Boundary Context

- **In scope**: 駐車場空き情報の廃止、サイネージのタッチ画面の撤去、緊急地震速報の撤去

## Requirements

### Requirement 1: 駐車場空き情報の廃止

**Objective:** As a 実行委員, I want 駐車場の空き情報の提供をやめる, so that 使わない機能の運用と保守をなくせる

#### Acceptance Criteria

1. The 荒牧祭 Web サイト shall 駐車場の空き情報 (駐車場ページ、サイネージの駐車場スライドとタッチ画面、ナビゲーション・サイトマップ等からの導線) を提供しない
2. The 荒牧祭 CMS shall 駐車場カメラからの画像受信と空き状況の判定ジョブを行わない
3. The 荒牧祭 CMS shall 駐車場のコレクションと、サイト設定の駐車場の監視時間を持たない

### Requirement 2: サイネージのタッチ画面の撤去

**Objective:** As a 実行委員, I want サイネージのタッチ画面の提供をやめる, so that 使わない機能の運用と保守をなくせる

#### Acceptance Criteria

1. The サイネージ shall 画面へのタップでタッチ画面を開かない
2. The 荒牧祭 Web サイト shall `/signage/touch/` 配下の画面を提供しない

### Requirement 3: 緊急地震速報の撤去

**Objective:** As a 実行委員, I want サイネージの緊急地震速報の提供をやめる, so that 使わない機能の運用と保守をなくせる

#### Acceptance Criteria

1. The サイネージ shall 緊急地震速報を表示しない
2. The 荒牧祭 Web サイト shall 地震情報の受信・中継を行わない
3. The 荒牧祭 CMS shall 速報用のサイネージグループ・速報スライド・管理画面の速報パネルと操作の経路を持たない
