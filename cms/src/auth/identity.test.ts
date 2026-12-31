import { describe, expect, it } from 'vitest';

import { toCmsIdentity, toGoogleIdentity } from './identity';

describe('toCmsIdentity', () => {
  it('既知のグループを持つ userinfo をロール付きの識別情報へ写像する', () => {
    expect(
      toCmsIdentity({ sub: 'abc', email: 'a@example.com', groups: ['executive'] }),
    ).toEqual({ subject: 'abc', email: 'a@example.com', role: 'executive' });
  });

  it('既知のグループに一致しない場合は null を返しセッションを確立させない', () => {
    expect(toCmsIdentity({ sub: 'abc', email: 'a@example.com', groups: ['guests'] })).toBeNull();
  });

  it('email がない userinfo は受け付けない', () => {
    expect(toCmsIdentity({ sub: 'abc', groups: ['executive'] })).toBeNull();
  });

  it('sub がない userinfo は受け付けない', () => {
    expect(toCmsIdentity({ email: 'a@example.com', groups: ['executive'] })).toBeNull();
  });

  it('groups が配列でない場合は受け付けない', () => {
    expect(toCmsIdentity({ sub: 'a', email: 'a@example.com' })).toBeNull();
  });
});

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
