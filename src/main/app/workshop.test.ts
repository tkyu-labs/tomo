import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { moveDownloadsIntoWorkshop } from './workshop'
import { buildHermesEnv } from '../hermes/env'

const dirs: string[] = []
const data = () => { const d = mkdtempSync(join(tmpdir(), 'tomo-ws-')); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

describe('moving <data>/downloads into the workshop', () => {
  it('does nothing on a fresh install', () => {
    const d = data()
    moveDownloadsIntoWorkshop(d)
    expect(existsSync(join(d, 'downloads'))).toBe(false)
  })
  it('moves the old layout in one go, and a second run changes nothing', () => {
    const d = data()
    mkdirSync(join(d, 'downloads', 'syllabus'), { recursive: true })
    writeFileSync(join(d, 'downloads', '学年暦.pdf'), 'pdf')
    moveDownloadsIntoWorkshop(d)
    expect(existsSync(join(d, 'downloads'))).toBe(false)
    expect(readFileSync(join(d, 'workshop', 'downloads', '学年暦.pdf'), 'utf8')).toBe('pdf')
    expect(existsSync(join(d, 'workshop', 'downloads', 'syllabus'))).toBe(true)
    moveDownloadsIntoWorkshop(d)
    expect(readFileSync(join(d, 'workshop', 'downloads', '学年暦.pdf'), 'utf8')).toBe('pdf')
  })
  it('finishes an interrupted move: moves the rest, keeps what is already there, removes the empty old folder', () => {
    const d = data()
    mkdirSync(join(d, 'downloads'), { recursive: true })
    mkdirSync(join(d, 'workshop', 'downloads'), { recursive: true })
    writeFileSync(join(d, 'downloads', 'a.pdf'), 'old a')
    writeFileSync(join(d, 'downloads', 'b.pdf'), 'b')
    writeFileSync(join(d, 'workshop', 'downloads', 'a.pdf'), 'new a')
    moveDownloadsIntoWorkshop(d)
    expect(readFileSync(join(d, 'workshop', 'downloads', 'a.pdf'), 'utf8')).toBe('new a')
    expect(readFileSync(join(d, 'workshop', 'downloads', 'b.pdf'), 'utf8')).toBe('b')
    // the old copy of a.pdf stays where it was (nothing is deleted), so the old folder is not empty yet
    expect(readFileSync(join(d, 'downloads', 'a.pdf'), 'utf8')).toBe('old a')
  })
})

describe('the engine environment for the workshop', () => {
  it('works in the workshop, downloads inside it, TOMO_DOCUMENTS for older packs, uv Pythons outside the cache', () => {
    const d = data()
    const env = buildHermesEnv({
      base: {}, hermesHome: join(d, 'hermes'), cacheDir: join(d, 'cache'),
      folders: { workshop: join(d, 'workshop'), downloads: join(d, 'workshop', 'downloads') }, pythonInstallDir: join(d, 'python'),
    })
    expect(env.TERMINAL_CWD).toBe(join(d, 'workshop'))
    expect(env.TOMO_DOWNLOADS).toBe(join(d, 'workshop', 'downloads'))
    expect(env.TOMO_DOCUMENTS).toBe(join(d, 'workshop'))
    expect(env.TOMO_WORKSHOP).toBe(join(d, 'workshop'))
    expect(env.UV_PYTHON_INSTALL_DIR).toBe(join(d, 'python'))
    expect(existsSync(join(d, 'workshop', 'downloads'))).toBe(true)
  })
})
