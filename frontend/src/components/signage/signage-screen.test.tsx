// @vitest-environment jsdom
import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/cms', () => ({ cms: {} }));
vi.mock('@/env', () => ({
  env: {
    NEXT_PUBLIC_CMS_URL: 'http://localhost:3100',
    NEXT_PUBLIC_SITE_URL: 'https://example.test',
  },
}));

import type { BusRealtime } from '@/lib/use-bus-realtime';
import type { SignageSnapshot } from '@/lib/signage';
import type { SignageChannelState } from '@/lib/use-signage-channel';
import { SignageScreen } from './signage-screen';

const CHANNEL_IDLE: SignageChannelState = {
  pin: undefined,
  snapshotVersion: undefined,
  latest: {},
};
let channel: SignageChannelState = CHANNEL_IDLE;
const correctedNow = vi.hoisted(() => vi.fn());
vi.mock('@/lib/signage-time', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/signage-time')>();
  return {
    ...actual,
    useCorrectedNow: (...args: Parameters<typeof actual.useCorrectedNow>) => {
      correctedNow(...args);
      return actual.useCorrectedNow(...args);
    },
  };
});
vi.mock('@/lib/use-signage-channel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/use-signage-channel')>()),
  useSignageChannel: () => channel,
}));

let busRealtime: BusRealtime | null = null;
vi.mock('@/lib/use-bus-realtime', () => ({
  useBusRealtime: () => busRealtime,
}));
vi.mock('@/data/bus-timetable.json', () => ({
  default: {
    fetchedAt: '2026-10-30T10:30:00.000Z',
    versions: [
      {
        version: 'test',
        validFrom: '2000-01-01',
        validTo: '2999-12-31',
        services: [
          {
            id: 's',
            weekdays: [true, true, true, true, true, true, true],
            startDate: '2000-01-01',
            endDate: '2999-12-31',
            added: [],
            removed: [],
          },
        ],
        departures: [
          {
            tripId: 't1',
            serviceId: 's',
            route: '22B',
            destination: '前橋駅',
            via: null,
            direction: 'maebashi',
            stop: 'gunma_univ_aramaki',
            stopSequence: 3,
            time: '09:30',
          },
        ],
      },
    ],
  },
}));

let viewport = { width: 500, height: 1330 };

