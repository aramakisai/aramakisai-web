import { beforeAll, describe, expect, it } from 'vitest';

// 実 DB を要求するため、DATABASE_URL が無い環境ではスキップする
const hasDatabase = Boolean(process.env.DATABASE_URL && process.env.PAYLOAD_SECRET);

describe.skipIf(!hasDatabase)('ジョブの実行', () => {
  let payload: Awaited<ReturnType<typeof import('payload').getPayload>>;
  let query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }>;

  beforeAll(async () => {
    const { getPayload } = await import('payload');
    const config = (await import('../payload.config')).default;
    payload = await getPayload({ config });
    const { pool } = payload.db as unknown as { pool: { query: typeof query } };
    query = (text) => pool.query(text);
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
});
