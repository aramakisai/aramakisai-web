import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildQueryString, cms } from './cms';

vi.mock('@/env', () => ({
  env: { NEXT_PUBLIC_CMS_URL: 'http://localhost:3100' },
}));

describe('buildQueryString', () => {
  it('where をブラケット記法へ展開する', () => {
    expect(
      buildQueryString({
        where: { published_at: { less_than_equal: '2026-01-01' } },
      }),
    ).toBe('where%5Bpublished_at%5D%5Bless_than_equal%5D=2026-01-01');
  });

  it('sort と limit と depth を並べる', () => {
    expect(
      buildQueryString({ sort: ['-published_at'], limit: 0, depth: 2 }),
    ).toBe('sort=-published_at&limit=0&depth=2');
  });

  it('and / or を配列添字付きで展開する', () => {
    expect(
      buildQueryString({
        where: { or: [{ status: { equals: 'published' } }] },
      }),
    ).toBe('where%5Bor%5D%5B0%5D%5Bstatus%5D%5Bequals%5D=published');
  });

  it('条件がなければ空文字を返す', () => {
    expect(buildQueryString({})).toBe('');
  });
});

describe('cms.findMany', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('成功時は docs を返す', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ docs: [{ id: 1 }], totalDocs: 1 }),
      }),
    );
    const result = await cms.findMany('announcements', {});
    expect(result).toEqual({
      ok: true,
      value: { docs: [{ id: 1 }], totalDocs: 1 },
    });
  });

  it('404 は not_found として返す', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue({ ok: false, status: 404, json: async () => ({}) }),
    );
    expect(await cms.findMany('announcements', {})).toEqual({
      ok: false,
      error: { kind: 'not_found' },
    });
  });

  it('403 は unauthorized として返す', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue({ ok: false, status: 403, json: async () => ({}) }),
    );
    expect(await cms.findMany('announcements', {})).toEqual({
      ok: false,
      error: { kind: 'unauthorized' },
    });
  });

  it('通信例外は network として返す', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('boom')));
    expect(await cms.findMany('announcements', {})).toEqual({
      ok: false,
      error: { kind: 'network', status: 0 },
    });
  });
});

describe('cms のサービストークン', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('secret があるとき取得にヘッダを付ける', async () => {
    vi.stubEnv('CMS_ACCESS_CLIENT_ID', 'id');
    vi.stubEnv('CMS_ACCESS_CLIENT_SECRET', 'sec');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: 1 }),
    });
    vi.stubGlobal('fetch', fetchMock);
    await cms.findGlobal('site_settings');
    expect(fetchMock.mock.calls[0][1].headers).toEqual({
      'CF-Access-Client-Id': 'id',
      'CF-Access-Client-Secret': 'sec',
    });
  });
});

describe('cms.findGlobal', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('globals パスを叩く', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: 1 }),
    });
    vi.stubGlobal('fetch', fetchMock);
    await cms.findGlobal('site_settings', { depth: 1 });
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://localhost:3100/api/globals/site_settings?depth=1',
    );
  });

  it('depth 未指定の site_settings は depth=1 を付ける', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: 1 }),
    });
    vi.stubGlobal('fetch', fetchMock);
    await cms.findGlobal('site_settings');
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://localhost:3100/api/globals/site_settings?depth=1',
    );
  });

  it('depth 未指定なら depth=0 を付ける', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: 1 }),
    });
    vi.stubGlobal('fetch', fetchMock);
    await cms.findGlobal('signage_settings');
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://localhost:3100/api/globals/signage_settings?depth=0',
    );
  });
});

