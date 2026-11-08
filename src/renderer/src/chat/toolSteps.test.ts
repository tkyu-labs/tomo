import { describe, expect, it } from 'vitest'
import { mergeSteps, pageName, stepText, type ToolStep } from './toolSteps'

const titles = { campussquare: { en: 'CampusSquare (read-only)', zh: 'CampusSquare（只读）', ja: 'CampusSquare（閲覧のみ）' } }

describe('tool steps in plain words', () => {
  it('names the skill by its pack title, not its folder', () => {
    expect(stepText({ name: 'skill_view', args: { name: 'campussquare' } }, titles).zh).toBe('打开技能「CampusSquare（只读）」')
    expect(stepText({ name: 'skill_view', args: { name: 'campussquare', file_path: 'references/extract.md' } }, titles).en).toBe('Read the notes of the skill “CampusSquare (read-only)”')
    expect(stepText({ name: 'skills_list', args: {} }).ja).toBe('Tomo が使えるスキルを確認しました')
  })

  it('shows a page as host and path, without query or session keys', () => {
    expect(pageName('https://portal.example-u.ac.jp/campusweb/campussquare.do?_flowExecutionKey=e1s1')).toBe('portal.example-u.ac.jp/campusweb/campussquare.do')
    expect(stepText({ name: 'browser_navigate', args: { url: 'https://www.example-u.ac.jp/' } }).zh).toBe('打开页面 www.example-u.ac.jp')
  })

  it('keeps placeholders for the caller to unmask, and falls back to the tool name', () => {
    expect(stepText({ name: 'browser_type', args: { text: '{{STUDENT_NUMBER}}' } }).en).toBe('Typed “{{STUDENT_NUMBER}}” on the page')
    expect(stepText({ name: 'some_mcp_tool', args: {} }).en).toBe('some_mcp_tool')
  })

  it('merges a step repeated right after itself', () => {
    const s = (id: string, name: string, seconds: number): ToolStep => ({ id, name, done: true, seconds })
    const merged = mergeSteps([s('1', 'skills_list', 0.1), s('2', 'skills_list', 0.2), s('3', 'skill_view', 0), s('4', 'skills_list', 0)], (t) => t.name)
    expect(merged.map((t) => t.name)).toEqual(['skills_list', 'skill_view', 'skills_list'])
    expect(merged[0]!.seconds).toBeCloseTo(0.3)
  })
})
