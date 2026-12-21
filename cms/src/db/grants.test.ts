import { describe, expect, it } from 'vitest'

import { buildGrantStatements, parseReaderRoles } from './grants'

describe('parseReaderRoles', () => {
  it('空・空白だけなら空配列', () => {
    expect(parseReaderRoles('')).toEqual([])
    expect(parseReaderRoles(undefined)).toEqual([])
    expect(parseReaderRoles(' , ')).toEqual([])
  })

  it('カンマ区切りを trim して返す', () => {
    expect(parseReaderRoles('a, b ,c')).toEqual(['a', 'b', 'c'])
  })
})

describe('buildGrantStatements', () => {
  it('reader が空なら runtime ロールの権限だけ', () => {
    expect(buildGrantStatements('rt', [])).toEqual([
      'GRANT USAGE ON SCHEMA public TO "rt"',
      'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "rt"',
      'GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO "rt"',
      'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "rt"',
      'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO "rt"',
    ])
  })

  it('reader が複数なら各ロールにスキーマの USAGE と SELECT を付ける', () => {
    const sql = buildGrantStatements('rt', ['r1', 'r2'])
    expect(sql.slice(5)).toEqual([
      'GRANT USAGE ON SCHEMA public TO "r1"',
      'GRANT SELECT ON ALL TABLES IN SCHEMA public TO "r1"',
      'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO "r1"',
      'GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO "r1"',
      'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON SEQUENCES TO "r1"',
      'GRANT USAGE ON SCHEMA public TO "r2"',
      'GRANT SELECT ON ALL TABLES IN SCHEMA public TO "r2"',
      'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO "r2"',
      'GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO "r2"',
      'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON SEQUENCES TO "r2"',
    ])
  })

  it('ロール名は識別子として引用符でエスケープする', () => {
    expect(buildGrantStatements('a"b.x', [])[0]).toBe('GRANT USAGE ON SCHEMA public TO "a""b.x"')
  })
})
