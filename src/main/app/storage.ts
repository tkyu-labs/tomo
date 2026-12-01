// Settings → Storage (0.4.0): Tomo's workshop (open, empty) and the caches. What is listed is exactly what is deleted,
// and nothing listed may break Tomo: never the engine, chats, memory, keys, the school pack, cookies or logins, and
// never cache/python (venvs that skills made with uv point at it; uv's Pythons now live in <data>/python).
import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { StorageInfo } from '@shared/ipc'

export type { StorageInfo }

const children = (dir: string) => { try { return readdirSync(dir) } catch { return [] } }

/** Bytes under `path` (no symlinks followed; a missing path is 0). */
export function sizeOf(path: string): number {
  let st
  try { st = lstatSync(path) } catch { return 0 }
  if (st.isSymbolicLink()) return 0
  if (!st.isDirectory()) return st.size
  let total = 0
  for (const n of children(path)) total += sizeOf(join(path, n))
  return total
}

function countFiles(path: string): number {
  let st
  try { st = lstatSync(path) } catch { return 0 }
  if (st.isSymbolicLink()) return 0
  if (!st.isDirectory()) return 1
  return readdirSync(path).reduce((n, x) => n + countFiles(join(path, x)), 0)
}


/** The runtime cache: <data>/cache without cache/python (skill venvs point at the Pythons in there). */
export function runtimeCacheParts(dataDir: string): string[] {
  const cache = join(dataDir, 'cache')
  return children(cache).filter((n) => n !== 'python').map((n) => join(cache, n))
}

/** Chromium's rebuildable folders in Tomo's browser profile (never Cookies, Login Data, Local Storage, IndexedDB). */
const PROFILE_CACHES = ['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache']
const ROOT_CACHES = ['GrShaderCache', 'ShaderCache', 'GraphiteDawnCache']
export function browserCacheParts(profileDir: string): string[] {
  const profiles = children(profileDir).filter((n) => n === 'Default' || /^Profile \d+$/.test(n)).map((n) => join(profileDir, n))
  // a profile folder used directly (no Default/ inside) keeps the same folders at its top level
  const dirs = profiles.length ? profiles : [profileDir]
  return [...dirs.flatMap((d) => PROFILE_CACHES.map((c) => join(d, c))), ...ROOT_CACHES.map((c) => join(profileDir, c))].filter((p) => existsSync(p))
}

export function workshopParts(workshop: string): { downloads: string; made: string[] } {
  return { downloads: join(workshop, 'downloads'), made: children(workshop).filter((n) => n !== 'downloads').map((n) => join(workshop, n)) }
}

export function storageInfo(dataDir: string, workshop: string, profileDir: string): StorageInfo {
  const w = workshopParts(workshop)
  return {
    workshop: { downloads: sizeOf(w.downloads), made: w.made.reduce((n, p) => n + sizeOf(p), 0), madeCount: w.made.reduce((n, p) => n + countFiles(p), 0) },
    cache: { runtime: runtimeCacheParts(dataDir).reduce((n, p) => n + sizeOf(p), 0), browser: browserCacheParts(profileDir).reduce((n, p) => n + sizeOf(p), 0) },
  }
}

/** Deletes each path; returns the ones that could not be deleted (Windows: a file still open). */
export function removeAll(paths: string[]): string[] {
  const left: string[] = []
  for (const p of paths) {
    try { rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }) } catch { /* checked below */ }
    if (existsSync(p)) left.push(p)
  }
  return left
}
