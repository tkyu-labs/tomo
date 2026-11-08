import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { compareVersions, loadPack } from './pack'

describe('pack versions', () => {
  it('compares x.y.z versions', () => {
    expect(compareVersions('0.1.0', '0.1.0')).toBe(0)
    expect(compareVersions('0.2.0', '0.10.0')).toBeLessThan(0)
    expect(compareVersions('1.0.0', '0.9.9')).toBeGreaterThan(0)
  })

})

describe('skill titles', () => {
  it('reads each skill title from SKILL.md front matter', () => {
    const pack = loadPack(join(import.meta.dirname, '../../../test/fixtures/packs/example-u'))
    expect(pack.skillTitles['campus-portal']).toEqual({ en: 'Portal', zh: '门户', ja: 'ポータル' })
  })
})
