import { AuthTypes, Connector, IpAddressTypes } from '@google-cloud/cloud-sql-connector'
import type pg from 'pg'

type Env = Record<string, string | undefined>

interface CloudSqlConnector {
  getOptions: (opts: {
    instanceConnectionName: string
    authType: AuthTypes
    ipType: IpAddressTypes
  }) => Promise<Pick<pg.PoolConfig, 'stream'>>
  close: () => void
}

const DEFAULT_POOL_MAX = 5
const CONNECTOR_ATTEMPTS = 5
const CONNECTOR_BACKOFF_MS = 1000

interface RetryHooks {
  sleep: (ms: number) => Promise<void>
  exit: (code: number) => never
}

const defaultHooks: RetryHooks = {
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  exit: (code) => process.exit(code),
}

export function poolMax(env: Env = process.env): number {
  const raw = env.DB_POOL_MAX
  if (!raw) return DEFAULT_POOL_MAX
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1) throw new Error(`DB_POOL_MAX が正の整数でない: ${raw}`)
  return n
}

const need = (env: Env, name: string): string => {
  const value = env[name]
  if (!value) throw new Error(`環境変数 ${name} が未設定`)
  return value
}

/**
 * CLOUD_SQL_INSTANCE があれば Cloud SQL コネクタ (IAM 認証) で接続する。無いときだけ
 * ローカル・CI・統合テスト・手元スクリプトのために DATABASE_URL を使う。
 */
export async function resolvePoolConfig(
  env: Env = process.env,
  createConnector: () => CloudSqlConnector = () => new Connector(),
  hooks: RetryHooks = defaultHooks,
): Promise<pg.PoolConfig> {
  const max = poolMax(env)
  const instanceConnectionName = env.CLOUD_SQL_INSTANCE
  if (!instanceConnectionName) {
    return { connectionString: need(env, 'DATABASE_URL'), max }
  }
  const user = need(env, 'DB_USER')
  const database = need(env, 'DB_NAME')
  const connector = createConnector()
  // 起動時の 1 回きりの失敗が top-level await に固定されると以降も直らず、/api/health だけ 200 のままになる。
  // 再試行しても駄目なら落として、Cloud Run にインスタンスを作り直させる
  let options: Awaited<ReturnType<CloudSqlConnector['getOptions']>> | undefined
  for (let attempt = 1; !options; attempt++) {
    try {
      options = await connector.getOptions({
        instanceConnectionName,
        authType: AuthTypes.IAM,
        ipType: IpAddressTypes.PUBLIC,
      })
    } catch (err) {
      console.error(
        `Cloud SQL コネクタの接続設定を取得できない (試行 ${attempt}/${CONNECTOR_ATTEMPTS}):`,
        err,
      )
      if (attempt >= CONNECTOR_ATTEMPTS) return hooks.exit(1)
      await hooks.sleep(CONNECTOR_BACKOFF_MS * 2 ** (attempt - 1))
    }
  }
  return { ...options, user, database, max }
}
