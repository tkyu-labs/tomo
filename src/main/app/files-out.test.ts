import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ChatFiles, changedFiles, inside, snapshotWorkshop } from './files-out'

const dirs: string[] = []
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'tomo-fo-')); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

describe('files made in a turn', () => {
  it('finds new and changed files, not downloads, pasted screenshots or unchanged files', () => {
    const ws = tmp()
    mkdirSync(join(ws, 'downloads')); mkdirSync(join(ws, 'pasted')); mkdirSync(join(ws, 'notes'))
    writeFileSync(join(ws, 'old.md'), 'old')
    writeFileSync(join(ws, 'edit.md'), 'v1')
    utimesSync(join(ws, 'edit.md'), new Date(2020, 0, 1), new Date(2020, 0, 1))
    const before = snapshotWorkshop(ws)
    writeFileSync(join(ws, '要約 test.md'), '# s')
    writeFileSync(join(ws, 'notes', '図.png'), 'png')
    writeFileSync(join(ws, 'edit.md'), 'v2 longer')
    writeFileSync(join(ws, 'downloads', 'calendar.pdf'), 'pdf')
    writeFileSync(join(ws, 'pasted', 'screenshot.png'), 'png')
    const made = changedFiles(ws, before).map((f) => f.name).sort()
    expect(made).toEqual(['edit.md', 'notes/図.png', '要約 test.md'])
  })
  it('tells paths inside the workshop from others', () => {
    const ws = tmp()
    expect(inside(join(ws, 'a', 'b.md'), ws)).toBe(true)
    expect(inside(join(ws, '..', 'x.md'), ws)).toBe(false)
    expect(inside(join(ws, 'a', '..', '..', 'x.md'), ws)).toBe(false)
    expect(inside('relative.md', ws)).toBe(false)
  })
  it('keeps the cards of a chat by turn and the files the student added', () => {
    const d = tmp()
    const store = new ChatFiles(join(d, 'chat-files.json'))
    store.addMade('c1', 2, [{ path: '/w/a.md', name: 'a.md', size: 1 }])
    store.addMade('c1', 2, [{ path: '/w/a.md', name: 'a.md', size: 3 }, { path: '/w/b.md', name: 'b.md', size: 1 }])
    store.addAdded('c1', ['/Users/x/a.pdf', '/Users/x/a.pdf'])
    expect(store.made('c1')).toEqual([{ turn: 2, files: [{ path: '/w/a.md', name: 'a.md', size: 3 }, { path: '/w/b.md', name: 'b.md', size: 1 }] }])
    expect([...store.allAdded()]).toEqual(['/Users/x/a.pdf'])
    store.forget('c1')
    expect(store.made('c1')).toEqual([])
  })
})
