import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// インデックスは列とともに消えるが、意図を明示するため先に落とす
export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   DROP INDEX "users_authentik_sub_idx";
  ALTER TABLE "users" DROP COLUMN "authentik_sub";`)
}

// 列とインデックスだけ戻り、値は戻らない
export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "users" ADD COLUMN "authentik_sub" varchar;
  CREATE UNIQUE INDEX "users_authentik_sub_idx" ON "users" USING btree ("authentik_sub");`)
}
