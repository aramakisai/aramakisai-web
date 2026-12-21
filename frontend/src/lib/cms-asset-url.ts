import { env } from '@/env';
import type { Attachment } from './home-page-types';

/** CMS が生成する派生サイズ。幅は cms/src/collections/media.ts の IMAGE_SIZES と一致させる。 */
const GENERATED_SIZES = [
  { name: 'card', width: 960 },
  { name: 'hero', width: 1920 },
] as const;

export type ImageSizeName =
  (typeof GENERATED_SIZES)[number]['name'] | 'original';

const IMAGE_SIZE_NAMES: readonly string[] = [
  ...GENERATED_SIZES.map((size) => size.name),
  'original',
];

export function isImageSizeName(value: string): value is ImageSizeName {
  return IMAGE_SIZE_NAMES.includes(value);
}

/**
 * ステージング CMS は Cloudflare Access の背後にあり、ブラウザが直接読むと
 * ログインへ 302 されて画像が出ない。有効なビルドでは同一オリジンの中継経由にする。
 */
const isRelayEnabled = () => env.NEXT_PUBLIC_CMS_MEDIA_RELAY === '1';

export function pickImageSize(width?: number): ImageSizeName {
  if (!width) return 'original';
  const fit = GENERATED_SIZES.find((size) => size.width >= width);
  return fit?.name ?? GENERATED_SIZES[GENERATED_SIZES.length - 1].name;
}

/**
 * 配信時変換を行わないため、URL はサイズ名までを指す。
 * 実ファイルへの解決は CMS 側の serve エンドポイントが担う。
 */
export function toAssetUrl(
  fileId: string | null,
  width?: number,
): string | null {
  if (!fileId) return null;
  if (isRelayEnabled()) return `/cms-media/${fileId}/${pickImageSize(width)}`;
  return `${env.NEXT_PUBLIC_CMS_URL}/api/media/serve/${fileId}/${pickImageSize(width)}`;
}

export type ImageUrls = Pick<Attachment, 'id' | 'url' | 'cardUrl' | 'heroUrl'>;

const toAbsolute = (url: string) =>
  url.startsWith('/') ? `${env.NEXT_PUBLIC_CMS_URL}${url}` : url;

/**
 * REST が返す実ファイル URL を直接使い、serve エンドポイントの 302 を避ける。
 * depth が効かず ID しか無い場合は serve URL にフォールバックする。
 */
export function toHeroImage(image: ImageUrls): {
  src: string;
  srcSet?: string;
} | null {
  if (isRelayEnabled()) {
    return {
      src: toAssetUrl(image.id, 1920)!,
      srcSet: image.cardUrl
        ? `${toAssetUrl(image.id, 960)} 960w, ${toAssetUrl(image.id, 1920)} 1920w`
        : undefined,
    };
  }
  const src = image.heroUrl ?? image.url;
  if (!src) {
    const fallback = toAssetUrl(image.id, 1920);
    return fallback ? { src: fallback } : null;
  }
  // 原本が 960 未満だと card が生成されず、1 候補の w 記述子は意味を持たない
  const srcSet = image.cardUrl
    ? `${toAbsolute(image.cardUrl)} 960w, ${toAbsolute(src)} 1920w`
    : undefined;
  return { src: toAbsolute(src), srcSet };
}

/** 原本の実ファイル URL。ID のみで url が無いときは serve URL にフォールバックする */
export function toOriginalImageUrl(image: ImageUrls): string | null {
  if (isRelayEnabled()) return toAssetUrl(image.id);
  return image.url ? toAbsolute(image.url) : toAssetUrl(image.id);
}

/** toHeroImage と同様に実ファイル URL を直接使う。card が無い (原本が 960 未満) 場合は原本を使う */
export function toCardImageUrl(image: ImageUrls): string | null {
  if (isRelayEnabled()) return toAssetUrl(image.id, 960);
  const src = image.cardUrl ?? image.url;
  return src ? toAbsolute(src) : toAssetUrl(image.id, 960);
}
