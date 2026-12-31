import type { ServerProps } from 'payload';

import { isGoogleLoginEnabled } from '../env';

const ERROR_MESSAGES: Record<string, string> = {
  unverified: 'Google でメールアドレスが確認されていないアカウントです',
  not_member: 'このアカウントではログインできません',
  retry: 'ただいまログインできません。時間をおいて再度お試しください',
  state: 'ログインに失敗しました。もう一度お試しください',
};

export default function GoogleLoginButton({ searchParams }: ServerProps) {
  if (!isGoogleLoginEnabled()) return null;
  const error = searchParams?.error;
  const message = typeof error === 'string' ? ERROR_MESSAGES[error] : undefined;

  return (
    <div style={{ marginTop: '1rem', textAlign: 'center' }}>
      {message && (
        <p role="alert" style={{ color: 'var(--theme-error-500)' }}>
          {message}
        </p>
      )}
      {/* API ルートへのフルナビゲーションが必要なため next/link は使えない */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a
        href="/api/auth/google"
        className="btn btn--style-secondary btn--size-large"
        style={{ display: 'inline-block', width: '100%' }}
      >
        Google でログイン
      </a>
    </div>
  );
}
