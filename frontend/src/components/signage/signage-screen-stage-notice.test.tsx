// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/cms', () => ({ cms: {} }));
vi.mock('@/env', () => ({
  env: {
    NEXT_PUBLIC_CMS_URL: 'http://localhost:3100',
    NEXT_PUBLIC_SITE_URL: 'https://example.test',
  },
}));
vi.mock('qrcode', () => ({
  default: { toString: vi.fn(async () => '<svg/>') },
}));

import type { SignageSlide, SignageSnapshot } from '@/lib/signage';
import type { SignageChannelState } from '@/lib/use-signage-channel';
import { SignageScreen } from './signage-screen';

let channel: SignageChannelState = {
  pin: undefined,
  snapshotVersion: undefined,
  latest: {},
};
vi.mock('@/lib/use-signage-channel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/use-signage-channel')>()),
  useSignageChannel: () => channel,
}));

let size = { width: 1920, height: 1080 };

beforeEach(() => {
  vi.useFakeTimers();
  size = { width: 1920, height: 1080 };
  channel = { pin: undefined, snapshotVersion: undefined, latest: {} };
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(
    () => size.width,
  );
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(
    () => size.height,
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

describe('ステージ開始告知の組み込み', () => {
  const NOW = '2026-11-14T00:00:00Z';
  const slide: SignageSlide = {
    id: 1,
    durationSec: 10,
    kind: 'layout',
    layout: 'title',
    tone: 'normal',
    animated: false,
    title: 't',
    subtext: null,
    content1Html: '',
    content2Html: '',
  };
  const snap = (pinnedSlideId: number | null) =>
    ({
      serverNow: NOW,
      pinnedSlideId,
      eventDays: [],
      slides: [slide],
      quakeSlides: {},
      telops: [
        { id: 9, audience: 'visitor', target: '全体', body: 'CMSのテロップ' },
      ],
      timetable: {
        days: [],
        stages: [{ id: 1, name: 'メインステージ' }],
        performances: [
          {
            id: 1,
            stageId: 1,
            slot: {
              dateKey: '2026-11-14',
              startAt: '2026-11-14T00:02:00Z',
              endAt: '2026-11-14T00:30:00Z',
            },
            name: '吹奏楽部',
            href: null,
          },
        ],
      },
      sponsors: [],
      lostItems: [],
      campusMap: null,
      parking: { isEventDay: false, fetchedAt: '', lots: [] },
    }) as unknown as SignageSnapshot;
  const NOTICE_TELOP = 'まもなく吹奏楽部が始まります';
  const screen = (s: SignageSnapshot) => (
    <SignageScreen initial={s} renderedAt={NOW} />
  );
  // 告知の層自身の文字(まもなく/出演名/が始まります)は数えない
  const count = (c: HTMLElement, text: string) => {
    const clone = c.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('[data-stage-notice]').forEach((e) => e.remove());
    return clone.textContent!.split(text).length - 1;
  };
  const hasNotice = (c: HTMLElement) =>
    c.querySelector('[data-stage-notice]') !== null;

  beforeEach(() => {
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { status: 'loaded', ready: Promise.resolve() },
    });
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  it('開始3分前に入った出演枠があればメインに告知を出す', () => {
    const { container } = render(screen(snap(null)));
    expect(hasNotice(container)).toBe(true);
  });

  it('固定表示中は告知を出さない', () => {
    const { container } = render(screen(snap(1)));
    expect(hasNotice(container)).toBe(false);
  });

  it('告知中も通常の画面のテロップはCMSのままで、告知の文面は出ない', () => {
    const { container } = render(screen(snap(null)));
    expect(count(container, 'CMSのテロップ')).toBe(1);
    expect(count(container, NOTICE_TELOP)).toBe(0);
  });

  it('地震速報のオーバーレイは告知の層より後ろの子になる', () => {
    channel = {
      ...channel,
      latest: {
        quake: {
          kind: 'broadcast',
          feature: 'quake',
          payload: {
            active: true,
            stage: 'warning',
            training: false,
            source: 'p2p',
            startedAt: NOW,
            updatedAt: NOW,
            observation: null,
          },
          expiresAt: null,
          sentAt: NOW,
        },
      } as unknown as SignageChannelState['latest'],
    };
    const { container } = render(screen(snap(null)));
    const kids = Array.from(
      container.querySelector('.signage-canvas')!.children,
    );
    const notice = kids.findIndex((k) =>
      k.contains(container.querySelector('[data-stage-notice]')),
    );
    const quake = kids.findIndex((k) => k.hasAttribute('data-quake-overlay'));
    expect(notice).toBeGreaterThan(-1);
    expect(quake).toBe(kids.length - 1);
    expect(quake).toBeGreaterThan(notice);
  });
});
