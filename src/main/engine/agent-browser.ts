// agent-browser is the browser runtime behind Hermes' browser_* tools. Hermes' package manager installs it together
// with its own Chromium (~170 MB download, pm/packages.py `deps = ("chromium",)`), which Tomo never uses: Tomo hands
// Hermes the student's Chrome or Edge (AGENT_BROWSER_EXECUTABLE_PATH). So Tomo installs agent-browser itself: the
// same npm package Hermes pins (pm/lock.json; scripts/hermes-pin.env), checked against the pinned SHA-256, only this
// platform's binary kept, in `<tools>/agent-browser-<version>/`. That folder goes first on the engine's PATH, where
// Hermes looks for agent-browser after its own store (tools/browser_tool_install.py `_find_agent_browser`).
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fetchFirst, sources, withRetry } from '../net/sources'
import { HERMES_PIN, type HermesPin } from './pin'

export const agentBrowserDir = (toolsDir: string, pin: HermesPin = HERMES_PIN) => join(toolsDir, `agent-browser-${pin.agentBrowser.version}`)
const exeName = (platform: NodeJS.Platform) => (platform === 'win32' ? 'agent-browser.exe' : 'agent-browser')
export const agentBrowserBinary = (toolsDir: string, platform: NodeJS.Platform = process.platform, pin: HermesPin = HERMES_PIN) =>
  join(agentBrowserDir(toolsDir, pin), exeName(platform))

/** The binary's name inside the npm package (Windows on ARM runs the x64 build, as agent-browser itself does). */
export function packagedBinary(platform: NodeJS.Platform, arch: string): string {
  const os = platform === 'win32' ? 'win32' : platform === 'darwin' ? 'darwin' : 'linux'
  const cpu = platform === 'win32' ? 'x64' : arch === 'arm64' ? 'arm64' : 'x64'
  return `package/bin/agent-browser-${os}-${cpu}${platform === 'win32' ? '.exe' : ''}`
}

export interface AgentBrowserOptions {
  toolsDir: string
  platform?: NodeJS.Platform
  arch?: string
  pin?: HermesPin
  fetchFn?: typeof fetch
  /** where TOMO_MIRROR_URL is read (default: this process) */
  env?: Record<string, string | undefined>
}

/** Installs the pinned agent-browser when it is missing; returns the binary. Throws when no source passes the check. */
export async function installAgentBrowser(opts: AgentBrowserOptions): Promise<string> {
  const platform = opts.platform ?? process.platform
  const pin = opts.pin ?? HERMES_PIN
  const bin = agentBrowserBinary(opts.toolsDir, platform, pin)
  if (existsSync(bin)) return bin
  const dir = agentBrowserDir(opts.toolsDir, pin)
  const tmp = `${dir}.part`
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmp, { recursive: true })
  try {
    const archive = join(tmp, 'agent-browser.tgz')
    let last: unknown
    // Tomo's mirror first, npm second; a file that fails the pinned SHA-256 counts as a failed source
    for (const url of sources(`hermes/tools/agent-browser-${pin.agentBrowser.version}.tgz`, pin.agentBrowser.url, opts.env)) {
      try {
        await withRetry(async () => {
          const res = await fetchFirst([url], {}, opts.fetchFn ?? fetch, 30_000)
          const buf = Buffer.from(await res.arrayBuffer())
          const sha = createHash('sha256').update(buf).digest('hex')
          if (sha !== pin.agentBrowser.sha256) throw new Error(`agent-browser from ${new URL(url).host} failed its check`)
          writeFileSync(archive, buf)
        }, { retryable: (e) => !/failed its check/.test(String(e)) })
        last = undefined
        break
      } catch (e) {
        last = e
      }
    }
    if (last) throw last instanceof Error ? last : new Error(String(last))
    const inner = packagedBinary(platform, opts.arch ?? process.arch)
    await untar(platform, archive, tmp, inner)
    const unpacked = join(tmp, ...inner.split('/'))
    if (!existsSync(unpacked)) throw new Error(`agent-browser: ${inner} is not in the package`)
    renameSync(unpacked, join(tmp, exeName(platform)))
    if (platform !== 'win32') chmodSync(join(tmp, exeName(platform)), 0o755)
    rmSync(join(tmp, 'package'), { recursive: true, force: true })
    rmSync(archive, { force: true })
    rmSync(dir, { recursive: true, force: true })
    renameSync(tmp, dir)
    return bin
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/** Chromium that Hermes' package manager installed before (only with a system browser to use instead). */
export function removeUnusedChromium(toolsDir: string): void {
  if (!existsSync(toolsDir)) return
  for (const name of readdirSync(toolsDir)) {
    if (/^chromium[-_]\d+/.test(name)) rmSync(join(toolsDir, name), { recursive: true, force: true, maxRetries: 3 })
  }
}

function untar(platform: NodeJS.Platform, archive: string, into: string, member: string): Promise<void> {
  const tar = platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
  return new Promise((resolve, reject) => {
    const child = spawn(tar, ['-xzf', archive, '-C', into, member], { windowsHide: true, stdio: 'ignore' })
    child.on('error', reject)
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`could not unpack agent-browser (${code})`))))
  })
}
