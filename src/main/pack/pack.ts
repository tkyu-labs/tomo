import { cpSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import type { Hatch, I18n, PackManifest } from '@shared/pack/types'

export interface LoadedPack {
  dir: string
  manifest: PackManifest
  hatch: Hatch
  soul: string
  skillsDir: string
  /** Each skill's title for the student (SKILL.md metadata.tomo.title), by folder name. */
  skillTitles: Record<string, I18n>
}

/** Skill titles from the SKILL.md front matter; a skill without one is simply left out. */
export function readSkillTitles(skillsDir: string): Record<string, I18n> {
  const titles: Record<string, I18n> = {}
  if (!existsSync(skillsDir)) return titles
  for (const name of readdirSync(skillsDir)) {
    const file = join(skillsDir, name, 'SKILL.md')
    if (!existsSync(file)) continue
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(file, 'utf8'))?.[1]
    try {
      const title = (parse(front ?? '') as { metadata?: { tomo?: { title?: I18n } } } | null)?.metadata?.tomo?.title
      if (title?.en) titles[name] = title
    } catch { /* a broken front matter only loses the title */ }
  }
  return titles
}

export function loadPack(dir: string): LoadedPack {
  const manifest = parse(readFileSync(join(dir, 'pack.yaml'), 'utf8')) as PackManifest
  const hatch = parse(readFileSync(join(dir, 'hatch.yaml'), 'utf8')) as Hatch
  const soul = readFileSync(join(dir, 'soul.md'), 'utf8')
  if (!manifest?.id || manifest.schema !== 1) throw new Error(`not a Tomo pack (schema 1): ${dir}`)
  return { dir, manifest, hatch, soul, skillsDir: join(dir, 'skills'), skillTitles: readSkillTitles(join(dir, 'skills')) }
}

/**
 * Installs a pack into Tomo's data folder (`packs/<id>`). Development installs from the local tomo-packs checkout;
 * release installs (M8) unpack a signed archive first and then call this with the unpacked folder.
 * Evals and locally built data are not copied.
 */
/** Numeric x.y.z comparison (pre-release tags ignored): <0, 0, >0. */
export function compareVersions(a: string, b: string): number {
  const p = (v: string) => v.split(/[.+-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0)
  const [x, y] = [p(a), p(b)]
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0)
  return 0
}


export function installPack(sourceDir: string, dataDir: string): LoadedPack {
  const source = loadPack(sourceDir)
  const target = join(dataDir, 'packs', source.manifest.id)
  if (existsSync(target)) rmSync(target, { recursive: true, force: true })
  cpSync(sourceDir, target, {
    recursive: true,
    filter: (src) => !/[\\/](evals|data[\\/]build|__pycache__|\.git)([\\/]|$)/.test(src.slice(sourceDir.length)),
  })
  return loadPack(target)
}
