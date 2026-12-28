import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  findMany,
  findGlobal,
  getSponsors,
  getCampusMapAreas,
  getCampusMapPoints,
} = vi.hoisted(() => ({
  getCampusMapAreas: vi.fn(),
  getCampusMapPoints: vi.fn(),
  findMany: vi.fn(),
  findGlobal: vi.fn(),
  getSponsors: vi.fn(),
}));

vi.mock('./cms', () => ({ cms: { findMany, findGlobal } }));
vi.mock('./sponsors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sponsors')>()),
  getSponsors,
}));
vi.mock('./campus-map', () => ({ getCampusMapAreas, getCampusMapPoints }));

import {
  getPinState,
  getSignageSnapshot,
  SIGNAGE_TTL_SECONDS,
} from './signage-data';

const docs = (list: unknown[]) => ({
  ok: true,
  value: { docs: list, totalDocs: list.length },
});
const fail = { ok: false, error: { kind: 'network', status: 500 } };
const base = { updatedAt: '', createdAt: '' };

function setup(
  overrides: Record<string, unknown> = {},
  settings: Record<string, unknown> = {},
) {
  const byCollection: Record<string, unknown> = {
    signage_slides: docs([]),
    telops: docs([]),
    lost_items: docs([]),
    stages: docs([]),
    performance_slots: docs([]),
    ...overrides,
  };
  findMany.mockImplementation(async (c: string) => byCollection[c]);
  findGlobal.mockImplementation(async (slug: string) =>
    slug === 'signage_settings'
      ? { ok: true, value: { pinned_slide: null, ...settings } }
      : {
          ok: true,
          value: {
            event_days: [
              {
                start_at: '2026-11-14T10:00:00+09:00',
                end_at: '2026-11-14T17:00:00+09:00',
              },
            ],
          },
        },
  );
  getSponsors.mockResolvedValue({
    ok: true,
    value: {
      ad: [{ id: 1, name: 'A社', logoId: '5', url: null, tier: 'planA' }],
      local: [{ id: 1, name: 'A社', logoId: '5', url: null, tier: 'planA' }],
      vendor: [],
      other: [{ id: 2, name: 'B社', logoId: null, url: null, tier: null }],
    },
  });
  getCampusMapAreas.mockResolvedValue({ kind: 'loaded', value: [] });
  getCampusMapPoints.mockResolvedValue([]);
}

const slide = (id: number, extra = {}) => ({
  id,
  kind: 'layout',
  title: `s${id}`,
  layout: 'title-content',
  tone: 'alert',
  animated: false,
  subtext: null,
  content1_html: '<p>a</p>',
  content2_html: null,
  duration_seconds: 12,
  ...base,
  ...extra,
});

beforeEach(() => vi.clearAllMocks());

