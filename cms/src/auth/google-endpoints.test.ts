import { createHash } from 'node:crypto'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('payload', () => ({
  generatePayloadCookie: () => 'payload-token=jwt',
  getFieldsToSign: () => ({}),
  jwtSign: async () => ({ token: 'jwt' }),
}))
vi.mock('payload/shared', () => ({
  addSessionToUser: async () => ({ sid: 'sid' }),
}))

import type { LoginDecision } from './login-resolver'
import { createGoogleLoginEndpoints } from './google-endpoints'

const DISCOVERY = {
  authorization_endpoint: 'https://accounts.example.com/authorize',
  token_endpoint: 'https://oauth.example.com/token',
  userinfo_endpoint: 'https://openidconnect.example.com/userinfo',
}

function setup(decision: LoginDecision = { kind: 'allow', userId: 1, role: 'executive' }) {
  const resolve = vi.fn(async () => decision)
  const endpoints = createGoogleLoginEndpoints({
    membership: { check: async () => ({ kind: 'member' }) },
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
