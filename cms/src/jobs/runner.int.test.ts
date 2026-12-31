import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { recoverStale, runJobs } from './runner';

// 実 DB を要求するため、DATABASE_URL が無い環境ではスキップする
const hasDatabase = Boolean(process.env.DATABASE_URL && process.env.PAYLOAD_SECRET);

describe.skipIf(!hasDatabase)('ジョブの実行', () => {
  let payload: Awaited<ReturnType<typeof import('payload').getPayload>>;
  let query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }>;
  /** 差し替えたハンドラに渡った userId (招待) */
  let calls: number[] = [];
  let running = 0;
  let maxRunning = 0;
  let fail = false;

  const soon = () => ({ deadline: Date.now() + 30_000 });

  async function queue(userId: number, waitUntil?: Date) {
    const job = await payload.jobs.queue({ task: 'sendInvitation', input: { userId }, waitUntil });
    return job.id as number;
  }

  async function row(id: number) {
    const { rows } = await query(
      `select processing, total_tried::int as total_tried, has_error, updated_at from payload_jobs where id = ${id}`,
    );
    return rows[0];
  }

  /** 実行主体が止まった状態を作る */
  async function markProcessing(id: number, minutesAgo: number) {
    await query(
      `update payload_jobs set processing = true, updated_at = now() - interval '${minutesAgo} minutes' where id = ${id}`,
    );
  }

  beforeAll(async () => {
    const { getPayload } = await import('payload');
    const config = (await import('../payload.config')).default;
    payload = await getPayload({ config });
    const { pool } = payload.db as unknown as { pool: { query: typeof query } };
    query = (text) => pool.query(text);

    // 送信や purge はせず、確保と実行の振る舞いだけを見る
    for (const task of payload.config.jobs.tasks!) {
      task.handler = async ({ input }) => {
        maxRunning = Math.max(maxRunning, ++running);
        await new Promise((resolve) => setTimeout(resolve, 50));
        running--;
        calls.push((input as { userId: number }).userId);
        if (fail) throw new Error('失敗させるテスト');
        return { output: {} };
      };
    }
  });

  beforeEach(async () => {
    // ID 指定なしの実行は残っている行をすべて拾うため、他のテストの行を消してから始める
    await query('delete from payload_jobs');
    calls = [];
    maxRunning = 0;
    fail = false;
  });

  async function idleInTransaction() {
    const { rows } = await query(
      "select count(*)::int as n from pg_stat_activity where datname = current_database() and state = 'idle in transaction'",
    );
    return rows[0]!.n as number;
  }

  it('存在しない ID への runByID の後に idle in transaction の接続が増えない', async () => {
    const before = await idleInTransaction();
    await expect(payload.jobs.runByID({ id: 999_999_999, silent: true })).rejects.toThrow();
    expect(await idleInTransaction()).toBe(before);
  });

  it('確保した行を Payload の runByID が実行し、成功した行は残らない', async () => {
    const id = await queue(1);
    await expect(runJobs(payload, { ids: [id], ...soon() })).resolves.toEqual({ claimed: 1, succeeded: 1, failed: 0 });
    expect(calls).toEqual([1]);
    expect(await row(id)).toBeUndefined();
  });

  it('同じ ID への同時 2 呼び出しでハンドラは 1 回だけ呼ばれる', async () => {
    const id = await queue(1);
    const results = await Promise.all([
      runJobs(payload, { ids: [id], ...soon() }),
      runJobs(payload, { ids: [id], ...soon() }),
    ]);
    expect(calls).toEqual([1]);
    expect(results.map((result) => result.claimed).sort()).toEqual([0, 1]);
  });

  it('対象外タスクの行は確保も回収もしない', async () => {
    const id = await queue(1);
    await query(`update payload_jobs set task_slug = 'inline' where id = ${id}`);
    const stale = await queue(2);
    await query(`update payload_jobs set task_slug = 'inline' where id = ${stale}`);
    await markProcessing(stale, 11);
    const before = [await row(id), await row(stale)];

    await expect(recoverStale(payload)).resolves.toEqual({ recovered: 0 });
    await expect(runJobs(payload, soon())).resolves.toMatchObject({ claimed: 0 });
    await expect(runJobs(payload, { ids: [id, stale], ...soon() })).resolves.toMatchObject({ claimed: 0 });
    expect([await row(id), await row(stale)]).toEqual(before);
  });

  it('実行予定時刻前の行は確保しない', async () => {
    const id = await queue(1, new Date(Date.now() + 60_000));
    await expect(runJobs(payload, { ids: [id], ...soon() })).resolves.toMatchObject({ claimed: 0 });
    await expect(runJobs(payload, soon())).resolves.toMatchObject({ claimed: 0 });
    expect(await row(id)).toMatchObject({ processing: false, total_tried: 0 });
  });

  it('10 分更新の無い処理中の行だけを回収する', async () => {
    const stale = await queue(1);
    const active = await queue(2);
    await markProcessing(stale, 11);
    await markProcessing(active, 9);

    await expect(recoverStale(payload)).resolves.toEqual({ recovered: 1 });
    expect(await row(stale)).toMatchObject({ processing: false });
    expect(await row(active)).toMatchObject({ processing: true });
  });

  it('失敗したジョブは同じ呼び出しで再び確保せず、例外を投げない', async () => {
    fail = true;
    const id = await queue(1);
    await expect(runJobs(payload, soon())).resolves.toEqual({ claimed: 1, succeeded: 0, failed: 1 });
    expect(calls).toEqual([1]);
    expect(await row(id)).toMatchObject({ processing: false, has_error: false, total_tried: 1 });
  });

  it('runByID が reject しても失敗に数える', async () => {
    await queue(1);
    vi.spyOn(payload.jobs, 'runByID').mockRejectedValueOnce(new Error('接続できません'));
    await expect(runJobs(payload, soon())).resolves.toEqual({ claimed: 1, succeeded: 0, failed: 1 });
  });

  it('同時の 2 呼び出しでも実行中は 2 件を超えない', async () => {
    for (let userId = 1; userId <= 6; userId++) await queue(userId);
    const results = await Promise.all([runJobs(payload, soon()), runJobs(payload, soon())]);
    expect(maxRunning).toBe(2);
    expect(calls.sort()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(results[0].claimed + results[1].claimed).toBe(6);
  });

  it('打ち切り時刻を過ぎたら確保せず、空きを待つ間に過ぎた場合も確保しない', async () => {
    const id = await queue(1);
    await expect(runJobs(payload, { ids: [id], deadline: Date.now() - 1 })).resolves.toMatchObject({ claimed: 0 });

    const others = [await queue(2), await queue(3)];
    const first = runJobs(payload, { ids: others, ...soon() });
    // 先の呼び出しが空きを使い切っている間に打ち切りを迎える
    await expect(runJobs(payload, { ids: [id], deadline: Date.now() + 10 })).resolves.toMatchObject({ claimed: 0 });
    await first;
    expect(await row(id)).toMatchObject({ processing: false, total_tried: 0 });
  });

  it('モジュールが複製されても実行中は 2 件を超えない', async () => {
    for (let userId = 1; userId <= 6; userId++) await queue(userId);
    vi.resetModules();
    const first = await import('./runner');
    vi.resetModules();
    const second = await import('./runner');
    expect(first.runJobs).not.toBe(second.runJobs);

    await Promise.all([first.runJobs(payload, soon()), second.runJobs(payload, soon())]);

    expect(maxRunning).toBe(2);
    expect(calls.sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });
});
