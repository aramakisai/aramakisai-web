import { describe, expect, it } from 'vitest';

import { toGoogleIdentity } from './identity';

describe('toGoogleIdentity', () => {
  it('email を小文字に揃え、email_verified が true のときだけ確認済みにする', () => {
    expect(toGoogleIdentity({ sub: 's', email: 'A@Example.com', email_verified: true })).toEqual({
      sub: 's',
      email: 'a@example.com',
      emailVerified: true,
    });
    expect(toGoogleIdentity({ sub: 's', email: 'a@example.com', email_verified: 'true' })?.emailVerified).toBe(false);
    expect(toGoogleIdentity({ sub: 's', email: 'a@example.com' })?.emailVerified).toBe(false);
  });

  it('sub か email が無ければ null', () => {
    expect(toGoogleIdentity({ email: 'a@example.com' })).toBeNull();
    expect(toGoogleIdentity({ sub: 's' })).toBeNull();
  });
});
