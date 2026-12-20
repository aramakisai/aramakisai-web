import { PassThrough } from 'node:stream'

import { describe, expect, it } from 'vitest'


import { poolMax, resolvePoolConfig } from './connection'

const iamEnv = {
  CLOUD_SQL_INSTANCE: 'proj:asia-northeast1:inst',
  DB_USER: 'cms-runtime-sa',
  DB_NAME: 'payload',
  DB_POOL_MAX: '5',
}

const fakeConnector = () => {
  const calls: unknown[] = []
  return {
    calls,
    connector: {
      getOptions: async (opts: unknown) => {
        calls.push(opts)
        return { stream: () => new PassThrough() }
      },
      close: () => {},
    },
  }
}

describe('poolMax', () => {
  it('DB_POOL_MAX を数値で返す', () => {
    expect(poolMax({ DB_POOL_MAX: '2' })).toBe(2)
  })

  it('未設定なら 5', () => {
    expect(poolMax({})).toBe(5)
  })

  it('不正値は起動時に落とす', () => {
    expect(() => poolMax({ DB_POOL_MAX: 'abc' })).toThrow('DB_POOL_MAX')
    expect(() => poolMax({ DB_POOL_MAX: '0' })).toThrow('DB_POOL_MAX')
  })
})

describe('resolvePoolConfig', () => {
  it('CLOUD_SQL_INSTANCE があれば IAM・PUBLIC のコネクタで接続し、パスワードを持たない', async () => {
    const { calls, connector } = fakeConnector()
    const config = await resolvePoolConfig(iamEnv, () => connector)
    expect(calls).toEqual([{ instanceConnectionName: 'proj:asia-northeast1:inst', authType: 'IAM', ipType: 'PUBLIC' }])
    expect(config).toMatchObject({ user: 'cms-runtime-sa', database: 'payload', max: 5 })
    expect(typeof config.stream).toBe('function')
    expect(config.password).toBeUndefined()
    expect(config.connectionString).toBeUndefined()
  })

  it('コネクタ経路で DB_USER・DB_NAME が無ければ落とす', async () => {
    await expect(
      resolvePoolConfig({ CLOUD_SQL_INSTANCE: 'p:r:i', DB_NAME: 'payload' }, () => fakeConnector().connector),
    ).rejects.toThrow('DB_USER')
    await expect(
      resolvePoolConfig({ CLOUD_SQL_INSTANCE: 'p:r:i', DB_USER: 'u' }, () => fakeConnector().connector),
    ).rejects.toThrow('DB_NAME')
  })

  it('CLOUD_SQL_INSTANCE が無ければ DATABASE_URL で接続し、コネクタを作らない', async () => {
    const config = await resolvePoolConfig(
      { DATABASE_URL: 'postgres://u:p@127.0.0.1:5433/payload', DB_POOL_MAX: '2' },
      () => {
        throw new Error('connector must not be created')
      },
    )
    expect(config).toEqual({ connectionString: 'postgres://u:p@127.0.0.1:5433/payload', max: 2 })
  })

  it('どちらも無ければ DATABASE_URL 未設定として落とす', async () => {
    await expect(resolvePoolConfig({}, () => fakeConnector().connector)).rejects.toThrow('DATABASE_URL')
  })
})
