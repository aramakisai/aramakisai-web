import type { PayloadRequest, TypedJobs } from 'payload';

import { requestJobStore, runJobs, type TargetTask } from './runner';

type RouteHandler = (request: Request, context: { params: Promise<{ slug?: string[] }> }) => Promise<Response>;

// Cloudflare のオリジン応答待ちの上限 (125 秒) から、保存の時間と打ち切り直前に始めたジョブの時間を引いた余裕
const RUN_DEADLINE_MS = 30_000;

/** 保存の commit 後に呼べるフックが Payload に無いため、route ハンドラが応答を返すまでの間に実行する */
export function withRequestJobs(handler: RouteHandler): RouteHandler {
  return async (request, context) => {
    const deadline = Date.now() + RUN_DEADLINE_MS;
    const store: NonNullable<ReturnType<typeof requestJobStore.getStore>> = { ids: [] };
    const response = await requestJobStore.run(store, () => handler(request, context));
    const { payload, ids } = store;
    if (payload) {
      try {
        await runJobs(payload, { ids, deadline });
      } catch (err) {
        payload.logger.error({ err, jobIds: ids }, 'request jobs failed');
      }
    }
    return response;
  };
}

/** req を渡して保存と同じトランザクションに挿入するため、保存が失敗するとジョブも残らない */
export async function queueRequestJob<T extends TargetTask>(
  req: PayloadRequest,
  args: { task: T; input: TypedJobs['tasks'][T]['input']; waitUntil?: Date },
): Promise<void> {
  const job = await req.payload.jobs.queue({ ...args, req } as Parameters<typeof req.payload.jobs.queue>[0]);
  const store = requestJobStore.getStore();
  if (!store) return;
  store.payload = req.payload;
  store.ids.push(job.id as number);
}
