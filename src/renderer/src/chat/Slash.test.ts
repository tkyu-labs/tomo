import { describe, expect, it } from 'vitest'
import type { PackSummary } from '@shared/ipc'
import { matchSlash, slashEntries, slashQuery, splitSkillMessage } from './Slash'

const pack = {
  manifest: { skills: ['syllabus', 'campussquare'] },
  skillTitles: { syllabus: { en: 'Syllabus search', zh: 'シラバス检索', ja: 'シラバス検索' }, campussquare: { en: 'CampusSquare', zh: 'CampusSquare', ja: 'CampusSquare' } },
  skillSummaries: {},
} as unknown as PackSummary

describe('slash menu', () => {
  it('opens on "/" plus a word, not on a sentence', () => {
    expect(slashQuery('/')).toBe('')
    expect(slashQuery('/シラ')).toBe('シラ')
    expect(slashQuery('/syl question')).toBeNull()
    expect(slashQuery('1/2')).toBeNull()
  })
  it('lists only the pack skills and four chat commands, filtered in any language or by id', () => {
    const all = slashEntries(pack)
    expect(all.map((e) => e.id)).toEqual(['syllabus', 'campussquare', 'retry', 'undo', 'compress', 'steer'])
    expect(matchSlash(all, 'シラ').map((e) => e.id)).toEqual(['syllabus'])
    expect(matchSlash(all, 'syl').map((e) => e.id)).toEqual(['syllabus'])
    expect(matchSlash(all, '重新').map((e) => e.id)).toEqual(['retry'])
    expect(matchSlash(all, 'もう一度').map((e) => e.id)).toEqual(['retry'])
    // commands Tomo does not offer are not in the menu (they are sent as plain text)
    for (const q of ['yolo', 'model', 'plugins', 'approvals', 'config', 'update']) expect(matchSlash(all, q)).toEqual([])
    // with an argument the menu is closed: "/approvals off" or "/model gpt" go out as the student's text
    for (const t of ['/approvals off', '/model gpt-6', '/yolo on', '/plugins list']) expect(slashQuery(t)).toBeNull()
  })
  it("shows a stored skill message as the skill and the student's own words", () => {
    const msg = '[IMPORTANT: The user has invoked the "syllabus" skill, indicating they want you to follow its instructions. The full skill content is loaded below.]\n\n# Syllabus\n...\nThe user has provided the following instruction alongside the skill invocation: メディア授業の科目は？'
    expect(splitSkillMessage(msg)).toEqual({ skill: 'syllabus', text: 'メディア授業の科目は？' })
    expect(splitSkillMessage('hello')).toBeNull()
  })
})
