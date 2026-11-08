// The complete engine bundle (scripts/make-engine-bundle.mjs) installs the engine from Tomo's mirror alone and then
// offline: the stand-in mirror serves only the bundle, so any download from elsewhere would fail the install.
// Opt-in: TOMO_TEST_BUNDLE=<path to the built .tar.gz> (needs build/uv from scripts/fetch-uv.mjs), or
// TOMO_TEST_BUNDLE=mirror: the real mirror with the SHA-256 pinned in src/main/engine/bundles.json.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { agentBrowserBinary } from '../../src/main/engine/agent-browser'
import { EngineInstaller, bundleName, bundleTarget } from '../../src/main/engine/installer'
import { HERMES_PIN } from '../../src/main/engine/pin'
import { repoRoot } from '../helpers/hermes'
import { removeDir } from '../helpers/remove-dir.mjs'

const file = process.env.TOMO_TEST_BUNDLE
const uv = join(repoRoot, 'build', 'uv', process.platform === 'win32' ? 'uv.exe' : 'uv')
const target = bundleTarget(process.platform, process.arch)
const dir = mkdtempSync(join(tmpdir(), 'tomo-bundle-'))
let server: Server | undefined
afterAll(() => { server?.close(); removeDir(dir) })

describe.skipIf(!file || !existsSync(uv))('engine bundle', () => {
  it.runIf(file === 'mirror')('installs from the real mirror with the pinned bundle', async () => {
    const inst = new EngineInstaller({ dataDir: join(dir, 'real'), hermesHome: join(dir, 'real', 'hermes'), uv,
      baseEnv: { PATH: process.env.PATH, HOME: join(dir, 'home'), TMPDIR: process.env.TMPDIR, SystemRoot: process.env.SystemRoot } })
    const stages: string[] = []
    const started = Date.now()
    const rt = await inst.prepare((p) => { if (stages.at(-1) !== p.stage) stages.push(p.stage) })
    console.log(`engine from the mirror's bundle in ${((Date.now() - started) / 1000).toFixed(1)} s; stages ${stages.join(' → ')}`)
    expect(inst.bundleError).toBeUndefined()
    expect(stages.filter((s) => s === 'download')).toHaveLength(1)
    execFileSync(rt.python, ['-c', 'import tui_gateway.entry'], { cwd: rt.root })
  }, 600_000)

  it.runIf(file !== 'mirror')('installs Hermes, Python, packages and agent-browser from the mirror alone', async () => {
    expect(basename(file!)).toBe(bundleName(HERMES_PIN.commit, target))
    const requests: string[] = []
    server = createServer((req, res) => {
      requests.push(req.url ?? '')
      if (req.url === `/hermes/bundle/${basename(file!)}`) {
        res.writeHead(200, { 'content-length': statSync(file!).size })
        createReadStream(file!).pipe(res)
      } else { res.writeHead(404); res.end() }
    })
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
    const mirror = `http://127.0.0.1:${(server!.address() as { port: number }).port}`
    const sha256 = createHash('sha256').update(readFileSync(file!)).digest('hex')
    const inst = new EngineInstaller({
      dataDir: join(dir, 'data'), hermesHome: join(dir, 'data', 'hermes'), uv,
      baseEnv: { PATH: process.env.PATH, HOME: join(dir, 'home'), TMPDIR: process.env.TMPDIR, SystemRoot: process.env.SystemRoot, TOMO_MIRROR_URL: mirror },
      bundles: { [HERMES_PIN.commit]: { [target]: { sha256, size: statSync(file!).size } } },
    })
    const stages: string[] = []
    const started = Date.now()
    const rt = await inst.prepare((p) => { if (stages.at(-1) !== p.stage) stages.push(p.stage) })
    if (inst.bundleError) console.log(`bundle not used: ${inst.bundleError}`)
    console.log(`engine from bundle in ${((Date.now() - started) / 1000).toFixed(1)} s; stages ${stages.join(' → ')}; requests ${requests.join(', ')}`)
    expect(inst.bundleError).toBeUndefined()
    expect(stages.filter((s) => s === 'download')).toHaveLength(1) // no second, online pass
    expect(inst.installed()).toBe(true)
    expect(requests).toEqual([`/hermes/bundle/${basename(file!)}`])
    execFileSync(rt.python, ['-c', 'import tui_gateway.entry'], { cwd: rt.root })
    const tools = join(dir, 'data', 'hermes', 'tools')
    expect(existsSync(agentBrowserBinary(tools))).toBe(true)
    expect(readdirSync(tools).some((n) => n.startsWith('chromium'))).toBe(false)
    if (process.platform === 'win32') { // Git for Windows from the bundle, registered in Hermes' tool store
      const facts = JSON.parse(readFileSync(join(tools, 'facts.json'), 'utf8')) as { packages: Record<string, { entry: string }> }
      expect(existsSync(join(tools, facts.packages.git!.entry))).toBe(true)
    }
    expect(existsSync(join(dir, 'data', 'engine', HERMES_PIN.commit.slice(0, 12), 'bundle'))).toBe(false) // unpacked bundle removed
    expect(existsSync(join(dir, 'data', 'cache', 'uv'))).toBe(true) // its packages stay for later engine updates
  }, 600_000)
})
