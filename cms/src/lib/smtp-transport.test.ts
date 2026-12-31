import { describe, expect, it } from 'vitest';

import { readSmtpTransport } from './smtp-transport';

const base = {
  SMTP_HOST: 'smtp.example.test',
  SMTP_PORT: '587',
  SMTP_USER: 'relay-user',
  SMTP_PASSWORD: 'secret',
  CMS_PUBLIC_URL: 'https://cms.example.test/',
};

describe('readSmtpTransport', () => {
  it('SMTP_HOST が無ければ undefined', () => {
    expect(readSmtpTransport({})).toBeUndefined();
    expect(readSmtpTransport({ ...base, SMTP_HOST: '' })).toBeUndefined();
  });

  it('587 は STARTTLS を必須にする', () => {
    expect(readSmtpTransport(base)).toMatchObject({
      host: 'smtp.example.test',
      port: 587,
      secure: false,
      requireTLS: true,
      auth: { user: 'relay-user', pass: 'secret' },
    });
  });

  it('465 は暗黙の TLS', () => {
    expect(readSmtpTransport({ ...base, SMTP_PORT: '465' })).toMatchObject({ port: 465, secure: true, requireTLS: false });
  });

  it.each(['SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD'] as const)('%s が欠けたら例外', (key) => {
    expect(() => readSmtpTransport({ ...base, [key]: undefined })).toThrow(key);
    expect(() => readSmtpTransport({ ...base, [key]: '' })).toThrow(key);
  });

  it.each(['abc', '0', '-1', '58.7', '587x', ' '])('不正なポート %j は例外', (port) => {
    expect(() => readSmtpTransport({ ...base, SMTP_PORT: port })).toThrow('SMTP_PORT');
  });

  it('EHLO 名は CMS_PUBLIC_URL のホスト名、未設定なら指定しない', () => {
    expect(readSmtpTransport(base)?.name).toBe('cms.example.test');
    expect(readSmtpTransport({ ...base, CMS_PUBLIC_URL: undefined })?.name).toBeUndefined();
  });

  it('tls を含まない', () => {
    expect(readSmtpTransport(base)).not.toHaveProperty('tls');
  });

  it('pool・再キュー上限・タイムアウト', () => {
    expect(readSmtpTransport(base)).toMatchObject({
      pool: true,
      maxConnections: 1,
      maxRequeues: 2,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 10_000,
    });
  });

  it('例外メッセージに認証情報を含めない', () => {
    expect(() => readSmtpTransport({ ...base, SMTP_PORT: 'x' })).toThrow(/^(?!.*secret)/);
  });
});
