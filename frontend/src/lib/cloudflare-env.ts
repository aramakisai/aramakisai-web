// @cloudflare/workers-types を依存に持たず、サイトの tsconfig は workers/worker-configuration.d.ts を
// 除外している (DOM lib と衝突する) ため、使う面だけを構造的に宣言する
export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  run(): Promise<{ meta: Record<string, number> }>;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[]; meta: Record<string, number> }>;
}

export interface D1Binding {
  prepare(query: string): D1Statement;
  batch<T = unknown>(
    statements: D1Statement[],
  ): Promise<{ results: T[]; meta: Record<string, number> }[]>;
}

export interface AnalyticsBinding {
  writeDataPoint(point: {
    blobs?: string[];
    doubles?: number[];
    indexes?: string[];
  }): void;
}

export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export type StampEnvName = 'prod' | 'dev' | 'preview';

export interface StampEnv {
  readonly STAMP_DB: D1Binding;
  readonly STAMP_METRICS: AnalyticsBinding;
  readonly STAMP_RATE_LIMITER: RateLimitBinding;
  readonly STAMP_SIGNING_SECRET: string;
  readonly STAMP_ENV: StampEnvName;
  readonly STAFF_AUTH_ORIGIN: string;
}

export type StampEnvResult =
  | { readonly ok: true; readonly env: StampEnv }
  | { readonly ok: false; readonly missing: readonly (keyof StampEnv)[] };

const BINDINGS = ['STAMP_DB', 'STAMP_METRICS', 'STAMP_RATE_LIMITER'] as const;
const STRINGS = ['STAMP_SIGNING_SECRET', 'STAFF_AUTH_ORIGIN'] as const;

const ENV_NAMES: readonly string[] = ['prod', 'dev', 'preview'];

// STAMP_ENV の欠落や不正値を preview 扱いにすると、本番で管理者認証が素通りになる
export async function readStampEnv(): Promise<StampEnvResult> {
  let raw: Record<string, unknown>;
  try {
    const { getCloudflareContext } = await import('@opennextjs/cloudflare');
    raw = getCloudflareContext().env as unknown as Record<string, unknown>;
  } catch {
    return { ok: false, missing: ['STAMP_ENV'] };
  }
  const missing: (keyof StampEnv)[] = [];
  for (const k of BINDINGS) {
    if (typeof raw[k] !== 'object' || raw[k] === null) missing.push(k);
  }
  for (const k of STRINGS) {
    if (typeof raw[k] !== 'string' || raw[k] === '') missing.push(k);
  }
  if (typeof raw.STAMP_ENV !== 'string' || !ENV_NAMES.includes(raw.STAMP_ENV)) {
    missing.push('STAMP_ENV');
  }
  if (missing.length > 0) return { ok: false, missing };
  return { ok: true, env: raw as unknown as StampEnv };
}
