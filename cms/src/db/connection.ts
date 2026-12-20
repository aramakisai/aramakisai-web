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
): Promise<pg.PoolConfig> {
  const max = poolMax(env)
  const instanceConnectionName = env.CLOUD_SQL_INSTANCE
  if (!instanceConnectionName) {
    return { connectionString: need(env, 'DATABASE_URL'), max }
  }
  const user = need(env, 'DB_USER')
  const database = need(env, 'DB_NAME')
  const options = await createConnector().getOptions({
    instanceConnectionName,
    authType: AuthTypes.IAM,
    ipType: IpAddressTypes.PUBLIC,
  })
  return { ...options, user, database, max }
}
