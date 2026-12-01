import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { browserCacheParts, removeAll, runtimeCacheParts, storageInfo } from './storage'

const dirs: string[] = []
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'tomo-st-')); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
const file = (p: string, bytes: number) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, Buffer.alloc(bytes)) }

describe('storage', () => {
  it('lists what clearing deletes, and never cache/python, cookies or logins', () => {
    const d = tmp()
    file(join(d, 'cache', 'uv', 'wheel.whl'), 100)
    file(join(d, 'cache', 'pack-catalog', 'x', 'pack.yaml'), 10)
    file(join(d, 'cache', 'python', 'cpython', 'bin', 'python3'), 1000)
    const profile = join(d, 'browser-profile')
    file(join(profile, 'Default', 'Cache', 'Cache_Data', 'data_0'), 50)
    file(join(profile, 'Default', 'Code Cache', 'js', 'a'), 20)
    file(join(profile, 'GrShaderCache', 'b'), 5)
    file(join(profile, 'Default', 'Cookies'), 7)
    file(join(profile, 'Default', 'Login Data'), 7)
    file(join(profile, 'Default', 'Local Storage', 'leveldb', 'c'), 7)
    expect(runtimeCacheParts(d).map((p) => p.slice(d.length + 1)).sort()).toEqual([join('cache', 'pack-catalog'), join('cache', 'uv')])
    expect(browserCacheParts(profile).map((p) => p.slice(profile.length + 1)).sort()).toEqual([join('Default', 'Cache'), join('Default', 'Code Cache'), 'GrShaderCache'])
    file(join(d, 'workshop', 'downloads', 'cal.pdf'), 30)
    file(join(d, 'workshop', '要約.md'), 3)
    file(join(d, 'workshop', 'pasted', 's.png'), 4)
    expect(storageInfo(d, join(d, 'workshop'), profile)).toEqual({ workshop: { downloads: 30, made: 7, madeCount: 2 }, cache: { runtime: 110, browser: 75 } })
    expect(removeAll([...runtimeCacheParts(d), ...browserCacheParts(profile)])).toEqual([])
    const after = storageInfo(d, join(d, 'workshop'), profile)
    expect(after.cache).toEqual({ runtime: 0, browser: 0 })
    expect(existsSync(join(d, 'cache', 'python', 'cpython', 'bin', 'python3'))).toBe(true)
    expect(existsSync(join(profile, 'Default', 'Cookies')) && existsSync(join(profile, 'Default', 'Login Data')) && existsSync(join(profile, 'Default', 'Local Storage'))).toBe(true)
  })
  it('finds the cache folders of a profile used directly', () => {
    const d = tmp()
    file(join(d, 'Cache', 'x'), 1)
    file(join(d, 'Cookies'), 1)
    expect(browserCacheParts(d)).toEqual([join(d, 'Cache')])
  })
})
