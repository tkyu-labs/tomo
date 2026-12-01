import { describe, expect, it } from 'vitest'
import { attachmentKind, splitAttachments, withAttachments } from './attachments'

describe('attachments in the prompt', () => {
  it('adds a line per file in Hermes drop format and reads them back for chips', () => {
    const prompt = withAttachments('要約して', [
      { path: '/Users/{{FULL_NAME}}/Desktop/授業資料 第3回.pdf', name: '授業資料 第3回.pdf', kind: 'file' },
      { path: 'C:\\Users\\x\\Pictures\\時間割.png', name: '時間割.png', kind: 'image' },
    ])
    expect(prompt).toBe('要約して\n[User attached file: /Users/{{FULL_NAME}}/Desktop/授業資料 第3回.pdf]\n[User attached image: 時間割.png]')
    expect(splitAttachments(prompt)).toEqual({ text: '要約して', files: [{ kind: 'file', name: '授業資料 第3回.pdf', path: '/Users/{{FULL_NAME}}/Desktop/授業資料 第3回.pdf' }, { kind: 'image', name: '時間割.png' }] })
  })
  it('leaves a message without files alone, and a message of files only has empty text', () => {
    expect(withAttachments('hello', [])).toBe('hello')
    expect(splitAttachments('hello')).toEqual({ text: 'hello', files: [] })
    expect(splitAttachments(withAttachments('', [{ path: 'C:\\a\\b.docx', name: 'b.docx', kind: 'file' }]))).toEqual({ text: '', files: [{ kind: 'file', name: 'b.docx', path: 'C:\\a\\b.docx' }] })
  })
  it('tells images from documents', () => {
    expect(attachmentKind('a.PNG')).toBe('image')
    expect(attachmentKind('screenshot', 'image/png')).toBe('image')
    expect(attachmentKind('a.pdf', 'application/pdf')).toBe('file')
  })
})
