import type { GoogleIdentity } from './login-resolver';

/** Google の userinfo を GoogleIdentity にする。email は小文字に揃える。sub か email が無ければ null */
export function toGoogleIdentity(userinfo: Record<string, unknown>): GoogleIdentity | null {
  const { sub, email } = userinfo;
  if (typeof sub !== 'string' || typeof email !== 'string') return null;
  return { sub, email: email.toLowerCase(), emailVerified: userinfo.email_verified === true };
}
