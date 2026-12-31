import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CommitteeMembership, MembershipResult } from './committee-membership';

// 実 DB を要求するため、DATABASE_URL が無い環境ではスキップする
const hasDatabase = Boolean(process.env.DATABASE_URL && process.env.PAYLOAD_SECRET);

describe.skipIf(!hasDatabase)('Google ログイン後の users の更新', () => {
  let payload: Awaited<ReturnType<typeof import('payload').getPayload>>;
  let resolve: (email: string, sub: string, kind: MembershipResult['kind']) => Promise<unknown>;
  const createdIds: number[] = [];

  const suffix = String(process.pid);
  let counter = 0;
  const next = () => counter++;
  const emailOf = (n: number) => `gl-resolver-${suffix}-${n}@test.local`;
  const subOf = (n: number) => `gl-sub-${suffix}-${n}`;

  const getUser = async (id: number) =>
    (await payload.findByID({ collection: 'users', id, overrideAccess: true, showHiddenFields: true })) as unknown as Record<
      string,
      unknown
    > & { id: number };

  const createExhibitor = async (email: string) => {
    const user = (await payload.create({
      collection: 'users',
      data: { email, role: 'student_exhibitor', password: 'exhibitor-Passw0rd!' },
      overrideAccess: true,
    })) as { id: number };
    createdIds.push(user.id);
    return user;
  };

  beforeAll(async () => {
    const { getPayload } = await import('payload');
    const config = (await import('../payload.config')).default;
    const { createLoginResolver } = await import('./login-resolver');
    payload = await getPayload({ config });
    resolve = async (email, sub, kind) => {
      const membership: CommitteeMembership = {
        check: async () => (kind === 'unavailable' ? { kind, reason: 'http' } : { kind }),
      };
      const result = await createLoginResolver({ payload, membership }).resolve({ sub, email, emailVerified: true });
      if (result.kind === 'allow' && !createdIds.includes(result.userId)) createdIds.push(result.userId);
      return result;
    };
  });

  afterAll(async () => {
    if (!payload) return;
    for (const id of createdIds) {
      await payload.delete({ collection: 'users', id, overrideAccess: true }).catch(() => null);
    }
  });

  it('実行委員を新規作成し、再ログインでは google_sub で照合して email を Google の値に更新する', async () => {
    const n = next();
    const created = (await resolve(emailOf(n), subOf(n), 'member')) as { userId: number; role: string };
    expect(created.role).toBe('executive');
    const row = await getUser(created.userId);
    expect(row).toMatchObject({ role: 'executive', google_sub: subOf(n), email: emailOf(n) });

    const renamed = emailOf(next());
    const again = (await resolve(renamed, subOf(n), 'member')) as { userId: number };
    expect(again.userId).toBe(created.userId);
    expect((await getUser(created.userId)).email).toBe(renamed);
  });

  it('グループから外れた実行委員は拒否され、行は変わらない', async () => {
    const n = next();
    const { userId } = (await resolve(emailOf(n), subOf(n), 'member')) as { userId: number };
    expect(await resolve(emailOf(n), subOf(n), 'not_member')).toEqual({ kind: 'deny', reason: 'not_member' });
    expect(await getUser(userId)).toMatchObject({ role: 'executive', google_sub: subOf(n), email: emailOf(n) });
  });

  it('所属判定が不能なら拒否し、users を作らない', async () => {
    const n = next();
    expect(await resolve(emailOf(n), subOf(n), 'unavailable')).toEqual({ kind: 'deny', reason: 'retry' });
    const found = await payload.find({ collection: 'users', where: { email: { equals: emailOf(n) } }, overrideAccess: true });
    expect(found.totalDocs).toBe(0);
  });

  it('出展者の初回ログインで activated_at を記録し、2 回目は書き換えない。email は変えない', async () => {
    const n = next();
    const exhibitor = await createExhibitor(emailOf(n));
    expect((await getUser(exhibitor.id)).activated_at).toBeFalsy();

    const first = await resolve(emailOf(n), subOf(n), 'not_member');
    expect(first).toEqual({ kind: 'allow', userId: exhibitor.id, role: 'student_exhibitor' });
    const row = await getUser(exhibitor.id);
    expect(row).toMatchObject({ role: 'student_exhibitor', google_sub: subOf(n), email: emailOf(n) });
    expect(row.activated_at).toBeTruthy();

    await resolve(emailOf(n), subOf(n), 'not_member');
    expect((await getUser(exhibitor.id)).activated_at).toBe(row.activated_at);
  });

  it('出展者として照合できない利用者は拒否され、アカウントを作らない', async () => {
    const n = next();
    expect(await resolve(emailOf(n), subOf(n), 'not_member')).toEqual({ kind: 'deny', reason: 'not_member' });
    const found = await payload.find({ collection: 'users', where: { email: { equals: emailOf(n) } }, overrideAccess: true });
    expect(found.totalDocs).toBe(0);
  });

  it('兼務の利用者 (出展者として招待済みで所属) は実行委員になる', async () => {
    const n = next();
    const exhibitor = await createExhibitor(emailOf(n));
    expect(await resolve(emailOf(n), subOf(n), 'member')).toEqual({
      kind: 'allow',
      userId: exhibitor.id,
      role: 'executive',
    });
    expect(await getUser(exhibitor.id)).toMatchObject({ role: 'executive', google_sub: subOf(n) });
  });

  it('出展者から実行委員に変えると、パスワードが乱数に替わり他のセッションが無効になる', async () => {
    const n = next();
    const exhibitor = await createExhibitor(emailOf(n));
    // 出展者の作成は渡したパスワードを乱数に差し替えるため、更新で既知のパスワードを入れる
    await payload.update({
      collection: 'users',
      id: exhibitor.id,
      data: { password: 'exhibitor-Passw0rd!' },
      overrideAccess: true,
    });
    await payload.login({ collection: 'users', data: { email: emailOf(n), password: 'exhibitor-Passw0rd!' } });
    const before = await getUser(exhibitor.id);
    expect((before.sessions as unknown[]).length).toBeGreaterThan(0);

    await resolve(emailOf(n), subOf(n), 'member');

    const after = await getUser(exhibitor.id);
    expect(after.sessions ?? []).toHaveLength(0);
    expect(after.hash).not.toBe(before.hash);
    await expect(
      payload.login({ collection: 'users', data: { email: emailOf(n), password: 'exhibitor-Passw0rd!' } }),
    ).rejects.toThrow();
  });

  it('google_sub を保存する前に、同じ値を持つ他の行の値を空にする', async () => {
    const sub = subOf(next());
    const holder = (await resolve(emailOf(next()), sub, 'member')) as { userId: number };
    expect((await getUser(holder.userId)).google_sub).toBe(sub);

    const exhibitor = await createExhibitor(emailOf(next()));
    const email = (await getUser(exhibitor.id)).email as string;
    expect(await resolve(email, sub, 'not_member')).toMatchObject({ kind: 'allow', userId: exhibitor.id });
    expect((await getUser(holder.userId)).google_sub).toBeFalsy();
    expect((await getUser(exhibitor.id)).google_sub).toBe(sub);
  });
});
