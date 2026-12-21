const quote = (role: string) => `"${role.replace(/"/g, '""')}"`

export function parseReaderRoles(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean)
}

/**
 * migrator 自身が所有者になる表に対し、runtime ロールへ DML、reader ロールへ SELECT を付ける。
 * DEFAULT PRIVILEGES は FOR ROLE を省略 = 実行ロール (migrator) が今後作る表に効く。
 */
export function buildGrantStatements(runtimeRole: string, readerRoles: string[]): string[] {
  const rt = quote(runtimeRole)
  return [
    `GRANT USAGE ON SCHEMA public TO ${rt}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${rt}`,
    `GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${rt}`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${rt}`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${rt}`,
    ...readerRoles.flatMap((role) => [
      // DROP / CREATE で作り直した public には PUBLIC への既定の USAGE が無い
      `GRANT USAGE ON SCHEMA public TO ${quote(role)}`,
      `GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${quote(role)}`,
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${quote(role)}`,
      // PG16 の pg_dump は sequence の値を読むため、表の SELECT だけでは permission denied になる
      `GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO ${quote(role)}`,
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON SEQUENCES TO ${quote(role)}`,
    ]),
  ]
}
