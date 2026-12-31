import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto'

import { SignJWT } from 'jose'

import type { Endpoint, Payload, PayloadRequest } from 'payload'
import { generatePayloadCookie, getFieldsToSign, jwtSign } from 'payload'
import { addSessionToUser } from 'payload/shared'

import { isGoogleLoginEnabled, optionalEnv, requireEnv, staffCallbackUrls } from '../env'
import { deriveEvalKey } from './access-evaluation'
import { createCommitteeMembership, type CommitteeMembership } from './committee-membership'
import { toGoogleIdentity } from './identity'
import { createLoginResolver, type LoginResolver } from './login-resolver'

const STATE_COOKIE = 'google_state'
const VERIFIER_COOKIE = 'google_verifier'
const DISCOVERY_URL = 'https://accounts.google.com/.well-known/openid-configuration'
const SCOPE = 'openid email profile'
const STAFF_COOKIE = 'google_staff'
const STAFF_AUDIENCE = 'staff'
const STAFF_TOKEN_TTL = '60s'

type StaffLogin = { returnTo: string; state: string; verifier: string; googleState: string }

type Discovery = {
  authorization_endpoint: string
  token_endpoint: string
  userinfo_endpoint: string
}

type Options = {
  membership?: CommitteeMembership
  resolver?: LoginResolver
}

const cookieAttributes = (maxAge: number) =>
  `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${
    optionalEnv('NODE_ENV') === 'production' ? '; Secure' : ''
  }`

function readCookie(cookie: string | null, name: string): string | undefined {
  return cookie?.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))?.[1]
}

// Worker の state と return_to を Google 経由の往復で運ぶ。改ざんされると任意の URL へ JWT を渡せるため署名する
const sign = (secret: string, body: string) => createHmac('sha256', secret).update(body).digest('base64url')

function sealStaff(secret: string, login: StaffLogin): string {
  const body = Buffer.from(JSON.stringify(login)).toString('base64url')
  return `${body}.${sign(secret, body)}`
}

function openStaff(secret: string, value: string | undefined): StaffLogin | null {
  const [body, mac] = value?.split('.') ?? []
  if (!body || !mac) return null
  const expected = Buffer.from(sign(secret, body))
  const actual = Buffer.from(mac)
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString()) as StaffLogin
  } catch {
    return null
  }
}

function redirectUri(): string {
  return `${new URL(requireEnv('CMS_PUBLIC_URL')).origin}/api/auth/google/callback`
}

