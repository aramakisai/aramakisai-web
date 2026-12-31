import { randomBytes } from 'crypto';
import type {
  CollectionAfterChangeHook,
  CollectionAfterLoginHook,
  CollectionAfterOperationHook,
  CollectionBeforeLoginHook,
  CollectionBeforeChangeHook,
  CollectionBeforeOperationHook,
  CollectionConfig,
} from 'payload';
import { APIError, ValidationError, type PayloadRequest } from 'payload';

import { denyField, executiveOnlyField } from '../access/payload-access';
import { isHttpsUrl, isGoogleLoginEnabled, optionalEnv } from '../env';
import { forgotPasswordEndpoint } from '../auth/forgot-password';
import { CMS_ROLES, isExecutive, toCmsUser, type CmsRole } from '../access/roles';

const INVITE_STATUSES = [
  { label: '送信済み', value: 'sent' },
  { label: '送信失敗', value: 'failed' },
] as const;

const ROLE_LABELS: Record<CmsRole, string> = {
  executive: '実行委員',
  student_exhibitor: '学生団体',
};

/**
 * 学生団体ロール (未指定時の既定値を含む) の作成では、管理画面・API のどちらから届いた
 * パスワードも使わない。パスワードは招待メールのリンクからしか設定させないため。
 */
const createsStudentExhibitor = (data: { role?: CmsRole } | undefined) =>
  (data?.role ?? 'student_exhibitor') === 'student_exhibitor';

const replaceInitialPassword: CollectionBeforeOperationHook = (arg) => {
  if (arg.operation !== 'create') return arg.args;
  if (!createsStudentExhibitor(arg.args.data as { role?: CmsRole } | undefined)) return arg.args;
  return { ...arg.args, data: { ...arg.args.data, password: randomBytes(32).toString('hex') } };
};

export const PASSWORD_REQUIREMENT_MESSAGE = 'パスワードは8文字以上で、英字と数字を含めてください';

/**
 * Payload 3.88 のパスワード検証 (fields/validations.ts の password) は auth 設定やフィールド定義から
 * 差し替えられず、長さしか見ない。create / update / resetPassword のいずれも beforeOperation の
 * args.data.password を通るため、ここで一括して検査する。
 * 学生団体の作成 (replaceInitialPassword が乱数に差し替える) と、システムが乱数を設定する
 * ローカル API 呼び出し (context.skipPasswordRequirement) は対象外。
 */
const enforcePasswordRequirement: CollectionBeforeOperationHook = (arg) => {
  const { args, operation, req } = arg;
  if (operation !== 'create' && operation !== 'update' && operation !== 'resetPassword') return args;
  const password = (args.data as { password?: unknown } | undefined)?.password;
  if (typeof password !== 'string' || !password) return args;
  if (req.context.skipPasswordRequirement) return args;
  if (operation === 'create' && createsStudentExhibitor(args.data as { role?: CmsRole })) return args;
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    const error = new ValidationError({
      collection: 'users',
      errors: [{ message: PASSWORD_REQUIREMENT_MESSAGE, path: 'password' }],
      req,
    });
    // 管理画面の編集フォームは失敗するとパスワード欄ごと閉じてフィールド単位の文言が見えなくなり、
    // トースト (errors[].message) だけが残る。既定の英語文言のままだと要件が伝わらない
    error.message = PASSWORD_REQUIREMENT_MESSAGE;
    throw error;
  }
  return args;
};

const EXECUTIVE_LOCAL_AUTH_DISABLED = '実行委員のパスワード認証は無効です。Authentik でログインしてください。';

/**
 * Google ログイン有効時、実行委員の認証は Authentik に一本化する。OIDC ログインは
 * authentik-endpoints.ts がトークンを自前で発行し、この login 操作を通らない。
 */
const rejectExecutivePasswordLogin: CollectionBeforeLoginHook = ({ user }) => {
  if (isGoogleLoginEnabled() && user.role === 'executive') {
    throw new APIError(EXECUTIVE_LOCAL_AUTH_DISABLED, 403, undefined, true);
  }
  return user;
};

/**
 * resetPassword はトークンの有効性を自前のメッセージ (M-E06) で案内するため、
 * Payload 既定の "Token is either invalid or has expired." より先に検査する。
 */
