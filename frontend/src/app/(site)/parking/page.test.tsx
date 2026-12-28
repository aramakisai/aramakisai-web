import { readFileSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ParkingPage, { generateMetadata } from './page';
import { cms } from '@/lib/cms';

vi.mock('@/lib/cms', () => ({ cms: { findMany: vi.fn() } }));

vi.mock('@/lib/site-metadata', () => ({
  getSiteMetadata: vi.fn(async () => ({
    siteTitle: '荒牧祭',
    description: '荒牧祭公式サイト',
    ogImageUrl: null,
    festival: null,
  })),
}));

vi.mock('@/env', () => ({
  env: { NEXT_PUBLIC_SITE_URL: 'https://aramakisai.example.com' },
}));

const findMany = vi.mocked(cms.findMany);

function mockLots(...names: string[]) {
  findMany.mockResolvedValue({
    ok: true,
    value: {
      docs: names.map((name, i) => ({ id: i + 1, name })),
      totalDocs: names.length,
    },
  } as never);
}

describe('ParkingPage', () => {
  beforeEach(() => findMany.mockReset());

  it('駐車場名と「非公開」を CMS の並び順で表示する', async () => {
    mockLots('正門前駐車場', '北駐車場');

    render(await ParkingPage());

    expect(
      screen.getByRole('heading', { name: '駐車場空き情報', level: 1 }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(
      ['非公開正門前駐車場', '非公開北駐車場'],
    );
    expect(findMany).toHaveBeenCalledExactlyOnceWith('parking_lots', {
      sort: ['_order'],
      limit: 0,
      depth: 0,
      select: { name: true, _order: true },
    });
  });

  it('0 件のときは情報が無い旨を表示する', async () => {
    mockLots();

    render(await ParkingPage());

    expect(screen.getByText('駐車場の情報はありません')).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('取得失敗時はエラー表示で描画する', async () => {
    findMany.mockResolvedValue({
      ok: false,
      error: { kind: 'network', status: 0 },
    });

    render(await ParkingPage());

    expect(screen.getByText('最新の情報を取得できません')).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('クライアント処理を持たず /api/parking を呼ばない', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    mockLots('正門前駐車場');

    render(await ParkingPage());

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(readFileSync('src/app/(site)/parking/page.tsx', 'utf8')).not.toMatch(
      /use client|\/api\/parking/,
    );
  });

  it('メタデータにタイトルと canonical を設定する', async () => {
    const meta = await generateMetadata();

    expect(meta.title).toBe('駐車場空き情報');
    expect(meta.alternates?.canonical).toContain('/parking');
  });
});
