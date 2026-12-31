import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'

import { createSchedulerTokenVerifier, type SchedulerTokenVerifier } from './scheduler-token'

const AUDIENCE = 'https://cms.example.com/api/jobs/run'
const INVOKER = 'scheduler@example.com'

let verify: SchedulerTokenVerifier
let privateKey: CryptoKey

const bearer = async (claims: JWTPayload = {}, exp: string | null = '5m', key = privateKey) => {
  const jwt = new SignJWT({
    iss: 'https://accounts.google.com',
    aud: AUDIENCE,
    email: INVOKER,
    email_verified: true,
    ...claims,
  }).setProtectedHeader({ alg: 'RS256', kid: 'k1' })
  if (exp) jwt.setExpirationTime(exp)
  return `Bearer ${await jwt.sign(key)}`
}

beforeAll(async () => {
  const pair = await generateKeyPair('RS256')
  privateKey = pair.privateKey
  const jwk = { ...(await exportJWK(pair.publicKey)), alg: 'RS256', kid: 'k1' }
  verify = createSchedulerTokenVerifier({
    audience: AUDIENCE,
    invokerEmail: INVOKER,
    keys: createLocalJWKSet({ keys: [jwk] }),
  })
})

describe('createSchedulerTokenVerifier', () => {
  it('正当なトークンを通す (iss はスキームの有無どちらも)', async () => {
    expect(await verify(await bearer())).toBe(true)
    expect(await verify(await bearer({ iss: 'accounts.google.com' }))).toBe(true)
  })

  it('iss 違いを拒否する', async () => {
    expect(await verify(await bearer({ iss: 'https://evil.example' }))).toBe(false)
  })

  it('audience 違いを拒否する', async () => {
    expect(await verify(await bearer({ aud: 'https://cms.example.com/other' }))).toBe(false)
  })

  it('メール違いを拒否する', async () => {
    expect(await verify(await bearer({ email: 'other@example.com' }))).toBe(false)
  })

  it('メール未確認を拒否する', async () => {
    expect(await verify(await bearer({ email_verified: false }))).toBe(false)
    expect(await verify(await bearer({ email_verified: 'true' }))).toBe(false)
  })

  it('期限切れと期限なしを拒否する', async () => {
    expect(await verify(await bearer({}, '-1m'))).toBe(false)
    expect(await verify(await bearer({}, null))).toBe(false)
  })

  it('署名違いを拒否する', async () => {
    const other = await generateKeyPair('RS256')
    expect(await verify(await bearer({}, '5m', other.privateKey))).toBe(false)
  })

  it('ヘッダなしを拒否する', async () => {
    expect(await verify(null)).toBe(false)
    expect(await verify('')).toBe(false)
  })

  it('Bearer 以外の形式を拒否する', async () => {
    const token = (await bearer()).slice('Bearer '.length)
    expect(await verify(token)).toBe(false)
    expect(await verify(`Basic ${token}`)).toBe(false)
  })

  it('公開鍵を取得できなくても例外を投げず拒否する', async () => {
    const broken = createSchedulerTokenVerifier({
      audience: AUDIENCE,
      invokerEmail: INVOKER,
      keys: async () => {
        throw new Error('fetch failed')
      },
    })
    await expect(broken(await bearer())).resolves.toBe(false)
  })
})