describe('cms キャッシュ', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (globalThis as Record<symbol, unknown>)[
      Symbol.for('__cloudflare-context__')
    ];
  });

  const okResponse = () =>
    new Response(JSON.stringify({ docs: [], totalDocs: 0 }), { status: 200 });

  it('caches 未定義ならそのまま fetch する', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal('caches', undefined);
    vi.stubGlobal('fetch', fetchMock);
    expect((await cms.findMany('announcements', {})).ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('caches.default が無ければそのまま fetch する', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal('caches', {});
    vi.stubGlobal('fetch', fetchMock);
    expect((await cms.findMany('announcements', {})).ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ttlSeconds 0 はキャッシュを参照も保存もせず no-store で取得する', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    const match = vi.fn();
    const put = vi.fn();
    vi.stubGlobal('caches', { default: { match, put } });
    vi.stubGlobal('fetch', fetchMock);
    await cms.findGlobal('signage_settings', {}, { ttlSeconds: 0 });
    expect(match).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(expect.any(String), {
      cache: 'no-store',
    });
  });

  it('ヒット時は fetch せずキャッシュを返す', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('caches', {
      default: { match: vi.fn().mockResolvedValue(okResponse()), put: vi.fn() },
    });
    vi.stubGlobal('fetch', fetchMock);
    expect((await cms.findMany('announcements', {})).ok).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ミスの 2xx は s-maxage=60 付きで put する', async () => {
    const put = vi.fn().mockResolvedValue(undefined);
    const waitUntil = vi.fn();
    vi.stubGlobal('caches', {
      default: { match: vi.fn().mockResolvedValue(undefined), put },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okResponse()));
    (globalThis as Record<symbol, unknown>)[
      Symbol.for('__cloudflare-context__')
    ] = { ctx: { waitUntil } };
    const result = await cms.findMany('announcements', {});
    expect(result.ok).toBe(true);
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][1].headers.get('Cache-Control')).toBe(
      's-maxage=60',
    );
    expect(waitUntil).toHaveBeenCalledTimes(1);
  });

  it('ttlSeconds 指定時はその TTL で put し、既定 TTL とキーを共有しない', async () => {
    const put = vi.fn().mockResolvedValue(undefined);
    const match = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('caches', { default: { match, put } });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => okResponse()),
    );
    (globalThis as Record<symbol, unknown>)[
      Symbol.for('__cloudflare-context__')
    ] = { ctx: { waitUntil: vi.fn() } };
    await cms.findMany('announcements', {}, { ttlSeconds: 20 });
    await cms.findMany('announcements', {});
    expect(put.mock.calls[0][1].headers.get('Cache-Control')).toBe(
      's-maxage=20',
    );
    expect(put.mock.calls[1][1].headers.get('Cache-Control')).toBe(
      's-maxage=60',
    );
    expect(match.mock.calls[0][0].url).not.toBe(match.mock.calls[1][0].url);
  });

  it('findGlobal も ttlSeconds 指定時はその TTL で put する', async () => {
    const put = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('caches', {
      default: { match: vi.fn().mockResolvedValue(undefined), put },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => okResponse()),
    );
    (globalThis as Record<symbol, unknown>)[
      Symbol.for('__cloudflare-context__')
    ] = { ctx: { waitUntil: vi.fn() } };
    await cms.findGlobal('site_settings', {}, { ttlSeconds: 15 });
    await cms.findGlobal('site_settings');
    expect(put.mock.calls[0][1].headers.get('Cache-Control')).toBe(
      's-maxage=15',
    );
    expect(put.mock.calls[1][1].headers.get('Cache-Control')).toBe(
      's-maxage=60',
    );
  });

  it('非 2xx は put しない', async () => {
    const put = vi.fn();
    vi.stubGlobal('caches', {
      default: { match: vi.fn().mockResolvedValue(undefined), put },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('x', { status: 500 })),
    );
    const result = await cms.findMany('announcements', {});
    expect(result).toEqual({
      ok: false,
      error: { kind: 'network', status: 500 },
    });
    expect(put).not.toHaveBeenCalled();
  });
});

