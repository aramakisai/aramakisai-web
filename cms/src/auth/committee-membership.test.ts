import { describe, expect, it, vi } from 'vitest';

import { createCommitteeMembership } from './committee-membership';

const res = (status: number) => new Response('{}', { status });
const tokenOk = () => new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 });

function setup(handler: (url: string) => Promise<Response> | Response) {
  const fetchFn = vi.fn((url: string | URL | Request, _init?: RequestInit) =>
    Promise.resolve(handler(String(url))),
  );
  const logger = { warn: vi.fn() };
  const membership = createCommitteeMembership({
    group: 'all@example.com',
    logger,
    fetchFn: fetchFn as unknown as typeof fetch,
    timeoutMs: 50,
  });
  return { membership, fetchFn, logger };
}

const dir = (status: number) => (url: string) =>
  url.includes('metadata.google.internal') ? tokenOk() : res(status);

describe('CommitteeMembership.check', () => {
  it('200 は member', async () => {
    const { membership, fetchFn } = setup(dir(200));
    expect(await membership.check('a@b.c')).toEqual({ kind: 'member' });
    const dirCall = fetchFn.mock.calls[1]!;
    expect(String(dirCall[0])).toBe(
      'https://admin.googleapis.com/admin/directory/v1/groups/all%40example.com/members/a%40b.c',
    );
    expect((dirCall[1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer tok' });
    expect(String(fetchFn.mock.calls[0]![0])).toContain('admin.directory.group.member.readonly');
  });

  it.each([400, 404])('%i は not_member', async (status) => {
    const { membership } = setup(dir(status));
    expect(await membership.check('a@b.c')).toEqual({ kind: 'not_member' });
  });

  it.each([403, 500, 503])('%i は unavailable(http)でログにメールを出さない', async (status) => {
    const { membership, logger } = setup(dir(status));
    expect(await membership.check('a@b.c')).toEqual({ kind: 'unavailable', reason: 'http', status });
    expect(logger.warn).toHaveBeenCalledWith({ reason: 'http', status }, expect.any(String));
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('a@b.c');
  });

  it('トークン取得の HTTP 失敗は unavailable(token)', async () => {
    const { membership, logger } = setup(() => res(500));
    expect(await membership.check('a@b.c')).toEqual({
      kind: 'unavailable',
      reason: 'token',
      status: 500,
    });
    expect(logger.warn).toHaveBeenCalledWith({ reason: 'token', status: 500 }, expect.any(String));
  });

  it('トークン取得のネットワーク失敗は unavailable(token)', async () => {
    const { membership } = setup(() => {
      throw new Error('ENETUNREACH');
    });
    expect(await membership.check('a@b.c')).toEqual({ kind: 'unavailable', reason: 'token' });
  });

  it('Directory API が応答しなければ timeout', async () => {
    const logger = { warn: vi.fn() };
    const fetchFn = (url: string | URL | Request, init?: RequestInit) =>
      String(url).includes('metadata.google.internal')
        ? Promise.resolve(tokenOk())
        : new Promise<Response>((_, reject) =>
            init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)),
          );
    const membership = createCommitteeMembership({
      group: 'g',
      logger,
      fetchFn: fetchFn as unknown as typeof fetch,
      timeoutMs: 20,
    });
    expect(await membership.check('a@b.c')).toEqual({ kind: 'unavailable', reason: 'timeout' });
    expect(logger.warn).toHaveBeenCalledWith({ reason: 'timeout' }, expect.any(String));
  });

  it('結果をキャッシュしない', async () => {
    const { membership, fetchFn } = setup(dir(200));
    await membership.check('a@b.c');
    await membership.check('a@b.c');
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });
});
