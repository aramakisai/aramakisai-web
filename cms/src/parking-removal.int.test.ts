import { sql } from '@payloadcms/db-postgres';
import { describe, expect, it } from 'vitest';

const hasDatabase = Boolean(process.env.DATABASE_URL && process.env.PAYLOAD_SECRET);

describe.skipIf(!hasDatabase)('駐車場の受信と判定の撤去', () => {
  it('ジョブは招待メールとキャッシュ削除だけで、定期実行を持たず、駐車場のエンドポイントが無い', async () => {
    const config = await (await import('./payload.config')).default;
    const tasks = config.jobs.tasks ?? [];
    expect(tasks.map((t) => t.slug)).toEqual(['sendInvitation', 'purgeMediaEdgeCache']);
    expect(tasks.filter((t) => t.schedule)).toEqual([]);
    const paths = [...config.endpoints, ...config.collections.flatMap((c) => c.endpoints || [])].map((e) => e.path);
    expect(paths.filter((p) => /parking|\/:id\/token/.test(p))).toEqual([]);
  });
});

describe.skipIf(!hasDatabase)('駐車場ジョブの撤去のマイグレーション', () => {
  // 適用済みの DB で down → 旧データ投入 → up し、検証後にロールバックする
  it('3 ジョブの失敗・未実行の記録があっても適用でき、ほかのジョブの記録は残る', async () => {
    const { getPayload } = await import('payload');
    const config = (await import('./payload.config')).default;
    const payload = await getPayload({ config });
    const mig = await import('./migrations/20261228_044800_parking_jobs_removal');
    const txId = (await payload.db.beginTransaction()) as string | number;
    // drizzle の db は型を公開しておらず、トランザクション内の sql 実行に any が要る
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = (payload.db as unknown as { sessions: Record<string, { db: any }> }).sessions[txId].db;
    const args = { db, payload, req: { transactionID: txId } } as never;
    const q = async (query: ReturnType<typeof sql>) => (await db.execute(query)).rows as Record<string, unknown>[];
    try {
      await mig.down(args);
      await q(sql`
        INSERT INTO "payload_jobs" ("id", "task_slug", "has_error", "meta") VALUES
        (900001, 'ingestParkingSnapshot', true, NULL),
        (900002, 'judgeParkingSnapshot', false, NULL),
        (900003, 'checkParkingCameras', false, '{"scheduled":true}'),
        (900004, 'sendInvitation', true, NULL),
        (900005, 'purgeMediaEdgeCache', false, NULL),
        (900006, NULL, false, NULL)`);
      await q(sql`
        INSERT INTO "payload_jobs_log" ("_order", "_parent_id", "id", "executed_at", "completed_at", "task_slug", "task_i_d", "state") VALUES
        (1, 900001, 'pr-1', now(), now(), 'ingestParkingSnapshot', '1', 'failed'),
        (1, 900002, 'pr-2', now(), now(), 'judgeParkingSnapshot', '1', 'failed'),
        (1, 900003, 'pr-3', now(), now(), 'checkParkingCameras', '1', 'failed'),
        (1, 900004, 'pr-4', now(), now(), 'sendInvitation', '1', 'failed'),
        (1, 900005, 'pr-5', now(), now(), 'purgeMediaEdgeCache', '1', 'failed'),
        (1, 900006, 'pr-6', now(), now(), 'checkParkingCameras', '1', 'failed')`);

      await mig.up(args);

      const jobs = await q(sql`SELECT "id" FROM "payload_jobs" WHERE "id" BETWEEN 900001 AND 900006 ORDER BY "id"`);
      expect(jobs.map((r) => r.id)).toEqual([900004, 900005, 900006]);
      const logs = await q(sql`SELECT "id" FROM "payload_jobs_log" WHERE "id" LIKE 'pr-%' ORDER BY "id"`);
      expect(logs.map((r) => r.id)).toEqual(['pr-4', 'pr-5']);
      const [schema] = await q(sql`
        SELECT to_regclass('payload_jobs_stats') AS stats,
          (SELECT count(*)::int FROM information_schema.columns WHERE table_name = 'payload_jobs' AND column_name = 'meta') AS meta,
          enum_range(NULL::enum_payload_jobs_task_slug)::text AS jobs,
          enum_range(NULL::enum_payload_jobs_log_task_slug)::text AS logs`);
      expect(schema).toEqual({
        stats: null,
        meta: 0,
        jobs: '{inline,sendInvitation,purgeMediaEdgeCache}',
        logs: '{inline,sendInvitation,purgeMediaEdgeCache}',
      });
    } finally {
      await payload.db.rollbackTransaction(txId);
    }
  });
});
