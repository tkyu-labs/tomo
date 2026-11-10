// M6 "done when": a turn in each answer mode produces the expected study-log record, the mode reaches the model
// through the tomo plugin, cards arrive as events, and the exported log holds no real or placeholder values.
// Drives AppController (the window's backend) without Electron.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AppController } from '../../src/main/app/controller'
import type { ChatEvent, TaskUpdate } from '../../src/shared/ipc'
import { devRuntime, devToolsDir } from '../../src/main/hermes/runtime'
import { tomoPaths } from '../../src/main/paths'
// @ts-expect-error plain JS test helper
import { startStubModel } from '../stub-model/server.mjs'
import { repoRoot } from '../helpers/hermes'
import { removeDir } from '../helpers/remove-dir.mjs'

const xor = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a))
let stub: { url: string; requests: { raw: string }[]; close(): Promise<void> }
let dir: string
let ctl: AppController
const events: [string, ChatEvent][] = []
const tasks: TaskUpdate[] = []

beforeAll(async () => {
  stub = await startStubModel()
  dir = mkdtempSync(join(tmpdir(), 'tomo-ctl-'))
  ctl = new AppController({
    paths: tomoPaths(join(dir, 'data')),
    runtime: devRuntime(repoRoot),
    encryptor: { isAvailable: () => true, encrypt: (s) => xor(Buffer.from(s)), decrypt: (b) => xor(b).toString() },
    remotePacks: async () => join(repoRoot, 'test/fixtures/packs'), // stands in for tomo-packs main
    pluginsDir: join(repoRoot, 'plugins'),
    runtimeDir: devToolsDir(repoRoot), // reuse the dev agent-browser (no download in tests)
    baseEnv: { PATH: process.env.PATH, HOME: join(dir, 'home'), TMPDIR: process.env.TMPDIR },
    emit: { chat: (s, e) => events.push([s, e]), request: () => {}, setupTask: (u) => tasks.push(u), engineState: () => {} },
  })
  ctl.connectProvider({ id: 'custom', model: 'stub-model', baseUrl: stub.url }, 'stub-key')
  await ctl.listPacks()
  ctl.selectPack('example-u')
  const res = await ctl.finishSetup({ full_name: { name: 'Lin Mei', furigana: 'リン メイ' }, student_number: '23B0001', faculty: 'B', year: 3 })
  expect(res).toEqual({ ok: true })
  ctl.completeSetup()
})
afterAll(async () => { await ctl?.stopEngine(); await stub?.close(); removeDir(dir) })

const turn = async (sessionId: string, text: string, topic?: string) => {
  const before = events.length
  await ctl.send(sessionId, text, topic)
  const end = Date.now() + 30_000
  while (!events.slice(before).some(([s, e]) => s === sessionId && e.kind === 'complete') && Date.now() < end) await new Promise((r) => setTimeout(r, 100))
  return events.slice(before).filter(([s]) => s === sessionId).map(([, e]) => e)
}

