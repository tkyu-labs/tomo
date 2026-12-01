// The slash menu's commands through AppController with the pinned Hermes and the stub model: a pack skill sends its
// scaffold with the student's question (masked), undo hands the last question back, anything off the allowlist is
// refused (it never reaches command.dispatch).
import { mkdtempSync } from 'node:fs'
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
let stub: { url: string; requests: { raw: string }[]; close(): Promise<void> }
let dir: string
let ctl: AppController
const events: [string, ChatEvent][] = []

beforeAll(async () => {
  stub = await startStubModel()
  dir = mkdtempSync(join(tmpdir(), 'tomo-slash-'))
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
}, 240_000)
afterAll(async () => { await ctl?.stopEngine(); await stub?.close(); removeDir(dir) })

const settled = async (id: string, before: number) => {
  const end = Date.now() + 60_000
  while (!events.slice(before).some(([s, e]) => s === id && e.kind === 'complete') && Date.now() < end) await new Promise((r) => setTimeout(r, 100))
}

describe('slash commands', () => {
  it("sends a pack skill with the student's question, masked", async () => {
    const id = await ctl.createSession()
    const before = events.length, reqs = stub.requests.length
    expect(await ctl.command(id, 'campus-portal', 'What does Lin Mei have on Monday?')).toEqual({ kind: 'sent' })
    await settled(id, before)
    const raw = stub.requests.slice(reqs).map((r) => r.raw).join('\n')
    expect(raw).toContain('campus-portal')
    expect(raw).toContain('{{FULL_NAME}}')
    expect(/Lin Mei|23B0001/.test(raw)).toBe(false)
  })

  it('undo hands the last question back (masked) for the box', async () => {
    const id = await ctl.createSession()
    const before = events.length
    await ctl.send(id, 'When is the exam for 23B0001?')
    await settled(id, before)
    const r = await ctl.command(id, 'undo')
    expect(r.kind).toBe('prefill')
    expect(r.text).toContain('{{STUDENT_NUMBER}}')
    expect(r.text).not.toContain('23B0001')
  })

  it('refuses anything off the allowlist', async () => {
    const id = await ctl.createSession()
    for (const name of ['yolo', 'model', 'plugins', 'approvals', 'config', 'update', 'skills']) await expect(ctl.command(id, name, 'off')).rejects.toThrow(/not a command Tomo offers/)
    await expect(ctl.command(id, 'campus-portal', '  ')).rejects.toThrow()
  })
})
