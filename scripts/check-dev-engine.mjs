// Runs before `npm run dev` / `npm run dev:indev` (npm pre-scripts): development uses the engine in .dev/, so when the
// pin (scripts/hermes-pin.env) changed or a part is missing, bring .dev/ up to date with scripts/dev-hermes first
// instead of starting an old Hermes. Skipped with TOMO_ENGINE=install (then the app installs the engine itself).
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

if (process.env.TOMO_ENGINE === 'install') process.exit(0)
const root = resolve(import.meta.dirname, '..')
const pin = Object.fromEntries(readFileSync(join(root, 'scripts/hermes-pin.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => l.split('=')))
const win = process.platform === 'win32'
const dev = join(root, '.dev')
// .tomo-pin from scripts/fetch-hermes-src.mjs; older setups are git checkouts
let head = ''
const marker = join(dev, 'hermes-src', '.tomo-pin')
if (existsSync(marker)) head = readFileSync(marker, 'utf8').trim()
else try { head = execFileSync('git', ['-C', join(dev, 'hermes-src'), 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { /* not set up yet */ }
const missing = [
  head !== pin.HERMES_COMMIT && `Hermes ${pin.HERMES_TAG} (.dev has ${head ? head.slice(0, 8) : 'none'})`,
  !existsSync(join(dev, 'hermes-venv', win ? 'Scripts/python.exe' : 'bin/python')) && 'its Python environment',
  !existsSync(join(dev, 'home', 'tools', `agent-browser-${pin.AGENT_BROWSER_VERSION}`, win ? 'agent-browser.exe' : 'agent-browser')) && `agent-browser ${pin.AGENT_BROWSER_VERSION}`,
].filter(Boolean)
if (!missing.length) process.exit(0)
console.log(`The development engine needs ${missing.join(', ')}: running scripts/dev-hermes first.`)
const r = win
  ? spawnSync('cmd.exe', ['/d', '/c', join(root, 'scripts', 'dev-hermes.cmd')], { stdio: 'inherit' })
  : spawnSync('bash', [join(root, 'scripts', 'dev-hermes.sh')], { stdio: 'inherit' })
process.exit(r.status ?? 1)
