import { PassThrough } from 'node:stream'

import { describe, expect, it, vi } from 'vitest'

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
    expect(calls).toEqual([
      { instanceConnectionName: 'proj:asia-northeast1:inst', authType: 'IAM', ipType: 'PUBLIC' },
    ])
    expect(config).toMatchObject({ user: 'cms-runtime-sa', database: 'payload', max: 5 })
    expect(typeof config.stream).toBe('function')
    expect(config.password).toBeUndefined()
    expect(config.connectionString).toBeUndefined()
  })

  it('コネクタ経路で DB_USER・DB_NAME が無ければ落とす', async () => {
    await expect(
      resolvePoolConfig(
        { CLOUD_SQL_INSTANCE: 'p:r:i', DB_NAME: 'payload' },
        () => fakeConnector().connector,
      ),
    ).rejects.toThrow('DB_USER')
    await expect(
      resolvePoolConfig(
        { CLOUD_SQL_INSTANCE: 'p:r:i', DB_USER: 'u' },
        () => fakeConnector().connector,
      ),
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
    await expect(resolvePoolConfig({}, () => fakeConnector().connector)).rejects.toThrow(
      'DATABASE_URL',
    )
  })
})

describe('resolvePoolConfig の getOptions 再試行', () => {
  const failing = (failures: number) => {
    let n = 0
    return {
      attempts: () => n,
      connector: {
        getOptions: async () => {
          n++
          if (n <= failures) throw new Error('transient')
          return { stream: () => new PassThrough() }
        },
        close: () => {},
      },
    }
  }
  const exit = vi.fn((code: number): never => {
    throw new Error(`exit ${code}`)
  })

  it('一時的な失敗は 1s・2s・4s・8s のバックオフで再試行して成功する', async () => {
    const sleeps: number[] = []
    const { attempts, connector } = failing(4)
    const config = await resolvePoolConfig(iamEnv, () => connector, {
      sleep: async (ms) => void sleeps.push(ms),
      exit,
    })
    expect(attempts()).toBe(5)
    expect(sleeps).toEqual([1000, 2000, 4000, 8000])
    expect(typeof config.stream).toBe('function')
  })

  it('5 回とも失敗したらエラーを出力して exit(1)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { attempts, connector } = failing(99)
    await expect(
      resolvePoolConfig(iamEnv, () => connector, { sleep: async () => {}, exit }),
    ).rejects.toThrow('exit 1')
    expect(attempts()).toBe(5)
    expect(exit).toHaveBeenCalledWith(1)
    expect(console.error).toHaveBeenCalled()
  })
})
