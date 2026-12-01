// Settings → Storage with a packaged Tomo (0.4.0, plan M5): fill the caches (Tomo's browser opens a page, a venv is
// made in the terminal), clear them → measured 0 B; then the browser still opens a page, the venv still runs, and a
// real model (GakuenAI test key) answers a question. Reuses a data folder a packaged first-run.mjs set up.
// Usage: TOMO_E2E_APP=<packaged Tomo> TOMO_E2E_DATA=<set-up data folder> GAKUEN_API_KEY=… [GAKUEN_API_GATEWAY=…] node test/e2e/storage.mjs
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { launchApp } from './cdp.mjs'
import { startStubModel } from '../stub-model/server.mjs'

const APP = process.env.TOMO_E2E_APP, data = process.env.TOMO_E2E_DATA
if (!APP || !data || !existsSync(join(data, 'settings.json'))) throw new Error('TOMO_E2E_APP and a set-up TOMO_E2E_DATA are required')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const win = process.platform === 'win32'
const report = {}
// the stub stands in for the provider the first run connected (same port), so tool calls are exact
const stub = await startStubModel({ port: 39419 })
const app = await launchApp({ executable: APP, env: { TOMO_DATA_DIR: data }, args: ['--use-mock-keychain'], port: 9371 })
const ev = (e) => app.evaluate(e)
// one turn through the window's API: resolves with the tool results and the final text
const ask = (text) => ev(`(async () => {
  const id = await window.tomo.createSession()
  const tools = []
  return await new Promise((resolve) => {
    const off = window.tomo.onChatEvent((s, e) => {
      if (s !== id) return
      if (e.kind === 'tool.complete') tools.push((e.summary ?? '').slice(0, 300))
      if (e.kind === 'complete' || e.kind === 'error') { off(); resolve({ text: (e.text ?? e.message ?? '').slice(0, 300), tools }) }
    })
    window.tomo.send(id, ${JSON.stringify(text)}).catch((err) => { off(); resolve({ error: String(err) }) })
  })
})()`)
try {
  await app.waitFor(`window.tomo.getState().then((s) => s.engine.state === 'ready')`, 180000)
  // 1. fill the caches: Tomo's browser opens a page; a venv (uv when the terminal has it, else Tomo's Python)
  report.browserBefore = await ask('TOOL:browser_navigate ARGS:{"url":"https://example.com/"}')
  const venv = win
    ? '(uv venv probe-venv && uv pip install -p probe-venv six && echo made-with-uv) || ("$TOMO_PYTHON" -m venv probe-venv && echo made-with-python)'
    : '(uv venv probe-venv && uv pip install -p probe-venv six && echo made-with-uv) || ("$TOMO_PYTHON" -m venv probe-venv && echo made-with-python)'
  report.venvMade = await ask(`TOOL:terminal ARGS:${JSON.stringify({ command: venv })}`)
  report.before = await ev(`window.tomo.storage()`)
  // 2. clear: measured 0 B (before the engine starts again)
  const cleared = await ev(`window.tomo.clearCache()`)
  report.after = cleared.storage.cache
  report.left = cleared.left
  await app.waitFor(`window.tomo.getState().then((s) => s.engine.state === 'ready')`, 180000)
  // 3. still works: the browser, the venv, a real model
  report.browserAfter = await ask('TOOL:browser_navigate ARGS:{"url":"https://example.com/"}')
  const py = win ? 'probe-venv/Scripts/python.exe' : 'probe-venv/bin/python'
  report.venvAfter = await ask(`TOOL:terminal ARGS:${JSON.stringify({ command: `${py} -c "import sys; print('venv-ok', sys.prefix)"; ${py} -c "import six; print('six-ok')" 2>/dev/null || true` })}`)
  if (process.env.GAKUEN_API_KEY) {
    await ev(`window.tomo.connectProvider({ id: 'gakuen', model: 'gpt-6-luna'${process.env.GAKUEN_API_GATEWAY ? `, baseUrl: ${JSON.stringify(process.env.GAKUEN_API_GATEWAY)}` : ''} }, ${JSON.stringify(process.env.GAKUEN_API_KEY)}).then(() => true)`)
    await app.waitFor(`window.tomo.getState().then((s) => s.engine.state === 'ready' && s.provider?.id === 'gakuen')`, 180000)
    report.realModel = await ask('Reply with the single word: ready')
  }
} catch (e) {
  report.error = String(e).slice(0, 500)
} finally {
  await app.close()
  await stub.close()
  await sleep(1000)
}
const ok = !report.error && report.after?.runtime === 0 && report.after?.browser === 0 && report.left?.length === 0
  && report.before?.cache.runtime > 0
  && /made-with-(uv|python)/.test(report.venvMade?.tools?.join(' ') ?? '')
  && !/error/i.test(report.browserAfter?.tools?.join(' ') ?? 'error')
  && /venv-ok/.test(report.venvAfter?.tools?.join(' ') ?? '')
  && (!process.env.GAKUEN_API_KEY || (report.realModel?.text ?? '').length > 0)
// the key never in the report
console.log(JSON.stringify(report, null, 2).replaceAll(process.env.GAKUEN_API_KEY || '\u0000', '***'))
console.log(ok ? 'STORAGE OK' : 'STORAGE FAILED')
process.exitCode = ok ? 0 : 1
