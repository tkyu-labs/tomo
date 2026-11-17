// A school pack's own evals with a real model (opt-in, costs a little): the questions, the fictional student and
// what counts as right live in the pack (`tomo-packs/packs/<id>/evals/cases.yaml`, see tomo-packs AGENTS.md
// § Evals); this runner knows no school. Each suite gets a fresh data folder with the pack installed, its first-run
// answers, the personal-data consent and kept records; each case is one new chat. Prints every tool call and answer.
// Run: set -a; . ~/.testbox/secrets/tomo-gakuen.env; set +a
//      TOMO_REAL_EVALS=1 [TOMO_EVAL_PACK=shonan-it] [TOMO_REAL_ONLY='<regex over suite/id and question>']
//      [TOMO_REAL_REPEAT=2] [TOMO_MODEL=gpt-6-luna] npx vitest run test/real/pack-evals.test.ts
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AppController } from '../../src/main/app/controller'
import type { ChatEvent } from '../../src/shared/ipc'
import type { Answers } from '../../src/shared/pack/types'
import { devRuntime, devToolsDir } from '../../src/main/hermes/runtime'
import { tomoPaths } from '../../src/main/paths'
import { GAKUEN_URL } from '../../src/main/setup/providers'
import { repoRoot } from '../helpers/hermes'
import { removeDir } from '../helpers/remove-dir.mjs'

const RUN = !!process.env.TOMO_REAL_EVALS && !!process.env.GAKUEN_API_KEY
const PACK = process.env.TOMO_EVAL_PACK ?? 'shonan-it'
const PACKS = join(repoRoot, 'tomo-packs/packs')
const ONLY = new RegExp(process.env.TOMO_REAL_ONLY ?? '')
const REPEAT = Math.max(1, Number(process.env.TOMO_REAL_REPEAT ?? 1))
const xor = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a))

type Record_ = { kind: string; period: string; source_url: string; expires_at: string; as_of?: string; blocks: unknown[] }
type Setup = { answers?: Answers; personal_consent?: boolean; records?: Record_[] }
type Case = { id: string; q: string; calls: string[]; notCalls: string[]; answers: string[] }
type Suite = { name: string; setup: Setup; timeout: number; cases: Case[] }

/** Both forms of evals/cases.yaml: schema 2 (suites) and schema 1 (cases with question / expected.cite / contains). */
function loadSuites(): Suite[] {
  const file = join(PACKS, PACK, 'evals', 'cases.yaml')
  if (!existsSync(file)) throw new Error(`no evals for pack ${PACK}: ${file}`)
  const data = parse(readFileSync(file, 'utf8'))
  const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (data.schema === 1) {
    return [{ name: 'cases', setup: {}, timeout: 300, cases: (data.cases ?? []).map((c: { id: string; question: string; expected?: { cite?: string[]; contains?: string[] } }) => ({
      id: c.id, q: c.question, calls: [], notCalls: [], answers: [...(c.expected?.cite ?? []), ...(c.expected?.contains ?? [])].map(literal) })) }]
  }
  return data.suites.map((s: { name: string; setup?: Setup; not_calls?: string[]; timeout_s?: number; cases: { id: string; q: string; calls?: string[]; not_calls?: string[]; answer: string }[] }) => ({
    name: s.name, setup: s.setup ?? {}, timeout: (s.timeout_s ?? 300) * 1000,
    cases: s.cases.map((c) => ({ id: c.id, q: c.q, calls: c.calls ?? [], notCalls: [...(s.not_calls ?? []), ...(c.not_calls ?? [])], answers: [c.answer] })),
  }))
}

/** A pack pattern as a JavaScript RegExp: a leading (?i) becomes the i flag; calls are matched line by line (m). */
const re = (p: string) => (p.startsWith('(?i)') ? new RegExp(p.slice(4), 'im') : new RegExp(p, 'm'))

const suites = RUN ? loadSuites() : []

