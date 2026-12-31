import { createPublicKey } from 'node:crypto'

import {
  calculateJwkThumbprint,
  createRemoteJWKSet,
  exportJWK,
  importPKCS8,
  jwtVerify,
  SignJWT,
  type JWK,
  type JWTVerifyGetKey,
} from 'jose'
import type { Endpoint } from 'payload'

import { requireEnv } from '../env'
import type { CommitteeMembership } from './committee-membership'

const RESPONSE_TTL_SECONDS = 60

/** 同じ秘密鍵から、署名鍵と kid 付きの公開 JWK を導出する。JWKS と JWT の署名で kid を一致させる */
export async function deriveEvalKey(pem: string): Promise<{ privateKey: CryptoKey; publicJwk: JWK }> {
  const privateKey = await importPKCS8(pem, 'RS256')
  const jwk = await exportJWK(createPublicKey(pem))
  const kid = await calculateJwkThumbprint(jwk)
  return { privateKey, publicJwk: { ...jwk, kid, alg: 'RS256', use: 'sig' } }
}

type Options = {
  membership: CommitteeMembership
  teamKeys?: JWTVerifyGetKey
  privateKeyPem?: string
}

export function createAccessEvaluationEndpoints(options: Options): Endpoint[] {
  const pem = () => options.privateKeyPem ?? requireEnv('ACCESS_EVAL_PRIVATE_KEY')
  // 鍵の取得は初回要求まで遅らせる (env 未設定の環境でも CMS を起動できるように)
  let cached: ReturnType<typeof deriveEvalKey> | undefined
  const signingKey = () => (cached ??= deriveEvalKey(pem()))
  let teamKeys = options.teamKeys
  const getTeamKeys = () =>
    (teamKeys ??= createRemoteJWKSet(
      new URL(`https://${requireEnv('CF_ACCESS_TEAM_DOMAIN')}/cdn-cgi/access/certs`),
    ))

  const bad = () => Response.json({ error: 'invalid token' }, { status: 400 })

  const evaluate: Endpoint = {
    path: '/access/evaluate',
    method: 'post',
    handler: async (req) => {
      let email: string
      let nonce: string
      try {
        const body = (await req.json!()) as { token?: unknown }
        if (typeof body.token !== 'string') return bad()
        // iss は検証しない: チームの鍵で署名が通れば発行元は確定する
        const { payload } = await jwtVerify(body.token, getTeamKeys(), { algorithms: ['RS256'] })
        const identityEmail = (payload.identity as { email?: unknown } | undefined)?.email
        if (typeof identityEmail !== 'string' || typeof payload.nonce !== 'string') return bad()
        email = identityEmail.toLowerCase()
        nonce = payload.nonce
      } catch {
        return bad()
      }

      const result = await options.membership.check(email)
      const { privateKey, publicJwk } = await signingKey()
      // aud を付けない: /staff/ のトークン (aud=staff) として流用されないようにする
      const token = await new SignJWT({ success: result.kind === 'member', nonce })
        .setProtectedHeader({ alg: 'RS256', kid: publicJwk.kid })
        .setIssuedAt()
        .setExpirationTime(`${RESPONSE_TTL_SECONDS}s`)
        .sign(privateKey)
      return Response.json({ token })
    },
  }

  const keys: Endpoint = {
    path: '/access/keys',
    method: 'get',
    handler: async () => Response.json({ keys: [(await signingKey()).publicJwk] }),
  }

  return [evaluate, keys]
}
