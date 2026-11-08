import { join } from 'node:path'
import { installedRuntime } from '../engine/installer'
import type { HermesRuntime } from './process'

// Development keeps Tomo's data folder in the repository (src/main/paths.ts: <repo>/.dev/tomo-data); the engine and
// its tools sit inside it exactly as in an installed app's folder. The tests use the same engine.
const devData = (repoRoot: string) => join(repoRoot, '.dev', 'tomo-data')
export const devEngineDir = (repoRoot: string) => join(devData(repoRoot), 'engine')
export const devHermesHome = (repoRoot: string) => join(devData(repoRoot), 'hermes')
export const devToolsDir = (repoRoot: string) => join(devHermesHome(repoRoot), 'tools')

/** The engine development and the tests use (installed by the app's EngineInstaller). */
export function devRuntime(repoRoot: string): HermesRuntime {
  return installedRuntime(devEngineDir(repoRoot))
}
