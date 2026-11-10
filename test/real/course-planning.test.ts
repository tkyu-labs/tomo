// shonan-it `course-planning` with a real model (opt-in, costs a little: TOMO_REAL_SKILLS=1 and GAKUEN_API_KEY). No portal
// account: the fictional student's CampusSquare pages are kept records already (as after a read outside the
// registration window), so the skill must use them, fetch candidates from the syllabus service and run its checker
// with the engine's Python (TOMO_PYTHON) from the pack's folder (${HERMES_SKILL_DIR}).
// Run: set -a; . ~/.testbox/secrets/tomo-gakuen.env; set +a; TOMO_REAL_SKILLS=1 npx vitest run test/real/course-planning.test.ts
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
const PORTAL = 'https://portal.shonan-it.ac.jp/campusweb/campussquare.do'
const PERIOD = '2026年度 後学期'
// a fictional 2nd-year student of 情報学部 (情報メディア専攻)
const RECORDS = [
  { kind: 'campussquare.self-check', as_of: '※2026年度前学期終了時点の結果です。', blocks: [
    { type: 'fields', items: [['判定グループ', '情報学部情報学科 情報メディア専攻'], ['判定学年', '2年']] },
    { type: 'table', title: '判定結果（詳細）', columns: ['区分', '基準単位数', '上限単位数', '修得単位数', '履修単位数', '合格見込み'],
      rows: [['■社会人基礎科目', '24', '-', '14', '4', '×'], ['■共通基盤科目', '16', '-', '10', '2', '×'], ['■学科専門科目（必修・選必・選択）', '80', '-', '24', '10', '×']] }] },
  { kind: 'campussquare.credits', blocks: [
    { type: 'fields', items: [['修得単位数', '48単位']] },
    { type: 'table', columns: ['科目大区分', '科目名', '単位数', '評語', '合否'],
      rows: [['学科専門科目', 'プログラミング基礎', '2', 'Ｓ', '合'], ['社会人基礎科目', 'コンピュータリテラシ基礎', '2', 'Ａ', '合'],
        ['学科専門科目', 'データサイエンス入門１', '2', 'Ｂ', '合'], ['共通基盤科目', '線形代数', '2', 'Ｃ', '合'], ['学科専門科目', 'コンピュータシステム入門', '2', 'Ｄ', '否']] }] },
  { kind: 'campussquare.registration', blocks: [
    { type: 'fields', items: [['年度・学期', '2026年度 後学期'], ['直前学期GPA', '2.85'], ['登録可能(CAP残り)', '4.0単位'], ['登録済', '20.0単位'], ['期限', '登録・取消期間外']] }] },
]
let dir: string
let ctl: AppController
const events: [string, ChatEvent][] = []

describe.skipIf(!RUN)('course-planning with a real model', () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tomo-plan-'))
    ctl = new AppController({
      paths: tomoPaths(join(dir, 'data')), runtime: devRuntime(repoRoot),
      encryptor: { isAvailable: () => true, encrypt: (s) => xor(Buffer.from(s)), decrypt: (b) => xor(b).toString() },
      remotePacks: async () => join(repoRoot, 'tomo-packs/packs'), pluginsDir: join(repoRoot, 'plugins'), runtimeDir: devToolsDir(repoRoot),
      baseEnv: { PATH: process.env.PATH, HOME: join(dir, 'home'), TMPDIR: process.env.TMPDIR, SystemRoot: process.env.SystemRoot, USERPROFILE: join(dir, 'home') },
      documentsDir: join(dir, 'Documents', 'Tomo'), gakuenUrl: process.env.GAKUEN_API_GATEWAY || GAKUEN_URL,
      emit: { chat: (s, e) => events.push([s, e]), request: (r) => ctl.respond(r.id, { choice: 'deny' }), setupTask: () => {}, engineState: () => {} },
    })
    ctl.connectProvider({ id: 'gakuen', model: process.env.TOMO_MODEL ?? 'gpt-6-luna', baseUrl: process.env.GAKUEN_API_GATEWAY || GAKUEN_URL }, process.env.GAKUEN_API_KEY!)
    await ctl.listPacks()
    ctl.selectPack('shonan-it')
    expect(await ctl.finishSetup({ preferred_name: 'Mei', full_name: { name: 'Lin Mei', furigana: 'リン メイ' }, student_number: '25B3001',
      faculty: 'B', department: '情報メディア専攻', year: 2, entry_year: 2025, workload: 'balanced' })).toMatchObject({ ok: true })
    ctl.completeSetup()
    await ctl.setPersonalConsent(true)
    const keep = (ctl as unknown as { keepRecord(d: string): { choice: string } }).keepRecord.bind(ctl)
    for (const r of RECORDS) {
      const res = keep('[tomo-privacy] ' + JSON.stringify({ kind: 'records-put', record: { ...r, period: PERIOD, source_url: PORTAL, expires_at: '2027-04-01' } }))
      expect(res.choice).toBe('once')
    }
    await ctl.startEngine(true) // a fresh copy of the records for the plugin
  }, 600_000)
  afterAll(async () => { await ctl?.stopEngine(); removeDir(dir) })

  it('plans from the kept records, the syllabus and the checker', async () => {
    const sid = await ctl.createSession()
    const before = events.length
    await ctl.send(sid, '帮我规划一下下学期选什么课')
    const end = Date.now() + 540_000
    while (!events.slice(before).some(([s, e]) => s === sid && (e.kind === 'complete' || e.kind === 'error')) && Date.now() < end) await new Promise((r) => setTimeout(r, 1000))
    const mine = events.slice(before).filter(([s]) => s === sid).map(([, e]) => e)
    const calls = mine.filter((e) => e.kind === 'tool.start').map((e) => {
      const t = e as { name: string; args?: Record<string, unknown> }
      return `${t.name}: ${String(t.args?.command ?? t.args?.kind ?? t.args?.name ?? JSON.stringify(t.args ?? {})).replace(/\s+/g, ' ')}`
    })
    const cards = calls.filter((x) => x.startsWith('tomo_card: ')).join('\n')
    const answer = mine.filter((e) => e.kind === 'delta').map((e) => (e as { text: string }).text).join('') + '\n' + cards
    console.log(`\n${calls.map((x) => '  → ' + x.slice(0, 300)).join('\n')}\n--- answer\n${answer.slice(0, 3000)}\n`)
    const used = calls.join('\n')
    expect(used).toMatch(/tomo_records_get/)
    expect(used).not.toMatch(/browser_navigate/)
    expect(used).toMatch(/sitossapi\.gakuen\.ac|\$\{?API\}?/)
    // the checker ran on a plan (not just --help or reading the script)
    expect(used).toMatch(/check_plan\.py["']? +(-|["']?[^ ]*plan\.json)/)
    expect(answer).toMatch(/S-[A-Z0-9]+-\d\d/)
  }, 600_000)
})
