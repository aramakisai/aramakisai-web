import { afterEach, describe, expect, it, vi } from 'vitest';

const getCloudflareContext = vi.fn();
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext }));

import { cmsAccessHeaders } from './cms-access';

describe('cmsAccessHeaders', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    getCloudflareContext.mockReset();
  });

  it('Worker の secret があればサービストークンのヘッダを返す', async () => {
    getCloudflareContext.mockReturnValue({
      env: { CMS_ACCESS_CLIENT_ID: 'id', CMS_ACCESS_CLIENT_SECRET: 'sec' },
    });
    expect(await cmsAccessHeaders()).toEqual({
      'CF-Access-Client-Id': 'id',
      'CF-Access-Client-Secret': 'sec',
    });
  });

  it('Worker の外 (ビルド) では process.env から読む', async () => {
    getCloudflareContext.mockImplementation(() => {
      throw new Error('no context');
    });
    vi.stubEnv('CMS_ACCESS_CLIENT_ID', 'bid');
    vi.stubEnv('CMS_ACCESS_CLIENT_SECRET', 'bsec');
    expect(await cmsAccessHeaders()).toEqual({
      'CF-Access-Client-Id': 'bid',
      'CF-Access-Client-Secret': 'bsec',
    });
  });

  it('どちらかが欠けていれば何も付けない (本番・ローカル)', async () => {
    getCloudflareContext.mockReturnValue({
      env: { CMS_ACCESS_CLIENT_ID: 'id' },
    });
    expect(await cmsAccessHeaders()).toBeUndefined();
  });
});
