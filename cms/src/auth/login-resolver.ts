import { randomBytes } from 'crypto';

import type { Payload, PayloadRequest, Where } from 'payload';

import type { CommitteeMembership } from './committee-membership';

export interface GoogleIdentity {
  sub: string;
  /** 小文字に揃えてあること */
  email: string;
  emailVerified: boolean;
}

export type LoginDenyReason = 'unverified' | 'not_member' | 'retry';

export type LoginDecision =
  | { kind: 'allow'; userId: number; role: 'executive' | 'student_exhibitor' }
  | { kind: 'deny'; reason: LoginDenyReason };

export interface LoginResolver {
  resolve(identity: GoogleIdentity): Promise<LoginDecision>;
}

type Deps = { payload: Payload; membership: CommitteeMembership };

type UserRow = { id: number; role: 'executive' | 'student_exhibitor'; activated_at?: string | null };

/**
 * users の更新はすべて同じトランザクションに載せる。google_sub の unique 制約に対し、
 * 重複解消の途中で失敗しても他人の sub だけが消えた状態を残さないため。
 */
export function createLoginResolver({ payload, membership }: Deps): LoginResolver {
  const deny = (reason: LoginDenyReason): LoginDecision => ({ kind: 'deny', reason });

  return {
    async resolve(identity) {
      if (!identity.emailVerified) return deny('unverified');
      const result = await membership.check(identity.email);
      if (result.kind === 'unavailable') return deny('retry');

      const txId = await payload.db.beginTransaction();
      const req = { transactionID: txId ?? undefined } as unknown as PayloadRequest;
      const find = async (where: Where) =>
        (
          await payload.find({ collection: 'users', depth: 0, limit: 1, overrideAccess: true, where, req })
        ).docs[0] as unknown as UserRow | undefined;
      const freeSub = () =>
        payload.update({
          collection: 'users',
          where: { google_sub: { equals: identity.sub } },
          data: { google_sub: null },
          overrideAccess: true,
          req,
        });

      try {
        let decision: LoginDecision;
        if (result.kind === 'member') {
          const existing =
            (await find({ google_sub: { equals: identity.sub } })) ??
            (await find({ email: { equals: identity.email } }));
          await freeSub();
          if (existing) {
            // 出展者に伝わっているパスワードで実行委員の権限を得られないよう乱数に替え、今回以外のセッションを無効にする
            const fromExhibitor = existing.role === 'student_exhibitor';
            await payload.update({
              collection: 'users',
              id: existing.id,
              data: {
                google_sub: identity.sub,
                email: identity.email,
                role: 'executive',
                ...(fromExhibitor ? { password: randomBytes(32).toString('hex'), sessions: [] } : {}),
              },
              overrideAccess: true,
              context: { skipPasswordRequirement: true },
              req,
            });
            decision = { kind: 'allow', userId: existing.id, role: 'executive' };
          } else {
            const created = await payload.create({
              collection: 'users',
              data: {
                google_sub: identity.sub,
                email: identity.email,
                role: 'executive',
                password: randomBytes(32).toString('hex'),
              },
              overrideAccess: true,
              context: { skipPasswordRequirement: true },
              req,
            });
            decision = { kind: 'allow', userId: created.id, role: 'executive' };
          }
        } else {
          const existing = await find({ email: { equals: identity.email } });
          if (existing?.role !== 'student_exhibitor') {
            decision = deny('not_member');
          } else {
            await freeSub();
            await payload.update({
              collection: 'users',
              id: existing.id,
              data: {
                google_sub: identity.sub,
                // markActivated (collections/users.ts) と同じく、未設定のときだけ初回ログインとして記録する
                ...(existing.activated_at ? {} : { activated_at: new Date().toISOString() }),
              },
              overrideAccess: true,
              req,
            });
            decision = { kind: 'allow', userId: existing.id, role: 'student_exhibitor' };
          }
        }
        if (txId) await payload.db.commitTransaction(txId);
        return decision;
      } catch (e) {
        if (txId) await payload.db.rollbackTransaction(txId);
        throw e;
      }
    },
  };
}
