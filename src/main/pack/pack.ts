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
  skillSummaries?: Record<string, I18n>
}

/** Skill titles from the SKILL.md front matter; a skill without one is simply left out. */
export function readSkillTitles(skillsDir: string): Record<string, I18n> {
  return Object.fromEntries(Object.entries(readSkillMeta(skillsDir)).map(([k, v]) => [k, v.title]))
}

/** Each skill's title and summary for the student (SKILL.md → metadata.tomo), for the pack overview. */
export function readSkillMeta(skillsDir: string): Record<string, { title: I18n; summary?: I18n }> {
  const meta: Record<string, { title: I18n; summary?: I18n }> = {}
  if (!existsSync(skillsDir)) return meta
  for (const name of readdirSync(skillsDir)) {
    const file = join(skillsDir, name, 'SKILL.md')
    if (!existsSync(file)) continue
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(file, 'utf8'))?.[1]
    try {
      const tomo = (parse(front ?? '') as { metadata?: { tomo?: { title?: I18n; summary?: I18n } } } | null)?.metadata?.tomo
      if (tomo?.title?.en) meta[name] = { title: tomo.title, ...(tomo.summary?.en ? { summary: tomo.summary } : {}) }
    } catch { /* a broken front matter only loses the title */ }
  }
  return meta
}

export function loadPack(dir: string): LoadedPack {
  const manifest = parse(readFileSync(join(dir, 'pack.yaml'), 'utf8')) as PackManifest
  const hatch = parse(readFileSync(join(dir, 'hatch.yaml'), 'utf8')) as Hatch
  const soul = readFileSync(join(dir, 'soul.md'), 'utf8')
  if (!manifest?.id || manifest.schema !== 1) throw new Error(`not a Tomo pack (schema 1): ${dir}`)
  const meta = readSkillMeta(join(dir, 'skills'))
  return { dir, manifest, hatch, soul, skillsDir: join(dir, 'skills'), skillTitles: Object.fromEntries(Object.entries(meta).map(([k, v]) => [k, v.title])),
    skillSummaries: Object.fromEntries(Object.entries(meta).flatMap(([k, v]) => (v.summary ? [[k, v.summary]] : []))) }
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
