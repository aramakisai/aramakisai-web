import { describe, expect, it, vi } from 'vitest'

import { migrateWithRetry } from './migrate-retry'

const ok = { status: 0, output: 'migrating...\nDone.\n' }
const silent = { status: 0, output: '' }

describe('migrateWithRetry', () => {
  it('Done. を確認できれば 1 回で終わる', () => {
    const run = vi.fn(() => ok)
    expect(migrateWithRetry(run)).toBe(true)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('完了ログが無ければ再試行し、2 回目で成功すれば成功', () => {
    const run = vi.fn().mockReturnValueOnce(silent).mockReturnValueOnce(ok)
    expect(migrateWithRetry(run)).toBe(true)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('3 回とも完了しなければ失敗', () => {
    const run = vi.fn(() => silent)
    expect(migrateWithRetry(run)).toBe(false)
    expect(run).toHaveBeenCalledTimes(3)
  })

  it('Done. が出ていても終了コードが非 0 なら失敗扱い', () => {
    const run = vi.fn(() => ({ status: 1, output: 'Done.' }))
    expect(migrateWithRetry(run)).toBe(false)
  })
})
