import { describe, expect, it, vi } from 'vitest';
import {
  isImageSizeName,
  toAssetUrl,
  toCardImageUrl,
  toHeroImage,
  toOriginalImageUrl,
} from './cms-asset-url';

vi.mock('@/env', () => ({
  env: {
    NEXT_PUBLIC_CMS_URL: 'https://cms-dev.example.com',
    NEXT_PUBLIC_CMS_MEDIA_RELAY: '1',
  },
}));

const base = { id: '7', filenameDownload: '', type: null, filesize: null };

describe('中継が有効なとき', () => {
  it('toAssetUrl は同一オリジンの中継パスを返す', () => {
    expect(toAssetUrl('42')).toBe('/cms-media/42/original');
    expect(toAssetUrl('42', 960)).toBe('/cms-media/42/card');
    expect(toAssetUrl('42', 1920)).toBe('/cms-media/42/hero');
    expect(toAssetUrl(null)).toBeNull();
  });

  it('REST の実ファイル URL があっても CMS を直接指さない', () => {
    const image = {
      ...base,
      url: '/api/media/file/a.jpg',
      cardUrl: '/api/media/file/a-960.webp',
      heroUrl: '/api/media/file/a-1920.webp',
    };
    expect(toHeroImage(image)).toEqual({
      src: '/cms-media/7/hero',
      srcSet: '/cms-media/7/card 960w, /cms-media/7/hero 1920w',
    });
    expect(toCardImageUrl(image)).toBe('/cms-media/7/card');
    expect(toOriginalImageUrl(image)).toBe('/cms-media/7/original');
  });

  it('card が無い画像の srcSet は付けない', () => {
    expect(toHeroImage({ ...base, url: '/api/media/file/a.jpg' })).toEqual({
      src: '/cms-media/7/hero',
      srcSet: undefined,
    });
  });
});

describe('isImageSizeName', () => {
  it.each(['original', 'card', 'hero'])('%s を許す', (s) => {
    expect(isImageSizeName(s)).toBe(true);
  });
  it.each(['', 'Card', 'thumbnail', '../x', 'hero/'])('%s を許さない', (s) => {
    expect(isImageSizeName(s)).toBe(false);
  });
});
