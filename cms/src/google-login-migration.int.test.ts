import { sql } from '@payloadcms/db-postgres';
import { describe, expect, it } from 'vitest';

const hasDatabase = Boolean(process.env.DATABASE_URL && process.env.PAYLOAD_SECRET);

describe.skipIf(!hasDatabase)('旧実行委員アカウント削除のマイグレーション', () => {
  // 適用済みの DB で down → 旧データ投入 → up し、検証後にロールバックする
  it('実行委員の行だけが消え、出展者と出展者の出展情報は残り、実行委員のメディアは owner が NULL になる', async () => {
    const { getPayload } = await import('payload');
    const config = (await import('./payload.config')).default;
    const payload = await getPayload({ config });
    const mig = await import('./migrations/20261230_144749_google_login');
    const txId = (await payload.db.beginTransaction()) as string | number;
    // drizzle の db は型を公開しておらず、トランザクション内の sql 実行に any が要る
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = (payload.db as unknown as { sessions: Record<string, { db: any }> }).sessions[txId].db;
    const args = { db, payload, req: { transactionID: txId } } as never;
    const q = async (query: ReturnType<typeof sql>) => (await db.execute(query)).rows as Record<string, unknown>[];
    const execEmail = 'gl-exec@example.invalid'; // # confidential:allow
    const studentEmail = 'gl-student@example.invalid'; // # confidential:allow
    try {
      await mig.down(args);
      await q(sql`
        INSERT INTO "users" ("id", "email", "role") VALUES
        (990001, ${execEmail}, 'executive'),
        (990002, ${studentEmail}, 'student_exhibitor')`);
      await q(sql`INSERT INTO "student_exhibitions" ("id", "owner_id") VALUES (990002, 990002)`);
      await q(sql`INSERT INTO "media" ("id", "owner_id") VALUES (990001, 990001), (990002, 990002)`);

      await mig.up(args);

      const users = await q(sql`SELECT "id" FROM "users" WHERE "id" IN (990001, 990002) ORDER BY "id"`);
      expect(users.map((r) => r.id)).toEqual([990002]);
      const exhibitions = await q(sql`SELECT "id", "owner_id" FROM "student_exhibitions" WHERE "id" = 990002`);
      expect(exhibitions).toEqual([{ id: 990002, owner_id: 990002 }]);
      const media = await q(sql`SELECT "id", "owner_id" FROM "media" WHERE "id" IN (990001, 990002) ORDER BY "id"`);
      expect(media).toEqual([
        { id: 990001, owner_id: null },
        { id: 990002, owner_id: 990002 },
      ]);
    } finally {
      await payload.db.rollbackTransaction(txId);
    }
  });
});
