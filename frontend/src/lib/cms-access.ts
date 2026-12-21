// ステージング CMS は Cloudflare Access の背後にあり、サーバー側の取得はサービストークンで通す。
// 本番・ローカルでは secret が無く、ヘッダを付けない。ビルド中は Worker の context が無いため process.env を見る
export async function cmsAccessHeaders(): Promise<
  Record<string, string> | undefined
> {
  let source: Record<string, unknown> = process.env;
  try {
    const { getCloudflareContext } = await import('@opennextjs/cloudflare');
    source = (getCloudflareContext().env ?? process.env) as unknown as Record<
      string,
      unknown
    >;
  } catch {
    // Worker の外
  }
  const id = source.CMS_ACCESS_CLIENT_ID;
  const secret = source.CMS_ACCESS_CLIENT_SECRET;
  if (typeof id !== 'string' || typeof secret !== 'string' || !id || !secret) {
    return undefined;
  }
  return { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret };
}
