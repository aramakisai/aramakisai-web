import { MigrateUpArgs, MigrateDownArgs } from '@payloadcms/db-postgres'

// CI の使い捨て DB (DB_RUNTIME_ROLE 未設定) では通し、Cloud Run のマイグレーションジョブでだけ失敗させる
export async function up({}: MigrateUpArgs): Promise<void> {
  if (process.env.DB_RUNTIME_ROLE) throw new Error('deploy verify: intentional failure')
}

export async function down({}: MigrateDownArgs): Promise<void> {}
