import { exportJWK, generateKeyPair, createLocalJWKSet, SignJWT } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'

import { createAccessVerifier, isAccessGuardEnabled } from './access-guard'

const TEAM = 'team.cloudflareaccess.com'
const AUD = 'aud-tag'

let verify: (token: string | null | undefined) => Promise<boolean>
let sign: (claims: { aud?: string; iss?: string; exp?: string }, key?: CryptoKey) => Promise<string>

beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), alg: 'RS256', kid: 'k1' }
  verify = createAccessVerifier({ teamDomain: TEAM, aud: AUD, keys: createLocalJWKSet({ keys: [jwk] }) })
  sign = (claims, key: CryptoKey = privateKey) =>
    new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setAudience(claims.aud ?? AUD)
      .setIssuer(claims.iss ?? `https://${TEAM}`)
      .setExpirationTime(claims.exp ?? '5m')
      .sign(key)
})

describe('createAccessVerifier', () => {
  it('正当な JWT を通す', async () => {
    expect(await verify(await sign({}))).toBe(true)
  })

  it('欠落を拒否する', async () => {
    expect(await verify(null)).toBe(false)
    expect(await verify('')).toBe(false)
  })

  it('不正な文字列を拒否する', async () => {
    expect(await verify('not-a-jwt')).toBe(false)
  })

  it('aud 不一致を拒否する', async () => {
    expect(await verify(await sign({ aud: 'other' }))).toBe(false)
  })

  it('iss 不一致を拒否する', async () => {
    expect(await verify(await sign({ iss: 'https://evil.example' }))).toBe(false)
  })

  it('期限切れを拒否する', async () => {
    expect(await verify(await sign({ exp: '-1m' }))).toBe(false)
  })

  it('別の鍵で署名された JWT を拒否する', async () => {
    const { privateKey } = await generateKeyPair('RS256')
    expect(await verify(await sign({}, privateKey))).toBe(false)
  })
})

describe('isAccessGuardEnabled', () => {
  it('両方設定されているときだけ有効', () => {
    expect(isAccessGuardEnabled({ CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: AUD })).toBe(true)
    expect(isAccessGuardEnabled({ CF_ACCESS_TEAM_DOMAIN: TEAM })).toBe(false)
    expect(isAccessGuardEnabled({ CF_ACCESS_AUD: AUD })).toBe(false)
    expect(isAccessGuardEnabled({ CF_ACCESS_TEAM_DOMAIN: '', CF_ACCESS_AUD: AUD })).toBe(false)
    expect(isAccessGuardEnabled({})).toBe(false)
  })
})
