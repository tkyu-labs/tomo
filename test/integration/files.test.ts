// Files in a chat through AppController with the pinned Hermes and the stub model: a document goes into the prompt as
// its original path (masked: the folder holds the student's name), read_file on that path works (tomo-privacy fills
// the placeholder back, the content is masked again), the original cannot be changed, results go into the workshop;
// a picture is attached through image.attach; with files off nothing is sent.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AppController } from '../../src/main/app/controller'
import type { ChatEvent } from '../../src/shared/ipc'
import { devRuntime, devToolsDir } from '../../src/main/hermes/runtime'
import { tomoPaths } from '../../src/main/paths'
// @ts-expect-error plain JS test helper
import { startStubModel } from '../stub-model/server.mjs'
import { repoRoot } from '../helpers/hermes'
import { removeDir } from '../helpers/remove-dir.mjs'

const xor = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
let stub: { url: string; requests: { raw: string }[]; close(): Promise<void> }
let dir: string
let ctl: AppController
let doc: string
let pic: string
const events: [string, ChatEvent][] = []

beforeAll(async () => {
  stub = await startStubModel()
  dir = mkdtempSync(join(tmpdir(), 'tomo-files-'))
  // the student's own folder carries their name, as a Windows user folder often does
  mkdirSync(join(dir, 'Lin Mei', 'Desktop'), { recursive: true })
  doc = join(dir, 'Lin Mei', 'Desktop', '授業資料 第3回.txt')
  writeFileSync(doc, 'Week 3: report due Friday. Prepared for Lin Mei.')
  pic = join(dir, 'Lin Mei', 'Desktop', '時間割.png')
  writeFileSync(pic, PNG)
  ctl = new AppController({
    paths: tomoPaths(join(dir, 'data')),
    runtime: devRuntime(repoRoot),
    encryptor: { isAvailable: () => true, encrypt: (s) => xor(Buffer.from(s)), decrypt: (b) => xor(b).toString() },
    remotePacks: async () => join(repoRoot, 'test/fixtures/packs'),
    pluginsDir: join(repoRoot, 'plugins'),
    runtimeDir: devToolsDir(repoRoot),
    baseEnv: { PATH: process.env.PATH, HOME: join(dir, 'home'), TMPDIR: process.env.TMPDIR, SystemRoot: process.env.SystemRoot },
    emit: { chat: (s, e) => events.push([s, e]), request: (r) => ctl.respond(r.id, { choice: 'deny' }), setupTask: () => {}, engineState: () => {} },
  })
  ctl.connectProvider({ id: 'custom', model: 'stub-model', baseUrl: stub.url }, 'stub-key')
  await ctl.listPacks()
  ctl.selectPack('example-u')
  expect(await ctl.finishSetup({ full_name: { name: 'Lin Mei', furigana: 'リン メイ' }, student_number: '23B0001', faculty: 'B', year: 3 })).toEqual({ ok: true })
  ctl.completeSetup()
  // off until the student allows them: nothing is accepted or saved before that
  expect(ctl.getState().files.allowed).toBe(false)
  expect(() => ctl.savePasted(new Uint8Array(PNG), 'image/png')).toThrow(/turned off/)
  ctl.setFiles({ allowed: true })
}, 240_000)
afterAll(async () => { await ctl?.stopEngine(); await stub?.close(); removeDir(dir) })

const turn = async (sessionId: string, text: string, files: { path: string; name: string; kind: 'file' | 'image'; size: number }[] = []) => {
  const before = events.length
  const reqs = stub.requests.length
  await ctl.send(sessionId, text, files)
  const end = Date.now() + 60_000
  while (!events.slice(before).some(([s, e]) => s === sessionId && e.kind === 'complete') && Date.now() < end) await new Promise((r) => setTimeout(r, 100))
  return stub.requests.slice(reqs).map((r) => r.raw).join('\n')
}
const leaks = (raw: string) => /Lin Mei|23B0001|リン ?メイ/.test(raw)
/** where a leak sits in what the model got (empty when nothing leaked), so a failure says which request carried it */
const leakAt = (raw: string) => { const m = /Lin Mei|23B0001|リン ?メイ/.exec(raw); return m ? raw.slice(Math.max(0, m.index - 300), m.index + 100) : '' }
const toPlaceholder = (p: string) => p.replace('Lin Mei', '{{FULL_NAME}}')

