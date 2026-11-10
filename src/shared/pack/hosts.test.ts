import { describe, expect, it } from 'vitest'
import { hostMatches } from './types'

describe('pack sites', () => {
  it('match the site and its subdomains', () => {
    expect(hostMatches('portal.example-u.ac.jp', 'portal.example-u.ac.jp')).toBe(true)
    expect(hostMatches('a.portal.example-u.ac.jp', 'portal.example-u.ac.jp')).toBe(true)
    expect(hostMatches('xportal.example-u.ac.jp', 'portal.example-u.ac.jp')).toBe(false)
  })

  it('a {year} site matches every year, nothing else', () => {
    const site = 'moodle{year}.example-u.ac.jp'
    expect(hostMatches('moodle2026.example-u.ac.jp', site)).toBe(true)
    expect(hostMatches('MOODLE2031.example-u.ac.jp', site)).toBe(true)
    expect(hostMatches('moodle26.example-u.ac.jp', site)).toBe(false)
    expect(hostMatches('evilmoodle2026.example-u.ac.jp', site)).toBe(false)
    expect(hostMatches('moodle2026xexample-u.ac.jp', site)).toBe(false)
    expect(hostMatches('moodle2026.example-u.ac.jp.evil.com', site)).toBe(false)
  })
})

describe("What's new", () => {
  it('shows the lines of the student language and the ones without a language', async () => {
    const { notesFor } = await import('./types')
    const notes = ['EN: New: Moodle', 'ZH: 新增 Moodle', 'JA: 新機能：Moodle', 'Fixed a typo']
    expect(notesFor(notes, 'zh')).toEqual(['新增 Moodle', 'Fixed a typo'])
    expect(notesFor(notes, 'en')).toEqual(['New: Moodle', 'Fixed a typo'])
  })
})
