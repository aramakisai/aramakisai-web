type SmtpEnv = Record<string, string | undefined>;

export interface SmtpTransportConfig {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  readonly requireTLS: boolean;
  readonly name?: string;
  readonly auth: { readonly user: string; readonly pass: string };
  readonly pool: true;
  readonly maxConnections: 1;
  readonly maxRequeues: 2;
  readonly connectionTimeout: number;
  readonly greetingTimeout: number;
  readonly socketTimeout: number;
}

const TIMEOUT_MS = 10_000;

/**
 * SMTP_HOST 未設定なら undefined (Payload のコンソール出力になる)。
 * SMTP_HOST があって他が欠ける・ポートが不正なら、送信が静かに壊れないよう起動時に例外で止める。
 */
export function readSmtpTransport(env: SmtpEnv = process.env): SmtpTransportConfig | undefined {
  const host = env.SMTP_HOST;
  if (!host) return undefined;

  const required = (name: 'SMTP_PORT' | 'SMTP_USER' | 'SMTP_PASSWORD'): string => {
    const value = env[name];
    if (!value) throw new Error(`SMTP_HOST を設定する場合は ${name} も必須です`);
    return value;
  };
  const rawPort = required('SMTP_PORT');
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || !Number.isSafeInteger(port) || port < 1) {
    throw new Error('SMTP_PORT は正の整数で指定してください');
  }
  const user = required('SMTP_USER');
  const pass = required('SMTP_PASSWORD');

  const ehloName = env.CMS_PUBLIC_URL ? new URL(env.CMS_PUBLIC_URL).hostname : undefined;

  return {
    host,
    port,
    secure: port === 465,
    // 465 は接続の時点で TLS。それ以外は平文のまま認証へ進ませない
    requireTLS: port !== 465,
    // tls.servername は指定しない: 接続先のホスト名で証明書を検証する
    ...(ehloName ? { name: ehloName } : {}),
    auth: { user, pass },
    // 1 通ごとの AUTH を避け、接続を使い回す。直列で足りる量なので 1 接続にする
    pool: true,
    maxConnections: 1,
    // 未設定だと greeting 前に切断するサーバーへ無制限に再接続し、送信が終わらない
    maxRequeues: 2,
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
  };
}
