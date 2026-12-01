// M5 "done when": walk first run to a first answer with the stub model, then audit labels in en / zh / ja.
// Runs the built app with a throw-away data folder, the fictional test pack and macOS' mock keychain.
// Usage: npm run build && node test/e2e/first-run.mjs
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { launchApp } from './cdp.mjs'
import { SCAN } from './audit.mjs'
import { startStubModel } from '../stub-model/server.mjs'
import { startPackMirror } from '../helpers/pack-mirror.mjs'
import { removeDir } from '../helpers/remove-dir.mjs'

const root = resolve(import.meta.dirname, '../..')
const REAL = !!process.env.TOMO_E2E_REAL && !!process.env.OPENAI_API_KEY
// TOMO_E2E_DATA: keep the finished data folder (other checks start from a set-up Tomo); TOMO_E2E_STUB_PORT: fixed stub port
const data = process.env.TOMO_E2E_DATA || mkdtempSync(join(tmpdir(), 'tomo-e2e-'))
const INSPECT = 9367
/** Evaluates in the main process (Node inspector, test only), e.g. to push an update status to the window. */
async function mainEval(expression) {
  const [t] = await (await fetch(`http://127.0.0.1:${INSPECT}/json/list`)).json()
  const ws = new WebSocket(t.webSocketDebuggerUrl)
  await new Promise((r) => ws.addEventListener('open', r))
  const res = await new Promise((r) => { ws.addEventListener('message', (m) => { const d = JSON.parse(m.data); if (d.id === 1) r(d) }); ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, includeCommandLineAPI: true, awaitPromise: true } })) })
  ws.close()
  return res.result?.result?.value
}
const stub = await startStubModel({ port: Number(process.env.TOMO_E2E_STUB_PORT) || 0 })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// TOMO_E2E_APP: run an installed app binary instead; TOMO_E2E_PACK: pack to pick. Tomo reads packs only from the
// network: a local mirror serves the fixture packs (with a packaged app: the local tomo-packs checkout, so a pack being
// changed is tested before it is on main).
const PACK = process.env.TOMO_E2E_PACK ?? 'example-u'
// what the pack-page and kept-record steps expect, read from the pack in use (the fixture, or a real pack in packaged
// runs): its first quick topic with a status card, that topic's record kind and site, the overview's counts
const PACK_DIR = join(root, process.env.TOMO_E2E_APP ? 'tomo-packs/packs' : 'test/fixtures/packs', PACK)
const manifest = parseYaml(readFileSync(join(PACK_DIR, 'pack.yaml'), 'utf8'))
const recordTopics = (manifest.ui?.quick_topics ?? []).filter((t) => t.record)
if (!recordTopics.length) throw new Error(`pack ${PACK} has no quick topic with a record (the topic-page steps need one)`)
const topic = recordTopics[0]
const kept = (manifest.permissions?.records ?? []).find((k) => k.id === topic.record)
const PACK_CASE = {
  kind: topic.record, host: kept.origin, recordLabel: kept.label?.ja ?? topic.record,
  topic: topic.label.en, nav: ['Pack overview', ...recordTopics.map((t) => t.label.en)].join('|'),
  topicQuestions: topic.prompts.length, ask: topic.prompts[0].en, skills: (manifest.skills ?? []).length,
  // as the overview counts: per skill, its distinct questions from the quick topics and the quick-ask suggestions
  overviewQuestions: (manifest.skills ?? []).reduce((n, skill) => n + new Set([
    ...(manifest.ui?.quick_topics ?? []).flatMap((t) => t.prompts.filter((p) => (p.skill ?? t.skill) === skill).map((p) => p.en)),
    ...(manifest.ui?.quick_ask_suggestions ?? []).filter((q) => q.skill === skill).map((q) => q.text.en)]).size, 0),
}
const packMirror = await startPackMirror(join(root, process.env.TOMO_E2E_APP ? 'tomo-packs/packs' : 'test/fixtures/packs'))
// TOMO_E2E_PORTABLE=<password>: portable mode (data in <root>/Data, secrets protected by this password)
const PORTABLE = process.env.TOMO_E2E_PORTABLE ?? ''
const app = await launchApp({
  executable: process.env.TOMO_E2E_APP,
  // GakuenAI offered (release builds bake its URL in; here the stub stands in for it)
  env: { TOMO_DATA_DIR: data, GAKUEN_URL: stub.url, ...(PORTABLE ? { TOMO_PORTABLE_ROOT: data } : {}), TOMO_MIRROR_URL: packMirror.url },
  args: ['--use-mock-keychain', `--inspect=${INSPECT}`],
})
const $ = (sel) => `document.querySelector(${JSON.stringify(sel)})`
// waits for the element: on a slow machine the send button stays a stop button until the previous turn ends
const click = async (sel) => { await app.waitFor(`!!${$(sel)}`, 60000); return app.evaluate(`(${$(sel)}).click(), true`) }
const clickText = (sel, text) => app.evaluate(`[...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.trim() === ${JSON.stringify(text)}).click(), true`)
// set a React-controlled input
const type = (sel, value) => app.evaluate(`(() => { const el = ${$(sel)}; const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
const next = async () => { await click('[data-testid=setup-next]'); await sleep(250) }
const report = {}
/** A one-page PDF whose /Title the viewer shows once it parsed the file (checked with Electron 45.2.1, macOS + Windows). */
function onePagePdf(title) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Title (${title}) >>`]
  const stream = 'BT /F1 18 Tf 40 100 Td (Hello from Tomo) Tj ET'
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  let out = '%PDF-1.4\n'; const offs = []
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const x = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')
  return out + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${x}\n%%EOF\n`
}
/** Moves the real mouse over every chip of each question that shows course examples; counts layout shifts. */
async function hoverCheck() {
  const qs = await app.evaluate(`[...document.querySelectorAll('.hatch-question')].map((q, i) => q.querySelector('.hatch-note.examples') ? i : -1).filter((i) => i >= 0)`)
  let moved = 0, shown = false
  for (const qi of qs) {
    const Q = `document.querySelectorAll('.hatch-question')[${qi}]`
    await app.evaluate(`${Q}.scrollIntoView({ block: 'center' }), true`); await sleep(200)
    const probe = `(() => { const q = ${Q}; const b = [...q.querySelectorAll('.hatch-chip-btn')].map((x) => x.getBoundingClientRect()); return JSON.stringify({ h: Math.round(q.getBoundingClientRect().height), chips: b.map((x) => [Math.round(x.x), Math.round(x.y)]) }) })()`
    const before = await app.evaluate(probe)
    const n = await app.evaluate(`${Q}.querySelectorAll('.hatch-chip-btn').length`)
    for (let i = 0; i < n; i++) {
      const [x, y] = JSON.parse(await app.evaluate(`(() => { const b = ${Q}.querySelectorAll('.hatch-chip-btn')[${i}].getBoundingClientRect(); return JSON.stringify([b.x + b.width / 2, b.y + b.height / 2]) })()`))
      await app.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); await sleep(100)
      if (!shown) shown = await app.evaluate(`${Q}.querySelector('.hatch-note.examples').textContent.trim().length > 5`)
      if ((await app.evaluate(probe)) !== before) moved++
    }
  }
  report.hoverChecked = (report.hoverChecked ?? 0) + qs.length
  report.hoverShift = (report.hoverShift ?? 0) + moved
  if (qs.length) report.examplesShown = report.examplesShown || shown
}

const audits = {}
const audit = async (key) => { audits[key] = await app.evaluate(SCAN) }

try {
  await app.waitFor($('[data-testid=setup-next]'))
  await clickText('.setup-language-grid button', 'English'); await sleep(100)
  await audit('en:welcome')
  await next() // privacy
  await audit('en:privacy')
  if (PORTABLE) {
    // portable: Continue stays off until the password is set twice the same way
    report.portableSetup = await app.evaluate(`!!document.querySelector('[data-testid=portable-setup]')`)
    report.portableBlocked = await app.evaluate(`document.querySelector('[data-testid=setup-next]').disabled`)
    await type('[data-testid=pw-new]', PORTABLE); await type('[data-testid=pw-confirm]', PORTABLE); await sleep(100)
  }
  await next() // AI provider
  // GakuenAI key field on the step itself (show + test), no tester-only wording; GakuenAI first in the sheet
  report.gakuenField = await app.evaluate(`!!document.querySelector('[data-testid=gakuen-key]') && !!document.querySelector('[data-testid=gakuen-test]')`)
  report.testerWording = await app.evaluate(`/tester/i.test(document.body.innerText)`)
  // the GakuenAI "Test" button really asks the relay (here the stub): a key without balance says so, not "wrong key"
  await type('[data-testid=gakuen-key]', 'sk-empty'); await click('[data-testid=gakuen-test]')
  report.gakuenNoCredit = await app.waitFor(`/has no balance/.test(document.querySelector('.hatch-note.error')?.textContent ?? '')`, 20000).then(() => true, () => false)
  await type('[data-testid=gakuen-key]', '')
  // the eye button shows the key and turns into a closed eye; a second press hides it again
  const eye = `(() => { const b = document.querySelector('[data-testid=gakuen-key-show]'); return document.querySelector('[data-testid=gakuen-key]').type + ':' + b.getAttribute('aria-pressed') + ':' + b.querySelector('svg').dataset.icon })()`
  await click('[data-testid=gakuen-key-show]'); await sleep(100)
  const shown = await app.evaluate(eye)
  await click('[data-testid=gakuen-key-show]'); await sleep(100)
  report.gakuenEye = [shown, await app.evaluate(eye)]
  await click('[data-testid=other-provider]'); await sleep(200)
  // "choose a provider" on this step lists the others: no GakuenAI (it has its own field), OpenAI sign-in next to its API key
  report.sheetOrder = await app.evaluate(`[...document.querySelectorAll('.provider-list input[type=radio]')].map((r) => r.dataset.testid.replace('provider-', '')).join(',')`)
  report.enginePillAtStart = await app.evaluate(`document.querySelector('[data-testid=engine-pill]')?.textContent`)
  if (REAL) {
    // ChatGPT sign-in: OpenAI hands out a device code (not completed here; switching provider cancels it)
    await click('[data-testid=provider-openai]'); await sleep(100)
    await click('[data-testid=chatgpt-start]')
    report.chatgptCode = await app.waitFor(`document.querySelector('[data-testid=chatgpt-code]')?.textContent.length > 4`, 30000).catch(() => false)
    // TOMO_E2E_REAL=1: the provider test runs against OpenAI with OPENAI_API_KEY (never printed)
    await click('[data-testid=provider-openai-api]'); await sleep(100)
    await type('#api-key', process.env.OPENAI_API_KEY)
  } else {
    // ChatGPT sign-in offers a device code (button only; the code request itself needs OpenAI)
    await click('[data-testid=provider-openai]'); await sleep(100)
    report.chatgptSignIn = await app.evaluate(`!!document.querySelector('[data-testid=chatgpt-start]')`)
    // a wrong key is reported, a working key lists the models
    await click('[data-testid=provider-custom]'); await sleep(100)
    await type('#base-url', 'http://127.0.0.1:9/v1')
    await type('#api-key', 'stub-key')
    await click('[data-testid=provider-test]')
    await app.waitFor(`document.querySelector('[data-testid=provider-test-error]')`, 30000)
    report.unreachableReported = true
    await type('#base-url', stub.url)
  }
  await click('[data-testid=provider-test]')
  await app.waitFor(`document.querySelector('[data-testid=provider-model]')?.options.length > 0`, 30000)
  report.modelChoices = await app.evaluate(`[...document.querySelector('[data-testid=provider-model]').options].length`)
  report.modelSelected = await app.evaluate(`document.querySelector('[data-testid=provider-model]').value`)
  await click('[data-testid=provider-connect]')
  await app.waitFor($('[data-testid=connected-provider]'))
  await audit('en:ai')
  await next() // pack
  await click(`[data-testid=pack-${PACK}]`)
  // the ring has a short transition: wait for it instead of reading it mid-way (slow PCs)
  report.packsFromMirror = packMirror.requests.some((u) => u.endsWith('.tar.gz'))
  report.packSelected = await app.waitFor(`(() => { const el = document.querySelector('[data-testid=pack-${PACK}]'); const check = el.querySelector('.pack-check'); return el.getAttribute('aria-checked') === 'true' && getComputedStyle(check).display !== 'none' && getComputedStyle(el).boxShadow.includes('47, 111, 235)') })()`, 5000).then(() => true, () => false)
  if (!report.packSelected) report.packSelectedSeen = await app.evaluate(`(() => { const el = document.querySelector('[data-testid=pack-${PACK}]'); return el && { checked: el.getAttribute('aria-checked'), check: getComputedStyle(el.querySelector('.pack-check')).display, ring: getComputedStyle(el).boxShadow } })()`)
  await audit('en:pack')
  await next() // hatch page 1
  await app.waitFor($('.hatch-page'))
  if (PACK !== 'example-u') {
    // a real pack: give the name and student number, skip the rest, walk to the summary (a pack may ask for the name to
    // be called by on its own, one input, besides the registered name and furigana)
    if (await app.evaluate(`!!document.querySelector('.hatch-aliases.n1')`)) await type('.hatch-aliases.n1 input', 'Mei')
    await type('.hatch-aliases.n2 input:nth-child(1)', 'Lin Mei')
    await type('.hatch-aliases.n2 input:nth-child(2)', 'リン メイ')
    await type('#hatch-student_number', '23B0001')
    report.hatchPages = 1
    while (await app.evaluate(`!document.querySelector('.user-md')`)) { await hoverCheck(); await next(); report.hatchPages++ }
    report.summaryName = await app.evaluate(`[...document.querySelectorAll('.hatch-summary-row')].map((r) => r.textContent).find((t) => t.includes('Lin Mei'))`)
    await next()
  } else {
  await type('.hatch-aliases input:nth-child(1)', 'Lin Mei')
  await type('.hatch-aliases input:nth-child(2)', 'リン メイ')
  await type('#hatch-student_number', '23B0001')
  await clickText('.hatch-chip-btn', '3'); await sleep(100)
  await clickText('.hatch-chip-btn', "Yes, but only while I'm watching"); await sleep(100)
  report.prefilledFaculty = await app.evaluate(`[...document.querySelectorAll('.hatch-chip-btn.selected')].map((b) => b.textContent)`)
  await hoverCheck()
  await audit('en:hatch')
  await next() // summary
  report.userMd = await app.evaluate(`document.querySelector('.user-md')?.textContent`)
  report.summaryName = await app.evaluate(`[...document.querySelectorAll('.hatch-summary-row')].map((r) => r.textContent).find((t) => t.includes('Lin Mei'))`)
  await next() // browser
  }
  await app.waitFor(`${$('[data-testid=browser-found]')} || ${$('[data-testid=browser-missing]')}`)
  await next() // finish
  await app.waitFor(`[...document.querySelectorAll('[data-task]')].every((t) => t.dataset.state === 'done') || ${$('.task.error')}`, process.env.TOMO_E2E_APP ? 900000 : 120000) // packaged: the engine is installed now (slow PCs: minutes)
  report.finish = await app.evaluate(`[...document.querySelectorAll('[data-task]')].map((t) => t.dataset.task + ':' + t.dataset.state + (t.dataset.state === 'error' ? ' ' + t.textContent : ''))`)
  report.enginePill = await app.evaluate(`document.querySelector('[data-testid=engine-pill]')?.className`)
  // 0.4.0: the agent works in Tomo's workshop, downloads inside it; no <data>/downloads any more
  report.workshop = existsSync(join(data, 'workshop', 'downloads')) && !existsSync(join(data, 'downloads'))
  await audit('en:finish')
  await next() // Start Using Tomo
  await app.waitFor($('[data-testid=composer]'), 30000)
  // macOS: nothing of the sidebar brand under the traffic lights (window area x < 80, y < 34 window px)
  report.trafficLightsClear = await app.evaluate(`(() => { if (document.documentElement.dataset.platform !== 'darwin') return true; const z = Number(getComputedStyle(document.documentElement).getPropertyValue('--ui-zoom') || 1); const r = document.querySelector('.sidebar .brand-mark').getBoundingClientRect(); return r.top * z >= 34 || r.left * z >= 80 })()`)
  report.quickTopics = await app.evaluate(`[...document.querySelectorAll('[data-testid=quick-topics] .nav-item-label')].map((e) => e.textContent)`)

  // first question, with identifiers typed by the student
  await type('[data-testid=composer]', 'Hello, I am Lin Mei, student 23B0001')
  await click('[data-testid=send]')
  await app.waitFor(`[...document.querySelectorAll('[data-testid=answer-text]')].some((e) => ${REAL ? "e.textContent.length > 0 && !document.querySelector('[data-testid=stop]')" : "e.textContent.includes('Stub answer') && !document.querySelector('[data-testid=stop]')"})`, 90000) // the whole answer: the turn has ended
  report.answer = await app.evaluate(`[...document.querySelectorAll('[data-testid=answer-text]')].at(-1).textContent`)
  report.windowTitle = await app.waitFor(`document.title !== 'Tomo（伴）' && document.title`, 20000).catch(() => app.evaluate('document.title'))
  report.sentToModel = stub.requests.filter((r) => r.raw.includes('Hello, I am')).map((r) => r.body.messages.at(-1).content)
  if (REAL) console.log('REAL provider test:', report.finish.at(-1), '· answer chars:', report.answer.length)
  report.leak = stub.requests.some((r) => /Lin Mei|23B0001|リン ?メイ/.test(r.raw))
  await audit('en:chat')
  if (!REAL) {
    // a card from the tomo plugin renders in the conversation, with placeholders shown as real values
    await type('[data-testid=composer]', 'TOOL:tomo_card ARGS:{"kind":"steps","title":"For {{FULL_NAME}}","data":{"steps":[{"title":"Open the portal","detail":"Sign in yourself"}]}}')
    await click('[data-testid=send]')
    await app.waitFor(`document.querySelector('[data-testid=tomo-card][data-kind=steps]')`, 60000)
    report.card = await app.evaluate(`document.querySelector('[data-testid=tomo-card]').textContent`)
    await audit('en:card')
    // a bare web address in a card is a link; a course table's column labels stay on one line
    await type('[data-testid=composer]', 'TOOL:tomo_card ARGS:{"kind":"course_table","data":{"rows":[{"code":"S-X1-01","title":"情報リテラシー","category":"学科専門","credits":"2","time":"前学期","note":"Details: syllabus.example-u.ac.jp/course/1"}]}}')
    await click('[data-testid=send]')
    await app.waitFor(`document.querySelector('[data-testid=tomo-card][data-kind=course_table]')`, 60000)
    report.cardLinkAndHeader = await app.evaluate(`(() => { const card = [...document.querySelectorAll('[data-testid=tomo-card][data-kind=course_table]')].at(-1); const ths = [...card.querySelectorAll('th')]; const h = ths.map((t) => t.getBoundingClientRect().height); const a = card.querySelector('a'); const st = a && getComputedStyle(a); return { link: a?.getAttribute('href') ?? null, looksLikeLink: !!st && st.textDecorationLine.includes('underline') && st.color !== getComputedStyle(a.parentElement).color, oneLine: Math.max(...h) - Math.min(...h) < 2 } })()`)
    // tool steps line up with the answer text and start level with the avatar
    await type('[data-testid=composer]', 'TOOL:skills_list ARGS:{}')
    await click('[data-testid=send]')
    await app.waitFor(`(() => { const m = [...document.querySelectorAll('[data-testid=assistant-message]')].at(-1); return m.querySelector('[data-testid=tool-steps]') && m.querySelector('[data-testid=answer-text]') && !document.querySelector('[data-testid=stop]') })()`, 60000)
    report.toolStepsLayout = await app.evaluate(`(() => { const m = [...document.querySelectorAll('[data-testid=assistant-message]')].at(-1); const s = m.querySelector('[data-testid=tool-steps]').getBoundingClientRect(), t = m.querySelector('[data-testid=answer-text]').getBoundingClientRect(), a = m.querySelector('.assistant-avatar').getBoundingClientRect(); return { leftDiff: Math.round(s.left - t.left), topDiff: Math.round(s.top - a.top), rightDiff: Math.round(s.right - t.right) } })()`)
    // steps read as plain sentences, never tool names
    report.toolStepText = await app.evaluate(`[...document.querySelectorAll('[data-testid=assistant-message]')].at(-1).querySelector('[data-testid=tool-step]')?.textContent ?? null`)
    // files: a PDF and a PNG dropped on the chat (real drag events, real paths: names in Japanese with a space, in a
    // folder named after the student): the notice once, two chips, the prompt names them, the student's name masked
    const own = join(data, '..', `Lin Mei ${process.pid}`)
    mkdirSync(own, { recursive: true })
    const pdf = join(own, '授業資料 第3回.pdf'), png = join(own, '時間割 前期.png')
    writeFileSync(pdf, onePagePdf('TomoPreviewTest'), 'latin1')
    writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
    const box = await app.evaluate(`(() => { const r = document.querySelector('[data-testid=chat] .chat-scroll').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`)
    const drag = { items: [], files: [pdf, png], dragOperationsMask: 1 }
    // files and images are off until the student allows them at the first file
    report.filesOffAtFirst = await app.evaluate(`window.tomo.getState().then((s) => s.files.allowed === false)`)
    for (const type of ['dragEnter', 'dragOver', 'drop']) { await app.send('Input.dispatchDragEvent', { type, x: box.x, y: box.y, data: drag }); await sleep(150) }
    report.filesNotice = await app.waitFor(`!!document.querySelector('[data-testid=files-notice]')`, 10000).then(() => true, () => false)
    await click('[data-testid=files-notice-ok]'); await sleep(300)
    report.filesOnAfterNotice = await app.waitFor(`window.tomo.getState().then((s) => s.files.allowed === true)`, 10000).then(() => true, () => false)
    await app.waitFor(`document.querySelectorAll('.composer [data-testid=attachment-chip]').length === 2`, 10000).catch(() => undefined)
    report.chips = await app.evaluate(`[...document.querySelectorAll('.composer [data-testid=attachment-chip]')].map((c) => c.className.split(' ')[1] + ':' + c.querySelector('.attachment-name').textContent)`)
    // the second drop: no notice again
    for (const type of ['dragEnter', 'dragOver', 'drop']) { await app.send('Input.dispatchDragEvent', { type, x: box.x, y: box.y, data: { ...drag, files: [pdf] } }); await sleep(150) }
    report.noticeOnce = await app.evaluate(`!document.querySelector('[data-testid=files-notice]') && document.querySelectorAll('.composer [data-testid=attachment-chip]').length === 3`)
    await app.evaluate(`[...document.querySelectorAll('.composer [data-testid=attachment-chip] button')].at(-1).click(), true`); await sleep(100)
    await type('[data-testid=composer]', 'Summarize these files')
    await click('[data-testid=send]')
    await app.waitFor(`!document.querySelector('[data-testid=stop]') && [...document.querySelectorAll('.sent-turn')].at(-1)?.querySelectorAll('[data-testid=attachment-chip]').length === 2`, 90000)
    report.sentChips = await app.evaluate(`[...[...document.querySelectorAll('.sent-turn')].at(-1).querySelectorAll('[data-testid=attachment-chip] .attachment-name')].map((e) => e.textContent)`)
    const filed = stub.requests.filter((r) => r.raw.includes('Summarize these files')).map((r) => r.raw).join('\n')
    report.promptFiles = filed.includes('[User attached file: ') && filed.includes('授業資料 第3回.pdf') && filed.includes('時間割 前期.png') && filed.includes('{{FULL_NAME}}')
    // files Tomo made in a turn become cards: a Markdown file (preview renders it) and a picture (through tomo-file://)
    await type('[data-testid=composer]', `TOOL:write_file ARGS:${JSON.stringify({ path: '要約 test.md', content: '# 要約\n\n- 締切は金曜\n- 4ページまで' })}`)
    await click('[data-testid=send]')
    await sleep(500)
    await app.waitFor(`!document.querySelector('[data-testid=stop]')`, 90000)
    report.mdTurn = await app.waitFor(`!![...document.querySelectorAll('[data-testid=assistant-message]')].at(-1).querySelector('[data-testid=file-card]')`, 10000).then(() => 'card', async () => ({
      answer: await app.evaluate(`[...document.querySelectorAll('[data-testid=assistant-message]')].at(-1)?.innerText.slice(0, 300)`),
      workshop: existsSync(join(data, 'workshop')) ? readdirSync(join(data, 'workshop')) : 'missing',
    }))
    // (a path without the student's name: terminal commands get no placeholders filled, by design)
    const plainPng = join(tmpdir(), `tomo-e2e-${process.pid}.png`)
    writeFileSync(plainPng, readFileSync(png))
    await type('[data-testid=composer]', `TOOL:terminal ARGS:${JSON.stringify({ command: `cp "${plainPng.replace(/\\/g, '/')}" "図.png"` })}`)
    await click('[data-testid=send]')
    await app.waitFor(`!document.querySelector('[data-testid=stop]') && !![...document.querySelectorAll('[data-testid=assistant-message]')].at(-1).querySelector('[data-testid=file-card]')`, 90000)
    report.cards = await app.evaluate(`[...document.querySelectorAll('[data-testid=file-card] strong')].map((e) => e.textContent)`)
    // a card's menu and drag: Save as… copies the file where the student chose (Downloads offered), Show in folder and
    // Open hand the workshop file to the OS, dragging hands it to startDrag. The OS dialog, Finder / Explorer and the
    // drag itself are replaced in the main process (they would need a real mouse); what Tomo passes them is checked.
    const saveTarget = join(tmpdir(), `tomo-e2e-save-${process.pid}.md`)
    await mainEval(`(() => { const { dialog, shell, BrowserWindow } = require('electron'); globalThis.__fileCalls = []; globalThis.__fileOrig = { save: dialog.showSaveDialog, reveal: shell.showItemInFolder, open: shell.openPath }
      dialog.showSaveDialog = async (...a) => { __fileCalls.push(['save', a.at(-1).defaultPath]); return { canceled: false, filePath: ${JSON.stringify(saveTarget)} } }
      shell.showItemInFolder = (p) => { __fileCalls.push(['reveal', p]) }
      shell.openPath = async (p) => { __fileCalls.push(['open', p]); return '' }
      const wc = BrowserWindow.getAllWindows()[0].webContents; globalThis.__fileOrig.drag = wc.startDrag; wc.startDrag = (item) => { __fileCalls.push(['drag', item.file]) }
      return true })()`)
    const mdCard = `[...document.querySelectorAll('[data-testid=file-card]')].find((c) => c.textContent.includes('要約 test.md'))`
    for (const item of ['save', 'reveal', 'open']) {
      await app.evaluate(`${mdCard}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 })), true`); await sleep(150)
      await click(`[data-testid=file-menu-${item}]`); await sleep(300)
    }
    await app.evaluate(`${mdCard}.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true })), true`); await sleep(300)
    const calls = await mainEval(`JSON.stringify(globalThis.__fileCalls)`).then((x) => JSON.parse(x))
    await mainEval(`(() => { const { dialog, shell, BrowserWindow } = require('electron'); const o = globalThis.__fileOrig; dialog.showSaveDialog = o.save; shell.showItemInFolder = o.reveal; shell.openPath = o.open; BrowserWindow.getAllWindows()[0].webContents.startDrag = o.drag; return true })()`)
    const madeMd = join(data, 'workshop', '要約 test.md')
    const named = (k) => calls.find((c) => c[0] === k)?.[1] ?? ''
    report.fileMenu = {
      calls: calls.map((c) => c[0]).join(','),
      saveOffered: /downloads/i.test(named('save')) && named('save').endsWith('要約 test.md'),
      saved: existsSync(saveTarget) && readFileSync(saveTarget, 'utf8') === readFileSync(madeMd, 'utf8'),
      sameFile: ['reveal', 'open', 'drag'].every((k) => named(k).replace(/\\/g, '/') === madeMd.replace(/\\/g, '/')),
    }
    await app.evaluate(`[...document.querySelectorAll('[data-testid=file-card]')].find((c) => c.textContent.includes('要約 test.md')).click(), true`)
    report.mdPreview = await app.waitFor(`document.querySelector('[data-testid=file-preview] .preview-markdown .md-h1')?.textContent`, 10000).catch(() => null)
    await click('[data-testid=preview-close]'); await sleep(200)
    await app.evaluate(`[...document.querySelectorAll('[data-testid=file-card]')].find((c) => c.textContent.includes('図.png')).click(), true`)
    report.imagePreview = await app.waitFor(`(() => { const i = document.querySelector('[data-testid=preview-image]'); return i && i.complete && i.naturalWidth > 0 && i.src.startsWith('tomo-file:') })()`, 10000).then(() => true, () => false)
    await click('[data-testid=preview-close]'); await sleep(200)
    // a path outside the workshop and not added by the student is refused through the protocol
    report.protocolRefuses = await app.evaluate(`new Promise((r) => { const i = new Image(); i.onload = () => r(false); i.onerror = () => r(true); i.src = 'tomo-file://f/' + encodeURIComponent(${JSON.stringify(join(data, 'settings.json'))}) })`)
    // the PDF the student added opens in a window of its own with Chromium's viewer ("1 / 1", its title)
    await app.evaluate(`[...document.querySelectorAll('.sent-turn [data-testid=attachment-chip]')].find((c) => c.textContent.includes('授業資料 第3回.pdf')).click(), true`)
    const viewer = `(async () => { const w = require('electron').BrowserWindow.getAllWindows().find((x) => x.getTitle().includes('授業資料') || x.webContents.getURL().endsWith('.pdf')); if (!w) return null; const f = w.webContents.mainFrame.framesInSubtree.find((x) => x.url.startsWith('chrome-extension://')); if (!f) return 'no viewer'; return f.executeJavaScript("(() => { const out = []; const walk = (n) => { if (!n) return; if (n.nodeType === 3 && n.textContent.trim()) out.push(n.textContent.trim()); if (n.shadowRoot) walk(n.shadowRoot); for (const c of n.childNodes || []) walk(c) }; walk(document.documentElement); return out.join(' | ') })()") })()`
    for (let i = 0; i < 40 && !String(report.pdfViewer ?? '').includes('TomoPreviewTest'); i++) { await sleep(500); report.pdfViewer = await mainEval(viewer) }
    report.pdfViewer = String(report.pdfViewer ?? '').includes('TomoPreviewTest') && /\| ?1 ?\|/.test(String(report.pdfViewer))
    // close the viewer and give the chat window its focus back (later steps blur inputs and resize the first window)
    await mainEval(`(() => { const { BrowserWindow } = require('electron'); for (const w of BrowserWindow.getAllWindows()) if (w.getParentWindow()) w.destroy(); BrowserWindow.getAllWindows()[0]?.focus(); return true })()`); await sleep(300)
    await mainEval(`(() => { for (const w of require('electron').BrowserWindow.getAllWindows()) if (w.webContents.getURL().endsWith('.pdf')) w.close(); return true })()`)
    removeDir(own)
    // the slash menu: the pack's skills and four chat commands; a skill becomes a pill and labels the sent question;
    // anything off the allowlist (/yolo) is sent as plain text. Checked at 1280 and 820 px wide.
    const slash = { sizes: [] }
    for (const width of [1280, 820]) {
      await mainEval(`(() => { const w = require('electron').BrowserWindow.getAllWindows()[0]; w.setSize(${width}, 800); return true })()`); await sleep(400)
      await type('[data-testid=composer]', '/'); await sleep(200)
      slash.sizes.push(await app.evaluate(`(() => { const m = document.querySelector('[data-testid=slash-menu]'), c = document.querySelector('.composer'); if (!m) return null; const a = m.getBoundingClientRect(), b = c.getBoundingClientRect(); return { items: [...m.querySelectorAll('.slash-item')].map((x) => x.dataset.id).join(','), aligned: Math.abs(a.left - b.left) <= 2 && Math.abs(a.right - b.right) <= 2, above: a.bottom <= b.top + 6, overflow: document.documentElement.scrollWidth > innerWidth } })()`))
      await type('[data-testid=composer]', ''); await sleep(100)
    }
    await mainEval(`(() => { const w = require('electron').BrowserWindow.getAllWindows()[0]; w.setSize(1280, 800); return true })()`); await sleep(300)
    await type('[data-testid=composer]', '/campus'); await sleep(200)
    await app.evaluate(`document.querySelector('[data-testid=composer]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })), true`); await sleep(200)
    slash.pill = await app.evaluate(`document.querySelector('[data-testid=command-pill]')?.textContent ?? null`)
    await type('[data-testid=composer]', 'What is on Monday?')
    await click('[data-testid=send]')
    await sleep(500); await app.waitFor(`!document.querySelector('[data-testid=stop]')`, 90000)
    slash.sentLabel = await app.evaluate(`[...document.querySelectorAll('[data-testid=sent-command]')].at(-1)?.textContent.trim() ?? null`)
    await type('[data-testid=composer]', '/yolo'); await sleep(200)
    slash.yoloMenu = await app.evaluate(`[...document.querySelectorAll('[data-testid=slash-menu] .slash-item')].length`)
    await app.evaluate(`document.querySelector('[data-testid=composer]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })), true`)
    await sleep(500); await app.waitFor(`!document.querySelector('[data-testid=stop]')`, 90000)
    slash.yoloPlain = stub.requests.some((r) => r.raw.includes('/yolo'))
    report.slash = slash
    // the one-row composer and the line under it, in each language at 820 px: one row, grows with the text up to a cap,
    // back to one line; the privacy and mistakes note on one line
    report.composer = {}
    await mainEval(`(() => { const w = require('electron').BrowserWindow.getAllWindows()[0]; w.setSize(820, 800); return true })()`); await sleep(400)
    const composerBox = `(() => { const ta = document.querySelector('[data-testid=composer]'); const row = ta.closest('.composer-row'); const kids = [...row.children].filter((e) => e.offsetParent); const t = ta.getBoundingClientRect(); const d = document.querySelector('[data-testid=disclaimer]'); const lh = parseFloat(getComputedStyle(d).lineHeight) || 16; return { h: Math.round(t.height), oneRow: kids.every((k) => k.getBoundingClientRect().top < t.bottom), scrolls: ta.scrollHeight > ta.clientHeight + 1, noteLines: Math.round(d.getBoundingClientRect().height / lh), protectionLabel: /Personal data protection is on|个人数据保护已开启|個人データ保護オン/.test(document.body.innerText) } })()`
    for (const loc of ['en', 'zh', 'ja']) {
      await app.evaluate(`window.tomo.setPrefs({ locale: '${loc}' }).then(() => location.reload())`); await sleep(1500)
      await app.waitFor(`!!document.querySelector('[data-testid=composer]')`, 30000)
      const empty = await app.evaluate(composerBox)
      await type('[data-testid=composer]', 'a\nb\nc'); await sleep(150)
      const three = await app.evaluate(composerBox)
      await type('[data-testid=composer]', Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n')); await sleep(150)
      const thirty = await app.evaluate(composerBox)
      await type('[data-testid=composer]', ''); await sleep(150)
      const after = await app.evaluate(composerBox)
      report.composer[loc] = { empty, three: three.h, thirty: thirty.h, capped: thirty.scrolls, after: after.h }
    }
    await app.evaluate(`window.tomo.setPrefs({ locale: 'en' }).then(() => location.reload())`); await sleep(1500)
    await app.waitFor(`!!document.querySelector('[data-testid=composer]')`, 30000)
    await mainEval(`(() => { const w = require('electron').BrowserWindow.getAllWindows()[0]; w.setSize(1280, 800); return true })()`); await sleep(300)
    // kept records: a skill keeps a page of the personal-data site, a later answer uses it and says so
    await app.evaluate(`window.tomo.setPersonalConsent(true).then(() => true)`)
    await app.waitFor(`window.tomo.getState().then((s) => s.engine.state === 'ready')`, 60000)
    const put = { kind: PACK_CASE.kind, period: '2026年度 後学期', source_url: `https://${PACK_CASE.host}/campusweb/a.do`, expires_at: '2999-04-01',
      blocks: [{ type: 'fields', items: [['判定学年', '2年']] }, { type: 'table', title: '判定結果（詳細）', columns: ['区分', '基準'], rows: [['■社会人基礎科目', '24']] }, { type: 'text', text: '※2026年度前学期終了時点の結果です。' }] }
    await type('[data-testid=composer]', `TOOL:tomo_records_put ARGS:${JSON.stringify(put)}`)
    await click('[data-testid=send]')
    await app.waitFor(`window.tomo.keptRecords().then((r) => r.length === 1)`, 60000)
    await app.waitFor(`!document.querySelector('[data-testid=stop]')`, 60000)
    await type('[data-testid=composer]', `TOOL:tomo_records_get ARGS:{"kind":"${PACK_CASE.kind}"}`)
    await click('[data-testid=send]')
    await app.waitFor(`document.querySelector('[data-testid=kept-used] [data-testid=kept-read-again]')`, 60000)
    report.keptUsed = await app.evaluate(`document.querySelector('[data-testid=kept-used]').textContent`)
    // recent chats' menu: right-click → rename inline; "⋯" → pin (pin mark, menu says Unpin); delete with one confirmation
    await app.waitFor(`document.querySelector('[data-testid=chat-row]')`, 30000)
    const row = `[...document.querySelectorAll('[data-testid=chat-row]')].find((r) => r.querySelector('.conversation.active'))`
    report.moreHidden = await app.evaluate(`getComputedStyle(${row}.querySelector('[data-testid=chat-more]')).visibility`)
    await app.evaluate(`${row}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 120, clientY: 400 })), true`); await sleep(100)
    report.chatMenu = await app.evaluate(`[...document.querySelectorAll('[data-testid=chat-menu] [role=menuitem]')].map((b) => b.textContent).join('|')`)
    await audit('en:chat-menu')
    await click('[data-testid=chat-menu-rename]'); await sleep(100)
    await app.evaluate(`(() => { const el = document.querySelector('[data-testid=chat-rename]'); el.focus(); el.value = 'Renamed chat'; el.blur(); return true })()`)
    await app.waitFor(`${row}?.textContent.includes('Renamed chat') && document.querySelector('[data-testid=chat-title]').textContent === 'Renamed chat'`, 15000).catch(async (e) => {
      const seen = await app.evaluate(`JSON.stringify({ row: ${row}?.textContent, title: document.querySelector('[data-testid=chat-title]')?.textContent, input: !!document.querySelector('[data-testid=chat-rename]') })`)
      throw new Error(`${e.message} — ${seen}`)
    })
    await app.evaluate(`${row}.querySelector('[data-testid=chat-more]').click(), true`); await sleep(100)
    await click('[data-testid=chat-menu-pin]')
    await app.waitFor(`${row}?.querySelector('.conversation-title .icon')`, 15000)
    await app.evaluate(`${row}.querySelector('[data-testid=chat-more]').click(), true`); await sleep(100)
    report.unpinLabel = await app.evaluate(`document.querySelector('[data-testid=chat-menu-pin]').textContent`)
    await click('[data-testid=chat-menu-delete]'); await sleep(100)
    report.deleteDialog = await app.evaluate(`document.querySelector('[data-testid=chat-delete-dialog]')?.textContent ?? ''`)
    await audit('en:chat-delete')
    await click('[data-testid=chat-delete-confirm]')
    await app.waitFor(`![...document.querySelectorAll('[data-testid=chat-row]')].some((r) => r.textContent.includes('Renamed chat')) && !document.querySelector('[data-testid=user-message]')`, 30000)
    report.chatDeleted = await app.evaluate(`window.tomo.listSessions().then((rows) => !rows.some((r) => r.title === 'Renamed chat'))`)
    // pack pages: the sidebar has the overview and only topics with a status card; the card is the kept record with
    // its source; a question opens a new chat with it in the box
    report.packNav = await app.evaluate(`[...document.querySelectorAll('[data-testid=quick-topics] .nav-item-label')].map((e) => e.textContent).join('|')`)
    await clickText('.nav-item-label', PACK_CASE.topic); await app.waitFor(`document.querySelector('[data-testid=topic-card] .record-table')`, 15000)
    report.topicPage = await app.evaluate(`({ source: document.querySelector('[data-testid=topic-card-source]').textContent, composer: !!document.querySelector('[data-testid=composer]'), questions: document.querySelectorAll('[data-testid=topic-page] [data-testid=ask-question]').length })`)
    await audit('en:topic-page')
    await click('[data-testid=ask-question]'); await sleep(300)
    report.topicAsk = await app.evaluate(`({ title: document.querySelector('[data-testid=chat-title]').textContent, box: document.querySelector('[data-testid=composer]').value })`)
    await click('[data-testid=nav-overview]'); await app.waitFor(`document.querySelector('[data-testid=pack-overview]')`, 15000)
    report.overview = await app.evaluate(`({ skills: document.querySelectorAll('[data-testid=overview-skill]').length, questions: document.querySelectorAll('[data-testid=pack-overview] [data-testid=ask-question]').length })`)
    await audit('en:overview')
  }

  // the same screens in zh and ja
  for (const loc of ['zh', 'ja']) {
    await app.evaluate(`window.tomo.setPrefs({ locale: '${loc}' }).then(() => location.reload())`); await sleep(1500)
    await app.waitFor($('[data-testid=sidebar]'))
    await audit(`${loc}:chat`)
    // the model chip under the message box opens the Model & usage page
    if (loc === 'zh') { await click('[data-testid=model-chip]'); report.modelChipPage = await app.waitFor($('[data-testid=model-page]'), 10000).then(() => true, () => false) }
    await click('[data-testid=nav-settings]'); await sleep(400)
    await audit(`${loc}:settings`)
    // one column: every section starts at the same x and has the same width
    report.packSettings = await app.evaluate(`({ section: !!document.querySelector('[data-testid=pack-settings]'), mode: document.querySelector('[data-testid=pack-update-mode]')?.value })`)
    report.settingsColumns = await app.evaluate(`new Set([...document.querySelectorAll('.settings-layout > .settings-section')].map((s) => { const r = s.getBoundingClientRect(); return Math.round(r.left) + ':' + Math.round(r.width) })).size`)
    // Settings as in the prototype: approvals before privacy, then storage, the school pack, one Model & usage row; the
    // model settings themselves (model, fallback, connections) only on their own page
    report.settingsOrder = await app.evaluate(`(() => { const ids = [...document.querySelectorAll('.settings-layout > [data-testid]')].map((e) => e.dataset.testid); return ['approval-settings', 'storage-settings', 'pack-settings', 'model-summary', 'about'].map((t) => ids.indexOf(t)) })()`)
    report.modelOnSettings = await app.evaluate(`!!document.querySelector('[data-testid=fallback], [data-testid=connections], [data-testid=model-usage]')`)
    report.modelSummary = await app.evaluate(`document.querySelector('[data-testid=model-summary-text]')?.textContent ?? ''`)
    await click('[data-testid=open-model-page]'); await app.waitFor($('[data-testid=model-page]'), 10000)
    await audit(`${loc}:model`)
    // one provider: the fallback section offers to connect a second one; the connection list shows the one in use
    report.fallbackSection = await app.evaluate(`({ fallback: !!document.querySelector('[data-testid=fallback] [data-testid=fallback-note]'), connections: document.querySelectorAll('[data-testid^=connection-]').length })`)
    await click('[data-testid=model-page-back]'); await app.waitFor($('[data-testid=settings]'), 10000)
    if (loc === 'ja') {
      // Settings → Approvals: the mode, and a pause "until turned on" only after a confirmation; the note above the
      // message box shows it and turns approvals on again
      report.approvalSection = await app.evaluate(`!!document.querySelector('[data-testid=approval-settings] [data-testid=approval-mode]') && !document.querySelector('[data-testid=approval-settings]').innerText.includes('Tomo')`)
      await app.evaluate(`(() => { const el = document.querySelector('[data-testid=approval-pause-select]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, 'forever'); el.dispatchEvent(new Event('change', { bubbles: true })); return true })()`); await sleep(200)
      report.foreverAsks = await app.evaluate(`!!document.querySelector('[data-testid=pause-forever-dialog]')`)
      report.foreverNotYet = await app.evaluate(`window.tomo.getState().then((s) => s.approvals.pausedUntil === null)`)
      await click('[data-testid=pause-forever-confirm]'); await sleep(500)
      report.foreverPaused = await app.evaluate(`window.tomo.getState().then((s) => s.approvals.pausedUntil === 'forever')`)
      await clickText('.nav-item-label', '新しいチャット'); await sleep(400)
      report.pauseNote = await app.evaluate(`document.querySelector('[data-testid=pause-note]')?.textContent ?? null`)
      await click('[data-testid=pause-note-resume]'); await sleep(500)
      report.pauseNoteGone = await app.evaluate(`!document.querySelector('[data-testid=pause-note]') && window.tomo.getState().then((s) => s.approvals.pausedUntil === null)`)
      await click('[data-testid=nav-settings]'); await sleep(400)
    }
    await clickText('.nav-item-label', loc === 'zh' ? '关于你' : 'あなたについて'); await sleep(400)
    if (!REAL) await click('[data-testid=kept-record-view]').then(() => sleep(200))
    await audit(`${loc}:memory`)
    if (!REAL && loc === 'ja') {
      // Memory → Saved from school systems: the record's blocks, "read again", delete
      report.keptRecord = await app.evaluate(`(() => { const r = document.querySelector('[data-testid=kept-record]'); const b = r?.querySelector('[data-testid=kept-record-body]'); return r && b ? { head: r.querySelector('.record-title').textContent, fields: b.querySelectorAll('.record-fields div').length, table: b.querySelector('.record-block h4')?.textContent, rows: b.querySelectorAll('tbody tr').length, text: b.querySelector('.record-text')?.textContent } : null })()`)
      await click('[data-testid=kept-record-again]'); await sleep(300)
      report.keptAgain = await app.evaluate(`document.querySelector('[data-testid=kept-record-again]').disabled`)
      await click('[data-testid=kept-record-delete]'); await sleep(300)
      report.keptDeleted = await app.evaluate(`!!document.querySelector('[data-testid=kept-records-empty]') && !document.querySelector('[data-testid=kept-record]')`)
    }
  }
  report.memory = await app.evaluate(`[...document.querySelectorAll('[data-testid=memory-user] [data-testid=memory-entry] strong')].map((e) => e.textContent)`)
  // the "masked" pill on a memory entry: lock and label side by side with a gap (a settings-row rule once made it a block)
  report.maskedTag = await app.evaluate(`(() => { const t = document.querySelector('[data-testid=masked-tag]'); if (!t) return null; const i = t.querySelector('svg').getBoundingClientRect(); const r = document.createRange(); r.selectNodeContents(t.lastChild); const x = r.getBoundingClientRect(); return { display: getComputedStyle(t).display, gap: Math.round((x.left - i.right) * 10) / 10, centred: Math.abs((i.top + i.height / 2) - (x.top + x.height / 2)) <= 2 } })()`)
  // editing memory: the screen shows real values, the file keeps placeholders (applies from the next chat)
  await click('[data-testid=memory-user] [data-testid=memory-edit-open]'); await sleep(150)
  const firstEntry = await app.evaluate(`document.querySelector('[data-testid=memory-edit]').value`)
  await type('[data-testid=memory-edit]', firstEntry + ' Lin Mei likes tea.')
  await click('[data-testid=memory-save]'); await sleep(400)
  report.memoryEdit = await app.evaluate(`window.tomo.userMemory('user').then((m) => m[0])`)
  report.memoryEditShown = await app.evaluate(`document.querySelector('[data-testid=memory-user] [data-testid=memory-entry] strong')?.textContent`)
  // the name entry: the editor shows a fixed token instead of the name; removing it points to the identity fields
  const nameRow = `[...document.querySelectorAll('[data-testid=memory-user] [data-testid=memory-entry]')].find((r) => r.textContent.includes('Lin Mei') && !r.textContent.includes('tea'))`
  await app.evaluate(`${nameRow}.querySelector('[data-testid=memory-edit-open]').click(), true`); await sleep(150)
  report.nameDraft = await app.evaluate(`document.querySelector('[data-testid=memory-edit]').value`)
  await type('[data-testid=memory-edit]', 'The student is called Lin Hua.'); await sleep(100)
  report.tokenLostNote = await app.evaluate(`!!document.querySelector('[data-testid=memory-token-lost]')`)
  await app.evaluate(`document.querySelector('[data-testid=memory-edit]').closest('[data-testid=memory-entry]').querySelector('.row-actions .secondary').click(), true`); await sleep(150)
  // the name is changed in the identity fields: stored encrypted, the memory keeps the placeholder
  await type('[data-testid=identity-full_name-name]', 'Lin Hua')
  await click('[data-testid=identity-save]'); await sleep(800)
  report.identity = await app.evaluate(`Promise.all([window.tomo.userMemory('user'), window.tomo.displayValues()]).then(([m, v]) => ({ placeholderKept: m.some((e) => e.includes('{{FULL_NAME}}')), raw: m.some((e) => /Lin Hua|Lin Mei/.test(e)), shown: v.FULL_NAME }))`)
  // an app update that is ready shows one banner with "Restart now"; dismissing it hides it
  await app.evaluate(`window.tomo.setPrefs({ locale: 'en' }).then(() => location.reload())`); await sleep(1500)
  await app.waitFor($('[data-testid=sidebar]'))
  await mainEval(`(() => { require('electron').BrowserWindow.getAllWindows()[0].webContents.send('tomo:update-event', { state: 'ready', current: '0.1.0', available: '9.9.9' }); return true })()`)
  await sleep(400)
  report.banner = await app.evaluate(`(() => { const b = document.querySelector('[data-testid=app-banner]'); return b ? { kind: b.dataset.kind, text: b.innerText.trim(), action: b.querySelector('[data-testid=banner-action]')?.textContent } : null })()`)
  await click('[data-testid=banner-dismiss]'); await sleep(200)
  report.bannerDismissed = await app.evaluate(`!document.querySelector('[data-testid=app-banner]')`)
  if (!REAL) {
    // removing the school pack: confirmation, then only Tomo's general Hatch (all skipped) and Finish, back to the chat
    await click('[data-testid=nav-settings]'); await sleep(400)
    await click('[data-testid=pack-remove]'); await sleep(200)
    report.removeDialog = await app.evaluate(`!!document.querySelector('[data-testid=remove-pack]')`)
    await click('[data-testid=remove-pack-confirm]')
    await app.waitFor(`document.querySelector('[data-testid=hatch-header]')?.dataset.hatch === 'general'`, 30000)
    report.generalHatch = await app.evaluate(`document.querySelector('[data-testid=hatch-header] h1')?.textContent`)
    for (let i = 0; i < 3; i++) await next() // three pages, nothing answered
    await next() // summary → Finish
    await app.waitFor(`document.querySelector('[data-testid=setup-next]') && !document.querySelector('[data-testid=setup-next]').disabled`, 180000)
    await next() // Start using Tomo
    await app.waitFor($('[data-testid=sidebar]'), 30000)
    report.afterRemove = await app.evaluate(`Promise.all([window.tomo.getState(), window.tomo.userMemory()]).then(([s, m]) => ({ pack: s.pack?.id ?? null, hatchPending: s.hatchPending, memory: m }))`)
  }
  report.audit = Object.fromEntries(Object.entries(audits).filter(([, v]) => v.length))
  console.log(JSON.stringify(report, null, 2))
  const ok = report.nameDraft?.includes('〔') && !/Lin Mei/.test(report.nameDraft) && report.tokenLostNote && report.identity?.placeholderKept && !report.identity.raw && report.identity.shown === 'Lin Hua' && report.memoryEdit?.endsWith('{{FULL_NAME}} likes tea.') && report.memoryEditShown?.endsWith('Lin Mei likes tea.') && report.packsFromMirror && report.gakuenField && report.gakuenNoCredit && !report.testerWording && report.sheetOrder === 'openai,openai-api,openrouter,deepseek,custom' && report.gakuenEye?.join() === 'text:true:eye-slash,password:false:eye' && (!PORTABLE || (report.portableSetup && report.portableBlocked)) && report.finish.every((f) => f.endsWith(':done')) && report.packSelected && report.trafficLightsClear && report.enginePill?.includes('ready') && report.modelSelected && (REAL ? report.answer.length > 0 : report.answer.includes('Lin Mei') && report.card?.includes('For Lin Mei') && report.cardLinkAndHeader?.link === 'https://syllabus.example-u.ac.jp/course/1' && report.cardLinkAndHeader.oneLine && report.cardLinkAndHeader.looksLikeLink && report.hoverChecked > 0 && report.hoverShift === 0 && report.examplesShown && report.summaryName?.includes('{{FULL_NAME}}') && report.chatgptSignIn && report.unreachableReported && /flex/.test(report.maskedTag?.display ?? '') && report.maskedTag.gap >= 3 && report.maskedTag.centred && report.toolStepsLayout?.leftDiff === 0 && report.toolStepText === 'Looked at the skills Tomo can use' && report.filesNotice && report.filesOffAtFirst && report.filesOnAfterNotice && report.chips?.join('|') === 'file:授業資料 第3回.pdf|image:時間割 前期.png' && report.noticeOnce && report.sentChips?.join('|') === '授業資料 第3回.pdf|時間割 前期.png' && report.promptFiles && report.cards?.join('|') === '要約 test.md|図.png' && report.fileMenu?.calls === 'save,reveal,open,drag' && report.fileMenu.saveOffered && report.fileMenu.saved && report.fileMenu.sameFile && ['en', 'zh', 'ja'].every((l) => { const x = report.composer?.[l]; return x && x.empty.oneRow && x.empty.noteLines === 1 && !x.empty.protectionLabel && x.three > x.empty.h && x.thirty <= 200 && x.capped && x.after === x.empty.h }) && report.slash?.sizes.every((x) => x?.items.endsWith('retry,undo,compress,steer') && x.items.split(',').length > 4 && x.aligned && x.above && !x.overflow) && !!report.slash.pill && report.slash.sentLabel?.length > 0 && report.slash.yoloMenu === 0 && report.slash.yoloPlain && report.mdPreview === '要約' && report.imagePreview && report.protocolRefuses && report.pdfViewer && Math.abs(report.toolStepsLayout.topDiff) <= 1 && report.keptUsed?.includes('Used your saved') && report.keptUsed.includes('2026年度 後学期') && report.keptRecord?.head.includes(PACK_CASE.recordLabel) && report.keptRecord.fields === 1 && report.keptRecord.table === '判定結果（詳細）' && report.keptRecord.rows === 1 && report.keptRecord.text?.includes('終了時点') && report.keptAgain && report.keptDeleted && report.moreHidden === 'hidden' && report.chatMenu === 'Rename|Pin|Delete' && report.unpinLabel === 'Unpin' && report.deleteDialog.includes('Renamed chat') && report.chatDeleted && report.packNav === PACK_CASE.nav && report.topicPage?.source.includes('2026年度 後学期') && !report.topicPage.composer && report.topicPage.questions === PACK_CASE.topicQuestions && report.topicAsk?.title === 'New chat' && report.topicAsk.box === PACK_CASE.ask && report.overview?.skills === PACK_CASE.skills && report.overview.questions === PACK_CASE.overviewQuestions) && (REAL || (report.removeDialog && report.generalHatch === 'About you' && report.afterRemove?.pack === null && !report.afterRemove.hatchPending && report.afterRemove.memory.length === 2 && report.afterRemove.memory[1].startsWith('The user skipped'))) && report.banner?.kind === 'app-ready' && report.banner.text.includes('9.9.9') && report.banner.action === 'Restart now' && report.bannerDismissed && report.settingsColumns === 1 && report.workshop && report.approvalSection && report.foreverAsks && report.foreverNotYet && report.foreverPaused && report.pauseNote?.includes('承認を一時停止中') && report.pauseNoteGone && report.packSettings?.section && report.packSettings.mode === 'auto' && report.fallbackSection?.fallback && report.fallbackSection.connections === 1 && report.settingsOrder?.every((x, i, a) => x >= 0 && (i === 0 || x > a[i - 1])) && !report.modelOnSettings && report.modelSummary.includes(' · ') && report.modelChipPage && !report.leak && Object.keys(report.audit).length === 0
  console.log(ok ? 'E2E OK' : 'E2E FAILED')
  process.exitCode = ok ? 0 : 1
} catch (e) {
  console.error('E2E ERROR', e.message, JSON.stringify(report))
  console.error(app.log().slice(-3000))
  process.exitCode = 1
} finally {
  await app.close()
  await stub.close()
  await packMirror.close()
  if (!process.env.TOMO_E2E_DATA) removeDir(data)
}
