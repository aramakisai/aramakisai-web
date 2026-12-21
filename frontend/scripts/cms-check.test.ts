import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkCmsReachable, cmsAccessHeadersFromEnv } from './cms-check';

describe('cmsAccessHeadersFromEnv', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('サービストークンの env があればヘッダにする', () => {
    vi.stubEnv('CMS_ACCESS_CLIENT_ID', 'id');
    vi.stubEnv('CMS_ACCESS_CLIENT_SECRET', 'sec');
    expect(cmsAccessHeadersFromEnv()).toEqual({
      'CF-Access-Client-Id': 'id',
      'CF-Access-Client-Secret': 'sec',
    });
  });

  it('無ければ空', () => {
    vi.stubEnv('CMS_ACCESS_CLIENT_ID', '');
    vi.stubEnv('CMS_ACCESS_CLIENT_SECRET', '');
    expect(cmsAccessHeadersFromEnv()).toEqual({});
  });

  it('reachability の取得にヘッダを付ける', async () => {
    vi.stubEnv('CMS_ACCESS_CLIENT_ID', 'id');
    vi.stubEnv('CMS_ACCESS_CLIENT_SECRET', 'sec');
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null));
    await checkCmsReachable('http://cms', 'c', fetchImpl);
    expect(fetchImpl.mock.calls[0][1].headers).toMatchObject({
      'CF-Access-Client-Id': 'id',
    });
  });
});

describe('checkCmsReachable', () => {
  it('returns ok on successful 2xx response', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 200 }));
    const result = await checkCmsReachable(
      'http://cms',
      'test_collection',
      fetchImpl,
    );
    expect(result).toEqual({ status: 'ok' });
    expect(fetchImpl.mock.calls[0][0]).toBe(
      'http://cms/api/test_collection?limit=1',
    );
  });

  it('returns cms-dependency-error on HTTP error (e.g. 403, 500)', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        new Response(null, { status: 403, statusText: 'Forbidden' }),
      );
    const result = await checkCmsReachable(
      'http://cms',
      'test_collection',
      fetchImpl,
    );
    expect(result).toEqual({
      status: 'cms-dependency-error',
      detail: 'HTTP error: 403 Forbidden',
    });
  });

  it('returns cms-dependency-error on network exception', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('fetch failed'));
    const result = await checkCmsReachable(
      'http://cms',
      'test_collection',
      fetchImpl,
    );
    expect(result).toEqual({
      status: 'cms-dependency-error',
      detail: 'Network error: fetch failed',
    });
  });
});
