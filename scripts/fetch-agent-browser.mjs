// Development: installs the pinned agent-browser (scripts/hermes-pin.env) into the given tools folder, the same way
// the app does (src/main/engine/agent-browser.ts): npm package checked against the pinned SHA-256, only this
// platform's binary kept, in <tools>/agent-browser-<version>/. No Chromium: Tomo drives the installed Chrome / Edge.
// Usage: node scripts/fetch-agent-browser.mjs <tools folder>   (from Tomo's mirror first, npm second)
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const pin = Object.fromEntries(readFileSync(join(root, 'scripts/hermes-pin.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => l.split('=')))
const tools = resolve(process.argv[2] ?? '')
if (!process.argv[2]) throw new Error('usage: node scripts/fetch-agent-browser.mjs <tools folder>')
const win = process.platform === 'win32'
const exe = win ? 'agent-browser.exe' : 'agent-browser'
const dir = join(tools, `agent-browser-${pin.AGENT_BROWSER_VERSION}`)
if (existsSync(join(dir, exe))) { console.log(`agent-browser ${pin.AGENT_BROWSER_VERSION} already in ${dir}`); process.exit(0) }
// Tomo's mirror first, npm second (TOMO_MIRROR_URL points elsewhere; empty skips the mirror)
const mirror = process.env.TOMO_MIRROR_URL === '' ? null : (process.env.TOMO_MIRROR_URL ?? 'https://tomo.gakuen.ac/downloads').replace(/\/+$/, '')
let buf
for (const url of [...(mirror ? [`${mirror}/hermes/tools/agent-browser-${pin.AGENT_BROWSER_VERSION}.tgz`] : []), `https://registry.npmjs.org/agent-browser/-/agent-browser-${pin.AGENT_BROWSER_VERSION}.tgz`]) {
  try {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`${res.status}`)
    const b = Buffer.from(await res.arrayBuffer())
    if (createHash('sha256').update(b).digest('hex') !== pin.AGENT_BROWSER_SHA256) throw new Error('SHA-256 mismatch')
    buf = b
    break
  } catch (e) {
    console.log(`  ${new URL(url).host}: ${e.message}`)
  }
}
if (!buf) throw new Error('could not download agent-browser')
const tmp = mkdtempSync(join(tmpdir(), 'tomo-ab-'))
writeFileSync(join(tmp, 'ab.tgz'), buf)
const member = `package/bin/agent-browser-${win ? 'win32-x64.exe' : `${process.platform === 'darwin' ? 'darwin' : 'linux'}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`}`
execFileSync(win ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xzf', join(tmp, 'ab.tgz'), '-C', tmp, member])
mkdirSync(dir, { recursive: true })
renameSync(join(tmp, ...member.split('/')), join(dir, exe))
if (!win) chmodSync(join(dir, exe), 0o755)
rmSync(tmp, { recursive: true, force: true })
console.log(`agent-browser ${pin.AGENT_BROWSER_VERSION} verified → ${join(dir, exe)}`)
