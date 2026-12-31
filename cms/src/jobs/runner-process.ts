/**
 * runner-processes.int.test.ts が起動する子プロセス。独立したセマフォと DB 接続を持つ実行主体になる。
 * stdin に 1 行届いたら runJobs し、ハンドラに渡った userId を 1 行の JSON で出力する。
 */
import { once } from 'node:events';

import { getPayload } from 'payload';

import config from '../payload.config';
import { runJobs } from './runner';

const payload = await getPayload({ config });
const calls: number[] = [];
for (const task of payload.config.jobs.tasks!) {
  task.handler = async ({ input }) => {
    calls.push((input as { userId: number }).userId);
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { output: {} };
  };
}

process.stdout.write('ready\n');
await once(process.stdin, 'data');
const summary = await runJobs(payload, { deadline: Date.now() + 30_000 });
process.stdout.write(`result ${JSON.stringify({ calls, summary })}\n`);
process.exit(0);
