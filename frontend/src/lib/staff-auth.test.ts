import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { StampEnv } from './cloudflare-env';
import {
  handleStaffCallback,
  requireStaff,
  sanitizeReturnTo,
  startStaffLogin,
} from './staff-auth';
import { issueStaffSession } from './staff-session';
import { toBase64Url } from './stamp-signature';

const ORIGIN = 'https://cms.example.com';
const SAVED = 'aramakisai_staff_oidc';
const NOW = new Date('2026-11-14T03:00:00Z');
const env = (name: StampEnv['STAMP_ENV'] = 'prod') =>
  ({
    STAMP_ENV: name,
    STAMP_SIGNING_SECRET: 'test-secret-0123456789-0123456789-abcd', // gitleaks:allow
    STAFF_AUTH_ORIGIN: ORIGIN,
  }) as unknown as StampEnv;

const req = (url: string, cookie?: string) =>
  new Request(url, cookie ? { headers: { cookie } } : undefined);

function cookieValue(setCookies: readonly string[], name: string) {
  const c = setCookies.find((s) => s.startsWith(`${name}=`));
  return c?.slice(name.length + 1).split(';')[0];
}

afterEach(() => vi.unstubAllGlobals());

describe('sanitizeReturnTo', () => {
  it.each([
    ['/staff', '/staff'],
    ['/staff/visitors/abc?t=1.sig', '/staff/visitors/abc?t=1.sig'],
    ['/staff/scan#x', '/staff/scan'],
    ['https://evil.example/staff', '/staff'],
    ['//evil.example/staff', '/staff'],
    ['/staffx', '/staff'],
    ['/other', '/staff'],
    ['/staff/../other', '/staff'],
    ['/staff\\@evil', '/staff'],
    [null, '/staff'],
  ])('%s -> %s', (input, expected) => {
    expect(sanitizeReturnTo(input)).toBe(expected);
  });
});

describe('startStaffLogin', () => {
  it('state と戻り先を Cookie に保存して CMS の flow=staff へ送る', async () => {
    const r = await startStaffLogin(
      req(
        'https://aramakisai.com/staff/auth/login?returnTo=/staff/visitors/v?t=1.s',
      ),
      env(),
    );
    const loc = new URL(r.location);
    expect(loc.origin + loc.pathname).toBe(`${ORIGIN}/api/auth/google`);
    expect(loc.searchParams.get('flow')).toBe('staff');
    expect(loc.searchParams.get('return_to')).toBe(
      'https://aramakisai.com/staff/auth/callback',
    );
    const saved = JSON.parse(
      atob(
        cookieValue(r.cookies, SAVED)!.replace(/-/g, '+').replace(/_/g, '/'),
      ),
    );
    expect(saved.state).toBe(loc.searchParams.get('state'));
    expect(saved.state.length).toBeGreaterThanOrEqual(32);
    expect(saved.returnTo).toBe('/staff/visitors/v?t=1.s');
    const attrs = r.cookies.find((c) => c.startsWith(`${SAVED}=`))!;
    expect(attrs).toMatch(/HttpOnly/);
    expect(attrs).toMatch(/Secure/);
    expect(attrs).toMatch(/SameSite=Lax/);
    expect(attrs).toMatch(/Max-Age=600/);
  });

  it('戻り先が /staff 配下でなければ /staff にする', async () => {
    const r = await startStaffLogin(
      req(
        'https://aramakisai.com/staff/auth/login?returnTo=https://evil.example/',
      ),
      env(),
    );
    const saved = JSON.parse(
      atob(
        cookieValue(r.cookies, SAVED)!.replace(/-/g, '+').replace(/_/g, '/'),
      ),
    );
    expect(saved.returnTo).toBe('/staff');
  });
});

