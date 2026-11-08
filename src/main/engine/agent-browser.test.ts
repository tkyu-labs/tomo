import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { agentBrowserDir, installAgentBrowser, packagedBinary } from './agent-browser'
import { HERMES_PIN } from './pin'

describe('agent-browser (installed by Tomo, without Hermes Chromium)', () => {
  it('keeps the binary for this platform; Windows on ARM uses the x64 build', () => {
    expect(packagedBinary('darwin', 'arm64')).toBe('package/bin/agent-browser-darwin-arm64')
    expect(packagedBinary('win32', 'arm64')).toBe('package/bin/agent-browser-win32-x64.exe')
    expect(packagedBinary('linux', 'x64')).toBe('package/bin/agent-browser-linux-x64')
  })

  it('tries the mirror, then npm, and installs nothing from a file that fails the pinned check', async () => {
    const tools = mkdtempSync(join(tmpdir(), 'tomo-ab-'))
    const urls: string[] = []
    const fake = (async (u: string) => { urls.push(u); return new Response('not agent-browser') }) as unknown as typeof fetch
    await expect(installAgentBrowser({ toolsDir: tools, fetchFn: fake })).rejects.toThrow(/failed its check/)
    expect(urls[0]).toContain(`/downloads/hermes/tools/agent-browser-${HERMES_PIN.agentBrowser.version}.tgz`)
    expect(urls.at(-1)).toBe(HERMES_PIN.agentBrowser.url)
    expect(existsSync(agentBrowserDir(tools))).toBe(false)
  })
})
