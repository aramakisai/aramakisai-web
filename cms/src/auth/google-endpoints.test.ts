import { createHash } from 'node:crypto'

import { createLocalJWKSet, exportPKCS8, generateKeyPair, jwtVerify } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('payload', () => ({
  generatePayloadCookie: () => 'payload-token=jwt',
  getFieldsToSign: () => ({}),
  jwtSign: async () => ({ token: 'jwt' }),
}))
vi.mock('payload/shared', () => ({
  addSessionToUser: async () => ({ sid: 'sid' }),
}))

import { createAccessEvaluationEndpoints } from './access-evaluation'
import type { LoginDecision } from './login-resolver'
import { createGoogleLoginEndpoints } from './google-endpoints'

const DISCOVERY = {
  authorization_endpoint: 'https://accounts.example.com/authorize',
  token_endpoint: 'https://oauth.example.com/token',
  userinfo_endpoint: 'https://openidconnect.example.com/userinfo',
}

function setup(
  decision: LoginDecision = { kind: 'allow', userId: 1, role: 'executive' },
  membership: { check: (email: string) => Promise<unknown> } = { check: async () => ({ kind: 'member' }) },
) {
  const resolve = vi.fn(async () => decision)
  const endpoints = createGoogleLoginEndpoints({
    membership: membership as never,
    resolver: { resolve },
  })
  return {
    resolve,
    start: endpoints.find((e) => e.path === '/auth/google')!,
    callback: endpoints.find((e) => e.path === '/auth/google/callback')!,
  }
}

const payload = {
  logger: { error: vi.fn(), warn: vi.fn() },
  secret: 's',
  config: { cookiePrefix: 'payload' },
  collections: { users: { config: { auth: { tokenExpiration: 7200 } } } },
  findByID: vi.fn(async () => ({ id: 1, email: 'a@example.com' })),
}

const call = (e: { handler: unknown }, url: string, cookie = '') =>
  (e.handler as (r: unknown) => Promise<Response>)({
    url,
    payload,
    headers: new Headers(cookie ? { cookie } : {}),
  })

const CB = 'https://cms.example.com/api/auth/google/callback'

describe('Google ログイン (管理画面)', () => {
  beforeEach(() => {
    process.env.GOOGLE_COMMITTEE_GROUP = 'all@example.com'
    process.env.GOOGLE_CLIENT_ID = 'cid'
    process.env.GOOGLE_CLIENT_SECRET = 'csecret'
    process.env.CMS_PUBLIC_URL = 'https://cms.example.com/'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: URL | string) => {
        const url = input.toString()
        if (url.includes('openid-configuration')) return Response.json(DISCOVERY)
        if (url === DISCOVERY.token_endpoint) return Response.json({ access_token: 'at' })
        return Response.json({ sub: 'g1', email: 'A@Example.com', email_verified: true })
      }),
    )
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    delete process.env.GOOGLE_COMMITTEE_GROUP
  })

  it('開始: scope を openid email profile に限り、state と PKCE (S256) を付けて Google へ飛ばす', async () => {
    const res = await call(setup().start, 'https://cms.example.com/api/auth/google')
    const location = new URL(res.headers.get('Location')!)
    const cookies = res.headers.getSetCookie()
    const verifier = cookies.find((c) => c.startsWith('google_verifier='))!.split(';')[0].split('=')[1]

    expect(`${location.origin}${location.pathname}`).toBe(DISCOVERY.authorization_endpoint)
    expect(location.searchParams.get('scope')).toBe('openid email profile')
    expect(location.searchParams.get('redirect_uri')).toBe(CB)
    expect(location.searchParams.get('client_id')).toBe('cid')
    expect(location.searchParams.get('code_challenge_method')).toBe('S256')
    expect(location.searchParams.get('code_challenge')).toBe(
      createHash('sha256').update(verifier).digest('base64url'),
    )
    expect(cookies.find((c) => c.startsWith('google_state='))).toContain(
      location.searchParams.get('state')!,
    )
    expect(cookies.every((c) => /HttpOnly/.test(c))).toBe(true)
  })

  it('開始: Google ログインが無効なら 503', async () => {
    delete process.env.GOOGLE_COMMITTEE_GROUP
    expect((await call(setup().start, 'https://cms.example.com/api/auth/google')).status).toBe(503)
  })

  it('callback: state が cookie と一致しなければ /admin/login?error=state', async () => {
    const { callback, resolve } = setup()
    const res = await call(callback, `${CB}?code=c&state=x`, 'google_state=y; google_verifier=v')
    expect(res.headers.get('Location')).toBe('/admin/login?error=state')
    expect(resolve).not.toHaveBeenCalled()
  })

  it('callback: verifier の cookie が無ければ state エラー', async () => {
    const res = await call(setup().callback, `${CB}?code=c&state=x`, 'google_state=x')
    expect(res.headers.get('Location')).toBe('/admin/login?error=state')
  })

  it('callback: 許可なら小文字の email で resolve し、Payload の cookie を出して /admin へ', async () => {
    const { callback, resolve } = setup()
    const res = await call(callback, `${CB}?code=c&state=x`, 'google_state=x; google_verifier=v')
    expect(resolve).toHaveBeenCalledWith({ sub: 'g1', email: 'a@example.com', emailVerified: true })
    expect(res.status).toBe(302)
    expect(res.headers.get('Location')).toBe('/admin')
    expect(res.headers.getSetCookie()).toContain('payload-token=jwt')
  })

  it.each(['unverified', 'not_member', 'retry'] as const)(
    'callback: 拒否 %s は /admin/login?error=%s へ、Payload の cookie は出さない',
    async (reason) => {
      const { callback } = setup({ kind: 'deny', reason })
      const res = await call(callback, `${CB}?code=c&state=x`, 'google_state=x; google_verifier=v')
      expect(res.headers.get('Location')).toBe(`/admin/login?error=${reason}`)
      expect(res.headers.getSetCookie().some((c) => c.startsWith('payload-token'))).toBe(false)
    },
  )

  it('callback: トークン交換に失敗したら retry', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: URL | string) =>
        input.toString().includes('openid-configuration')
          ? Response.json(DISCOVERY)
          : new Response('', { status: 400 }),
      ),
    )
    const res = await call(setup().callback, `${CB}?code=c&state=x`, 'google_state=x; google_verifier=v')
    expect(res.headers.get('Location')).toBe('/admin/login?error=retry')
  })
})

