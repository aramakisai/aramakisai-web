import { sql } from '@payloadcms/db-postgres';
import { JobCancelledError, type PayloadRequest } from 'payload';

import { optionalEnv } from '../env';
import { invitationHtml, invitationSubject } from './email-templates';

/**
 * 招待リンクは実質無期限。reset_password_expiration の NULL は期限切れ扱いになるため、
 * 十分先の日時を入れる (100 年。JS Date と timestamp(3) の範囲内)。
 */
export const INVITATION_EXPIRATION_MS = 100 * 365 * 24 * 60 * 60 * 1000;

export type InvitationResult =
  | { readonly kind: 'sent'; readonly expiresAt: Date }
  | { readonly kind: 'skipped' };

export type SendFailureKind = 'retry' | 'unknown';

const UNKNOWN_MESSAGE = '送信できたか確認できませんでした';

const REJECTED_CODES = new Set(['EAUTH', 'ETLS', 'EPROTOCOL', 'EDNS', 'EENVELOPE', 'EMESSAGE']);

// いずれも本文送信前にしか起きない。message は nodemailer 9.1.1 の実装に依存する
const BEFORE_SEND_MESSAGES = new Set([
  'Connection timeout',
  'Greeting never received',
  'Reached maximum number of retries after connection was closed',
]);

/**
 * `sendEmail` の失敗のうち、サーバーが本文を受理していないと確定できるものだけを 'retry' にする。
 * 接続確立後のタイムアウト・切断は Error に段階が残らず、本文送信後の失敗と区別できない。
 */
export function classifySendError(error: unknown): SendFailureKind {
  if (!(error instanceof Error)) return 'unknown';
  const { code, syscall } = error as NodeJS.ErrnoException;
  if (code && REJECTED_CODES.has(code)) return 'retry';
  if (code === 'ESOCKET' && syscall === 'connect') return 'retry';
  return BEFORE_SEND_MESSAGES.has(error.message) ? 'retry' : 'unknown';
}

/**
 * このジョブがこの招待の送信権を取ったことを users に記録する。取れたら true。
 * Payload 3.x のジョブ取得には排他がなく、複数レプリカが同じジョブを同時に実行しうる。
 * 条件付き UPDATE は DB 側で直列化されるため、同じジョブ ID の 2 回目以降は 0 行になる。
 * 管理画面の再送や失敗後の再投入は別ジョブ (別 ID) なので常に取れる。
 * ジョブのトランザクションに乗せると commit まで他 Pod から見えないため、別接続で即 commit する。
 * 取得後に落ちても印はそのジョブ ID にしか効かず、再送を妨げない。
 * 同時に invite_status を空にする。空は「このジョブが送信中で、結果を記録していない」を表す。
 */
async function claimSend(req: PayloadRequest, userId: number, jobId: number | string): Promise<boolean> {
  const result = await req.payload.db.drizzle.execute(sql`
    UPDATE "users" SET "invite_claimed_job" = ${Number(jobId)}, "invite_status" = NULL
    WHERE "id" = ${userId} AND "invite_claimed_job" IS DISTINCT FROM ${Number(jobId)}
    RETURNING "id"`);
  return result.rows.length > 0;
}

// drizzle の execute は read replica ではなく primary を読む
async function hasRecordedResult(req: PayloadRequest, userId: number): Promise<boolean> {
  const result = await req.payload.db.drizzle.execute(sql`
    SELECT "id" FROM "users" WHERE "id" = ${userId} AND "invite_status" IS NOT NULL`);
  return result.rows.length > 0;
}

async function recordFailure(
  req: PayloadRequest,
  userId: number,
  inviteError: string,
  { releaseClaim }: { readonly releaseClaim: boolean },
): Promise<void> {
  req.payload.logger.error({ userId, reason: inviteError }, 'invitation failed');
  await req.payload.update({
    collection: 'users',
    id: userId,
    data: {
      invite_status: 'failed',
      invite_error: inviteError,
      ...(releaseClaim && { invite_claimed_job: null }),
    },
    overrideAccess: true,
    req,
  });
}

/**
 * ジョブ `sendInvitation` のハンドラから呼ぶ (commit 後に実行される)。
 * 結果を users の invite_* に記録したうえで、再試行してよい失敗は確保を外して Error を、
 * 送ったか分からない失敗は確保を残して JobCancelledError を投げる。
 */
export async function sendInvitation({
  req,
  userId,
  jobId,
}: {
  readonly req: PayloadRequest;
  readonly userId: number;
  readonly jobId: number | string;
}): Promise<InvitationResult> {
  const user = await req.payload.findByID({
    collection: 'users',
    id: userId,
    overrideAccess: true,
    req,
  });
  // 設定済みの人にトークンを再発行すると、本人のパスワードとは無関係に設定リンクが出回るため
  // 何も変更せず終える (invite_* も触らない)。
  if (user.activated_at) return { kind: 'skipped' };

  // 同じジョブの重複実行は送信しない。後続の失敗が先行の sent を上書きするのを防ぐ。
  if (!(await claimSend(req, userId, jobId))) {
    if (await hasRecordedResult(req, userId)) return { kind: 'skipped' };
    await recordFailure(req, userId, UNKNOWN_MESSAGE, { releaseClaim: false });
    throw new JobCancelledError(UNKNOWN_MESSAGE);
  }

  let sendStarted = false;
  try {
    // 本番で SMTP_HOST 未設定はコンソール出力アダプタへの静かなフォールバックを意味し、
    // 送信済みと誤記録されるため、送信前に検出して失敗として扱う。
    if (optionalEnv('NODE_ENV') === 'production' && !optionalEnv('SMTP_HOST')) {
      throw new Error('メール送信の設定がありません');
    }

    // 問い合わせ先は送信を試みるたびに読む。未設定でも送信は続行し、本文の
    // 問い合わせ先部分は invitationHtml 側で省く。
    const meta = await req.payload.findGlobal({ slug: 'site_settings', overrideAccess: true, req });
    const contactUrl = meta.exhibitor_contact_url ?? undefined;
    const token = await req.payload.forgotPassword({
      collection: 'users',
      data: { email: user.email },
      disableEmail: true,
      expiration: INVITATION_EXPIRATION_MS,
      req,
    });
    if (!token) throw new Error('パスワード設定トークンを発行できませんでした');

    const cmsPublicUrl = (optionalEnv('CMS_PUBLIC_URL') ?? 'http://localhost:3000').replace(
      /\/$/,
      '',
    );
    const resetUrl = `${cmsPublicUrl}/admin/reset/${token}`;
    const loginUrl = `${cmsPublicUrl}/admin/login`;

    sendStarted = true;
    await req.payload.sendEmail({
      to: user.email,
      subject: invitationSubject(),
      html: invitationHtml({ resetUrl, loginUrl, contactUrl }),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (sendStarted && classifySendError(error) === 'unknown') {
      const message = `${UNKNOWN_MESSAGE}: ${reason}`;
      await recordFailure(req, userId, message, { releaseClaim: false });
      throw new JobCancelledError(message);
    }
    await recordFailure(req, userId, `送信に失敗しました: ${reason}`, { releaseClaim: true });
    throw error;
  }

  // 記録の失敗は上の catch に入れない。送信済みなのに確保を外すと再送になる
  await req.payload.update({
    collection: 'users',
    id: userId,
    data: { invite_status: 'sent', invite_sent_at: new Date().toISOString(), invite_error: null },
    overrideAccess: true,
    req,
  });

  return { kind: 'sent', expiresAt: new Date(Date.now() + INVITATION_EXPIRATION_MS) };
}
