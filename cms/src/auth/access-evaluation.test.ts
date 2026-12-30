import { generateKeyPair, exportPKCS8, SignJWT, createLocalJWKSet, jwtVerify, type JWK } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'

import { createAccessEvaluationEndpoints } from './access-evaluation'

type Result = { kind: 'member' } | { kind: 'not_member' } | { kind: 'unavailable'; reason: 'http' }

let teamPrivate: CryptoKey
let teamJwks: ReturnType<typeof createLocalJWKSet>
let evalPem: string

beforeAll(async () => {
  const team = await generateKeyPair('RS256', { extractable: true })
  teamPrivate = team.privateKey
  const { exportJWK } = await import('jose')
  const jwk = { ...(await exportJWK(team.publicKey)), kid: 'team-1', alg: 'RS256' } as JWK
  teamJwks = createLocalJWKSet({ keys: [jwk] })
  const evalKeys = await generateKeyPair('RS256', { extractable: true })
  evalPem = await exportPKCS8(evalKeys.privateKey)
})

function setup(result: Result, seen: string[] = []) {
  const endpoints = createAccessEvaluationEndpoints({
    membership: {
      check: async (email: string) => {
        seen.push(email)
        return result
      },
    },
    teamKeys: teamJwks,
    privateKeyPem: evalPem,
  })
  const find = (path: string) => endpoints.find((e) => e.path === path)!
  return { evaluate: find('/access/evaluate'), keys: find('/access/keys') }
}

function accessToken(claims: { email?: string; nonce: string }, exp: string | number = '5m') {
  return new SignJWT({ identity: { email: claims.email ?? 'A@Example.com' }, nonce: claims.nonce })
    .setProtectedHeader({ alg: 'RS256', kid: 'team-1' })
    .setIssuedAt()
    .setExpirationTime(exp)
    .sign(teamPrivate)
}

const post = (evaluate: ReturnType<typeof setup>['evaluate'], token: string) =>
  evaluate.handler({ json: async () => ({ token }) } as never) as Promise<Response>

async function verifyResponse(res: Response, keys: ReturnType<typeof setup>['keys']) {
  const { token } = await res.json()
  const jwks = (await ((await keys.handler({} as never)) as Response).json()) as { keys: JWK[] }
  return jwtVerify(token, createLocalJWKSet(jwks))
}

describe('Access の External Evaluation', () => {
  it('所属なら success を返し、nonce を引き継ぎ、aud を付けず、JWKS で検証できる', async () => {
    const seen: string[] = []
    const { evaluate, keys } = setup({ kind: 'member' }, seen)
    const res = await post(evaluate, await accessToken({ nonce: 'n-1' }))
    expect(res.status).toBe(200)
    const { payload } = await verifyResponse(res, keys)
    expect(payload).toMatchObject({ success: true, nonce: 'n-1' })
    expect(payload.aud).toBeUndefined()
    expect(payload.exp! - payload.iat!).toBe(60)
    expect(seen).toEqual(['a@example.com'])
  })

  it.each([
    [{ kind: 'not_member' }],
    [{ kind: 'unavailable', reason: 'http' }],
  ] as [Result][])('所属でなければ success: false (%j)', async (result) => {
    const { evaluate, keys } = setup(result)
    const { payload } = await verifyResponse(await post(evaluate, await accessToken({ nonce: 'n' })), keys)
    expect(payload.success).toBe(false)
  })

  it('期限切れは 400', async () => {
    const { evaluate } = setup({ kind: 'member' })
    const res = await post(evaluate, await accessToken({ nonce: 'n' }, Math.floor(Date.now() / 1000) - 120))
    expect(res.status).toBe(400)
  })

  it('署名不正は 400', async () => {
    const { evaluate } = setup({ kind: 'member' })
    const other = await generateKeyPair('RS256')
    const forged = await new SignJWT({ identity: { email: 'a@example.com' }, nonce: 'n' })
      .setProtectedHeader({ alg: 'RS256', kid: 'team-1' })
      .setExpirationTime('5m')
      .sign(other.privateKey)
    expect((await post(evaluate, forged)).status).toBe(400)
  })

  it('token が無い・email が無い場合も 400', async () => {
    const { evaluate } = setup({ kind: 'member' })
    expect((await evaluate.handler({ json: async () => ({}) } as never) as Response).status).toBe(400)
    const noEmail = await new SignJWT({ nonce: 'n' })
      .setProtectedHeader({ alg: 'RS256', kid: 'team-1' })
      .setExpirationTime('5m')
      .sign(teamPrivate)
    expect((await post(evaluate, noEmail)).status).toBe(400)
  })
})
