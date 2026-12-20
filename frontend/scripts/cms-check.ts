export type CmsCheckResult =
  { status: 'ok' } | { status: 'cms-dependency-error'; detail: string };

// ステージング CMS (Cloudflare Access 保護) をサービストークンで読むためのヘッダ。env が無ければ付けない
export function cmsAccessHeadersFromEnv(): Record<string, string> {
  const id = process.env.CMS_ACCESS_CLIENT_ID;
  const secret = process.env.CMS_ACCESS_CLIENT_SECRET;
  return id && secret
    ? { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret }
    : {};
}

export async function checkCmsReachable(
  baseUrl: string,
  collection: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CmsCheckResult> {
  try {
    const response = await fetchImpl(`${baseUrl}/api/${collection}?limit=1`, {
      headers: cmsAccessHeadersFromEnv(),
    });
    if (!response.ok) {
      return {
        status: 'cms-dependency-error',
        detail: `HTTP error: ${response.status} ${response.statusText}`,
      };
    }
    return { status: 'ok' };
  } catch (error) {
    return {
      status: 'cms-dependency-error',
      detail: `Network error: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
