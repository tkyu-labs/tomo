// The AI engine (Hermes Agent) is not shipped inside Tomo. On first start Tomo downloads the pinned Hermes source
// from GitHub, checks its SHA-256, and installs it with the uv that ships with Tomo into Tomo's own data folder:
//   <data>/engine/<commit12>/hermes-src   Hermes source at the pinned commit
//   <data>/engine/<commit12>/venv         Python environment with Hermes' locked dependencies (uv sync --frozen)
//   <data>/engine/python                  the Python that uv downloads (python-build-standalone), shared
//   <data>/engine/installed.json          marker: the engine in use (commit, extras, pm tools) and the previous one
// Then the browser runtime (agent-browser, installed by Tomo itself: ./agent-browser.ts) and, on Windows, Git for
// Windows (for the terminal tool, from Hermes' own package manager) go into HERMES_HOME/tools, shared by every engine. An app update reuses the engine unless the
// pin, the extras or the tool list change; then Tomo's migration step installs the new engine next to the old one,
// switches to it, and only deletes the old one once the new one has started (rollback() otherwise). Installs from
// before versioned folders (hermes-src and venv directly in <data>/engine) are read as the previous engine.
//
// First install only: a complete engine bundle from Tomo's mirror (./bundles.json pins its SHA-256 per commit and
// target), built by scripts/make-engine-bundle.mjs: the source, uv's package cache, the Python download and the tools.
// One download from one server, then uv installs with no network at all (UV_OFFLINE; Python from the bundled file,
// still checked against uv's own hashes). Its package cache stays as Tomo's uv cache, so a later engine update (the
// migration) downloads only the new source and the packages that changed. Any failure falls back to the online install.
import { fetchFirst, mirrorBase, sources, withRetry } from '../net/sources'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { Readable, Transform } from 'node:stream'
import { buildHermesEnv } from '../hermes/env'
import type { HermesRuntime } from '../hermes/process'
import { findBrowsers } from '../app/browsers'
import { agentBrowserDir, agentBrowserBinary, installAgentBrowser, removeUnusedChromium } from './agent-browser'
import bundlePins from './bundles.json'
import { HERMES_PIN, type HermesPin } from './pin'

export type EngineStage = 'download' | 'unpack' | 'install' | 'browser' | 'done' | 'error'
export interface EngineProgress { stage: EngineStage; percent: number; detail?: string }

export interface EngineInstallerOptions {
  dataDir: string
  /** Where engines go (default <dataDir>/engine; development: always <repo>/.dev/tomo-data/engine). */
  engineDir?: string
  /** Hermes' tool folder (agent-browser, Git; default <hermesHome>/tools). */
  toolsDir?: string
  hermesHome: string
  /** The uv binary that ships with Tomo. */
  uv: string
  baseEnv: Record<string, string | undefined>
  platform?: NodeJS.Platform
  arch?: string
  pin?: HermesPin
  fetchFn?: typeof fetch
  /** Pinned bundles by commit and target (default ./bundles.json; tests inject their own). */
  bundles?: BundlePins
}

export interface BundlePin { sha256: string; size: number }
export type BundlePins = Record<string, Record<string, BundlePin>>
/** `<platform>-<arch>` as in bundle names: darwin-arm64, win32-x64. */
export const bundleTarget = (platform: NodeJS.Platform, arch: string) => `${platform}-${arch}`
export const bundleName = (commit: string, target: string) => `${commit.slice(0, 12)}-${target}.tar.gz`

/** Optional Hermes extras Tomo needs (pyproject.toml, locked in uv.lock): ddgs = DuckDuckGo web search, no key. */
export const ENGINE_EXTRAS = ['ddgs']
/**
 * Tools the engine needs (a change here makes the next start run the migration): agent-browser at the pinned version
 * (Tomo installs it, without Hermes' Chromium) and, on Windows, Git from Hermes' package manager.
 */
export const enginePmPackages = (platform: NodeJS.Platform, pin: HermesPin = HERMES_PIN) => [`agent-browser@${pin.agentBrowser.version}`, ...(platform === 'win32' ? ['git'] : [])]

interface EngineMarker {
  commit?: string
  tag?: string
  extras?: string[]
  pm?: string[]
  /** engine folder relative to <data>/engine ('' = the flat layout of older installs) */
  dir?: string
  installedAt?: string
  previous?: Omit<EngineMarker, 'previous'>
  /** old engine folders that could not be deleted yet (Windows: briefly locked); removed on a later start */
  stale?: string[]
}

