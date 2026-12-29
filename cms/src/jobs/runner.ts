import { AsyncLocalStorage } from 'node:async_hooks';

import { sql } from '@payloadcms/db-postgres';
import type { Payload } from 'payload';

export type TargetTask = 'sendInvitation' | 'purgeMediaEdgeCache';

export interface RunJobsOptions {
  /** 指定時はこの ID のうち期限が到来したものだけを対象にする */
  readonly ids?: readonly number[];
  /** この時刻を過ぎたら新たに確保しない (Date.now() 基準のミリ秒) */
  readonly deadline: number;
}

export interface RunSummary {
  readonly claimed: number;
  readonly succeeded: number;
  readonly failed: number;
}

type RequestJobStore = { payload?: Payload; ids: number[] };

// Payload のインスタンスはプロセスで共有され、フックは最初に初期化した側のバンドルのコードで動くため、
// モジュールが複製されても同じ記録領域を指すよう globalThis に置く
const STORE_KEY = Symbol.for('aramakisai.requestJobStore');
const globals = globalThis as { [STORE_KEY]?: AsyncLocalStorage<RequestJobStore> };

/** リクエストが積んだジョブの記録領域 */
export const requestJobStore = (globals[STORE_KEY] ??= new AsyncLocalStorage<RequestJobStore>());

// 本番には対象外のジョブ行が残りうるため、確保と回収のすべての条件に含める
const TARGET_TASKS: readonly TargetTask[] = ['sendInvitation', 'purgeMediaEdgeCache'];
const targetTasks = sql.join(
  TARGET_TASKS.map((task) => sql`${task}`),
  sql`, `,
);
const idList = (ids: readonly number[]) =>
  sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );

// DB プール 5 本のうち 3 本を通常のリクエストに残すため、呼び出しをまたいでプロセス全体で数える
// 記録領域と同じく、モジュールが複製されても上限が分かれないよう globalThis に置く
const SLOTS_KEY = Symbol.for('aramakisai.jobSlots');
const slotGlobals = globalThis as { [SLOTS_KEY]?: { free: number; waiters: Set<() => void> } };
const slots = (slotGlobals[SLOTS_KEY] ??= { free: 2, waiters: new Set() });

function releaseSlots(count: number): void {
  if (!count) return;
  slots.free += count;
  for (const wake of slots.waiters) wake();
}

function slotReleased(deadline: number): Promise<void> {
  return new Promise((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      slots.waiters.delete(wake);
      resolve();
    };
    const timer = setTimeout(wake, deadline - Date.now());
    slots.waiters.add(wake);
  });
}

type ClaimedJob = { id: number; task_slug: TargetTask };

/**
 * Payload 3.88.0 のジョブ取得には排他がないため、条件付き UPDATE で先に確保する。
 * 副問い合わせを CTE にするのは、プランナが LIMIT 付きの副問い合わせを再実行して上限を超えるのを防ぐため。
 */
async function claim(
  payload: Payload,
  limit: number,
  ids: readonly number[] | undefined,
  tried: readonly number[],
): Promise<ClaimedJob[]> {
  const result = await payload.db.drizzle.execute(sql`
    WITH "picked" AS MATERIALIZED (
      SELECT "id" FROM "payload_jobs"
      WHERE "task_slug" IN (${targetTasks})
        AND "completed_at" IS NULL
        AND "has_error" IS NOT TRUE
        AND "processing" = false
        AND ("wait_until" IS NULL OR "wait_until" <= now())
        ${ids ? sql`AND "id" IN (${idList(ids)})` : sql``}
        ${tried.length ? sql`AND "id" NOT IN (${idList(tried)})` : sql``}
      ORDER BY "created_at"
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "payload_jobs" AS "job" SET "processing" = true, "updated_at" = now()
    FROM "picked" WHERE "job"."id" = "picked"."id"
    RETURNING "job"."id", "job"."task_slug"`);
  return result.rows as ClaimedJob[];
}

async function run(payload: Payload, { id, task_slug: task }: ClaimedJob): Promise<boolean> {
  try {
    // ハンドラの失敗は reject にならず、Payload がジョブ行に記録して status で返す
    // ハンドラが積んだジョブをリクエストの記録に混ぜない
    const result = await requestJobStore.exit(() => payload.jobs.runByID({ id }));
    if (result.jobStatus?.[id]?.status === 'success') return true;
    payload.logger.error({ jobId: id, task }, 'job failed');
  } catch (err) {
    payload.logger.error({ err, jobId: id, task }, 'job failed');
  }
  return false;
}

export async function runJobs(payload: Payload, { ids, deadline }: RunJobsOptions): Promise<RunSummary> {
  const summary = { claimed: 0, succeeded: 0, failed: 0 };
  if (ids?.length === 0) return summary;

  // 失敗した行は待ち時間なしで再び期限到来になるため、同じ呼び出しで再試行を使い切らないよう除外する
  const tried: number[] = [];
  const running: Promise<void>[] = [];
  try {
    while (Date.now() < deadline) {
      if (!slots.free) {
        await slotReleased(deadline);
        continue;
      }
      // 確保を待つ間に別の呼び出しが同じ空きを使わないよう、先に押さえる
      const reserved = slots.free;
      slots.free = 0;
      let jobs: ClaimedJob[] = [];
      try {
        jobs = await claim(payload, reserved, ids, tried);
      } finally {
        releaseSlots(reserved - jobs.length);
      }
      if (!jobs.length) break;

      for (const job of jobs) {
        tried.push(job.id);
        summary.claimed++;
        running.push(
          run(payload, job).then((succeeded) => {
            summary[succeeded ? 'succeeded' : 'failed']++;
            releaseSlots(1);
          }),
        );
      }
    }
  } finally {
    await Promise.all(running);
  }
  if (summary.claimed) payload.logger.info(summary, 'jobs finished');
  return summary;
}

/** runByID は取得時と試行の記録時に updated_at を書くため、10 分動きの無い行は実行主体が止まったとみなす */
export async function recoverStale(payload: Payload): Promise<{ readonly recovered: number }> {
  const result = await payload.db.drizzle.execute(sql`
    UPDATE "payload_jobs" SET "processing" = false, "updated_at" = now()
    WHERE "task_slug" IN (${targetTasks})
      AND "processing" = true
      AND "updated_at" <= now() - interval '10 minutes'
    RETURNING "id"`);
  const recovered = result.rows.length;
  if (recovered) payload.logger.warn({ recovered }, 'stale jobs recovered');
  return { recovered };
}
