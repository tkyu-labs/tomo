// Builds the complete engine bundle for this machine's platform: everything the first start would download, in one
// file for Tomo's mirror (downloads/hermes/bundle/<commit12>-<target>.tar.gz), so the engine installs from one server
// and then offline (src/main/engine/installer.ts installFromBundle). Contents:
//   hermes-src/   the pinned Hermes source (archive checked against HERMES_ARCHIVE_SHA256; tests/ and website/ left out)
//   uv-cache/     uv's cache with every locked package (uv sync --frozen, the extras Tomo installs)
//   python/       the Python download uv uses, in the layout of a uv python mirror (<release>/<file>)
//   tools/        agent-browser (pinned npm package, checked), and on Windows Hermes' tool store with Git (store/)
//   bundle.json   what it was built from
// Run on each target (macOS arm64, Windows x64) after `node scripts/fetch-uv.mjs`; --write records the result in
// src/main/engine/bundles.json. Usage: node scripts/make-engine-bundle.mjs [--out release/engine-bundle] [--write]
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
const out = resolve(root, args.includes('--out') ? args[args.indexOf('--out') + 1] : 'release/engine-bundle')
const pin = Object.fromEntries(readFileSync(join(root, 'scripts/hermes-pin.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => l.split('=')))
const win = process.platform === 'win32'
const target = `${process.platform}-${process.arch}`
const uv = join(root, 'build', 'uv', win ? 'uv.exe' : 'uv')
if (!existsSync(uv)) throw new Error('run `node scripts/fetch-uv.mjs` first (the bundle must match the uv that ships with Tomo)')
const tar = win ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const fileSha = (file) => new Promise((ok, fail) => { const h = createHash('sha256'); createReadStream(file).on('data', (d) => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', fail) })
const step = (msg) => console.log(`· ${msg}`)
async function download(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

const work = join(out, `work-${target}`)
const bundle = join(work, 'bundle')
rmSync(work, { recursive: true, force: true })
mkdirSync(bundle, { recursive: true })
const env = {
  ...process.env,
  UV_CACHE_DIR: join(bundle, 'uv-cache'),
  UV_PYTHON_INSTALL_DIR: join(work, 'python-install'),
  UV_PROJECT_ENVIRONMENT: join(work, 'venv'),
  UV_PYTHON_PREFERENCE: 'only-managed',
  UV_NO_PROGRESS: '1',
}

// 1. source
step(`Hermes ${pin.HERMES_TAG} source`)
const archive = await download(`https://codeload.github.com/NousResearch/hermes-agent/tar.gz/${pin.HERMES_COMMIT}`)
if (sha256(archive) !== pin.HERMES_ARCHIVE_SHA256) throw new Error('Hermes source archive: SHA-256 mismatch')
writeFileSync(join(work, 'src.tar.gz'), archive)
execFileSync(tar, ['-xzf', join(work, 'src.tar.gz'), '-C', work])
renameSync(join(work, `hermes-agent-${pin.HERMES_COMMIT}`), join(bundle, 'hermes-src'))
rmSync(join(work, 'src.tar.gz'))
for (const unused of ['tests', 'website']) rmSync(join(bundle, 'hermes-src', unused), { recursive: true, force: true })

// 2. the Python download uv picks for this pin, in mirror layout, then install from it (proves the layout works)
step(`Python ${pin.HERMES_PYTHON}`)
const line = execFileSync(uv, ['python', 'list', pin.HERMES_PYTHON, '--only-downloads', '--show-urls'], { env, encoding: 'utf8' }).split('\n').find((l) => /https?:\/\//.test(l))
const pyUrl = line?.trim().split(/\s+/).pop()
const rel = pyUrl && decodeURIComponent(pyUrl.split('/releases/download/')[1] ?? '')
if (!pyUrl || !rel) throw new Error(`no Python ${pin.HERMES_PYTHON} download for ${target}`)
mkdirSync(join(bundle, 'python', rel.split('/')[0]), { recursive: true })
writeFileSync(join(bundle, 'python', ...rel.split('/')), await download(pyUrl))
env.UV_PYTHON_INSTALL_MIRROR = pathToFileURL(join(bundle, 'python')).href

// 3. every locked package into the cache, by installing once (the extras must match ENGINE_EXTRAS in installer.ts)
step('packages (uv sync --frozen)')
const extras = readFileSync(join(root, 'src/main/engine/installer.ts'), 'utf8').match(/ENGINE_EXTRAS = \[([^\]]*)\]/)[1].match(/'([^']+)'/g).map((x) => x.slice(1, -1))
execFileSync(uv, ['sync', '--frozen', '--no-dev', ...extras.flatMap((x) => ['--extra', x]), '--python', pin.HERMES_PYTHON], { cwd: join(bundle, 'hermes-src'), env, stdio: 'inherit' })
const python = join(work, 'venv', win ? 'Scripts/python.exe' : 'bin/python')
execFileSync(python, ['-c', 'import tui_gateway.entry'], { cwd: join(bundle, 'hermes-src') })

// 4. tools
step(`agent-browser ${pin.AGENT_BROWSER_VERSION}`)
const ab = await download(`https://registry.npmjs.org/agent-browser/-/agent-browser-${pin.AGENT_BROWSER_VERSION}.tgz`)
if (sha256(ab) !== pin.AGENT_BROWSER_SHA256) throw new Error('agent-browser: SHA-256 mismatch')
writeFileSync(join(work, 'ab.tgz'), ab)
const member = `package/bin/agent-browser-${win ? 'win32-x64.exe' : `${process.platform}-${process.arch === 'arm64' ? 'arm64' : 'x64'}`}`
execFileSync(tar, ['-xzf', join(work, 'ab.tgz'), '-C', work, member])
mkdirSync(join(bundle, 'tools'), { recursive: true })
renameSync(join(work, ...member.split('/')), join(bundle, 'tools', win ? 'agent-browser.exe' : 'agent-browser'))
if (!win) chmodSync(join(bundle, 'tools', 'agent-browser'), 0o755)
if (win) {
  step('Git for Windows (Hermes package manager)')
  const store = join(bundle, 'tools', 'store')
  execFileSync(python, ['-m', 'hermes_cli.main', 'pm', 'install', 'git'], {
    cwd: join(bundle, 'hermes-src'), stdio: 'inherit',
    env: { ...env, HERMES_HOME: join(work, 'hermes-home'), HERMES_RUNTIME_DIR: store },
  })
}

// 5. only what the install needs
step('pack')
execFileSync(uv, ['cache', 'prune'], { env, stdio: 'ignore' })
for (const tmp of ['venv', 'python-install', 'hermes-home', 'ab.tgz', 'package']) rmSync(join(work, tmp), { recursive: true, force: true })
const manifest = { hermes: pin.HERMES_TAG, commit: pin.HERMES_COMMIT, target, python: rel, uv: readFileSync(join(root, 'build/uv/VERSION'), 'utf8').trim(), agentBrowser: pin.AGENT_BROWSER_VERSION, extras, built: new Date().toISOString() }
writeFileSync(join(bundle, 'bundle.json'), JSON.stringify(manifest, null, 2))
const name = `${pin.HERMES_COMMIT.slice(0, 12)}-${target}.tar.gz`
const file = join(out, name)
execFileSync(tar, ['-czf', file, '-C', bundle, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
rmSync(work, { recursive: true, force: true })
const entry = { sha256: await fileSha(file), size: statSync(file).size }
console.log(`${name}  ${(entry.size / 1e6).toFixed(1)} MB  sha256 ${entry.sha256}`)
if (args.includes('--write')) {
  const pins = join(root, 'src/main/engine/bundles.json')
  const data = JSON.parse(readFileSync(pins, 'utf8'))
  data.bundles = { [pin.HERMES_COMMIT]: { ...(data.bundles[pin.HERMES_COMMIT] ?? {}), [target]: entry } } // only the current pin
  writeFileSync(pins, JSON.stringify(data, null, 2) + '\n')
  console.log(`recorded in ${pins}`)
}
