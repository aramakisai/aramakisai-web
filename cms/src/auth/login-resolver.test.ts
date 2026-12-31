import { describe, expect, it, vi } from 'vitest';

import type { Payload } from 'payload';

import type { CommitteeMembership, MembershipResult } from './committee-membership';
import { createLoginResolver } from './login-resolver';

type Row = Record<string, unknown> & { id: number };

function setup(rows: Row[], membership: MembershipResult) {
  const users: Row[] = rows.map((r) => ({ google_sub: null, activated_at: null, ...r }));
  const calls: string[] = [];
  const matches = (row: Row, where: Record<string, { equals: unknown }>) =>
    Object.entries(where).every(([k, v]) => row[k] === v.equals);
  const payload = {
    db: {
      beginTransaction: async () => (calls.push('begin'), 'tx'),
      commitTransaction: async () => void calls.push('commit'),
      rollbackTransaction: async () => void calls.push('rollback'),
    },
    find: async ({ where }: { where: never }) => ({ docs: users.filter((u) => matches(u, where)) }),
    update: async ({ id, where, data }: { id?: number; where?: never; data: Row }) => {
      calls.push(`update:${id ?? 'where'}`);
      for (const u of users.filter((u) => (id !== undefined ? u.id === id : matches(u, where!)))) Object.assign(u, data);
    },
    create: async ({ data }: { data: Row }) => {
      const row: Row = { activated_at: null, ...data, id: 100 };
      users.push(row);
      return row;
    },
  } as unknown as Payload;
  const check = vi.fn(async () => membership);
  const resolver = createLoginResolver({ payload, membership: { check } as CommitteeMembership });
  return { resolver, users, calls, check };
}

const id = { sub: 'g-1', email: 'a@example.test', emailVerified: true }; // # confidential:allow
const member: MembershipResult = { kind: 'member' };
const notMember: MembershipResult = { kind: 'not_member' };

describe('LoginResolver', () => {
  it('unverified: 所属判定をせず拒否する', async () => {
    const { resolver, check } = setup([], member);
    expect(await resolver.resolve({ ...id, emailVerified: false })).toEqual({ kind: 'deny', reason: 'unverified' });
    expect(check).not.toHaveBeenCalled();
  });

  it('retry: 判定不能は拒否し users に触れない', async () => {
    const { resolver, calls } = setup([], { kind: 'unavailable', reason: 'http' });
    expect(await resolver.resolve(id)).toEqual({ kind: 'deny', reason: 'retry' });
    expect(calls).toEqual([]);
  });

  it('member + 既存の実行委員 (sub で照合): email を Google の値に更新する', async () => {
    const { resolver, users } = setup(
      [{ id: 1, role: 'executive', email: 'old@example.test', google_sub: 'g-1' }], // # confidential:allow
      member,
    );
    expect(await resolver.resolve(id)).toEqual({ kind: 'allow', userId: 1, role: 'executive' });
    expect(users[0]).toMatchObject({ email: 'a@example.test', google_sub: 'g-1', role: 'executive' }); // # confidential:allow
    expect(users[0]).not.toHaveProperty('password');
  });

  it('member + 出展者の行 (email で照合): 実行委員に変え、パスワードを乱数にしセッションを空にする', async () => {
    const { resolver, users } = setup([{ id: 2, role: 'student_exhibitor', email: id.email }], member);
    expect(await resolver.resolve(id)).toEqual({ kind: 'allow', userId: 2, role: 'executive' });
    expect(users[0]).toMatchObject({ role: 'executive', google_sub: 'g-1', sessions: [] });
    expect(users[0].password).toMatch(/^[0-9a-f]{64}$/);
  });

  it('member + 該当なし: 実行委員を新規作成する', async () => {
    const { resolver, users } = setup([], member);
    expect(await resolver.resolve(id)).toEqual({ kind: 'allow', userId: 100, role: 'executive' });
    expect(users[0]).toMatchObject({ email: id.email, google_sub: 'g-1', role: 'executive' });
  });

  it('member: 同じ google_sub を持つ他の行は保存の前に空にする', async () => {
    const { resolver, users } = setup(
      [
        { id: 3, role: 'student_exhibitor', email: 'x@example.test', google_sub: 'g-1' }, // # confidential:allow
        { id: 4, role: 'executive', email: 'other@example.test' }, // # confidential:allow
      ],
      member,
    );
    // sub で 3 が見つかる。email の行 4 ではなく 3 が実行委員になり、sub を持つのは 3 だけ
    expect(await resolver.resolve(id)).toMatchObject({ kind: 'allow', userId: 3 });
    expect(users.filter((u) => u.google_sub === 'g-1').map((u) => u.id)).toEqual([3]);
  });

  it('not_member + 出展者の初回: google_sub を上書きし activated_at を記録する。email は変えない', async () => {
    const { resolver, users, calls } = setup(
      [
        { id: 5, role: 'student_exhibitor', email: id.email, google_sub: 'old' },
        { id: 6, role: 'student_exhibitor', email: 'b@example.test', google_sub: 'g-1' }, // # confidential:allow
      ],
      notMember,
    );
    expect(await resolver.resolve(id)).toEqual({ kind: 'allow', userId: 5, role: 'student_exhibitor' });
    expect(users[0]).toMatchObject({ google_sub: 'g-1', email: id.email });
    expect(typeof users[0].activated_at).toBe('string');
    expect(users[1].google_sub).toBeNull();
    expect(calls).toEqual(['begin', 'update:where', 'update:5', 'commit']);
  });

  it('not_member + 出展者の 2 回目以降: activated_at を書き換えない', async () => {
    const { resolver, users } = setup(
      [{ id: 5, role: 'student_exhibitor', email: id.email, activated_at: '2026-01-01T00:00:00.000Z' }],
      notMember,
    );
    await resolver.resolve(id);
    expect(users[0].activated_at).toBe('2026-01-01T00:00:00.000Z');
  });

  it('not_member + 実行委員の行: 拒否し行を変えない', async () => {
    const { resolver, users } = setup([{ id: 7, role: 'executive', email: id.email }], notMember);
    expect(await resolver.resolve(id)).toEqual({ kind: 'deny', reason: 'not_member' });
    expect(users[0].google_sub).toBeNull();
  });

  it('not_member + 該当なし: 拒否しアカウントを作らない', async () => {
    const { resolver, users } = setup([], notMember);
    expect(await resolver.resolve(id)).toEqual({ kind: 'deny', reason: 'not_member' });
    expect(users).toEqual([]);
  });
});
