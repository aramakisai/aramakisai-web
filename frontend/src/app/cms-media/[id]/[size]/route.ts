import { env } from '@/env';
import { cmsAccessHeaders } from '@/lib/cms-access';
import { isImageSizeName } from '@/lib/cms-asset-url';

// serve エンドポイントが ID 以外を受け付けないよう、ここでも数値だけを通す
const ID_PATTERN = /^\d{1,15}$/;
const FORWARDED_HEADERS = [
  'content-type',
  'cache-control',
  'etag',
  'last-modified',
  'content-length',
  'content-disposition',
];
const PASS_THROUGH_STATUSES = new Set([401, 403, 404]);
const notFound = () => new Response(null, { status: 404 });
const badGateway = () => new Response(null, { status: 502 });

const isRedirect = (res: Response) =>
  res.status >= 301 && res.status <= 308 && res.status !== 304;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; size: string }> },
): Promise<Response> {
  if (env.NEXT_PUBLIC_CMS_MEDIA_RELAY !== '1') return notFound();
  const { id, size } = await params;
  if (!ID_PATTERN.test(id) || !isImageSizeName(size)) return notFound();

  const cmsOrigin = new URL(env.NEXT_PUBLIC_CMS_URL).origin;
  // ブラウザの Cookie・Authorization は引き継がず、サービストークンだけを付ける
  const headers = await cmsAccessHeaders();
  const get = (url: string) =>
    fetch(url, { headers, redirect: 'manual', cache: 'no-store' });

  try {
    const serveUrl = `${env.NEXT_PUBLIC_CMS_URL}/api/media/serve/${id}/${size}`;
    let res = await get(serveUrl);
    if (isRedirect(res)) {
      const location = res.headers.get('location');
      const target = location ? new URL(location, serveUrl) : null;
      // トークンを CMS 以外へ送らないため、同一オリジンでなければ追わない
      if (!target || target.origin !== cmsOrigin) return badGateway();
      res = await get(target.href);
    }
    if (PASS_THROUGH_STATUSES.has(res.status)) {
      return new Response(null, { status: res.status });
    }
    if (!res.ok || isRedirect(res)) return badGateway();

    const out = new Headers();
    for (const name of FORWARDED_HEADERS) {
      const value = res.headers.get(name);
      if (value) out.set(name, value);
    }
    // fetch が本文を伸長するため、圧縮後の長さを返すと本文が途切れる
    if (res.headers.has('content-encoding')) out.delete('content-length');
    return new Response(res.body, { status: 200, headers: out });
  } catch {
    return badGateway();
  }
}