describe('cms version', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (globalThis as Record<symbol, unknown>)[
      Symbol.for('__cloudflare-context__')
    ];
  });

  const okResponse = (body = { docs: [], totalDocs: 0 }) =>
    new Response(JSON.stringify(body), { status: 200 });
  const opts = { ttlSeconds: 15, version: 123 };

  it('版付きのキーがあればそれを返し、CMS へも通常のキーへも行かない', async () => {
    const fetchMock = vi.fn();
    const match = vi
      .fn()
      .mockImplementation(async (req: Request) =>
        req.url.includes('__v=123')
          ? okResponse({ docs: [{ id: 1 }] } as never)
          : undefined,
      );
    vi.stubGlobal('caches', { default: { match, put: vi.fn() } });
    vi.stubGlobal('fetch', fetchMock);
    const r = await cms.findMany('signage_slides', {}, opts);
    expect(r.ok && r.value.docs).toEqual([{ id: 1 }]);
    expect(match).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('無ければ CMS から取得し、版付きのキーだけに TTL つきで保存する', async () => {
    const put = vi.fn().mockResolvedValue(undefined);
    const match = vi.fn().mockResolvedValue(undefined);
    const fetchMock = vi.fn().mockImplementation(async () => okResponse());
    vi.stubGlobal('caches', { default: { match, put } });
    vi.stubGlobal('fetch', fetchMock);
    (globalThis as Record<symbol, unknown>)[
      Symbol.for('__cloudflare-context__')
    ] = { ctx: { waitUntil: vi.fn() } };
    await cms.findMany('signage_slides', {}, opts);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(
      put.mock.calls.map(([k, res]) => [
        k.url,
        res.headers.get('Cache-Control'),
      ]),
    ).toEqual([[expect.stringContaining('__v=123'), 's-maxage=15']]);
    expect(match.mock.calls.map(([k]) => k.url).join()).not.toContain(
      '__cache_ttl',
    );
  });
});

describe('buildQueryString select', () => {
  it('select をブラケット記法へ展開する', () => {
    expect(buildQueryString({ select: { id: true } })).toBe(
      'select%5Bid%5D=true',
    );
  });

  it('入れ子の select を展開する', () => {
    expect(
      buildQueryString({ select: { sizes: { card: { url: true } } } }),
    ).toBe('select%5Bsizes%5D%5Bcard%5D%5Burl%5D=true');
  });
});

describe('buildQueryString joins / pagination', () => {
  it('joins をパス指定のブラケット記法へ、pagination=false をそのまま展開する', () => {
    expect(
      buildQueryString({
        joins: { 'stage.performance_slots': false },
        pagination: false,
      }),
    ).toBe('joins%5Bstage.performance_slots%5D=false&pagination=false');
  });
});

describe('同一引数の取得の重複排除', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('同じ global を続けて取得しても fetch は 1 回', async () => {
    const fetchMock = vi.fn(async () => Response.json({ name: 'x' }));
    vi.stubGlobal('fetch', fetchMock);
    const { cache } = await import('react');
    // React.cache は React Server 環境でのみ有効。非対応環境では検証できないので飛ばす
    let calls = 0;
    const probe = cache(() => ++calls);
    probe();
    probe();
    if (calls === 2) return;

    await Promise.all([
      cms.findGlobal('site_settings'),
      cms.findGlobal('site_settings'),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('cms.findGlobal の timeoutMs / retained', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('timeoutMs を超えて応答が無ければ network エラーで返す', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal));
          }),
      ),
    );
    const result = await cms.findGlobal('navigation', {}, { timeoutMs: 10 });
    expect(result).toEqual({
      ok: false,
      error: { kind: 'network', status: 0 },
    });
  });

  it('retained: read は Cache API が無ければ not_found を返し、fetch しない', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const result = await cms.findGlobal('navigation', {}, { retained: 'read' });
    expect(result).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('cms edge オプション', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('edge: true で __edge=1 を末尾に付け、未指定では付けない', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ docs: [], totalDocs: 0 }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    await cms.findMany('stages', { limit: 0 }, { edge: true });
    await cms.findMany('performance_slots', {});
    await cms.findGlobal('site_settings', {}, { edge: true });
    const urls = fetchMock.mock.calls.map((c) => c[0] as string);
    expect(urls[0]).toBe('http://localhost:3100/api/stages?limit=0&__edge=1');
    expect(urls[1]).toBe('http://localhost:3100/api/performance_slots');
    expect(urls[2]).toBe(
      'http://localhost:3100/api/globals/site_settings?depth=1&__edge=1',
    );
  });
});