describe('getSignageSnapshot', () => {
  it('スライドとテロップは取得した並び順のまま返し、_order 昇順で取得する', async () => {
    setup({
      signage_slides: docs([slide(4), slide(1), slide(2), slide(3)]),
      telops: docs([
        {
          id: 9,
          audience: 'visitor',
          target: 'ご来場のみなさまへ',
          body: 'x',
          ...base,
        },
        {
          id: 8,
          audience: 'group',
          target: '出店団体へ',
          body: 'y',
          ...base,
        },
        {
          id: 7,
          audience: 'visitor',
          target: 'ご来場のみなさまへ',
          body: 'z',
          ...base,
        },
      ]),
    });
    const r = await getSignageSnapshot();
    if (!r.ok) throw new Error('failed');
    for (const c of ['signage_slides', 'telops']) {
      expect(findMany).toHaveBeenCalledWith(
        c,
        expect.objectContaining({ sort: ['_order'] }),
        expect.anything(),
      );
    }
    expect(r.value.slides.map((s) => s.id)).toEqual([4, 1, 2, 3]);
    expect(r.value.telops.map((t) => t.id)).toEqual([9, 8, 7]);
    expect(r.value.telops[1]).toMatchObject({
      audience: 'group',
      target: '出店団体へ',
    });
  });

  it('レイアウトスライドを表示用の型へ正規化する', async () => {
    setup({ signage_slides: docs([slide(1)]) });
    const r = await getSignageSnapshot();
    if (!r.ok) throw new Error('failed');
    expect(r.value.slides[0]).toEqual({
      id: 1,
      kind: 'layout',
      durationSec: 12,
      layout: 'title-content',
      tone: 'alert',
      animated: false,
      title: 's1',
      subtext: null,
      content1Html: '<p>a</p>',
      content2Html: '',
    });
  });

  it('種別 parking のスライドは巡回に入れない', async () => {
    setup({
      signage_slides: docs([slide(1), slide(2, { kind: 'parking' })]),
    });
    const r = await getSignageSnapshot();
    if (!r.ok) throw new Error('failed');
    expect(r.value.slides.map((s) => s.id)).toEqual([1]);
  });

  it('固定表示スライドのIDと、応答直前のサーバー時刻を返す', async () => {
    setup({}, { pinned_slide: 7 });
    const before = Date.now();
    const r = await getSignageSnapshot();
    if (!r.ok) throw new Error('failed');
    expect(r.value.pinnedSlideId).toBe(7);
    expect(Date.parse(r.value.serverNow)).toBeGreaterThanOrEqual(before);
  });

  it('固定表示は展開済みの関連でもIDにし、未設定ならnull', async () => {
    setup({}, { pinned_slide: { id: 9 } });
    const a = await getSignageSnapshot();
    setup();
    const b = await getSignageSnapshot();
    if (!a.ok || !b.ok) throw new Error('failed');
    expect(a.value.pinnedSlideId).toBe(9);
    expect(b.value.pinnedSlideId).toBeNull();
  });

  it('サイネージ設定の取得に失敗したら全体が失敗する', async () => {
    setup();
    findGlobal.mockImplementation(async (slug: string) =>
      slug === 'signage_settings'
        ? fail
        : { ok: true, value: { event_days: [] } },
    );
    expect((await getSignageSnapshot()).ok).toBe(false);
  });

  it('画像スライドは画像を添付に変換し、未登録はnull', async () => {
    setup({
      signage_slides: docs([
        slide(1, { kind: 'image', image: { id: 4, filename: 'a.png' } }),
        slide(2, { kind: 'campus_map', image: null }),
      ]),
    });
    const r = await getSignageSnapshot();
    if (!r.ok) throw new Error('failed');
    expect(r.value.slides[0]).toMatchObject({
      kind: 'image',
      image: { id: '4' },
    });
    expect(r.value.slides[1]).toMatchObject({
      kind: 'campus_map',
    });
    expect(r.value.slides[1]).not.toHaveProperty('image');
  });

  it('地図データ(エリアと地点)をスナップショットに含める', async () => {
    setup();
    const area = { id: 3, name: '2号館' };
    const point = { id: 1, kind: 'reception', latitude: 36, longitude: 139 };
    getCampusMapAreas.mockResolvedValue({ kind: 'loaded', value: [area] });
    getCampusMapPoints.mockResolvedValue([point]);
    const r = await getSignageSnapshot();
    if (!r.ok) throw new Error('failed');
    expect(r.value.campusMap).toEqual({ areas: [area], points: [point] });
  });

  it('エリアの取得に失敗しても、スナップショットは地図データ無しで返る', async () => {
    setup();
    getCampusMapAreas.mockResolvedValue({
      kind: 'error',
      error: { kind: 'network', status: 500 },
    });
    const r = await getSignageSnapshot();
    if (!r.ok) throw new Error('failed');
    expect(r.value.campusMap).toBeNull();
  });

  it('地点の取得に失敗したときは、地点を空にして地図データを返す', async () => {
    setup();
    getCampusMapPoints.mockResolvedValue([]);
    const r = await getSignageSnapshot();
    if (!r.ok) throw new Error('failed');
    expect(r.value.campusMap).toEqual({ areas: [], points: [] });
  });

  it('落とし物は拾得時刻の新しい順', async () => {
    setup({
      lost_items: docs([
        {
          id: 1,
          name: 'a',
          found_place: 'p',
          found_at: '2026-11-14T01:00:00Z',
          photo: null,
          ...base,
        },
        {
          id: 2,
          name: 'b',
          found_place: 'p',
          found_at: '2026-11-14T03:00:00Z',
          photo: 7,
          ...base,
        },
      ]),
    });
    const r = await getSignageSnapshot();
    if (!r.ok) throw new Error('failed');
    expect(r.value.lostItems.map((i) => i.id)).toEqual([2, 1]);
    expect(r.value.lostItems[0]).toMatchObject({
      foundPlace: 'p',
      photoId: '7',
    });
  });

  it('協賛は種別重複を畳んで正規化し、TTLと全件指定で取得する', async () => {
    setup();
    const r = await getSignageSnapshot();
    if (!r.ok) throw new Error('failed');
    expect(r.value.sponsors).toEqual([
      { id: 1, name: 'A社', logoId: '5', tier: 'planA' },
      { id: 2, name: 'B社', logoId: null, tier: null },
    ]);
    expect(r.value.eventDays).toHaveLength(1);
    expect(getSponsors).toHaveBeenCalledWith({
      ttlSeconds: SIGNAGE_TTL_SECONDS,
    });
    expect(findMany).toHaveBeenCalledWith(
      'telops',
      expect.objectContaining({ limit: 0 }),
      { ttlSeconds: SIGNAGE_TTL_SECONDS },
    );
  });

  it('版があれば全取得・協賛へ版を渡す', async () => {
    setup();
    await getSignageSnapshot({ version: 123 });
    const opts = { ttlSeconds: SIGNAGE_TTL_SECONDS, version: 123 };
    for (const c of ['signage_slides', 'telops', 'lost_items', 'stages'])
      expect(findMany).toHaveBeenCalledWith(c, expect.anything(), opts);
    expect(findGlobal).toHaveBeenCalledWith('site_settings', {}, opts);
    expect(getSponsors).toHaveBeenCalledWith(opts);
  });

  it('版が無ければ版を渡さない', async () => {
    setup();
    await getSignageSnapshot();
    expect(findMany).toHaveBeenCalledWith('signage_slides', expect.anything(), {
      ttlSeconds: SIGNAGE_TTL_SECONDS,
    });
  });

  it.each([
    ['signage_slides'],
    ['telops'],
    ['lost_items'],
    ['stages'],
    ['performance_slots'],
  ])('%s の取得失敗は全体の失敗', async (collection) => {
    setup({ [collection]: fail });
    expect((await getSignageSnapshot()).ok).toBe(false);
  });

  it('site_settings・協賛の取得失敗は全体の失敗', async () => {
    setup();
    findGlobal.mockResolvedValue(fail);
    expect((await getSignageSnapshot()).ok).toBe(false);
    setup();
    getSponsors.mockResolvedValue({ ok: false });
    expect((await getSignageSnapshot()).ok).toBe(false);
  });
});