describe('files in a chat', () => {
  it('names a document by its original path in the prompt, with the name in it masked', async () => {
    const id = await ctl.createSession()
    const raw = await turn(id, 'Summarize this', [{ path: doc, name: '授業資料 第3回.txt', kind: 'file', size: 10 }])
    expect(raw).toContain('[User attached file: ')
    expect(raw).toContain('授業資料 第3回.txt')
    expect(raw).toContain('{{FULL_NAME}}')
    expect(leaks(raw)).toBe(false)
  })

  it('reads the document through the masked path; what reaches the model is masked again', async () => {
    const id = await ctl.createSession()
    const raw = await turn(id, `TOOL:read_file ARGS:${JSON.stringify({ path: toPlaceholder(doc) })}`)
    expect(raw).toContain('Week 3: report due Friday')
    expect(leaks(raw)).toBe(false)
  })

  it("never changes the student's own file, and writes results into the workshop", async () => {
    const id = await ctl.createSession()
    const raw = await turn(id, `TOOL:write_file ARGS:${JSON.stringify({ path: toPlaceholder(doc), content: 'changed' })}`)
    expect(raw).toContain("outside Tomo's workshop")
    expect(readFileSync(doc, 'utf8')).toBe('Week 3: report due Friday. Prepared for Lin Mei.')
    await turn(id, `TOOL:write_file ARGS:${JSON.stringify({ path: '要約 第3回.md', content: '# Summary' })}`)
    expect(readFileSync(join(dir, 'data', 'workshop', '要約 第3回.md'), 'utf8')).toBe('# Summary')
  })

  it('shows files made in a turn as cards (also in the reopened chat) and lets the window open only allowed files', async () => {
    const id = await ctl.createSession()
    const before = events.length
    await turn(id, `TOOL:write_file ARGS:${JSON.stringify({ path: 'notes/要約 2.md', content: '# Two' })}`)
    const card = events.slice(before).find(([s, e]) => s === id && e.kind === 'files')?.[1] as { files: { name: string; path: string }[] } | undefined
    expect(card?.files.map((f) => f.name)).toEqual(['notes/要約 2.md'])
    const rows = await ctl.history(id)
    expect(rows.some((r) => r.name === 'tomo_files' && JSON.stringify(r.args).includes('要約 2.md'))).toBe(true)
    // allowed: the workshop and files a student added; refused: anything else in the data folder, "..", relative paths
    expect(ctl.checkFile(card!.files[0]!.path)).toBe(card!.files[0]!.path)
    expect(ctl.checkFile(doc)).toBe(doc)
    expect(() => ctl.checkFile(join(dir, 'data', 'settings.json'))).toThrow()
    expect(() => ctl.checkFile(join(dir, 'data', 'workshop', '..', 'settings.json'))).toThrow()
    expect(() => ctl.checkFile('settings.json')).toThrow()
  })

  it('attaches a picture through image.attach (the stub model gets a path reference)', async () => {
    const id = await ctl.createSession()
    const raw = await turn(id, 'What is on this?', [{ path: pic, name: '時間割.png', kind: 'image', size: PNG.length }])
    expect(raw).toContain('時間割.png') // the line Tomo writes (masked with the rest of the prompt)
    expect(raw).toMatch(/pasted[\\/]+image-[0-9a-f]{12}\.png/) // what Hermes is given: a neutral copy in the workshop
    expect(leakAt(raw)).toBe('')
  })

  it('keeps a pasted screenshot in the workshop and refuses files when they are turned off', async () => {
    const shot = ctl.savePasted(new Uint8Array(PNG), 'image/png')
    expect(shot.path.startsWith(join(dir, 'data', 'workshop', 'pasted'))).toBe(true)
    expect(existsSync(shot.path)).toBe(true)
    ctl.setFiles({ allowed: false })
    const id = await ctl.createSession()
    await expect(ctl.send(id, 'x', [shot])).rejects.toThrow(/turned off/)
    ctl.setFiles({ allowed: true })
    await expect(ctl.send(id, 'x', [{ path: 'relative.pdf', name: 'relative.pdf', kind: 'file', size: 1 }])).rejects.toThrow(/not a file/)
  })
})
