/**
 * migrate イメージの起動処理: payload migrate → GRANT → ANALYZE。いずれかが失敗すれば非 0 で終わる。
 * DB 接続は payload.config.ts と同じ resolvePoolConfig (CmsMigrateEnv)。
 */
import { spawnSync } from 'node:child_process'

import pg from 'pg'

import { resolvePoolConfig } from '../src/db/connection'
import { buildGrantStatements, parseReaderRoles } from '../src/db/grants'
import { migrateWithRetry } from '../src/db/migrate-retry'

function runPayloadMigrate() {
  const result = spawnSync('node_modules/.bin/payload', ['migrate'], {
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '--no-deprecation' },
  })
  const output = `${result.stdout}${result.stderr}`
  process.stdout.write(output)
  return { status: result.status, output }
}

async function main() {
  const runtimeRole = process.env.DB_RUNTIME_ROLE
  if (!runtimeRole) throw new Error('環境変数 DB_RUNTIME_ROLE が未設定')

  if (!migrateWithRetry(runPayloadMigrate)) throw new Error('payload migrate が完了しなかった')

  const pool = new pg.Pool(await resolvePoolConfig())
  try {
    for (const sql of buildGrantStatements(runtimeRole, parseReaderRoles(process.env.DB_READER_ROLES))) {
      await pool.query(sql)
    }
    await pool.query('ANALYZE')
  } finally {
    await pool.end()
  }
}

main().then(
  // Cloud SQL コネクタが更新タイマーを残すため、終了は明示する
  () => process.exit(0),
  (err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  },
)
