// Approvals through AppController with the pinned Hermes and the stub model: a flagged command (rm -rf) asks the
// student; while approvals are paused Tomo answers "once" itself and the command runs; an expired pause asks again;
// tomo-privacy's questions and clarify still reach the student while paused.
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AppController } from '../../src/main/app/controller'
import type { ChatEvent, EngineRequest } from '../../src/shared/ipc'
import { devRuntime, devToolsDir } from '../../src/main/hermes/runtime'
import { tomoPaths } from '../../src/main/paths'
// @ts-expect-error plain JS test helper
import { startStubModel } from '../stub-model/server.mjs'
import { repoRoot } from '../helpers/hermes'
import { removeDir } from '../helpers/remove-dir.mjs'

const xor = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a))
let stub: { url: string; close(): Promise<void> }
let dir: string
let ctl: AppController
const events: [string, ChatEvent][] = []
const requests: EngineRequest[] = []

beforeAll(async () => {
  stub = await startStubModel()
  dir = mkdtempSync(join(tmpdir(), 'tomo-appr-'))
  ctl = new AppController({
    paths: tomoPaths(join(dir, 'data')),
    runtime: devRuntime(repoRoot),
    encryptor: { isAvailable: () => true, encrypt: (s) => xor(Buffer.from(s)), decrypt: (b) => xor(b).toString() },
    remotePacks: async () => join(repoRoot, 'test/fixtures/packs'),
    pluginsDir: join(repoRoot, 'plugins'),
    runtimeDir: devToolsDir(repoRoot),
    baseEnv: { PATH: process.env.PATH, HOME: join(dir, 'home'), TMPDIR: process.env.TMPDIR },
    // the window: records each request and refuses it (a student pressing "Not now" / skipping)
    emit: {
      chat: (s, e) => events.push([s, e]), setupTask: () => {}, engineState: () => {},
      request: (r) => { requests.push(r); setTimeout(() => ctl.respond(r.id, r.method === 'clarify' ? {} : { choice: 'deny' }), 50) },
    },
  })
  ctl.connectProvider({ id: 'custom', model: 'stub-model', baseUrl: stub.url }, 'stub-key')
  await ctl.listPacks()
  ctl.selectPack('example-u')
  expect(await ctl.finishSetup({ full_name: { name: 'Lin Mei', furigana: 'リン メイ' }, student_number: '23B0001', faculty: 'B', year: 3 })).toEqual({ ok: true })
  ctl.completeSetup()
}, 240_000)
afterAll(async () => { await ctl?.stopEngine(); await stub?.close(); removeDir(dir) })

const turn = async (sessionId: string, text: string) => {
  const before = events.length
  await ctl.send(sessionId, text)
  const end = Date.now() + 60_000
  while (!events.slice(before).some(([s, e]) => s === sessionId && e.kind === 'complete') && Date.now() < end) await new Promise((r) => setTimeout(r, 100))
}
/** A folder in the agent's working folder, removed with a command Hermes flags ("recursive delete"). */
const probe = (name: string) => {
  const p = join(dir, 'data', 'workshop', name) // the agent's working folder
  mkdirSync(join(p, 'inside'), { recursive: true })
  return { p, cmd: `TOOL:terminal ARGS:${JSON.stringify({ command: `rm -rf ${name}` })}` }
}
const flagged = () => requests.filter((r) => r.method === 'approval' && !String(r.params.description ?? '').includes('[tomo-privacy]'))

describe('approvals', () => {
  it('asks the student about a flagged command when not paused (refused: the folder stays)', async () => {
    const id = await ctl.createSession()
    const { p, cmd } = probe('probe-ask')
    await turn(id, cmd)
    expect(flagged().length).toBe(1)
    expect(existsSync(p)).toBe(true)
  })

  it('answers itself while paused: no request reaches the window and the command runs', async () => {
    ctl.pauseApprovals(10)
    expect(ctl.getState().approvals.pausedUntil).toBeGreaterThan(Date.now())
    const id = await ctl.createSession()
    const before = flagged().length
    const { p, cmd } = probe('probe-paused')
    await turn(id, cmd)
    expect(flagged().length).toBe(before)
    expect(existsSync(p)).toBe(false)
  })

  it("still asks tomo-privacy's questions and clarify while paused", async () => {
    const id = await ctl.createSession()
    const before = requests.length
    await turn(id, 'TOOL:tomo_private_add ARGS:{"label":"phone number","why":"It was on the page."}')
    await turn(id, 'TOOL:clarify ARGS:{"questions":[{"question":"Which term do you mean?","choices":["Spring","Autumn"]}]}')
    const asked = requests.slice(before)
    expect(asked.some((r) => r.method === 'approval' && String(r.params.description).includes('[tomo-privacy]'))).toBe(true)
    expect(asked.some((r) => r.method === 'clarify')).toBe(true)
  })

  it('asks again once the pause has ended, and after turning approvals on again', async () => {
    ctl.pauseApprovals(10, Date.now() - 11 * 60_000) // a pause that ended a minute ago
    expect(ctl.getState().approvals.pausedUntil).toBeNull()
    const id = await ctl.createSession()
    const before = flagged().length
    const { p, cmd } = probe('probe-expired')
    await turn(id, cmd)
    expect(flagged().length).toBe(before + 1)
    expect(existsSync(p)).toBe(true)
    ctl.pauseApprovals('forever')
    ctl.pauseApprovals(null)
    expect(ctl.getState().approvals.pausedUntil).toBeNull()
  })

  it('writes the mode into config.yaml and applies it to the running engine', async () => {
    await ctl.setApprovalMode('smart')
    expect(ctl.getState().approvals.mode).toBe('smart')
    const { readFileSync } = await import('node:fs')
    expect(readFileSync(join(dir, 'data', 'hermes', 'config.yaml'), 'utf8')).toMatch(/approvals:\s+mode: smart/)
    await ctl.setApprovalMode('manual')
    expect(readFileSync(join(dir, 'data', 'hermes', 'config.yaml'), 'utf8')).toMatch(/approvals:\s+mode: manual/)
  })
})
