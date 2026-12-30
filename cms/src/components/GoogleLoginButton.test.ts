import { isValidElement, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServerProps } from 'payload';

import GoogleLoginButton from './GoogleLoginButton';

const render = (error?: unknown) =>
  GoogleLoginButton({ searchParams: error === undefined ? {} : { error } } as unknown as ServerProps);

const text = (node: unknown): string =>
  isValidElement(node)
    ? text((node as ReactElement<{ children?: unknown }>).props.children)
    : Array.isArray(node)
      ? node.map(text).join('')
      : typeof node === 'string'
        ? node
        : '';

afterEach(() => vi.unstubAllEnvs());

describe('GoogleLoginButton', () => {
  it('Google ログインが無効な環境では何も表示しない', () => {
    vi.stubEnv('GOOGLE_COMMITTEE_GROUP', '');
    expect(render('retry')).toBeNull();
  });

  describe('有効な環境', () => {
    it('/api/auth/google への入口を出す', () => {
      vi.stubEnv('GOOGLE_COMMITTEE_GROUP', 'committee@example.com');
      expect(JSON.stringify(render())).toContain('/api/auth/google');
    });

    it.each([
      ['unverified', 'Google でメールアドレスが確認されていないアカウントです'],
      ['not_member', 'このアカウントではログインできません'],
      ['retry', 'ただいまログインできません。時間をおいて再度お試しください'],
      ['state', 'ログインに失敗しました。もう一度お試しください'],
    ])('error=%s の文言を表示する', (error, message) => {
      vi.stubEnv('GOOGLE_COMMITTEE_GROUP', 'committee@example.com');
      expect(text(render(error))).toContain(message);
    });

    it('未知の error は文言を出さない', () => {
      vi.stubEnv('GOOGLE_COMMITTEE_GROUP', 'committee@example.com');
      expect(JSON.stringify(render('unknown'))).not.toContain('alert');
    });
  });
});
