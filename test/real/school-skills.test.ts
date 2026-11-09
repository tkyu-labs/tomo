// The shonan-it search skills with a real model (opt-in, costs a little: TOMO_REAL_SKILLS=1 and GAKUEN_API_KEY): the
// pack from the local tomo-packs checkout, a fictional 2nd-year 情報学部 student, a few real questions. Checks that
// the model goes to the school information service (in Japanese, the right endpoint) and answers with the school's
// own source; prints each question's calls and answer for a person to read.
// Run: set -a; . ~/.testbox/secrets/tomo-gakuen.env; set +a; TOMO_REAL_SKILLS=1 npx vitest run test/real/school-skills.test.ts
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AppController } from '../../src/main/app/controller'
import type { ChatEvent } from '../../src/shared/ipc'
import { devRuntime, devToolsDir } from '../../src/main/hermes/runtime'
import { tomoPaths } from '../../src/main/paths'
import { GAKUEN_URL } from '../../src/main/setup/providers'
import { repoRoot } from '../helpers/hermes'
import { removeDir } from '../helpers/remove-dir.mjs'

const RUN = !!process.env.TOMO_REAL_SKILLS && !!process.env.GAKUEN_API_KEY
const xor = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a))
let dir: string
let ctl: AppController
const events: [string, ChatEvent][] = []

type Case = { q: string; endpoint: RegExp; answer: RegExp; note: string }
const CASES: Case[] = [
  { q: '怎么申请奖学金？', endpoint: /\/v1\/search/, answer: /shonan-it\.ac\.jp/, note: 'Chinese → Japanese search, official URL' },
  { q: 'When does course registration for the autumn term start?', endpoint: /\/v1\/calendar/, answer: /9\s*月\s*24|Sep(?:tember)?\.?\s*24|09-24/, note: 'date → calendar' },
  { q: '授業を休んだときはどんな手続きが必要？', endpoint: /\/v1\/search/, answer: /公欠|欠席/, note: 'school wording (公欠)' },
  { q: '我这个年级有哪些课不考试？', endpoint: /\/v1\/courses\?[^ ]*eval|eval=/, answer: /S-[A-Z0-9]+-\d\d/, note: 'condition → courses + eval filter' },
  { q: '哪些课会用到 Adobe 的软件？', endpoint: /contains/, answer: /Adobe/, note: 'mentions → contains' },
  { q: 'プログラミング基礎はどうやって成績がつけられる？', endpoint: /\/v1\/courses\/S-|\/v1\/search|\/v1\/courses/, answer: /%|％/, note: 'one course in detail' },
]

describe.skipIf(!RUN)('shonan-it search skills with a real model', () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tomo-skills-'))
    ctl = new AppController({
      paths: tomoPaths(join(dir, 'data')), runtime: devRuntime(repoRoot),
      encryptor: { isAvailable: () => true, encrypt: (s) => xor(Buffer.from(s)), decrypt: (b) => xor(b).toString() },
      remotePacks: async () => join(repoRoot, 'tomo-packs/packs'), // the pack as it is in the working copy
      pluginsDir: join(repoRoot, 'plugins'), runtimeDir: devToolsDir(repoRoot),
      baseEnv: { PATH: process.env.PATH, HOME: join(dir, 'home'), TMPDIR: process.env.TMPDIR, SystemRoot: process.env.SystemRoot, USERPROFILE: join(dir, 'home') },
      documentsDir: join(dir, 'Documents', 'Tomo'),
      gakuenUrl: process.env.GAKUEN_API_GATEWAY || GAKUEN_URL,
      emit: { chat: (s, e) => events.push([s, e]), request: (r) => ctl.respond(r.id, { choice: 'deny' }), setupTask: () => {}, engineState: () => {} },
    })
    ctl.connectProvider({ id: 'gakuen', model: process.env.TOMO_MODEL ?? 'gpt-6-luna', baseUrl: process.env.GAKUEN_API_GATEWAY || GAKUEN_URL }, process.env.GAKUEN_API_KEY!)
    await ctl.listPacks()
    ctl.selectPack('shonan-it')
    const res = await ctl.finishSetup({ preferred_name: 'Mei', full_name: { name: 'Lin Mei', furigana: 'リン メイ' }, student_number: '25B3001',
      faculty: 'B', department: '情報メディア専攻', year: 2, entry_year: 2025 })
    expect(res).toMatchObject({ ok: true })
    ctl.completeSetup()
  }, 600_000)
  afterAll(async () => { await ctl?.stopEngine(); removeDir(dir) })

  for (const c of CASES) {
    it(`${c.note}: ${c.q}`, async () => {
      const sid = await ctl.createSession()
      const before = events.length
      await ctl.send(sid, c.q)
      const end = Date.now() + 300_000
      while (!events.slice(before).some(([s, e]) => s === sid && (e.kind === 'complete' || e.kind === 'error')) && Date.now() < end) await new Promise((r) => setTimeout(r, 500))
      const mine = events.slice(before).filter(([s]) => s === sid).map(([, e]) => e)
      const calls = mine.filter((e) => e.kind === 'tool.start').map((e) => {
        const t = e as { name: string; args?: Record<string, unknown> }
        return `${t.name}: ${String(t.args?.command ?? t.args?.query ?? t.args?.name ?? JSON.stringify(t.args ?? {})).replace(/\s+/g, ' ')}`
      })
      // what the student sees: the text and the cards (a course table card carries the codes)
      const cards = calls.filter((x) => x.startsWith('tomo_card: ')).join('\n')
      const answer = mine.filter((e) => e.kind === 'delta').map((e) => (e as { text: string }).text).join('') + '\n' + cards
      console.log(`\n=== ${c.q}\n${calls.map((x) => '  → ' + x.slice(0, 260)).join('\n')}\n--- answer\n${answer.slice(0, 1400)}\n`)
      // `API=https://…/v1; curl "$API/search"` counts like the full URL
      const used = calls.join('\n').replace(/\$\{?API\}?/g, 'https://sitossapi.gakuen.ac/v1')
      expect(used).toMatch(/sitossapi\.gakuen\.ac/)
      expect(used).toMatch(c.endpoint)
      expect(answer).toMatch(c.answer)
    }, 330_000)
  }
})
