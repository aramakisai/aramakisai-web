/**
 * 環境変数はすべて Infisical からシェル経由で注入する。`.env` は作らない。
 */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `環境変数 ${name} が未設定。Infisical 経由で注入すること (infisical run --env=... -- pnpm dev)`,
    );
  }
  return value;
}

export function optionalEnv(name: string): string | undefined {
  return process.env[name] || undefined;
}

export function isHttpsUrl(value: string | undefined): boolean {
  return value?.startsWith('https://') ?? false;
}

/** Authentik OIDC が有効か。認証経路の切替はすべてこの判定に揃える */
export function isOidcEnabled(): boolean {
  return optionalEnv('AUTHENTIK_ISSUER_URL') !== undefined;
}

/** Google ログインが有効か。未設定のローカル環境では無効になり、パスワードでログインできる */
export function isGoogleLoginEnabled(): boolean {
  return optionalEnv('GOOGLE_COMMITTEE_GROUP') !== undefined;
}

/** `/staff/` の Google ログイン後に JWT を渡してよいコールバック URL。完全一致で照合する */
export function staffCallbackUrls(): string[] {
  return (optionalEnv('STAFF_CALLBACK_URLS') ?? '')
    .split(',')
    .map((url) => url.trim())
    .filter(Boolean);
}