describe('answer modes and study log', () => {
  it('ran the five Finish tasks', () => {
    expect(tasks.filter((t) => t.state === 'done').map((t) => t.task)).toEqual(['engine', 'settings', 'profile', 'start', 'test'])
    // identifiers never in settings.json
    expect(readFileSync(join(dir, 'data', 'settings.json'), 'utf8')).not.toMatch(/Lin Mei|23B0001/)
  })

  it('logs a direct-answer turn with its card', async () => {
    ctl.setAnswerMode('direct')
    const id = await ctl.createSession()
    const evs = await turn(id, 'TOOL:tomo_card ARGS:{"kind":"sources","data":{"items":[{"title":"Guide for Lin Mei"}]}}', 'timetable')
    expect(evs.some((e) => e.kind === 'tool.start' && e.name === 'tomo_card')).toBe(true)
    const req = stub.requests.filter((r) => r.raw.includes('TOOL:tomo_card') && r.raw.includes('"tools"')).at(-1)!.raw
    expect(req).toContain('Answer mode: direct answer')
    const rec = ctl.study.records().at(-1)!
    expect(rec).toMatchObject({ mode: 'direct', topic: 'timetable', cards: ['sources'], sources_shown: 1, pack: 'example-u', turn: 1 })
    // reopened later: the stored chat still has the card's call (masked), so the window can show the card again
    const card = (await ctl.history(id)).find((m) => m.role === 'tool' && m.name === 'tomo_card')
    expect(card).toMatchObject({ text: '', args: { kind: 'sources', data: { items: [{ title: 'Guide for {{FULL_NAME}}' }] } } })
  })

  it('logs an information-chain turn', async () => {
    ctl.setAnswerMode('chain')
    const id = await ctl.createSession()
    await turn(id, 'Where do I find the registration deadline?')
    const req = stub.requests.filter((r) => r.raw.includes('registration deadline') && r.raw.includes('"tools"')).at(-1)!.raw
    expect(req).toContain('Answer mode: information chain')
    expect(ctl.study.records().at(-1)).toMatchObject({ mode: 'chain', topic: null, status: 'complete' })
  })

  it('exports a log without real values or placeholders', () => {
    const out = join(dir, 'export.jsonl')
    expect(ctl.exportStudyLog(out)).toBe(2)
    const text = readFileSync(out, 'utf8')
    expect(text).not.toMatch(/Lin Mei|23B0001|\{\{|Guide|registration/)
  })
})

describe('usage for the GakuenAI estimate', () => {
  it('message.complete carries the running token totals of the chat and the model', () => {
    const done = events.map(([, e]) => e).filter((e) => e.kind === 'complete') as { usage?: Record<string, unknown> | null }[]
    expect(done.length).toBeGreaterThan(0)
    const u = done.at(-1)!.usage
    expect(u?.model).toBe('stub-model')
    expect(Number(u?.input) + Number(u?.output)).toBeGreaterThan(0)
  })
})

describe('busy while a turn runs (closing with "Quit Tomo" asks first)', () => {
  it('is busy from send until the turn completes', async () => {
    const id = await ctl.createSession()
    expect(ctl.busy).toBe(false)
    const done = turn(id, 'Hello while busy')
    expect(ctl.busy).toBe(true)
    await done
    expect(ctl.busy).toBe(false)
  })
})

describe('recent chats: rename, pin, delete', () => {
  it('renames (identifiers masked), pins to the top and deletes an open chat for good', async () => {
    const a = await ctl.createSession()
    await turn(a, 'Hello from chat A')
    const b = await ctl.createSession()
    await turn(b, 'Hello from chat B')
    await ctl.renameSession(a, 'Notes of Lin Mei')
    const renamed = (await ctl.listSessions()).find((r) => r.id === a)
    expect(renamed?.title).toBe('Notes of {{FULL_NAME}}')
    ctl.pinSession(a, true)
    let rows = await ctl.listSessions()
    expect(rows[0]).toMatchObject({ id: a, pinned: true })
    expect(rows.find((r) => r.id === b)?.pinned).toBe(false)
    // b is still open in the engine: Hermes refuses to delete a live chat, so Tomo closes it first
    await ctl.deleteSession(b)
    await ctl.deleteSession(a)
    rows = await ctl.listSessions()
    expect(rows.some((r) => r.id === a || r.id === b)).toBe(false)
    expect(readFileSync(join(dir, 'data', 'settings.json'), 'utf8')).not.toContain(a)
  })
})

describe('an open chat across an engine restart, and kept records', () => {
  it('continues the chat after a restart (the window keeps the stored id; the runtime id is resumed)', async () => {
    const id = await ctl.createSession()
    await turn(id, 'Hello before the restart')
    expect((await ctl.listSessions()).some((r) => r.id === id)).toBe(true)
    await ctl.setPersonalConsent(true) // restarts the engine
    const evs = await turn(id, 'Hello after the restart')
    expect(evs.some((e) => e.kind === 'complete')).toBe(true)
    expect((await ctl.history(id)).filter((m) => m.role === 'user').map((m) => m.text)).toEqual(['Hello before the restart', 'Hello after the restart'])
  })

  it('keeps a declared page, uses it, stops using it on "read again" and deletes it', async () => {
    const id = await ctl.createSession()
    const put = { kind: 'portal.self-check', period: '2026年度 後学期', source_url: 'https://portal.example-u.ac.jp/a.do', expires_at: '2999-04-01',
      blocks: [{ type: 'fields', items: [['学生氏名', 'Lin Mei'], ['判定学年', '3年']] }] }
    await turn(id, `TOOL:tomo_records_put ARGS:${JSON.stringify(put)}`)
    const kept = ctl.keptRecords()
    expect(kept).toHaveLength(1)
    expect(kept[0]).toMatchObject({ kind: 'portal.self-check', label: { en: 'Self-check' }, system: 'portal.example-u.ac.jp', period: '2026年度 後学期', again: false })
    // stored masked, like every tool output; never in a plain file
    expect(JSON.stringify(kept[0]!.blocks)).toContain('{{FULL_NAME}}')
    expect(readFileSync(join(dir, 'data', 'hermes', 'tomo', 'records.enc'), 'utf8')).not.toContain('判定学年')
    // an undeclared kind is refused
    await turn(id, `TOOL:tomo_records_put ARGS:${JSON.stringify({ ...put, kind: 'portal.timetable' })}`)
    expect(ctl.keptRecords()).toHaveLength(1)
    const evs = await turn(id, 'TOOL:tomo_records_get ARGS:{"kind":"portal.self-check"}')
    expect(evs.some((e) => e.kind === 'tool.complete' && e.keptRecord === kept[0]!.id)).toBe(true)
    ctl.readRecordAgain(kept[0]!.id)
    expect(ctl.keptRecords()[0]!.again).toBe(true)
    const again = await turn(id, 'TOOL:tomo_records_get ARGS:{"kind":"portal.self-check"}')
    expect(again.some((e) => e.kind === 'tool.complete' && e.keptRecord)).toBe(false)
    ctl.deleteRecord(kept[0]!.id)
    expect(ctl.keptRecords()).toEqual([])
  })
})

describe('pack choice from tomo-packs main (Tomo ships no packs)', () => {
  it('lists what main has, installs from the downloaded copy, and reports offline', async () => {
    const remote = join(dir, 'remote-packs')
    for (const [id, version] of [['example-u', '0.9.0'], ['new-u', '0.1.0']] as const) {
      cpSync(join(repoRoot, 'test/fixtures/packs/example-u'), join(remote, id), { recursive: true })
      const f = join(remote, id, 'pack.yaml')
      writeFileSync(f, readFileSync(f, 'utf8').replace(/^id: .*$/m, `id: ${id}`).replace(/^version: .*$/m, `version: ${version}`))
    }
    const make = (remotePacks?: () => Promise<string>) => new AppController({
      paths: tomoPaths(join(dir, 'choice')), runtime: devRuntime(repoRoot), encryptor: { isAvailable: () => true, encrypt: (s) => Buffer.from(s), decrypt: (b) => b.toString() },
      pluginsDir: join(repoRoot, 'plugins'), baseEnv: {}, remotePacks,
      emit: { chat: () => {}, request: () => {}, setupTask: () => {}, engineState: () => {} },
    })
    // everything from main (never a local folder)
    const app = make(async () => remote)
    const list = await app.listPacks()
    expect(list.offline).toBeUndefined()
    expect(list.packs.map((p) => p.id).sort()).toEqual(['example-u', 'new-u'])
    app.selectPack('new-u')
    expect(readFileSync(join(dir, 'choice', 'packs', 'new-u', 'pack.yaml'), 'utf8')).toMatch(/^id: new-u$/m)
    // offline: nothing to choose, and it says so (the student can retry or go on without a pack)
    const offline = make(async () => { throw new Error('offline') })
    expect(await offline.listPacks()).toEqual({ packs: [], offline: true })
    expect(() => offline.selectPack('new-u')).toThrow(/not available/)
  })
})
