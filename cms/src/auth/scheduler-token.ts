import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'

export interface SchedulerTokenVerifierOptions {
  readonly audience: string
  readonly invokerEmail: string
  readonly keys?: JWTVerifyGetKey
}

export type SchedulerTokenVerifier = (authorization: string | null) => Promise<boolean>

/**
 * Cloud Run の invoker IAM を使えないため、Scheduler の OIDC トークンはアプリで検証する。
 * audience は呼び出し側が自由に決められる値なので、SA のメールの照合が認可の本体になる。
 */
export function createSchedulerTokenVerifier({
  audience,
  invokerEmail,
  keys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs')),
}: SchedulerTokenVerifierOptions): SchedulerTokenVerifier {
  return async (authorization) => {
    if (!authorization?.startsWith('Bearer ')) return false
    try {
      const { payload } = await jwtVerify(authorization.slice('Bearer '.length), keys, {
        issuer: ['https://accounts.google.com', 'accounts.google.com'],
        audience,
        // jose は exp の無いトークンを期限なしとして通す
        requiredClaims: ['exp'],
      })
      return payload.email === invokerEmail && payload.email_verified === true
    } catch {
      return false
    }
  }
}
