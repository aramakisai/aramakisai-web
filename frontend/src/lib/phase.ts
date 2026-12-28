// Edge Runtime (middleware) から import されるため、外部 I/O・Node.js 専用 API・
// React への依存を一切持たない。

export type FestivalPhase = 'pre_event' | 'live';

export type PhaseSource = 'constant' | 'override';

export interface ResolvedPhase {
  readonly phase: FestivalPhase;
  readonly source: PhaseSource;
}

/**
 * 現在のフェーズ。切替はこの定数の変更と再デプロイによってのみ行う。
 */
export const BUILD_PHASE: FestivalPhase = 'live';

/** フェーズオーバーライド Cookie の名称。 */
export const PHASE_OVERRIDE_COOKIE = 'aramakisai_phase_override';

// env.ts (`@t3-oss/env-nextjs`) 経由にすると proxy 越しのランタイム参照になり
// バンドラの定数畳み込みが効かず、本番成果物から開発用コードを除去できない。
// この理由により process.env を直接参照する。規約からの逸脱はこの 1 箇所に閉じる。
export const DEV_OVERRIDE_ENABLED =
  process.env.NEXT_PUBLIC_ENABLE_PHASE_OVERRIDE === 'true' ||
  process.env.NODE_ENV === 'development';

/** 開催前フェーズで公開する、値まで確定したパスの一覧 (完全一致で判定する)。 */
export const PRE_EVENT_PUBLIC_PATHS: readonly string[] = [
  '/',
  '/announcements',
  '/topics',
  '/access',
  '/privacy',
  '/contact',
  '/guidelines',
  '/info-desk',
  '/waste',
  '/comittee',
  '/parking',
  '/faq',
  '/sponsors/ad',
  '/sponsors/local',
  '/signage',
  // 開催前の試験表示でもサイネージ画面がポーリングで更新を受け取るため
  '/api/signage',
  '/api/signage/pin',
];

// お知らせ・トピックの詳細はルート単位で許可する。id ごとの公開判定は既存の
// publishedFilter() (announcements.ts) が担うため、ここでは前方一致で表現する。
// slug で解決される固定ページ (pages コレクション) はルート単位で許可すると
// 全 slug が公開されてしまうため、上の完全一致一覧にのみ載せる非対称を採る。
/** 開催前フェーズでルート単位に公開するパスの前置詞の一覧 (前方一致で判定する)。 */
export const PRE_EVENT_PUBLIC_PREFIXES: readonly string[] = [
  '/announcements/',
  '/topics/',
  // ページの画像要求。ゲートの rewrite 先 (HTML) を返さず、中継の応答をそのまま返す
  '/cms-media/',
];

/** 指定フェーズにおいて pathname が公開対象かどうかを判定する。 */
export function isPublicPath(pathname: string, phase: FestivalPhase): boolean {
  if (phase === 'live') return true;
  return (
    PRE_EVENT_PUBLIC_PATHS.includes(pathname) ||
    PRE_EVENT_PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  );
}

// (fullscreen) レイアウト配下はヘッダー・フッターを持たない前提のページ。ゲート時に
// (site)/gated へ rewrite するとヘッダー・フッター付きの 404 になり、この前提が崩れる。
// middleware が rewrite 先を選ぶための一覧としてここに置く
/** (fullscreen) レイアウト配下にあり、ゲート時は専用のヘッダー・フッター無し 404 へ振り分けるパスの一覧。 */
export const FULLSCREEN_PRIVATE_PATHS: readonly string[] = ['/map'];

const FESTIVAL_PHASES: readonly FestivalPhase[] = ['pre_event', 'live'];

function isFestivalPhase(value: string): value is FestivalPhase {
  return (FESTIVAL_PHASES as readonly string[]).includes(value);
}

/**
 * Cookie 値から実効フェーズを解決する。
 * DEV_OVERRIDE_ENABLED が偽のとき cookieValue は参照されない。
 * Cookie は利用者が自由に書き換えられる入力であり、語彙に含まれない値は
 * 信頼境界での入力検証として例外を投げず BUILD_PHASE へ落とす。
 */
export function resolvePhase(cookieValue: string | undefined): ResolvedPhase {
  if (
    DEV_OVERRIDE_ENABLED &&
    cookieValue !== undefined &&
    isFestivalPhase(cookieValue)
  ) {
    return { phase: cookieValue, source: 'override' };
  }
  return { phase: BUILD_PHASE, source: 'constant' };
}

function stripAnchor(href: string): string {
  const hashIndex = href.indexOf('#');
  return hashIndex === -1 ? href : href.slice(0, hashIndex);
}

/** ナビ項目を現在のフェーズで絞り込む。href が公開対象でない項目を除去する。 */
export function visibleNavItems<T extends { readonly href: string }>(
  items: readonly T[],
  phase: FestivalPhase,
): readonly T[] {
  return items.filter((item) => isPublicPath(stripAnchor(item.href), phase));
}
