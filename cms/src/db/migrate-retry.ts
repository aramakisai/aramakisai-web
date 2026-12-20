export interface MigrateRun {
  status: number | null
  output: string
}

const ATTEMPTS = 3

/**
 * payload CLI は設定読み込み中に何も出力せず exit 0 で終わることがあり、終了コードだけでは
 * 未適用を検出できない。完了ログ "Done." で成否を判定し、冪等なので再試行する。
 */
export function migrateWithRetry(run: () => MigrateRun): boolean {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const { status, output } = run()
    if (status === 0 && output.includes('Done.')) return true
    console.warn(`payload migrate が完了しなかった (試行 ${attempt}/${ATTEMPTS})`)
  }
  return false
}