describe('getPinState', () => {
  const pinned = (extra = {}) => ({ ...slide(7), enabled: true, ...extra });
  const visible = (...ids: number[]) =>
    docs(ids.map((id) => ({ id, ...base })));

  it('有効な固定スライドを正規化し、設定と表示対象のIDをキャッシュなしで取得する', async () => {
    setup({ signage_slides: visible(3, 7, 5) }, { pinned_slide: pinned() });
    const r = await getPinState();
    if (!r.ok) throw new Error('failed');
    expect(r.value.slide).toMatchObject({ id: 7, title: 's7' });
    expect(r.value.visibleSlideIds).toEqual([3, 7, 5]);
    expect(Number.isNaN(Date.parse(r.value.serverNow))).toBe(false);
    expect(findGlobal).toHaveBeenCalledWith(
      'signage_settings',
      { depth: 2 },
      { ttlSeconds: 0 },
    );
    expect(findMany).toHaveBeenCalledWith(
      'signage_slides',
      {
        limit: 0,
        sort: ['_order'],
        depth: 0,
        select: { id: true, kind: true },
        joins: { groups: false },
      },
      { ttlSeconds: 0 },
    );
  });

  it.each([
    ['未設定', null],
    ['IDのまま(読めない)', 7],
    ['無効', pinnedDisabled()],
    ['表示対象に無い', { ...pinnedDisabled(), enabled: true, id: 99 }],
  ])('%s は slide: null', async (_, ref) => {
    setup({ signage_slides: visible(7) }, { pinned_slide: ref });
    const r = await getPinState();
    if (!r.ok) throw new Error('failed');
    expect(r.value.slide).toBeNull();
  });

  it('種別 parking のスライドは固定されていても固定なしとし、表示対象にも含めない', async () => {
    setup(
      {
        signage_slides: docs([
          { id: 7, kind: 'parking' },
          { id: 3, kind: 'layout' },
        ]),
      },
      { pinned_slide: pinned({ kind: 'parking' }) },
    );
    const r = await getPinState();
    if (!r.ok) throw new Error('failed');
    expect(r.value.slide).toBeNull();
    expect(r.value.visibleSlideIds).toEqual([3]);
  });

  it('設定の取得失敗は失敗を返す', async () => {
    setup();
    findGlobal.mockResolvedValue(fail);
    expect((await getPinState()).ok).toBe(false);
  });

  it('表示対象の取得失敗は失敗を返す', async () => {
    setup({ signage_slides: fail });
    expect((await getPinState()).ok).toBe(false);
  });
});