describe('SignageScreen', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    viewport = { width: 500, height: 1330 };
    channel = CHANNEL_IDLE;
    busRealtime = null;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(
      () => viewport.width,
    );
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(
      () => viewport.height,
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 502 })),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('初回取得に失敗しても描画でき、縦型では縦型キャンバスを使う', async () => {
    const { container } = render(
      <SignageScreen initial={null} renderedAt="2026-11-14T00:00:00Z" />,
    );
    const canvas = container.querySelector<HTMLElement>('.signage-canvas')!;
    expect(canvas.style.width).toBe('1080px');
    expect(canvas.style.height).toBe('1920px');
  });

  it('縦長の細いペインでも縦型キャンバスを全体が収まる倍率で中央に置く', () => {
    const { container } = render(
      <SignageScreen initial={null} renderedAt="2026-11-14T00:00:00Z" />,
    );
    const canvas = container.querySelector<HTMLElement>('.signage-canvas')!;
    expect(canvas.dataset.orientation).toBe('portrait');
    expect(canvas.style.transform).toBe(`scale(${500 / 1080})`);
    expect(canvas.style.left).toBe('0px');
    expect(parseFloat(canvas.style.top)).toBeCloseTo(
      (1330 - 1920 * (500 / 1080)) / 2,
    );
  });

  it('横長なら横型キャンバスを使う', () => {
    viewport = { width: 1600, height: 300 };
    const { container } = render(
      <SignageScreen initial={null} renderedAt="2026-11-14T00:00:00Z" />,
    );
    const canvas = container.querySelector<HTMLElement>('.signage-canvas')!;
    expect(canvas.dataset.orientation).toBe('landscape');
    expect(canvas.style.width).toBe('1920px');
    expect(canvas.style.transform).toBe(`scale(${300 / 1080})`);
  });

  it('初回取得に失敗している間は「いまのステージ」見出しを出さない', () => {
    const { container } = render(
      <SignageScreen initial={null} renderedAt="2026-11-14T00:00:00Z" />,
    );
    expect(container.textContent).not.toContain('いまのステージ');
  });

  it('画面をタップしても何も起きない', async () => {
    viewport = { width: 1600, height: 900 };
    const { container } = render(
      <SignageScreen initial={null} renderedAt="2026-11-14T00:00:00Z" />,
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    const root = container.firstElementChild!;
    const before = root.innerHTML;
    fireEvent.pointerDown(root);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(root.innerHTML).toBe(before);
  });

  describe('バス発車案内', () => {
    it('その日の時刻表から方面ごとの次の便を出し、リアルタイム情報の遅れを反映する', () => {
      busRealtime = {
        tripUpdates: new Map([
          ['t1', { tripId: 't1', stopSequence: 3, delaySeconds: 300 }],
        ]),
        vehicles: new Map(),
        generatedAt: Date.parse('2026-11-14T00:00:00Z') / 1000,
        tripUpdatesAt: Date.parse('2026-11-14T00:00:00Z') / 1000,
        vehiclesAt: Date.parse('2026-11-14T00:00:00Z') / 1000,
      };
      const { container } = render(
        <SignageScreen initial={null} renderedAt="2026-11-14T00:00:00Z" />,
      );
      expect(container.textContent).toContain('09:30');
      expect(container.textContent).toContain('約5分遅れ');
      expect(container.textContent).toContain('本日の運行は終了しました');
    });
  });

  describe('緊急地震速報のオーバーレイ', () => {
    const quakeChannel = (payload: unknown): SignageChannelState => ({
      ...CHANNEL_IDLE,
      latest: {
        quake: {
          kind: 'broadcast',
          feature: 'quake',
          payload,
          expiresAt: null,
          sentAt: '2026-11-14T00:00:00Z',
        },
      } as unknown as SignageChannelState['latest'],
    });
    const active = {
      active: true,
      stage: 'warning',
      training: false,
      source: 'p2p',
      startedAt: '2026-11-14T00:00:00Z',
      updatedAt: '2026-11-14T00:00:00Z',
      observation: null,
    };
    const renderScreen = () =>
      render(
        <SignageScreen initial={null} renderedAt="2026-11-14T00:00:00Z" />,
      );

    it('表示中だけ、スナップショットが無くてもキャンバスの最後の子として既定の文言で出す', () => {
      channel = quakeChannel(active);
      const { container } = renderScreen();
      const canvas = container.querySelector<HTMLElement>('.signage-canvas')!;
      const overlay = canvas.lastElementChild as HTMLElement;
      expect(overlay.hasAttribute('data-quake-overlay')).toBe(true);
      expect(overlay.textContent).toContain('頭を守ってください');
    });

    it('解除・形が合わない・未受信では出さない', () => {
      for (const payload of [
        { active: false },
        { ...active, stage: 'unknown' },
        'x',
      ]) {
        channel = quakeChannel(payload);
        const { container, unmount } = renderScreen();
        expect(container.querySelector('[data-quake-overlay]')).toBeNull();
        unmount();
      }
      channel = CHANNEL_IDLE;
      const { container } = renderScreen();
      expect(container.querySelector('[data-quake-overlay]')).toBeNull();
    });
  });

  it('2分ごとに集約APIを読み、失敗しても画面は落ちない', async () => {
    render(<SignageScreen initial={null} renderedAt="2026-11-14T00:00:00Z" />);
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(fetch).toHaveBeenCalledWith('/api/signage', { cache: 'no-store' });
  });

  it('初期スナップショットがあってもマウント直後に1回取得し、往復時間込みの時計に更新する', async () => {
    const initial: SignageSnapshot = {
      fetchedAt: '',
      serverNow: '2026-11-14T00:00:00Z',
      trialShiftMs: null,
      pinnedSlideId: null,
      eventDays: [],
      slides: [],
      quakeSlides: {
        warning: null,
        calm: null,
        evacuate: null,
        cancelled: null,
      },
      telops: [],
      timetable: { days: [], stages: [], performances: [] },
      sponsors: [],
      lostItems: [],
      campusMap: null,
      parking: { isEventDay: false, fetchedAt: '', lots: [] },
    };
    render(<SignageScreen initial={initial} renderedAt={initial.serverNow} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    const urls = vi.mocked(fetch).mock.calls.map(([u]) => u);
    expect(urls.filter((u) => u === '/api/signage')).toHaveLength(1);
  });

  describe('時計のずれ', () => {
    const snap = (serverNow: string): SignageSnapshot => ({
      fetchedAt: '',
      serverNow,
      trialShiftMs: null,
      pinnedSlideId: null,
      eventDays: [],
      slides: [],
      quakeSlides: {
        warning: null,
        calm: null,
        evacuate: null,
        cancelled: null,
      },
      telops: [],
      timetable: { days: [], stages: [], performances: [] },
      sponsors: [],
      lostItems: [],
      campusMap: null,
      parking: { isEventDay: false, fetchedAt: '', lots: [] },
    });
    const lastOffset = () => correctedNow.mock.calls.at(-1)?.[0];

    it('初回の取得前は表示開始時のずれを使う', async () => {
      vi.setSystemTime(Date.parse('2026-11-14T00:00:00Z'));
      render(
        <SignageScreen initial={null} renderedAt="2026-11-14T00:00:03Z" />,
      );
      expect(lastOffset()).toBe(3000);
    });

    it('取得したスナップショットの serverNow でずれを更新し、取得に失敗しても直前のずれを保つ', async () => {
      vi.setSystemTime(Date.parse('2026-11-14T00:00:00Z'));
      vi.mocked(fetch).mockImplementationOnce(
        async () =>
          new Response(JSON.stringify(snap('2026-11-14T00:00:07Z')), {
            status: 200,
          }),
      );
      render(
        <SignageScreen initial={null} renderedAt="2026-11-14T00:00:03Z" />,
      );
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(lastOffset()).toBe(7000);
      await act(() => vi.advanceTimersByTimeAsync(120_000));
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(lastOffset()).toBe(7000);
    });

    it('版付きの取り直しのスナップショットでもずれを更新する', async () => {
      vi.setSystemTime(Date.parse('2026-11-14T00:00:00Z'));
      vi.mocked(fetch).mockImplementation(async (url) => {
        const skew = String(url).includes('?v=') ? 9000 : 1000;
        return new Response(
          JSON.stringify(snap(new Date(Date.now() + skew).toISOString())),
          { status: 200 },
        );
      });
      channel = { ...CHANNEL_IDLE, snapshotVersion: 100 };
      render(
        <SignageScreen initial={null} renderedAt="2026-11-14T00:00:00Z" />,
      );
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(lastOffset()).toBe(1000);
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(lastOffset()).toBe(9000);
    });
  });

  describe('試験運転', () => {
    const REAL = '2026-11-10T00:00:00Z';
    const shiftTo = (iso: string) => Date.parse(iso) - Date.parse(REAL);
    const perfAt = (start: string, end: string) => ({
      id: 1,
      stageId: 1,
      name: 'ライブX',
      projectName: null,
      href: null,
      slot: {
        dateKey: '2026-11-14',
        startAt: new Date(start).toISOString(),
        endAt: new Date(end).toISOString(),
      },
    });
    const trialSnap = (
      trialShiftMs: number | null,
      over: Partial<SignageSnapshot> = {},
    ): SignageSnapshot => ({
      fetchedAt: '',
      serverNow: REAL,
      trialShiftMs,
      pinnedSlideId: null,
      eventDays: [],
      slides: [],
      quakeSlides: {
        warning: null,
        calm: null,
        evacuate: null,
        cancelled: null,
      },
      telops: [],
      timetable: {
        days: [],
        stages: [{ id: 1, name: 'ステージA' }],
        performances: [
          perfAt('2026-11-14T10:00:00+09:00', '2026-11-14T13:00:00+09:00'),
        ],
      },
      sponsors: [],
      lostItems: [],
      campusMap: null,
      parking: { isEventDay: false, fetchedAt: '', lots: [] },
      ...over,
    });
    const renderTrial = (snap: SignageSnapshot) => {
      vi.setSystemTime(Date.parse(REAL));
      return render(
        <SignageScreen initial={snap} renderedAt={snap.serverNow} />,
      );
    };
    const offsets = () => correctedNow.mock.calls.map(([o]) => o);

    it('試験中は、開催日前でもタイムテーブルスライドが巡回に入る', async () => {
      const { container } = renderTrial(
        trialSnap(shiftTo('2026-11-14T12:00:00+09:00'), {
          slides: [{ id: 1, kind: 'timetable', durationSec: 10 }],
        }),
      );
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(container.querySelector('.signage-main')?.textContent).toContain(
        'タイムテーブル',
      );
    });

    it('試験中でなければ、開催日前のタイムテーブルスライドは巡回に入らない', async () => {
      const { container } = renderTrial(
        trialSnap(null, {
          slides: [{ id: 1, kind: 'timetable', durationSec: 10 }],
        }),
      );
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(
        container.querySelector('.signage-main')?.textContent,
      ).not.toContain('タイムテーブル');
    });

    it('出演枠の開始通知は試験時刻で出る', async () => {
      const { container } = renderTrial(
        trialSnap(shiftTo('2026-11-14T09:58:00+09:00')),
      );
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(container.querySelector('.signage-main')?.textContent).toContain(
        'ライブX',
      );
    });

    it('時計は実時刻用と試験時刻用(ずれ量を足したオフセット)の2本を持つ', () => {
      renderTrial(trialSnap(5_000));
      expect(offsets()).toContain(0);
      expect(offsets()).toContain(5_000);
    });

    it('バスの案内は実時刻のまま(試験時刻では運行終了にならない)', () => {
      const { container } = renderTrial(
        trialSnap(shiftTo('2026-11-10T20:00:00+09:00')),
      );
      expect(container.textContent).toContain('09:30');
      expect(container.textContent).toContain('30分');
    });

    it('「試験中」は試験中だけ、地震速報より後ろの最前面に出る', () => {
      channel = {
        ...CHANNEL_IDLE,
        latest: {
          quake: {
            kind: 'broadcast',
            feature: 'quake',
            payload: {
              active: true,
              stage: 'warning',
              training: false,
              source: 'p2p',
              startedAt: REAL,
              updatedAt: REAL,
              observation: null,
            },
            expiresAt: null,
            sentAt: REAL,
          },
        } as unknown as SignageChannelState['latest'],
      };
      const { container } = renderTrial(trialSnap(1_000));
      const canvas = container.querySelector<HTMLElement>('.signage-canvas')!;
      expect(canvas.lastElementChild?.textContent).toBe('試験中');
    });

    it('試験中でなければ「試験中」を出さない', () => {
      const { container } = renderTrial(trialSnap(null));
      expect(container.textContent).not.toContain('試験中');
    });

    it('ずれ量が届くと再読み込みなしで切り替わり、null で戻る', async () => {
      const responses = [trialSnap(1_000), trialSnap(null)];
      vi.mocked(fetch).mockImplementation(
        async () =>
          new Response(JSON.stringify(responses.shift() ?? trialSnap(null)), {
            status: 200,
          }),
      );
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const { container, rerender } = renderTrial(trialSnap(null));
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(container.textContent).toContain('試験中');
      channel = { ...CHANNEL_IDLE, snapshotVersion: 7 };
      rerender(<SignageScreen initial={trialSnap(null)} renderedAt={REAL} />);
      await act(() => vi.advanceTimersByTimeAsync(10));
      expect(container.textContent).not.toContain('試験中');
    });
  });

  it('固定状態を3秒ごとに確認しない(配信経路で受ける)', async () => {
    render(<SignageScreen initial={null} renderedAt="2026-11-14T00:00:00Z" />);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    const pins = vi
      .mocked(fetch)
      .mock.calls.filter(([u]) => u === '/api/signage/pin');
    expect(pins).toHaveLength(0);
  });

  describe('スナップショットの版', () => {
    const snapshot: SignageSnapshot = {
      fetchedAt: '',
      serverNow: '2026-11-14T00:00:00Z',
      trialShiftMs: null,
      pinnedSlideId: null,
      eventDays: [],
      slides: [],
      quakeSlides: {
        warning: null,
        calm: null,
        evacuate: null,
        cancelled: null,
      },
      telops: [],
      timetable: { days: [], stages: [], performances: [] },
      sponsors: [],
      lostItems: [],
      campusMap: null,
      parking: { isEventDay: false, fetchedAt: '', lots: [] },
    };
    const versioned = () =>
      vi
        .mocked(fetch)
        .mock.calls.map(([u]) => u)
        .filter((u) => String(u).startsWith('/api/signage?v='));

    beforeEach(() => {
      vi.mocked(fetch).mockImplementation(
        async () => new Response(JSON.stringify(snapshot), { status: 200 }),
      );
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
    });

    const renderScreen = () =>
      render(
        <SignageScreen initial={snapshot} renderedAt={snapshot.serverNow} />,
      );

    it('初回の版は乱数の待ちの後に取り直す', async () => {
      channel = { ...CHANNEL_IDLE, snapshotVersion: 100 };
      renderScreen();
      await act(() => vi.advanceTimersByTimeAsync(2_499));
      expect(versioned()).toHaveLength(0);
      await act(() => vi.advanceTimersByTimeAsync(2));
      expect(versioned()).toEqual(['/api/signage?v=100']);
    });

    it('同じ版では取り直さず、版が変われば取り直す', async () => {
      channel = { ...CHANNEL_IDLE, snapshotVersion: 100 };
      const { rerender } = renderScreen();
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      channel = { ...CHANNEL_IDLE, snapshotVersion: 100 };
      rerender(
        <SignageScreen initial={snapshot} renderedAt={snapshot.serverNow} />,
      );
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(versioned()).toHaveLength(1);
      channel = { ...CHANNEL_IDLE, snapshotVersion: 200 };
      rerender(
        <SignageScreen initial={snapshot} renderedAt={snapshot.serverNow} />,
      );
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(versioned()).toEqual(['/api/signage?v=100', '/api/signage?v=200']);
    });

    it('版を受けた後の2分ポーリングも版付きで取る', async () => {
      channel = { ...CHANNEL_IDLE, snapshotVersion: 100 };
      renderScreen();
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      vi.mocked(fetch).mockClear();
      await act(() => vi.advanceTimersByTimeAsync(120_000));
      expect(vi.mocked(fetch).mock.calls.map(([u]) => u)).toEqual([
        '/api/signage?v=100',
      ]);
    });

    it('版が無い間は取り直さない', async () => {
      renderScreen();
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(versioned()).toHaveLength(0);
    });
  });
});
