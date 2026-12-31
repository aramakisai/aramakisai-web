import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { StampEnv } from './cloudflare-env';
import {
  STAFF_SESSION_COOKIE,
  STAFF_SESSION_TTL_SECONDS,
  issueStaffSession,
  verifyStaffSession,
} from './staff-session';
import { fromBase64Url, toBase64Url } from './stamp-signature';

const SAVED_COOKIE = 'aramakisai_staff_oidc';
const SAVED_COOKIE_TTL_SECONDS = 600;
const STAFF_AUDIENCE = 'staff';
const DEFAULT_RETURN_TO = '/staff';
const CALLBACK_PATH = '/staff/auth/callback';

export type StaffAuthResult =
  | { readonly kind: 'allowed'; readonly staff: string }
  | { readonly kind: 'login_required'; readonly loginUrl: string }
  | { readonly kind: 'forbidden' };

export type StaffCallbackResult =
  | {
      readonly kind: 'ok';
      readonly location: string;
      readonly cookies: string[];
    }
  | { readonly kind: 'failed' }
  | { readonly kind: 'forbidden' };

const encoder = new TextEncoder();

function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name)
      return part.slice(i + 1).trim();
  }
  return null;
}

function setCookie(name: string, value: string, maxAge: number): string {
  return `${name}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

// 戻り先はクエリ (交換用QRの署名) を保ったまま、同一オリジンの /staff 配下に限る
export function sanitizeReturnTo(value: string | null): string {
  if (!value || !value.startsWith('/staff') || value.includes('\\')) {
    return DEFAULT_RETURN_TO;
  }
  try {
    const u = new URL(value, 'http://localhost');
    if (u.origin !== 'http://localhost' || !/^\/staff(\/|$)/.test(u.pathname)) {
      return DEFAULT_RETURN_TO;
    }
    return u.pathname + u.search;
  } catch {
    return DEFAULT_RETURN_TO;
  }
}

function random(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function startStaffLogin(
  request: Request,
  env: StampEnv,
): Promise<{ location: string; cookies: string[] }> {
  const url = new URL(request.url);
  const state = random();
  const returnTo = sanitizeReturnTo(url.searchParams.get('returnTo'));
  const authorize = new URL('/api/auth/google', env.STAFF_AUTH_ORIGIN);
  authorize.search = new URLSearchParams({
    flow: 'staff',
    return_to: url.origin + CALLBACK_PATH,
    state,
  }).toString();
  const saved = toBase64Url(
    encoder.encode(JSON.stringify({ state, returnTo })),
  );
  return {
    location: authorize.toString(),
    cookies: [setCookie(SAVED_COOKIE, saved, SAVED_COOKIE_TTL_SECONDS)],
  };
}

function readSavedLogin(request: Request) {
  const raw = readCookie(request, SAVED_COOKIE);
  const bytes = raw ? fromBase64Url(raw) : null;
  if (!bytes) return null;
  try {
    const v = JSON.parse(new TextDecoder().decode(bytes)) as Record<
      string,
      unknown
    >;
    if (typeof v.state === 'string' && typeof v.returnTo === 'string') {
      return { state: v.state, returnTo: v.returnTo };
    }
  } catch {
    // 形式不正は Cookie 無しと同じ扱い
  }
  return null;
}

export async function handleStaffCallback(
  request: Request,
  env: StampEnv,
  now: Date = new Date(),
): Promise<StaffCallbackResult> {
  const url = new URL(request.url);
  const error = url.searchParams.get('error');
  if (error === 'not_member' || error === 'unverified') {
    return { kind: 'forbidden' };
  }
  const saved = readSavedLogin(request);
  const token = url.searchParams.get('token');
  if (error || !saved || !token) return { kind: 'failed' };
  try {
    const { payload } = await jwtVerify(
      token,
      createRemoteJWKSet(new URL('/api/access/keys', env.STAFF_AUTH_ORIGIN)),
      {
        issuer: env.STAFF_AUTH_ORIGIN,
        audience: STAFF_AUDIENCE,
        algorithms: ['RS256'],
        currentDate: now,
      },
    );
    if (
      payload.state !== saved.state ||
      typeof payload.sub !== 'string' ||
      typeof payload.email !== 'string'
    ) {
      return { kind: 'failed' };
    }
    const session = await issueStaffSession(
      env.STAMP_SIGNING_SECRET,
      { subject: payload.sub, email: payload.email },
      now,
    );
    return {
      kind: 'ok',
      location: sanitizeReturnTo(saved.returnTo),
      cookies: [
        setCookie(STAFF_SESSION_COOKIE, session, STAFF_SESSION_TTL_SECONDS),
        setCookie(SAVED_COOKIE, '', 0),
      ],
    };
  } catch {
    return { kind: 'failed' };
  }
}

// セッションはグループ所属が確認できたときだけ発行されるため、Cookie の検証が通れば許可でよい
export async function requireStaff(
  request: Request,
  env: StampEnv,
  now: Date = new Date(),
): Promise<StaffAuthResult> {
  if (env.STAMP_ENV === 'preview') return { kind: 'allowed', staff: 'preview' };
  const cookie = readCookie(request, STAFF_SESSION_COOKIE);
  const identity = cookie
    ? await verifyStaffSession(env.STAMP_SIGNING_SECRET, cookie, now)
    : null;
  if (identity) return { kind: 'allowed', staff: identity.email };
  const u = new URL(request.url);
  return {
    kind: 'login_required',
    loginUrl: `/staff/auth/login?returnTo=${encodeURIComponent(u.pathname + u.search)}`,
  };
}