for (const suite of suites) {
  const runs = suite.cases.filter((c) => ONLY.test(`${suite.name}/${c.id} ${c.q}`))
    .flatMap((c) => Array.from({ length: REPEAT }, (_, i) => ({ ...c, run: i + 1 })))
  describe.skipIf(!runs.length)(`${PACK} · ${suite.name} with a real model`, () => {
    let dir: string
    let ctl: AppController
    const events: [string, ChatEvent][] = []

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), 'tomo-evals-'))
      ctl = new AppController({
        paths: tomoPaths(join(dir, 'data')), runtime: devRuntime(repoRoot),
        encryptor: { isAvailable: () => true, encrypt: (s) => xor(Buffer.from(s)), decrypt: (b) => xor(b).toString() },
        remotePacks: async () => PACKS, // the packs as they are in the working copy
        pluginsDir: join(repoRoot, 'plugins'), runtimeDir: devToolsDir(repoRoot),
        baseEnv: { PATH: process.env.PATH, HOME: join(dir, 'home'), TMPDIR: process.env.TMPDIR, SystemRoot: process.env.SystemRoot },
        documentsDir: join(dir, 'Documents', 'Tomo'), gakuenUrl: process.env.GAKUEN_API_GATEWAY || GAKUEN_URL,
        emit: { chat: (s, e) => events.push([s, e]), request: (r) => ctl.respond(r.id, { choice: 'deny' }), setupTask: () => {}, engineState: () => {} },
      })
      ctl.connectProvider({ id: 'gakuen', model: process.env.TOMO_MODEL ?? 'gpt-6-luna', baseUrl: process.env.GAKUEN_API_GATEWAY || GAKUEN_URL }, process.env.GAKUEN_API_KEY!)
      await ctl.listPacks()
      ctl.selectPack(PACK)
      const res = await ctl.finishSetup(suite.setup.answers ?? {})
      if (!(res as { ok: boolean }).ok) console.log('SETUP', JSON.stringify(res).slice(0, 300), '\n' + ctl.diagnostics().slice(-2000))
      expect(res).toMatchObject({ ok: true })
      ctl.completeSetup()
      if (suite.setup.personal_consent) await ctl.setPersonalConsent(true)
      if (suite.setup.records?.length) {
        // the same channel tomo-privacy's tomo_records_put uses (approved without a dialog)
        const keep = (ctl as unknown as { keepRecord(d: string): { choice: string } }).keepRecord.bind(ctl)
        for (const record of suite.setup.records) expect(keep('[tomo-privacy] ' + JSON.stringify({ kind: 'records-put', record })).choice).toBe('once')
        await ctl.startEngine(true) // the plugin reads the records at start
      }
    }, 600_000)
    afterAll(async () => { await ctl?.stopEngine(); removeDir(dir) })

    for (const c of runs) {
      it(`${c.id}: ${c.q} (run ${c.run})`, async () => {
        const sid = await ctl.createSession()
        const before = events.length
        await ctl.send(sid, c.q)
        const end = Date.now() + suite.timeout
        while (!events.slice(before).some(([s, e]) => s === sid && (e.kind === 'complete' || e.kind === 'error')) && Date.now() < end) await new Promise((r) => setTimeout(r, 500))
        const mine = events.slice(before).filter(([s]) => s === sid).map(([, e]) => e)
        const calls = mine.filter((e) => e.kind === 'tool.start').map((e) => {
          const t = e as { name: string; args?: Record<string, unknown> }
          const a = t.args ?? {}
          return `${t.name}: ${String(a.command ?? a.url ?? a.query ?? a.name ?? a.kind ?? JSON.stringify(a)).replace(/\s+/g, ' ')}`
        })
        const cards = calls.filter((x) => x.startsWith('tomo_card: ')).join('\n')
        const answer = mine.filter((e) => e.kind === 'delta').map((e) => (e as { text: string }).text).join('') + '\n' + cards
        console.log(`\n=== ${suite.name}/${c.id} (run ${c.run}): ${c.q}\n${calls.map((x) => '  → ' + x.slice(0, 300)).join('\n')}\n--- answer\n${answer.slice(0, 1600)}\n`)
        const lines = calls.join('\n')
        for (const p of c.calls) expect(lines, `a tool call matching ${p}`).toMatch(re(p))
        for (const p of c.notCalls) expect(lines, `no tool call matching ${p}`).not.toMatch(re(p))
        for (const p of c.answers) expect(answer, `an answer matching ${p}`).toMatch(re(p))
      }, suite.timeout + 30_000)
    }
  })
}

describe.skipIf(RUN)('pack evals', () => {
  it.skip('set TOMO_REAL_EVALS=1 and GAKUEN_API_KEY to run a pack\'s evals with a real model', () => {})
})