describe('Google ログイン (/staff/ 向け flow=staff)', () => {
  const RETURN_TO = 'https://www.example.com/staff/auth/callback'
  const query = (returnTo = RETURN_TO) =>
    `https://cms.example.com/api/auth/google?flow=staff&return_to=${encodeURIComponent(returnTo)}&state=wstate`
  let pem: string
  let userinfo: Record<string, unknown>

  beforeEach(async () => {
    pem = await exportPKCS8((await generateKeyPair('RS256', { extractable: true })).privateKey)
    process.env.GOOGLE_COMMITTEE_GROUP = 'all@example.com'
    process.env.GOOGLE_CLIENT_ID = 'cid'
    process.env.GOOGLE_CLIENT_SECRET = 'csecret'
    process.env.CMS_PUBLIC_URL = 'https://cms.example.com/'
    process.env.ACCESS_EVAL_PRIVATE_KEY = pem
    process.env.STAFF_CALLBACK_URLS = `${RETURN_TO}, https://dev.example.com/staff/auth/callback`
    userinfo = { sub: 'g1', email: 'A@Example.com', email_verified: true }
    payload.findByID.mockClear()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: URL | string) => {
        const url = input.toString()
        if (url.includes('openid-configuration')) return Response.json(DISCOVERY)
        if (url === DISCOVERY.token_endpoint) return Response.json({ access_token: 'at' })
        return Response.json(userinfo)
      }),
    )
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    for (const k of ['GOOGLE_COMMITTEE_GROUP', 'ACCESS_EVAL_PRIVATE_KEY', 'STAFF_CALLBACK_URLS']) delete process.env[k]
  })

  /** 開始して Google へ戻る直前の cookie と Google 向け state を得る */
  async function begin(s: ReturnType<typeof setup>) {
    const res = await call(s.start, query())
    const cookie = res.headers.getSetCookie()[0].split(';')[0]
    const location = new URL(res.headers.get('Location')!)
    return { res, cookie, googleState: location.searchParams.get('state')!, location }
  }

  it('開始: return_to が一覧のどれとも完全一致しなければ 400 (末尾違い・別オリジン)', async () => {
    const s = setup()
    for (const bad of [`${RETURN_TO}/`, 'https://evil.example.com/staff/auth/callback', `${RETURN_TO}?x=1`]) {
      expect((await call(s.start, query(bad))).status).toBe(400)
    }
    expect((await call(s.start, 'https://cms.example.com/api/auth/google?flow=staff&state=w')).status).toBe(400)
  })

  it('開始: 一致すれば署名付き HttpOnly cookie (10 分) を持たせ、管理画面用の cookie は出さない', async () => {
    const { res, location } = await begin(setup())
    const cookies = res.headers.getSetCookie()
    expect(cookies).toHaveLength(1)
    expect(cookies[0]).toMatch(/^google_staff=.+\..+; .*HttpOnly.*Max-Age=600/)
    expect(location.searchParams.get('code_challenge_method')).toBe('S256')
    expect(location.searchParams.get('scope')).toBe('openid email profile')
  })

  it('callback: 所属なら aud=staff の JWT を return_to へ渡し、JWKS から検証でき、users もセッションも作らない', async () => {
    const s = setup()
    const { cookie, googleState } = await begin(s)
    const res = await call(s.callback, `${CB}?code=c&state=${googleState}`, cookie)

    const location = new URL(res.headers.get('Location')!)
    expect(`${location.origin}${location.pathname}`).toBe(RETURN_TO)
    expect(res.headers.getSetCookie().find((c) => c.startsWith('google_staff='))).toMatch(/Max-Age=0/)

    const keys = createAccessEvaluationEndpoints({
      membership: { check: async () => ({ kind: 'member' }) },
      teamKeys: undefined,
      privateKeyPem: pem,
    }).find((e) => e.path === '/access/keys')!
    const jwks = createLocalJWKSet((await ((await keys.handler({} as never)) as Response).json()) as never)
    const { payload: claims } = await jwtVerify(location.searchParams.get('token')!, jwks, {
      issuer: 'https://cms.example.com',
      audience: 'staff',
      algorithms: ['RS256'],
    })
    expect(claims).toMatchObject({ sub: 'g1', email: 'a@example.com', state: 'wstate' })
    expect(claims.exp! - claims.iat!).toBe(60)

    expect(s.resolve).not.toHaveBeenCalled()
    expect(payload.findByID).not.toHaveBeenCalled()
    expect(res.headers.getSetCookie().some((c) => c.startsWith('payload-token'))).toBe(false)
  })

  it.each([
    ['not_member', { kind: 'not_member' }],
    ['retry', { kind: 'unavailable', reason: 'http' }],
  ])('callback: 所属判定 %s は return_to?error=%s で返す', async (error, result) => {
    const s = setup(undefined, { check: async () => result })
    const { cookie, googleState } = await begin(s)
    const res = await call(s.callback, `${CB}?code=c&state=${googleState}`, cookie)
    expect(res.headers.get('Location')).toBe(`${RETURN_TO}?error=${error}`)
  })

  it('callback: メール未確認は所属判定を呼ばず error=unverified', async () => {
    userinfo.email_verified = false
    const check = vi.fn(async () => ({ kind: 'member' }))
    const s = setup(undefined, { check })
    const { cookie, googleState } = await begin(s)
    const res = await call(s.callback, `${CB}?code=c&state=${googleState}`, cookie)
    expect(res.headers.get('Location')).toBe(`${RETURN_TO}?error=unverified`)
    expect(check).not.toHaveBeenCalled()
  })

  it('callback: 開始後に一覧から外れた return_to へは JWT を渡さず 400', async () => {
    const s = setup()
    const { cookie, googleState } = await begin(s)
    process.env.STAFF_CALLBACK_URLS = 'https://other.example.com/staff/auth/callback'
    const res = await call(s.callback, `${CB}?code=c&state=${googleState}`, cookie)
    expect(res.status).toBe(400)
  })

  it('callback: cookie の改ざんと Google の state 不一致は staff として扱わず、管理画面の state エラーになる', async () => {
    const s = setup()
    const { cookie, googleState } = await begin(s)
    const [name, value] = cookie.split('=')
    const [body, mac] = value.split('.')
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), returnTo: 'https://evil.example.com/' }),
    ).toString('base64url')
    for (const [c, st] of [
      [`${name}=${forged}.${mac}`, googleState],
      [cookie, 'other'],
    ]) {
      const res = await call(s.callback, `${CB}?code=c&state=${st}`, c)
      expect(res.headers.get('Location')).toBe('/admin/login?error=state')
    }
  })
})