function pinnedDisabled() {
  return { ...slide(7), enabled: false };
}

describe('getSignageSnapshot の緊急地震速報', () => {
  const group = (extra = {}) => ({
    id: 1,
    name: '緊急地震速報',
    is_quake: true,
    slides: [slide(10), slide(11)],
    quake_slides: {
      warning: slide(10, { enabled: true }),
      calm: slide(11, { enabled: false }),
      evacuate: 12,
      cancelled: null,
    },
    ...base,
    ...extra,
  });

  it('所属のスライドを巡回から除き、有効な対応付けだけ段階のスライドにする', async () => {
    setup({
      signage_slides: docs([slide(1), slide(10), slide(11)]),
      signage_groups: docs([group()]),
    });
    const r = await getSignageSnapshot();
    if (!r.ok) throw new Error('failed');
    expect(r.value.slides.map((s) => s.id)).toEqual([1]);
    expect(r.value.quakeSlides.warning?.id).toBe(10);
    expect(r.value.quakeSlides).toMatchObject({
      calm: null,
      evacuate: null,
      cancelled: null,
    });
  });

  it('グループが無ければ全段階が空で、巡回はそのまま', async () => {
    setup({
      signage_slides: docs([slide(1)]),
      signage_groups: docs([]),
    });
    const r = await getSignageSnapshot();
    if (!r.ok) throw new Error('failed');
    expect(r.value.slides.map((s) => s.id)).toEqual([1]);
    expect(Object.values(r.value.quakeSlides)).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it('グループの取得に失敗してもスナップショットは成功し全段階が空', async () => {
    setup({ signage_slides: docs([slide(1)]), signage_groups: fail });
    const r = await getSignageSnapshot();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.slides.map((s) => s.id)).toEqual([1]);
    expect(Object.values(r.value.quakeSlides).every((s) => s === null)).toBe(
      true,
    );
  });
});

describe('getSignageSnapshot の試験運転', () => {
  const trial = {
    start_at: '2026-11-14T10:00:00+09:00',
    anchored_at: '2026-11-02T12:00:00+09:00',
  };

  it('getSignageSnapshot が trialShiftMs を載せ、serverNow は実時刻のまま', async () => {
    setup({}, { trial_run: trial });
    const r = await getSignageSnapshot();
    if (!r.ok) throw new Error('failed');
    expect(r.value.trialShiftMs).toBe(
      Date.parse(trial.start_at) - Date.parse(trial.anchored_at),
    );
    expect(Math.abs(Date.parse(r.value.serverNow) - Date.now())).toBeLessThan(
      5000,
    );
  });
});
