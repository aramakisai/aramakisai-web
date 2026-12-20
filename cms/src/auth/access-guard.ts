import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'

type GuardEnv = Record<string, string | undefined>

export function isAccessGuardEnabled(env: GuardEnv = process.env): boolean {
  return Boolean(env.CF_ACCESS_TEAM_DOMAIN && env.CF_ACCESS_AUD)
}

/**
 * Cloudflare を経由しない到達経路 (Cloud Run のドメインマッピング) があるため、
 * Access が付与する JWT をアプリ側でも検証して、Access 未通過の要求を止める。
 */
export function createAccessVerifier(options: {
  teamDomain: string
  aud: string
  keys?: JWTVerifyGetKey
}): (token: string | null | undefined) => Promise<boolean> {
  const issuer = `https://${options.teamDomain}`
  const keys = options.keys ?? createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`))
  return async (token) => {
    if (!token) return false
    try {
      await jwtVerify(token, keys, { issuer, audience: options.aud })
      return true
    } catch {
      return false
    }
  }
}