describe('handleStaffCallback', () => {
  const savedCookie = (state = 'st', returnTo = '/staff/scan') =>
    `${SAVED}=${toBase64Url(new TextEncoder().encode(JSON.stringify({ state, returnTo })))}`;
  const url = (q: string) => `https://aramakisai.com/staff/auth/callback?${q}`;

  let key: CryptoKeyPair;
  beforeAll(async () => {
    key = await generateKeyPair('RS256');
  });

  async function sign(
    claims: Record<string, unknown> = {},
    opts: { iss?: string; aud?: string | null; exp?: number } = {},
    signer: CryptoKey = key.privateKey,
  ) {
    const jwt = new SignJWT({
      sub: 'g-1',
      email: 'a@example.com',
      state: 'st',
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(opts.iss ?? ORIGIN)
      .setIssuedAt(Math.floor(NOW.getTime() / 1000))
      .setExpirationTime(opts.exp ?? Math.floor(NOW.getTime() / 1000) + 60);
    if (opts.aud !== null) jwt.setAudience(opts.aud ?? 'staff');
    return jwt.sign(signer);
  }

  async function stubJwks() {
    const jwk = {
      ...(await exportJWK(key.publicKey)),
      kid: 'k1',
      alg: 'RS256',
      use: 'sig',
    };
    const f = vi.fn(async (_url: RequestInfo | URL) =>
      Response.json({ keys: [jwk] }),
    );
    vi.stubGlobal('fetch', f);
    return f;
  }

  const call = (q: string, cookie: string | null = savedCookie()) =>
    handleStaffCallback(req(url(q), cookie ?? undefined), env(), NOW);

  it('検証が通れば HMAC セッションを発行し、保存した戻り先へ。state の Cookie は消す', async () => {
    const f = await stubJwks();
    const r = await call(`token=${await sign()}`);
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.location).toBe('/staff/scan');
    expect(String(f.mock.calls[0][0])).toBe(`${ORIGIN}/api/access/keys`);
    const session = cookieValue(r.cookies, 'aramakisai_staff')!;
    expect(
      await requireStaff(
        req('https://aramakisai.com/staff', `aramakisai_staff=${session}`),
        env(),
        NOW,
      ),
    ).toEqual({ kind: 'allowed', staff: 'a@example.com' });
    const attrs = r.cookies.find((c) => c.startsWith('aramakisai_staff='))!;
    expect(attrs).toMatch(/HttpOnly/);
    expect(attrs).toMatch(/Max-Age=43200/);
    expect(r.cookies.find((c) => c.startsWith(`${SAVED}=`))).toMatch(
      /Max-Age=0/,
    );
  });

  it('交換用 QR の署名付きクエリを保った戻り先へ返す', async () => {
    await stubJwks();
    const r = await call(
      `token=${await sign()}`,
      savedCookie('st', '/staff/visitors/v1?t=1.sig'),
    );
    expect(r.kind === 'ok' && r.location).toBe('/staff/visitors/v1?t=1.sig');
  });

  it.each([
    ['not_member', '/staff/auth/forbidden'],
    ['unverified', '/staff/auth/forbidden'],
    ['retry', '/staff/auth/failed'],
    ['other', '/staff/auth/failed'],
  ])('error=%s は JWKS を取らずに拒否する', async (error, _page) => {
    const f = await stubJwks();
    const r = await call(`error=${error}&state=st`);
    expect(r.kind).toBe(
      error === 'not_member' || error === 'unverified' ? 'forbidden' : 'failed',
    );
    expect(f).not.toHaveBeenCalled();
  });

  it('iss 違い・aud 違い・aud 無し(Evaluate の応答)・期限切れ・署名違いは failed', async () => {
    await stubJwks();
    const other = await generateKeyPair('RS256');
    const nowSec = Math.floor(NOW.getTime() / 1000);
    for (const token of [
      await sign({}, { iss: 'https://evil.example' }),
      await sign({}, { aud: 'other' }),
      await sign({}, { aud: null }),
      await sign({}, { exp: nowSec - 10 }),
      await sign({}, {}, other.privateKey),
    ]) {
      expect(await call(`token=${token}`)).toEqual({ kind: 'failed' });
    }
  });

  it('state の不一致・Cookie 無し・token 無し・sub/email 欠落は failed', async () => {
    await stubJwks();
    const good = await sign();
    expect(await call(`token=${good}`, savedCookie('other'))).toEqual({
      kind: 'failed',
    });
    expect(await call(`token=${good}`, null)).toEqual({ kind: 'failed' });
    expect(await call('')).toEqual({ kind: 'failed' });
    expect(await call(`token=${await sign({ email: undefined })}`)).toEqual({
      kind: 'failed',
    });
    expect(await call(`token=${await sign({ sub: undefined })}`)).toEqual({
      kind: 'failed',
    });
  });

  it('JWKS の取得失敗は failed', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('net')));
    expect(await call(`token=${await sign()}`)).toEqual({ kind: 'failed' });
  });

  it('保存された戻り先も /staff 配下に制限し直す', async () => {
    await stubJwks();
    const r = await call(
      `token=${await sign()}`,
      savedCookie('st', 'https://evil.example/'),
    );
    expect(r.kind === 'ok' && r.location).toBe('/staff');
  });
});

describe('requireStaff', () => {
  it('preview は Cookie なしで通し、担当者名は preview', async () => {
    expect(
      await requireStaff(req('https://x.example/staff'), env('preview'), NOW),
    ).toEqual({
      kind: 'allowed',
      staff: 'preview',
    });
  });

  it('Cookie が無い・改ざん・期限切れはログイン要求で、戻り先にクエリを含める', async () => {
    const e = env();
    const good = await issueStaffSession(
      e.STAMP_SIGNING_SECRET,
      { subject: 'u', email: 'a@example.com' },
      NOW,
    );
    const target = 'https://aramakisai.com/staff/visitors/v1?t=1.sig';
    const expected = {
      kind: 'login_required',
      loginUrl: `/staff/auth/login?returnTo=${encodeURIComponent('/staff/visitors/v1?t=1.sig')}`,
    };
    expect(await requireStaff(req(target), e, NOW)).toEqual(expected);
    expect(
      await requireStaff(
        req(target, `aramakisai_staff=${good.slice(0, -1)}A`),
        e,
        NOW,
      ),
    ).toEqual(expected);
    expect(
      await requireStaff(
        req(target, `aramakisai_staff=${good}`),
        e,
        new Date(NOW.getTime() + 13 * 3600 * 1000),
      ),
    ).toEqual(expected);
    expect(
      await requireStaff(req(target, `x=1; aramakisai_staff=${good}`), e, NOW),
    ).toEqual({ kind: 'allowed', staff: 'a@example.com' });
  });
});
