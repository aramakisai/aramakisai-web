import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// 実 DB を要求するため、DATABASE_URL が無い環境ではスキップする
const hasDatabase = Boolean(process.env.DATABASE_URL && process.env.PAYLOAD_SECRET);

const cmsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const JOBS = 24;

// 同じプロセス内ではセマフォが確保を直列化するため、DB 側の排他は別プロセスでしか確かめられない
describe.skipIf(!hasDatabase)('別プロセスからの同時実行', () => {
  let payload: Awaited<ReturnType<typeof import('payload').getPayload>>;
  let query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }>;
  const children: ChildProcessWithoutNullStreams[] = [];

  beforeAll(async () => {
    const { getPayload } = await import('payload');
    const config = (await import('../payload.config')).default;
    payload = await getPayload({ config });
    const { pool } = payload.db as unknown as { pool: { query: typeof query } };
    query = (text) => pool.query(text);
    await query('delete from payload_jobs');
  });

  afterAll(async () => {
    for (const child of children) child.kill();
    await query?.('delete from payload_jobs');
  });

  /** 子プロセスを起動し、指定の接頭辞で始まる stdout の行を待てるようにする */
  function start() {
    const child = spawn(process.execPath, ['--import', 'tsx/esm', 'src/jobs/runner-process.ts'], { cwd: cmsRoot });
    children.push(child);
    let output = '';
    child.stderr.on('data', (chunk) => (output += chunk));
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const next = async (prefix: string) => {
      for (;;) {
        const { value, done } = await lines.next();
        if (done) throw new Error(`子プロセスが終了した: ${output}`);
        output += `${value}\n`;
        if (value.startsWith(prefix)) return value.slice(prefix.length);
      }
    };
    return { child, next };
  }

  it('2 プロセスが同じジョブ群を同時に実行しても、各ジョブは 1 回だけ実行される', async () => {
    const userIds = Array.from({ length: JOBS }, (_, i) => i + 1);
    for (const userId of userIds) await payload.jobs.queue({ task: 'sendInvitation', input: { userId } });

    const workers = [start(), start()];
    await Promise.all(workers.map((worker) => worker.next('ready')));
    for (const worker of workers) worker.child.stdin.write('go\n');
    const results = await Promise.all(
      workers.map(
        async (worker) =>
          JSON.parse(await worker.next('result ')) as { calls: number[]; summary: Record<string, number> },
      ),
    );

    // 両方が実行していなければ、重なりを確かめたことにならない
    for (const { calls } of results) expect(calls.length).toBeGreaterThan(0);
    expect(results.flatMap(({ calls }) => calls).sort((a, b) => a - b)).toEqual(userIds);
    expect(results[0]!.summary.claimed! + results[1]!.summary.claimed!).toBe(JOBS);
    expect((await query('select id from payload_jobs')).rows).toEqual([]);
  }, 60_000);
});
