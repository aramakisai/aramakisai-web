import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { queueRequestJob, withRequestJobs } from './request-jobs';
import { requestJobStore, runJobs } from './runner';

// 実 DB を要求するため、DATABASE_URL が無い環境ではスキップする
const hasDatabase = Boolean(process.env.DATABASE_URL && process.env.PAYLOAD_SECRET);

describe.skipIf(!hasDatabase)('リクエストが積んだジョブの実行', () => {
  let payload: Awaited<ReturnType<typeof import('payload').getPayload>>;
  let query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }>;
  let calls: number[] = [];
  /** ハンドラの中で行う追加の処理 */
  let inJob: (userId: number) => Promise<void> = async () => {};

  const req = () => ({ payload }) as never;
  const queue = (userId: number) => queueRequestJob(req(), { task: 'sendInvitation', input: { userId } });
  const send = (handler: () => Promise<Response>) =>
    withRequestJobs(handler)(new Request('http://localhost/api/test', { method: 'POST' }), {
      params: Promise.resolve({ slug: ['test'] }),
    });
  const rows = async () =>
    (await query('select total_tried::int as total_tried, processing from payload_jobs order by id')).rows;

  beforeAll(async () => {
    const { getPayload } = await import('payload');
    const config = (await import('../payload.config')).default;
    payload = await getPayload({ config });
    const { pool } = payload.db as unknown as { pool: { query: typeof query } };
    query = (text) => pool.query(text);

    for (const task of payload.config.jobs.tasks!) {
      task.handler = async ({ input }) => {
        const { userId } = input as { userId: number };
        calls.push(userId);
        await inJob(userId);
        return { output: {} };
      };
    }
  });

  beforeEach(async () => {
    await query('delete from payload_jobs');
    calls = [];
    inJob = async () => {};
  });

  afterEach(() => vi.restoreAllMocks());

  it('積んだジョブを応答を返す前に実行し、応答はそのまま返す', async () => {
    const original = new Response('ok', { status: 201 });
    let ranBeforeReturn = true;
    const response = await send(async () => {
      await queue(1);
      ranBeforeReturn = calls.length > 0;
      return original;
    });
    expect(ranBeforeReturn).toBe(false);
    expect(response).toBe(original);
    expect(calls).toEqual([1]);
    expect(await rows()).toEqual([]);
  });

  it('記録領域の無い文脈ではキューに入れるだけにする', async () => {
    await queue(1);
    expect(calls).toEqual([]);
    expect(await rows()).toEqual([{ total_tried: 0, processing: false }]);
  });

  it('リクエストが積んでいないジョブは実行しない', async () => {
    await queue(1);
    await send(async () => new Response());
    expect(calls).toEqual([]);
  });

  it('ジョブの処理中に積まれたジョブは記録せず、キューに残す', async () => {
    inJob = async (userId) => {
      if (userId === 1) await queue(2);
    };
    const id = (await payload.jobs.queue({ task: 'sendInvitation', input: { userId: 1 } })).id as number;
    const store = { ids: [] as number[] };
    await requestJobStore.run(store, () => runJobs(payload, { ids: [id], deadline: Date.now() + 30_000 }));
    expect(calls).toEqual([1]);
    expect(store.ids).toEqual([]);
    expect(await rows()).toEqual([{ total_tried: 0, processing: false }]);
  });

  it('ジョブが失敗しても応答を変えず、ジョブは残る', async () => {
    inJob = async () => {
      throw new Error('失敗させるテスト');
    };
    const response = await send(async () => {
      await queue(1);
      return new Response('ok', { status: 200 });
    });
    expect(response.status).toBe(200);
    expect(await rows()).toEqual([{ total_tried: 1, processing: false }]);
  });

  it('JobRunner が例外を投げても応答を返し、ログに出す', async () => {
    const error = vi.spyOn(payload.logger, 'error');
    const original = new Response('ok');
    const response = await send(async () => {
      await queue(1);
      vi.spyOn(payload.db.drizzle, 'execute').mockRejectedValueOnce(new Error('接続できません'));
      return original;
    });
    expect(response).toBe(original);
    expect(calls).toEqual([]);
    expect(error).toHaveBeenCalled();
  });

  it('開始から 30 秒を過ぎたら新たに実行しない', async () => {
    await send(async () => {
      await queue(1);
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30_001);
      return new Response();
    });
    vi.restoreAllMocks();
    expect(calls).toEqual([]);
    expect(await rows()).toEqual([{ total_tried: 0, processing: false }]);
  });
});
