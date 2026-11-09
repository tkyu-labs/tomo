// Vitest global setup: the integration tests run against the engine in <repo>/.dev/tomo-data/engine, installed and updated by
// the same EngineInstaller as the app (first install from the mirror's bundle, an update when the pin changed).
// Skipped for runs of src/ only (`npm run test:unit`, CI), which need no engine.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { EngineInstaller } from '../../src/main/engine/installer'
import { devEngineDir, devHermesHome, devToolsDir } from '../../src/main/hermes/runtime'

export default async function setup(): Promise<void> {
  const paths = process.argv.slice(2).filter((a) => !a.startsWith('-') && a !== 'run')
  if (paths.length && paths.every((p) => p.replace(/\\/g, '/').startsWith('src'))) return
  const root = resolve(import.meta.dirname, '../..')
  const uv = join(root, 'build', 'uv', process.platform === 'win32' ? 'uv.exe' : 'uv')
  if (!existsSync(uv)) execFileSync(process.execPath, [join(root, 'scripts', 'fetch-uv.mjs')], { stdio: 'inherit' })
  // exactly what `npm run dev` installs (development's data folder), so the app and the tests share one engine
  const installer = new EngineInstaller({ dataDir: join(root, '.dev', 'tomo-data'), engineDir: devEngineDir(root), toolsDir: devToolsDir(root), hermesHome: devHermesHome(root), uv, baseEnv: process.env })
  if (installer.installed()) return
  console.log('Preparing the development engine in .dev/tomo-data/engine (as the app does)…')
  let last = ''
  await installer.prepare((p) => { const line = `${p.stage} ${p.percent} %`; if (line !== last && p.percent % 10 === 0) console.log(`  ${line}`); last = line })
  installer.commit()
}
