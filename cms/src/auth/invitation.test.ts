import { describe, expect, it } from 'vitest';

import { classifySendError, INVITATION_EXPIRATION_MS } from './invitation';

describe('INVITATION_EXPIRATION_MS', () => {
  it('100 年先で、JS Date と Postgres timestamp の範囲に収まる', () => {
    expect(INVITATION_EXPIRATION_MS).toBe(100 * 365 * 24 * 60 * 60 * 1000);
    expect(Number.isFinite(new Date(Date.now() + INVITATION_EXPIRATION_MS).getTime())).toBe(true);
  });
});

// nodemailer 9.1.1 が作る Error の形。版を上げて message が変わったらここを直す
describe('classifySendError', () => {
  const error = (message: string, props: Record<string, string> = {}) =>
    Object.assign(new Error(message), props);

  it.each(['EAUTH', 'ETLS', 'EPROTOCOL', 'EDNS', 'EENVELOPE', 'EMESSAGE'])(
    'code が %s なら再試行する',
    (code) => {
      expect(classifySendError(error('x', { code, command: 'CONN' }))).toBe('retry');
    },
  );

  it.each([
    ['接続拒否', error('connect ECONNREFUSED', { code: 'ESOCKET', syscall: 'connect', command: 'CONN' })],
    ['接続タイムアウト', error('Connection timeout', { code: 'ETIMEDOUT', command: 'CONN' })],
    ['greeting タイムアウト', error('Greeting never received', { code: 'ETIMEDOUT', command: 'CONN' })],
    ['再キュー上限', error('Reached maximum number of retries after connection was closed')],
  ])('%s は再試行する', (_, failure) => {
    expect(classifySendError(failure)).toBe('retry');
  });

  it.each([
    ['接続確立後のタイムアウト', error('Timeout', { code: 'ETIMEDOUT', command: 'CONN' })],
    ['接続確立後の切断', error('Connection closed unexpectedly', { code: 'ECONNECTION', command: 'CONN' })],
    ['接続確立後のソケットエラー', error('read ECONNRESET', { code: 'ESOCKET', syscall: 'read', command: 'CONN' })],
    ['code の無いエラー', error('smtp down')],
    ['Error でない値', 'boom'],
  ])('%s は送ったか分からない', (_, failure) => {
    expect(classifySendError(failure)).toBe('unknown');
  });
});