const guardResetToken: CollectionBeforeOperationHook = async (arg) => {
  if (arg.operation !== 'resetPassword') return arg.args;
  const found = await arg.req.payload.db.findOne({
    collection: 'users',
    req: arg.req,
    where: {
      resetPasswordToken: { equals: arg.args.data.token },
      resetPasswordExpiration: { greater_than: new Date().toISOString() },
    },
  });
  if (found && isGoogleLoginEnabled() && (found as { role?: CmsRole }).role === 'executive') {
    throw new APIError(EXECUTIVE_LOCAL_AUTH_DISABLED, 403, undefined, true);
  }
  if (!found) {
    throw new APIError(
      'リンクが無効です。パスワード設定済みの場合はログイン画面の「パスワードをお忘れですか？」から再設定してください。未設定の場合は実行委員に招待メールの再送を依頼してください。',
      403,
      undefined,
      true,
    );
  }
  return arg.args;
};

/**
 * 実行委員が resend_invite にチェックして保存した対象を req.context に退避する。
 * afterChange で消費してからキューに入れることで、forgotPassword / 記録更新が
 * 起こす再度の afterChange でジョブが二重に積まれないようにする。
 * 作成時は id が未確定なので、id ではなく作成フラグで afterChange に伝える。
 */
const captureResendInvite: CollectionBeforeChangeHook = ({ data, operation, originalDoc, req }) => {
  if (data?.resend_invite === true && isExecutive(toCmsUser(req.user))) {
    if (operation === 'create') req.context.sendInviteOnCreate = true;
    // 一括更新は複数文書が同じ req.context を共有して並行に走るため、単一値でなく集合で持つ
    else ((req.context.resendInviteFor ??= new Set<number | string>()) as Set<number | string>).add(originalDoc?.id);
    delete data.resend_invite;
  }
  return data;
};

/** 未設定の場合だけ activated_at を現在時刻にする。resetPassword / ログインのどちらから来ても一度きり。 */
async function markActivated(req: PayloadRequest, id: number | string) {
  const user = await req.payload.findByID({ collection: 'users', id, overrideAccess: true, req });
  if (user.role !== 'student_exhibitor' || user.activated_at) return;
  await req.payload.update({
    collection: 'users',
    id,
    data: { activated_at: new Date().toISOString() },
    overrideAccess: true,
    req,
  });
}

const markActivatedOnReset: CollectionAfterOperationHook = async ({ operation, result, req }) => {
  if (operation === 'resetPassword') await markActivated(req, (result as { user: { id: number } }).user.id);
  return result;
};

const markActivatedOnLogin: CollectionAfterLoginHook = async ({ user, req }) => {
  await markActivated(req, user.id);
  return user;
};

const queueInvitationEmail: CollectionAfterChangeHook = async ({ doc, operation, req }) => {
  const targets = req.context.resendInviteFor as Set<number | string> | undefined;
  const isResendTarget = operation === 'create' ? req.context.sendInviteOnCreate === true : !!targets?.has(doc.id);
  delete req.context.sendInviteOnCreate;
  if (isResendTarget && operation !== 'create') targets?.delete(doc.id);

  // 設定済みの人へ送るとパスワード設定リンクの再発行になるため、ここでも積まない。
  // 最終判定は sendInvitation 側にもある。
  const shouldQueue = isResendTarget && doc.role === 'student_exhibitor' && !doc.activated_at;
  if (!shouldQueue) return doc;

  await req.payload.jobs.queue({ task: 'sendInvitation', input: { userId: doc.id }, req });
  return doc;
};

/**
 * 学生団体から他ロールへ変わった (実行委員への昇格等) 際、その人が学生団体としてアップロードした
 * メディアの owner を外す。used_in_published は false のまま残るため下書き画像は公開されない
 * (NULL にはしない: NULL は常に公開になる)。
 */
const detachMediaOnRoleChange: CollectionAfterChangeHook = async ({ doc, previousDoc, operation, req }) => {
  if (operation !== 'update') return doc;
  if (previousDoc?.role !== 'student_exhibitor' || doc.role === 'student_exhibitor') return doc;

  await req.payload.update({
    collection: 'media',
    where: { owner: { equals: previousDoc.id } },
    data: { owner: null },
    overrideAccess: true,
    req,
  });
  return doc;
};