const TAR = (platform: NodeJS.Platform) => (platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar')

export class EngineInstaller {
  readonly dir: string
  private readonly platform: NodeJS.Platform
  private readonly arch: string
  private readonly pin: HermesPin
  private running?: Promise<HermesRuntime>
  last: EngineProgress = { stage: 'download', percent: 0 }
  /** Why the bundle could not be used (the online install ran instead); for diagnostics and tests. */
  bundleError?: string

  constructor(private readonly opts: EngineInstallerOptions) {
    this.dir = opts.engineDir ?? join(opts.dataDir, 'engine')
    this.platform = opts.platform ?? process.platform
    this.arch = opts.arch ?? process.arch
    this.pin = opts.pin ?? HERMES_PIN
  }

  /** The engine folder a marker points to (the flat older layout when it has no `dir`). */
  private folder(m: EngineMarker | null): string {
    return m?.dir ? join(this.dir, m.dir) : this.dir
  }

  private runtimeIn(folder: string): HermesRuntime {
    const python = this.platform === 'win32' ? join(folder, 'venv', 'Scripts', 'python.exe') : join(folder, 'venv', 'bin', 'python')
    return { python, root: join(folder, 'hermes-src') }
  }

  /** The engine in use (after an install: the new one). */
  runtime(): HermesRuntime {
    return this.runtimeIn(this.folder(this.marker()))
  }

  private marker(): EngineMarker | null {
    try { return JSON.parse(readFileSync(join(this.dir, 'installed.json'), 'utf8')) as EngineMarker } catch { return null }
  }

  private writeMarker(m: EngineMarker): void {
    writeFileSync(join(this.dir, 'installed.json'), JSON.stringify(m, null, 2))
  }

  /** The pinned engine is installed and complete, with the extras and tools this Tomo needs. */
  installed(): boolean {
    const m = this.marker()
    return !!m && m.commit === this.pin.commit && sameSet(m.extras ?? [], ENGINE_EXTRAS) && sameSet(m.pm ?? enginePmPackages(this.platform, this.pin), enginePmPackages(this.platform, this.pin))
      && existsSync(this.runtime().python)
  }

  /** An engine is installed, but not the one this Tomo needs: the migration step updates it (vs. a first install). */
  needsMigration(): boolean {
    const m = this.marker()
    return !!m?.commit && !this.installed()
  }

  /** What the migration changes, for the progress screen. */
  versions(): { from?: string; to: string } {
    const m = this.marker()
    return { from: m?.tag, to: this.pin.tag }
  }

  /** The new engine did not start: use the previous one again (its folder is still there). */
  rollback(): boolean {
    const m = this.marker()
    if (!m?.previous || !existsSync(this.runtimeIn(this.folder(m.previous)).python)) return false
    this.writeMarker({ ...m.previous })
    return true
  }

  /**
   * The new engine started: delete the previous one. Never throws: a folder Windows keeps locked for a moment is
   * remembered in `stale` and removed by cleanupStale() on a later start.
   */
  commit(): void {
    const m = this.marker()
    if (!m?.previous) return
    const old = this.folder(m.previous)
    const { previous: _previous, ...current } = m
    const stale = new Set(current.stale ?? [])
    if (old !== this.folder(m) && !this.remove(old)) stale.add(m.previous.dir ?? '')
    this.writeMarker({ ...current, ...(stale.size ? { stale: [...stale] } : { stale: undefined }) })
  }

  /** Engine folders left over from an earlier switch (see commit). */
  cleanupStale(): void {
    const m = this.marker()
    if (!m?.stale?.length) return
    const left = m.stale.filter((dir) => this.folder({ dir }) !== this.folder(m) && !this.remove(this.folder({ dir })))
    this.writeMarker({ ...m, stale: left.length ? left : undefined })
  }

  /** Deletes an engine folder (the flat older layout: only its source and venv); false when it is locked. */
  private remove(folder: string): boolean {
    try {
      const opts = { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }
      if (folder === this.dir) for (const name of ['hermes-src', 'venv']) rmSync(join(folder, name), opts)
      else rmSync(folder, opts)
      return true
    } catch {
      return false
    }
  }

  /** Starts (or joins) the preparation; resolves with the runtime. Safe to call many times. */
  prepare(onProgress?: (p: EngineProgress) => void): Promise<HermesRuntime> {
    const report = (p: EngineProgress) => { this.last = p; onProgress?.(p) }
    if (this.installed()) { report({ stage: 'done', percent: 100 }); return Promise.resolve(this.runtime()) }
    this.running ??= this.install(report).catch((e: unknown) => {
      this.running = undefined
      report({ stage: 'error', percent: this.last.percent, detail: e instanceof Error ? e.message : String(e) })
      throw e
    })
    return this.running
  }

  private env(folder: string): Record<string, string> {
    return {
      ...buildHermesEnv({ base: this.opts.baseEnv, hermesHome: this.opts.hermesHome, runtimeDir: this.opts.toolsDir, cacheDir: join(this.opts.dataDir, 'cache') }),
      UV_PYTHON_INSTALL_DIR: join(this.dir, 'python'),
      UV_PROJECT_ENVIRONMENT: join(folder, 'venv'),
      UV_PYTHON_PREFERENCE: 'only-managed', // never pick up a Python the user installed
      UV_NO_PROGRESS: '1',
    }
  }

  private async install(report: (p: EngineProgress) => void): Promise<HermesRuntime> {
    mkdirSync(this.dir, { recursive: true })
    const m = this.marker()
    // same commit, other extras or tools (an app update that needs another optional part): only those steps, in place
    const sameCommit = m?.commit === this.pin.commit && existsSync(join(this.folder(m), 'hermes-src', 'pyproject.toml'))
    const folder = sameCommit ? this.folder(m) : join(this.dir, this.pin.commit.slice(0, 12))
    const src = join(folder, 'hermes-src')
    let rt: HermesRuntime | undefined
    if (!sameCommit) {
      rmSync(folder, { recursive: true, force: true })
      mkdirSync(folder, { recursive: true })
      // the bundle only speeds up the first install; an update reuses Python, the package cache and the tools
      if (!m?.commit) rt = await this.installFromBundle(report, folder)
      if (!rt) {
        rmSync(folder, { recursive: true, force: true })
        mkdirSync(folder, { recursive: true })
        await this.fetchSource(report, src)
      }
    }
    // 3. Python + locked dependencies (35–90 %): uv sync --frozen checks every package hash in uv.lock
    rt ??= await this.syncPython(report, folder, this.env(folder))

    // 4. tools: the browser runtime and, on Windows, Git Bash for the terminal tool (90–100 %)
    report({ stage: 'browser', percent: 90 })
    const tools = (this.opts.toolsDir ?? join(this.opts.hermesHome, 'tools'))
    for (const pkg of enginePmPackages(this.platform, this.pin)) {
      if (pkg.startsWith('agent-browser@')) {
        // without it Tomo still works (only web tasks are off); a later start tries again
        await installAgentBrowser({ toolsDir: tools, platform: this.platform, pin: this.pin, fetchFn: this.opts.fetchFn, env: this.opts.baseEnv }).catch(() => undefined)
        // the Chromium an older engine install brought along is never used while Tomo has the student's browser
        if (findBrowsers(this.platform, this.opts.baseEnv.HOME ?? '', this.opts.baseEnv).length) removeUnusedChromium(tools)
        continue
      }
      await run(rt.python, ['-m', 'hermes_cli.main', 'pm', 'install', pkg], { cwd: src, env: this.env(folder) }).catch(() => undefined)
    }

    // switch: the previous engine stays recorded (and on disk) until commit() after a successful start
    const strip = (x: EngineMarker): Omit<EngineMarker, 'previous'> => { const { previous: _p, ...rest } = x; return rest }
    const previous = m?.commit && !sameCommit ? strip(m) : m?.previous
    this.writeMarker({
      commit: this.pin.commit, tag: this.pin.tag, extras: ENGINE_EXTRAS, pm: enginePmPackages(this.platform),
      dir: folder === this.dir ? '' : folder.slice(this.dir.length + 1), installedAt: new Date().toISOString(),
      ...(previous ? { previous } : {}),
    })
    report({ stage: 'done', percent: 100 })
    return rt
  }

  private async syncPython(report: (p: EngineProgress) => void, folder: string, env: Record<string, string>, from = 35): Promise<HermesRuntime> {
    report({ stage: 'install', percent: from })
    let lines = 0
    await run(this.opts.uv, ['sync', '--frozen', '--no-dev', ...ENGINE_EXTRAS.flatMap((x) => ['--extra', x]), '--python', this.pin.python], { cwd: join(folder, 'hermes-src'), env }, () => {
      lines++
      report({ stage: 'install', percent: Math.min(88, from + lines) })
    })
    const rt = this.runtimeIn(folder)
    if (!existsSync(rt.python)) throw new Error('Hermes was installed but its Python is missing')
    return rt
  }

  /**
   * The complete bundle from Tomo's mirror, when one is pinned for this commit and target: download and verify
   * (0–40 %), unpack (40–50 %), install Python and the packages offline (50–88 %), put the bundled tools in place.
   * Returns undefined (and leaves the folder to the online install) when there is none or anything fails.
   */
  private async installFromBundle(report: (p: EngineProgress) => void, folder: string): Promise<HermesRuntime | undefined> {
    const target = bundleTarget(this.platform, this.arch)
    const pin = (this.opts.bundles ?? (bundlePins.bundles as BundlePins))[this.pin.commit]?.[target]
    const mirror = mirrorBase(this.opts.baseEnv)
    if (!pin || !mirror) return undefined
    const work = join(folder, 'bundle')
    try {
      mkdirSync(work, { recursive: true })
      const archive = join(folder, 'bundle.tar.gz')
      report({ stage: 'download', percent: 0 })
      await withRetry(() => this.downloadVerified(`${mirror}/hermes/bundle/${bundleName(this.pin.commit, target)}`, archive, report, pin.sha256, 40),
        { retryable: (e) => !/failed its check/.test(String(e)) })
      report({ stage: 'unpack', percent: 40 })
      await run(TAR(this.platform), ['-xzf', archive, '-C', work])
      rmSync(archive, { force: true })
      renameSync(join(work, 'hermes-src'), join(folder, 'hermes-src'))
      const env = { ...this.env(folder), UV_CACHE_DIR: join(work, 'uv-cache'), UV_PYTHON_INSTALL_MIRROR: pathToFileURL(join(work, 'python')).href }
      // Python from the bundled file (a file:// source; uv's offline mode would refuse it), then the packages offline
      report({ stage: 'install', percent: 50 })
      await run(this.opts.uv, ['python', 'install', this.pin.python], { cwd: join(folder, 'hermes-src'), env })
      const rt = await this.syncPython(report, folder, { ...env, UV_OFFLINE: '1' }, 55)
      this.placeBundledTools(join(work, 'tools'))
      this.keepPackageCache(join(work, 'uv-cache'))
      return rt
    } catch (e) {
      this.bundleError = e instanceof Error ? e.message : String(e)
      return undefined
    } finally {
      rmSync(work, { recursive: true, force: true, maxRetries: 3 })
      rmSync(join(folder, 'bundle.tar.gz'), { force: true })
    }
  }

  /** The bundle's packages become Tomo's uv cache (the one the online install and later updates use). */
  private keepPackageCache(from: string): void {
    const cache = this.env(this.dir).UV_CACHE_DIR
    if (!cache || !existsSync(from) || existsSync(cache)) return
    try {
      mkdirSync(join(cache, '..'), { recursive: true })
      renameSync(from, cache)
    } catch { /* only a later update gets slower */ }
  }

  /** agent-browser and the package manager's tools (Git on Windows) from the bundle, unless already there. */
  private placeBundledTools(from: string): void {
    if (!existsSync(from)) return
    const tools = (this.opts.toolsDir ?? join(this.opts.hermesHome, 'tools'))
    mkdirSync(tools, { recursive: true })
    const exe = this.platform === 'win32' ? 'agent-browser.exe' : 'agent-browser'
    if (existsSync(join(from, exe)) && !existsSync(agentBrowserBinary(tools, this.platform, this.pin))) {
      mkdirSync(agentBrowserDir(tools, this.pin), { recursive: true })
      cpSync(join(from, exe), agentBrowserBinary(tools, this.platform, this.pin))
      if (this.platform !== 'win32') chmodSync(agentBrowserBinary(tools, this.platform, this.pin), 0o755)
    }
    // Hermes' tool store: entries are folders, facts.json records them relative to the store ({{store}}/…)
    const store = join(from, 'store')
    if (!existsSync(store)) return
    const factsFile = join(tools, 'facts.json')
    const facts = existsSync(factsFile) ? (JSON.parse(readFileSync(factsFile, 'utf8')) as { packages?: Record<string, { entry?: string }> }) : {}
    const bundled = JSON.parse(readFileSync(join(store, 'facts.json'), 'utf8')) as { packages?: Record<string, { entry?: string }> }
    facts.packages ??= {}
    for (const [name, fact] of Object.entries(bundled.packages ?? {})) {
      if (facts.packages[name] || !fact.entry || !existsSync(join(store, fact.entry))) continue
      // same disk: a move, not a copy (Git for Windows is thousands of small files)
      try { renameSync(join(store, fact.entry), join(tools, fact.entry)) } catch { cpSync(join(store, fact.entry), join(tools, fact.entry), { recursive: true, verbatimSymlinks: true }) }
      facts.packages[name] = fact
    }
    writeFileSync(factsFile, JSON.stringify({ ...bundled, ...facts, packages: facts.packages }, null, 2))
  }

  /** Downloads one source into `archive` (progress 0–30 %) and checks it against the pinned SHA-256. */
  private async downloadVerified(url: string, archive: string, report: (p: EngineProgress) => void, sha256 = this.pin.archiveSha256, upTo = 30): Promise<void> {
    const res = await fetchFirst([url], {}, this.opts.fetchFn ?? fetch)
    if (!res.body) throw new Error(`Could not download Hermes from ${new URL(url).host}`)
    const total = Number(res.headers.get('content-length')) || 0
    const hash = createHash('sha256')
    let got = 0
    await pipeline(
      Readable.fromWeb(res.body as never),
      new Transform({
        transform(chunk: Buffer, _e, cb) {
          hash.update(chunk)
          got += chunk.length
          if (total) report({ stage: 'download', percent: Math.min(upTo, Math.round((got / total) * upTo)) })
          cb(null, chunk)
        },
      }),
      createWriteStream(archive),
    )
    const sha = hash.digest('hex')
    if (sha !== sha256) throw new Error(`Hermes download from ${new URL(url).host} failed its check (SHA-256 ${sha.slice(0, 12)}…)`)
  }

  /** Steps 1–2: download, verify and unpack the pinned source. */
  private async fetchSource(report: (p: EngineProgress) => void, src: string): Promise<void> {
    // 1. download and verify the source archive (0–30 %)
    report({ stage: 'download', percent: 0 })
    const archive = join(src, '..', 'hermes-src.tar.gz')
    // Tomo's mirror first, GitHub second; a file that fails the pinned SHA-256 counts as a failed source
    let lastError: unknown
    for (const url of sources(`hermes/${this.pin.commit}.tar.gz`, this.pin.archiveUrl, this.opts.baseEnv)) {
      try {
        // a dropped connection is tried again; a file that fails the pinned check goes to the next source at once
        await withRetry(() => this.downloadVerified(url, archive, report), { retryable: (e) => !/failed its check/.test(String(e)) })
        lastError = undefined
        break
      } catch (e) {
        rmSync(archive, { force: true })
        lastError = e
      }
    }
    if (lastError) throw lastError instanceof Error ? lastError : new Error(String(lastError))

    // 2. unpack (30–35 %)
    report({ stage: 'unpack', percent: 30 })
    const tmp = join(src, '..', 'unpack')
    rmSync(tmp, { recursive: true, force: true })
    mkdirSync(tmp)
    await run(TAR(this.platform), ['-xzf', archive, '-C', tmp])
    rmSync(src, { recursive: true, force: true })
    renameSync(join(tmp, `hermes-agent-${this.pin.commit}`), src)
    rmSync(tmp, { recursive: true, force: true })
    rmSync(archive, { force: true })
  }
}

/** The engine in use in an engine folder (development and tests: <repo>/.dev/tomo-data/engine), from its installed.json. */
export function installedRuntime(engineDir: string, platform: NodeJS.Platform = process.platform): HermesRuntime {
  let dir = ''
  try { dir = (JSON.parse(readFileSync(join(engineDir, 'installed.json'), 'utf8')) as EngineMarker).dir ?? '' } catch { /* not installed yet */ }
  const folder = dir ? join(engineDir, dir) : engineDir
  return { python: platform === 'win32' ? join(folder, 'venv', 'Scripts', 'python.exe') : join(folder, 'venv', 'bin', 'python'), root: join(folder, 'hermes-src') }
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x))

function run(cmd: string, args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}, onLine?: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { ...opts, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let err = ''
    const onData = (d: Buffer) => { const s = d.toString(); err = (err + s).slice(-2000); for (const _ of s.split('\n').slice(1)) onLine?.() }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.on('error', reject)
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd.split(/[\\/]/).at(-1)} ${args[0]} failed (${code}): ${err.trim().split('\n').slice(-3).join(' ')}`))))
  })
}
