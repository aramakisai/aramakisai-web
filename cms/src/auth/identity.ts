import type { CmsRole } from '../access/roles';
import type { GoogleIdentity } from './login-resolver';
import { resolveRole } from './role-mapping';

export type CmsIdentity = {
  readonly subject: string;
  readonly email: string;
  readonly role: CmsRole;
};

/**
 * IdP の userinfo を CMS の識別情報へ写像する。
 * 既知のグループに一致しない場合は null を返し、呼び出し側はセッションを確立しない。
 */
export function toCmsIdentity(userinfo: Record<string, unknown>): CmsIdentity | null {
  const subject = userinfo.sub;
  const email = userinfo.email;
  const groups = userinfo.groups;
  if (typeof subject !== 'string' || typeof email !== 'string') return null;
  if (!Array.isArray(groups)) return null;

  const role = resolveRole(groups.filter((g): g is string => typeof g === 'string'));
  if (!role) return null;

  return { subject, email, role };
}

/** Google の userinfo を GoogleIdentity にする。email は小文字に揃える。sub か email が無ければ null */
export function toGoogleIdentity(userinfo: Record<string, unknown>): GoogleIdentity | null {
  const { sub, email } = userinfo;
  if (typeof sub !== 'string' || typeof email !== 'string') return null;
  return { sub, email: email.toLowerCase(), emailVerified: userinfo.email_verified === true };
}