export const Users: CollectionConfig = {
  slug: 'users',
  labels: { singular: 'ユーザー', plural: 'ユーザー' },
  admin: {
    useAsTitle: 'email',
    defaultColumns: ['email', 'role', 'invite_status'],
    components: { beforeListTable: ['./components/SendInviteBulkButton.tsx'] },
  },
  // ローカル認証は実行委員の緊急用。通常経路は Authentik OIDC (auth/strategy.ts)。
  // ローカルの http 開発では Secure Cookie がブラウザに保存されないため、公開 URL が https のときだけ付ける
  auth: { cookies: { secure: isHttpsUrl(optionalEnv('CMS_PUBLIC_URL')) } },
  // Payload 既定の同名エンドポイントより先に評価される
  endpoints: [forgotPasswordEndpoint],
  hooks: {
    beforeOperation: [enforcePasswordRequirement, replaceInitialPassword, guardResetToken],
    afterOperation: [markActivatedOnReset],
    beforeLogin: [rejectExecutivePasswordLogin],
    afterLogin: [markActivatedOnLogin],
    beforeChange: [captureResendInvite],
    afterChange: [queueInvitationEmail, detachMediaOnRoleChange],
  },
  fields: [
    {
      // 上書き定義。自分のレコードを更新できる学生団体が、自分のメールアドレスを
      // 書き換えられないようにする (読み取りは基底のまま制限しない)。
      name: 'email',
      type: 'email',
      access: { update: executiveOnlyField },
    },
    {
      // Authentik はメールアドレスの変更を許すため、突合は不変の sub で行う。
      // email で突合すると変更時に別ユーザーが作られ、student_exhibitions.owner の
      // unique 制約により本人が新しいレコードを作れなくなる。
      // IdP 移行で sub の体系が変わったときだけ、auth/authentik-endpoints.ts が
      // email で引き当てて一度だけ張り替える
      name: 'authentik_sub',
      type: 'text',
      unique: true,
      index: true,
      label: 'Authentik sub',
      admin: { readOnly: true, description: 'Authentik の sub。OIDC ログイン時に設定される' },
      access: { read: executiveOnlyField, update: executiveOnlyField },
    },
    {
      name: 'google_sub',
      type: 'text',
      unique: true,
      index: true,
      label: 'Google sub',
      admin: { readOnly: true, description: 'Google の sub。Google ログイン時に設定される' },
      access: { read: executiveOnlyField, update: executiveOnlyField },
    },
    {
      name: 'role',
      type: 'select',
      required: true,
      defaultValue: 'student_exhibitor',
      label: 'ロール',
      options: CMS_ROLES.map((role) => ({ label: ROLE_LABELS[role], value: role })),
      admin: { description: 'ロールはコード上の定義 (CMS_ROLES) からのみ決まる' },
      // 学生団体が自分のレコードを更新できるようになると、自分のロールを書き換えられる。
      // 読み取りは認証後の req.user.role 判定に要るため全員のまま保つ。
      access: { create: executiveOnlyField, update: executiveOnlyField },
    },
    {
      name: 'invite_status',
      type: 'select',
      label: '招待メール',
      options: INVITE_STATUSES.map(({ label, value }) => ({ label, value })),
      access: { read: executiveOnlyField, create: denyField, update: denyField },
    },
    {
      name: 'invite_sent_at',
      type: 'date',
      label: '招待送信日時',
      access: { read: executiveOnlyField, create: denyField, update: denyField },
    },
    {
      name: 'invite_error',
      type: 'text',
      label: '送信エラー',
      access: { read: executiveOnlyField, create: denyField, update: denyField },
    },
    {
      // 送信権を取った sendInvitation ジョブの ID。同じジョブの重複実行を弾くための内部値
      name: 'invite_claimed_job',
      type: 'number',
      admin: { hidden: true },
      access: { read: executiveOnlyField, create: denyField, update: denyField },
    },
    {
      name: 'activated_at',
      type: 'date',
      label: 'アカウント設定日時',
      admin: {
        position: 'sidebar',
        readOnly: true,
        description: 'パスワード設定またはログインを初めて確認した日時。入ると招待メールは送信されない',
        date: { pickerAppearance: 'dayAndTime' },
      },
      access: { read: executiveOnlyField, create: denyField, update: denyField },
    },
    {
      name: 'resend_invite',
      type: 'checkbox',
      label: '招待メールを送信',
      // 列を持たない指示フラグ。beforeChange が req.context に移してから消す
      virtual: true,
      admin: {
        condition: (data) => !data?.activated_at,
        components: { Field: './components/SendInviteButton.tsx' },
      },
      access: { create: executiveOnlyField, update: executiveOnlyField },
    },
    {
      // 新規作成画面でだけ、パスワード欄・確認欄に自動入力する (Users セクション参照)。
      name: 'initial_password_autofill',
      type: 'ui',
      admin: { components: { Field: './components/AutoFillInitialPassword.tsx' } },
    },
  ],
};
