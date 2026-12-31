import { afterEach, describe, expect, it } from 'vitest';

import { isGoogleLoginEnabled, staffCallbackUrls } from './env';

afterEach(() => {
  delete process.env.GOOGLE_COMMITTEE_GROUP;
  delete process.env.STAFF_CALLBACK_URLS;
});

describe('isGoogleLoginEnabled', () => {
  it('グループのアドレスが未設定なら無効', () => {
    expect(isGoogleLoginEnabled()).toBe(false);
  });

  it('グループのアドレスが空文字なら無効', () => {
    process.env.GOOGLE_COMMITTEE_GROUP = '';
    expect(isGoogleLoginEnabled()).toBe(false);
  });

  it('グループのアドレスが設定されていれば有効', () => {
    process.env.GOOGLE_COMMITTEE_GROUP = 'committee@aramakisai.com';
    expect(isGoogleLoginEnabled()).toBe(true);
  });
});

describe('staffCallbackUrls', () => {
  it('未設定なら空配列', () => {
    expect(staffCallbackUrls()).toEqual([]);
  });

  it('カンマ区切りを分割し、前後の空白と空要素を除く', () => {
    process.env.STAFF_CALLBACK_URLS = ' https://a.example/staff/auth/callback, ,https://b.example/staff/auth/callback ';
    expect(staffCallbackUrls()).toEqual([
      'https://a.example/staff/auth/callback',
      'https://b.example/staff/auth/callback',
    ]);
  });
});
