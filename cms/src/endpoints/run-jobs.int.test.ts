import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from 'jose'
import type { PayloadRequest } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { runJobsHandler } from './run-jobs'

// 実 DB を要求するため、DATABASE_URL が無い環境ではスキップする
const hasDatabase = Boolean(process.env.DATABASE_URL && process.env.PAYLOAD_SECRET)

const INVOKER = 'scheduler@example.com'
const PUBLIC_URL = 'https://cms.example.invalid'

describe.skipIf(!hasDatabase)('POST /api/jobs/run', () => {
  let payload: Awaited<ReturnType<typeof import('payload').getPayload>>
  let query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }>
  let keys: JWTVerifyGetKey
  let token: string
  const jobIds: number[] = []

  const call = (authorization?: string) =>
    runJobsHandler(keys)({
      payload,
      headers: new Headers(authorization ? { authorization } : {}),
    } as unknown as PayloadRequest) as Promise<Response>

  /** userId が負のジョブは差し替えたハンドラが失敗させる */
  async function queue(userId: number) {
    const job = await payload.jobs.queue({ task: 'sendInvitation', input: { userId } })
    jobIds.push(job.id as number)
    return job.id as number
  }

  async function queueStale() {
    const id = await queue(1)
    await query(
      `update payload_jobs set processing = true, updated_at = now() - interval '11 minutes' where id = ${id}`,
    )
    return id
  }

  async function processing(id: number) {
    const { rows } = await query(`select processing from payload_jobs where id = ${id}`)
    return rows[0]?.processing
  }

  const removeJobs = async () => {
    if (jobIds.length)
      await query(`delete from payload_jobs where id in (${jobIds.splice(0).join(',')})`)
  }

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256')
    keys = createLocalJWKSet({
      keys: [{ ...(await exportJWK(pair.publicKey)), alg: 'RS256', kid: 'k1' }],
    })
    token = await new SignJWT({
      iss: 'https://accounts.google.com',
      aud: `${PUBLIC_URL}/api/jobs/run`,
      email: INVOKER,
      email_verified: true,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setExpirationTime('5m')
      .sign(pair.privateKey)

    const { getPayload } = await import('payload')
    const config = (await import('../payload.config')).default
    payload = await getPayload({ config })
    const { pool } = payload.db as unknown as { pool: { query: typeof query } }
    query = (text) => pool.query(text)

    for (const task of payload.config.jobs.tasks!) {
      task.handler = async ({ input }) => {
        if ((input as { userId: number }).userId < 0) throw new Error('失敗させるテスト')
        return { output: {} }
      }
    }
  })

  beforeEach(async () => {
    // ID 指定なしの実行は残っている行をすべて拾うため、件数を確かめる前に空にする
    await query('delete from payload_jobs')
    vi.stubEnv('CMS_JOBS_INVOKER', INVOKER)
    // 末尾のスラッシュは audience から除かれる
    vi.stubEnv('CMS_PUBLIC_URL', `${PUBLIC_URL}/`)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    await removeJobs()
  })

  afterAll(removeJobs)

  it.each(['CMS_JOBS_INVOKER', 'CMS_PUBLIC_URL'])(
    '%s が無ければ 503 を返し、DB に触れない',
    async (name) => {
      vi.stubEnv(name, '')
      const execute = vi.spyOn(payload.db.drizzle, 'execute')

      const res = await call(`Bearer ${token}`)

      expect(res.status).toBe(503)
      expect(execute).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['認証なし', undefined],
    ['不正なトークン', 'Bearer invalid'],
  ])('%s は 401 を返し、DB に触れない', async (_label, authorization) => {
    const stale = await queueStale()
    const execute = vi.spyOn(payload.db.drizzle, 'execute')

    const res = await call(authorization)

    expect(res.status).toBe(401)
    expect(execute).not.toHaveBeenCalled()
    expect(await processing(stale)).toBe(true)
  })

  it('回収してから期限到来のジョブを実行し、件数を返す', async () => {
    await queueStale()
    await queue(2)
    await queue(-1)

    const res = await call(`Bearer ${token}`)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ recovered: 1, claimed: 3, succeeded: 2, failed: 1 })
  })

  it('Payload の設定に登録されていて、認証なしは 401 になる', async () => {
    const { handleEndpoints } = await import('payload')

    const res = await handleEndpoints({
      config: payload.config,
      request: new Request('http://localhost/api/jobs/run', { method: 'POST' }),
    })

    expect(res.status).toBe(401)
  })
})
