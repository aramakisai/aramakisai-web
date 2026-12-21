import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const envMock = vi.hoisted(() => ({
  NEXT_PUBLIC_CMS_URL: 'https://cms-dev.example.com',
  NEXT_PUBLIC_CMS_MEDIA_RELAY: '1' as string | undefined,
}));
vi.mock('@/env', () => ({ env: envMock }));
vi.mock('@/lib/cms-access', () => ({
  cmsAccessHeaders: vi.fn(async () => ({
    'CF-Access-Client-Id': 'test-id',
    'CF-Access-Client-Secret': 'test-secret',
  })),
}));

import { GET } from './route';

const CMS = 'https://cms-dev.example.com';
const fetchMock = vi.fn<typeof fetch>();

function call(id: string, size: string, init?: RequestInit) {
  return GET(
    new Request(`https://preview.example.com/cms-media/${id}/${size}`, init),
    {
      params: Promise.resolve({ id, size }),
    },
  );
}

function redirect(location: string, status = 302) {
  return new Response(null, { status, headers: { location } });
}

beforeEach(() => {
  envMock.NEXT_PUBLIC_CMS_MEDIA_RELAY = '1';
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('GET /cms-media/[id]/[size]', () => {
  it('serve → 実ファイルの順に辿り、サービストークン付きで本文を返す', async () => {
    fetchMock
      .mockResolvedValueOnce(redirect(`${CMS}/api/media/file/a.webp`))
      .mockResolvedValueOnce(
        new Response('IMG', {
          status: 200,
          headers: {
            'content-type': 'image/webp',
            'cache-control': 'public, max-age=60',
            etag: '"x"',
            'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT',
            'content-length': '3',
          },
        }),
      );

    const res = await call('42', 'card');

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('IMG');
    expect(res.headers.get('content-type')).toBe('image/webp');
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    expect(res.headers.get('etag')).toBe('"x"');
    expect(res.headers.get('last-modified')).toBeTruthy();
    expect(res.headers.get('content-length')).toBe('3');
    expect(fetchMock.mock.calls.map(([u]) => String(u))).toEqual([
      `${CMS}/api/media/serve/42/card`,
      `${CMS}/api/media/file/a.webp`,
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.redirect).toBe('manual');
      expect(new Headers(init?.headers).get('cf-access-client-id')).toBe(
        'test-id',
      );
    }
  });

  it('相対 Location は CMS 起点で解決して追う', async () => {
    fetchMock
      .mockResolvedValueOnce(redirect('/api/media/file/a.webp'))
      .mockResolvedValueOnce(new Response('IMG'));
    const res = await call('42', 'original');
    expect(res.status).toBe(200);
    expect(String(fetchMock.mock.calls[1][0])).toBe(
      `${CMS}/api/media/file/a.webp`,
    );
  });

  it('別オリジンへの転送は追わず、トークンも送らず 502', async () => {
    fetchMock.mockResolvedValueOnce(
      redirect('https://evil.example.org/login?x=1'),
    );
    const res = await call('42', 'card');
    expect(res.status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('同一オリジンでも 2 回目の転送は追わず 502', async () => {
    fetchMock
      .mockResolvedValueOnce(redirect(`${CMS}/api/media/file/a.webp`))
      .mockResolvedValueOnce(redirect(`${CMS}/api/media/file/b.webp`));
    const res = await call('42', 'card');
    expect(res.status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('ブラウザの Cookie・Authorization は CMS へ送らない', async () => {
    fetchMock
      .mockResolvedValueOnce(redirect(`${CMS}/api/media/file/a.webp`))
      .mockResolvedValueOnce(new Response('IMG'));
    await call('42', 'card', {
      headers: { cookie: 'session=secret', authorization: 'Bearer secret' },
    });
    for (const [, init] of fetchMock.mock.calls) {
      const h = new Headers(init?.headers);
      expect(h.get('cookie')).toBeNull();
      expect(h.get('authorization')).toBeNull();
    }
  });

  it('CMS の Set-Cookie など許可外のヘッダは返さない', async () => {
    fetchMock
      .mockResolvedValueOnce(redirect(`${CMS}/api/media/file/a.webp`))
      .mockResolvedValueOnce(
        new Response('IMG', {
          headers: {
            'set-cookie': 'a=b',
            'content-type': 'image/webp',
            'cf-access-jwt-assertion': 'jwt',
            server: 'x',
          },
        }),
      );
    const res = await call('42', 'card');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('cf-access-jwt-assertion')).toBeNull();
    expect(res.headers.get('server')).toBeNull();
    expect(res.headers.get('content-type')).toBe('image/webp');
  });

  it.each([401, 403, 404])(
    'CMS の %i は同じ状態コードを本文なしで返す',
    async (status) => {
      fetchMock.mockResolvedValueOnce(
        new Response('{"errors":["detail"]}', { status }),
      );
      const res = await call('42', 'card');
      expect(res.status).toBe(status);
      expect(await res.text()).toBe('');
    },
  );

  it('実ファイル側の 404 も引き継ぐ', async () => {
    fetchMock
      .mockResolvedValueOnce(redirect(`${CMS}/api/media/file/a.webp`))
      .mockResolvedValueOnce(new Response('x', { status: 404 }));
    const res = await call('42', 'card');
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('');
  });

  it('CMS の 5xx と取得失敗は 502', async () => {
    fetchMock.mockResolvedValueOnce(new Response('x', { status: 500 }));
    expect((await call('42', 'card')).status).toBe(502);
    fetchMock.mockRejectedValueOnce(new Error('down'));
    expect((await call('42', 'card')).status).toBe(502);
  });

  it.each([
    ['abc', 'card'],
    ['4x', 'card'],
    ['../etc', 'card'],
    ['', 'card'],
    ['-1', 'card'],
    ['1234567890123456789012', 'card'],
    ['42', 'thumbnail'],
    ['42', 'Card'],
    ['42', '..%2Fx'],
    ['42', ''],
  ])('不正な id=%j size=%j は CMS に問い合わせず 404', async (id, size) => {
    const res = await call(id, size);
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([undefined, '', '0'])(
    '中継が無効 (%j) のビルドでは常に 404 で CMS に問い合わせない',
    async (flag) => {
      envMock.NEXT_PUBLIC_CMS_MEDIA_RELAY = flag;
      const res = await call('42', 'card');
      expect(res.status).toBe(404);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});
