import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Masker, StreamUnmasker, displayValues, nameParts, placeholderNames, unmask, type IdentifierEntry } from './masker'

const fixture = JSON.parse(readFileSync(join(import.meta.dirname, '../../../test/fixtures/masking-cases.json'), 'utf8')) as {
  payload: { identifiers: IdentifierEntry[] }
  cases: [string, string][]
}
const m = new Masker(fixture.payload.identifiers)
const values = { STUDENT_NUMBER: '23B0001', FULL_NAME: 'Lin Mei' }

describe('Masker (shared cases with the Python plugin)', () => {
  for (const [given, expected] of fixture.cases) {
    it(`masks ${JSON.stringify(given)}`, () => expect(m.mask(given)).toBe(expected))
  }
  it('masks nested values', () => {
    expect(m.maskAny({ args: { content: 'ID: 23B0001' }, list: ['Lin Mei'] })).toEqual({ args: { content: 'ID: {{STUDENT_NUMBER}}' }, list: ['{{FULL_NAME}}'] })
  })
})

describe('unmask', () => {
  it('restores known placeholders and keeps unknown ones', () => {
    expect(unmask('Hi {{FULL_NAME}} ({{STUDENT_NUMBER}}) {{OTHER}}', values)).toBe('Hi Lin Mei (23B0001) {{OTHER}}')
  })

  it('handles placeholders split across stream chunks', () => {
    const chunks = ['Hello {', '{FULL_', 'NAME', '}', '}, your number is {{STUD', 'ENT_NUMBER}}', '. Use { braces } freely {']
    const s = new StreamUnmasker(values)
    const out = chunks.map((c) => s.push(c)).join('') + s.flush()
    expect(out).toBe('Hello Lin Mei, your number is 23B0001. Use { braces } freely {')
  })
})

describe('name parts', () => {
  it('splits by one space, kanji without a space as a Chinese name, and nothing else', () => {
    expect(nameParts('湘南 太郎')).toEqual({ family: '湘南', given: '太郎' })
    expect(nameParts('湘南　太郎')).toEqual({ family: '湘南', given: '太郎' })
    expect(nameParts('李秀麗')).toEqual({ family: '李', given: '秀麗' })
    expect(nameParts('Aung Kyaw Moe')).toBeNull()
    expect(nameParts('Mei')).toBeNull()
  })
  it('lists the part placeholders and their display values', () => {
    const ids: IdentifierEntry[] = [{ name: 'FULL_NAME', values: ['湘南 太郎', 'ショウナン タロウ'], kind: 'name', parts: { name: '湘南 太郎', furigana: 'ショウナン タロウ' } }, { name: 'STUDENT_NUMBER', values: ['23B0001'], kind: 'id' }]
    expect(placeholderNames(ids)).toEqual(['FULL_NAME', 'FULL_NAME_FAMILY', 'FULL_NAME_GIVEN', 'STUDENT_NUMBER'])
    expect(displayValues(ids)).toEqual({ FULL_NAME: '湘南 太郎', FULL_NAME_FAMILY: '湘南', FULL_NAME_GIVEN: '太郎', STUDENT_NUMBER: '23B0001' })
    expect(new Masker(ids).valueOf('FULL_NAME_FAMILY')).toBe('湘南')
  })
})