export function createGoogleLoginEndpoints(options: Options = {}): Endpoint[] {
  let discoveryPromise: Promise<Discovery> | null = null
  const discovery = () =>
    (discoveryPromise ??= fetch(DISCOVERY_URL)
      .then((response) => {
        if (!response.ok) throw new Error(`Google の Discovery に失敗: ${response.status}`)
        return response.json() as Promise<Discovery>
      })
      .catch((error: unknown) => {
        // 失敗を握ったままにすると以降ずっと同じ失敗を返すため、次の要求で取り直す
        discoveryPromise = null
        throw error
      }))

  const membershipFor = (payload: Payload) =>
    options.membership ??
    createCommitteeMembership({
      group: requireEnv('GOOGLE_COMMITTEE_GROUP'),
      logger: payload.logger,
    })

  let evalKey: ReturnType<typeof deriveEvalKey> | undefined

  const pkceUrl = async (state: string, verifier: string) => {
    const url = new URL((await discovery()).authorization_endpoint)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('client_id', requireEnv('GOOGLE_CLIENT_ID'))
    url.searchParams.set('redirect_uri', redirectUri())
    url.searchParams.set('scope', SCOPE)
    url.searchParams.set('state', state)
    url.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'))
    url.searchParams.set('code_challenge_method', 'S256')
    return url
  }

  /** 認可コードを Google の利用者に換える。失敗は拒否理由で返す */
  const fetchIdentity = async (payload: Payload, code: string, verifier: string) => {
    const endpoints = await discovery()
    const tokenResponse = await fetch(endpoints.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri(),
        client_id: requireEnv('GOOGLE_CLIENT_ID'),
        client_secret: requireEnv('GOOGLE_CLIENT_SECRET'),
      }),
    })
    const accessToken = tokenResponse.ok
      ? ((await tokenResponse.json()) as { access_token?: string }).access_token
      : undefined
    if (!accessToken) {
      payload.logger.error({ status: tokenResponse.status }, 'Google のトークン取得に失敗')
      return 'retry' as const
    }
    const userinfoResponse = await fetch(endpoints.userinfo_endpoint, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    if (!userinfoResponse.ok) {
      payload.logger.error({ status: userinfoResponse.status }, 'Google の userinfo の取得に失敗')
      return 'retry' as const
    }
    return (
      toGoogleIdentity((await userinfoResponse.json()) as Record<string, unknown>) ?? ('unverified' as const)
    )
  }

  const staffRedirect = (returnTo: string, param: 'token' | 'error', value: string) => {
    const url = new URL(returnTo)
    url.searchParams.set(param, value)
    const headers = new Headers({ Location: url.toString() })
    headers.append('Set-Cookie', `${STAFF_COOKIE}=; ${cookieAttributes(0)}`)
    return new Response(null, { status: 302, headers })
  }

  const staffCallback = async (req: PayloadRequest, login: StaffLogin, code: string | null) => {
    // 開始時に検証済みでも、設定が変わった後の cookie で JWT を渡さないよう再照合する
    if (!staffCallbackUrls().includes(login.returnTo)) {
      return Response.json({ errors: [{ message: 'return_to が不正' }] }, { status: 400 })
    }
    const { payload } = req
    if (!code) return staffRedirect(login.returnTo, 'error', 'retry')
    const identity = await fetchIdentity(payload, code, login.verifier)
    if (typeof identity === 'string') return staffRedirect(login.returnTo, 'error', identity)
    if (!identity.emailVerified) return staffRedirect(login.returnTo, 'error', 'unverified')

    const result = await membershipFor(payload).check(identity.email)
    if (result.kind === 'unavailable') return staffRedirect(login.returnTo, 'error', 'retry')
    if (result.kind === 'not_member') return staffRedirect(login.returnTo, 'error', 'not_member')

    const { privateKey, publicJwk } = await (evalKey ??= deriveEvalKey(requireEnv('ACCESS_EVAL_PRIVATE_KEY')))
    const token = await new SignJWT({ email: identity.email, state: login.state })
      .setProtectedHeader({ alg: 'RS256', kid: publicJwk.kid })
      .setIssuer(new URL(requireEnv('CMS_PUBLIC_URL')).origin)
      .setAudience(STAFF_AUDIENCE)
      .setSubject(identity.sub)
      .setIssuedAt()
      .setExpirationTime(STAFF_TOKEN_TTL)
      .sign(privateKey)
    return staffRedirect(login.returnTo, 'token', token)
  }

  const loginError = (reason: string, clear: string[] = []) => {
    const headers = new Headers({ Location: `/admin/login?error=${reason}` })
    for (const name of clear) headers.append('Set-Cookie', `${name}=; ${cookieAttributes(0)}`)
    return new Response(null, { status: 302, headers })
  }

  const authorize: Endpoint = {
    path: '/auth/google',
    method: 'get',
    handler: async (req) => {
      if (!isGoogleLoginEnabled()) {
        return Response.json({ errors: [{ message: 'Google ログインは無効' }] }, { status: 503 })
      }
      const state = randomBytes(16).toString('hex')
      // 認可コードを横取りされても、verifier を持つこのブラウザ以外はトークンに交換できないようにする
      const verifier = randomBytes(32).toString('base64url')
      const query = new URL(req.url ?? '', requireEnv('CMS_PUBLIC_URL')).searchParams
      const headers = new Headers()

      if (query.get('flow') === 'staff') {
        const returnTo = query.get('return_to')
        const workerState = query.get('state')
        // 任意の URL へ JWT を渡さないよう、登録済みの URL との完全一致だけを受け付ける
        if (!returnTo || !workerState || !staffCallbackUrls().includes(returnTo)) {
          return Response.json({ errors: [{ message: 'return_to が不正' }] }, { status: 400 })
        }
        const sealed = sealStaff(req.payload.secret, { returnTo, state: workerState, verifier, googleState: state })
        headers.append('Set-Cookie', `${STAFF_COOKIE}=${sealed}; ${cookieAttributes(600)}`)
      } else {
        headers.append('Set-Cookie', `${STATE_COOKIE}=${state}; ${cookieAttributes(600)}`)
        headers.append('Set-Cookie', `${VERIFIER_COOKIE}=${verifier}; ${cookieAttributes(600)}`)
      }
      headers.set('Location', (await pkceUrl(state, verifier)).toString())
      return new Response(null, { status: 302, headers })
    },
  }

  const callback: Endpoint = {
    path: '/auth/google/callback',
    method: 'get',
    handler: async (req) => {
      if (!isGoogleLoginEnabled()) {
        return Response.json({ errors: [{ message: 'Google ログインは無効' }] }, { status: 503 })
      }
      const url = new URL(req.url ?? '', requireEnv('CMS_PUBLIC_URL'))
      const code = url.searchParams.get('code')
      const state = url.searchParams.get('state')
      const cookie = req.headers.get('cookie')
      const staff = openStaff(req.payload.secret, readCookie(cookie, STAFF_COOKIE))
      if (staff && staff.googleState === state) return staffCallback(req, staff, code)

      const verifier = readCookie(cookie, VERIFIER_COOKIE)
      const used = [STATE_COOKIE, VERIFIER_COOKIE]

      if (!code || !state || state !== readCookie(cookie, STATE_COOKIE) || !verifier) {
        return loginError('state', used)
      }

      const { payload } = req
      const identity = await fetchIdentity(payload, code, verifier)
      if (typeof identity === 'string') return loginError(identity, used)

      const resolver =
        options.resolver ??
        createLoginResolver({ payload, membership: membershipFor(payload) })
      const decision = await resolver.resolve(identity)
      if (decision.kind === 'deny') return loginError(decision.reason, used)

      const user = await payload.findByID({
        collection: 'users',
        id: decision.userId,
        depth: 0,
        overrideAccess: true,
      })
      const collection = payload.collections.users
      // Payload はセッションを DB に持ち、JWT の sid と突き合わせる。
      // 発行しないとトークンが無効扱いになり、管理画面がログイン画面へ戻される
      const { sid } = await addSessionToUser({
        collectionConfig: collection.config,
        payload,
        req,
        user: user as never,
      })
      const { token } = await jwtSign({
        fieldsToSign: getFieldsToSign({
          collectionConfig: collection.config,
          email: identity.email,
          sid,
          user: user as never,
        }),
        secret: payload.secret,
        tokenExpiration: collection.config.auth.tokenExpiration,
      })

      const headers = new Headers({ Location: '/admin' })
      headers.append(
        'Set-Cookie',
        generatePayloadCookie({
          collectionAuthConfig: collection.config.auth,
          cookiePrefix: payload.config.cookiePrefix,
          token,
        }),
      )
      for (const name of used) headers.append('Set-Cookie', `${name}=; ${cookieAttributes(0)}`)
      return new Response(null, { status: 302, headers })
    },
  }

  return [authorize, callback]
}
