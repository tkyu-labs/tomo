// Development: puts the pinned Hermes source (scripts/hermes-pin.env) into <folder>, from Tomo's mirror first and
// GitHub second, the same archive the app installs (checked against HERMES_ARCHIVE_SHA256). Writes <folder>/.tomo-pin
// with the commit; a folder already at the pin (that file, or a git checkout from older setups) is left alone.
// TOMO_MIRROR_URL points elsewhere; an empty value skips the mirror. Usage: node scripts/fetch-hermes-src.mjs <folder>
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const pin = Object.fromEntries(readFileSync(join(root, 'scripts/hermes-pin.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => l.split('=')))
if (!process.argv[2]) throw new Error('usage: node scripts/fetch-hermes-src.mjs <folder>')
const src = resolve(process.argv[2])

function currentCommit(folder) {
  if (existsSync(join(folder, '.tomo-pin'))) return readFileSync(join(folder, '.tomo-pin'), 'utf8').trim()
  try { return execFileSync('git', ['-C', folder, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return '' }
}
if (currentCommit(src) === pin.HERMES_COMMIT && existsSync(join(src, 'pyproject.toml'))) {
  console.log(`Hermes ${pin.HERMES_TAG} source already in ${src}`)
  process.exit(0)
}

const mirror = process.env.TOMO_MIRROR_URL === '' ? null : (process.env.TOMO_MIRROR_URL ?? 'https://tomo.gakuen.ac/downloads').replace(/\/+$/, '')
const urls = [...(mirror ? [`${mirror}/hermes/${pin.HERMES_COMMIT}.tar.gz`] : []), `https://codeload.github.com/NousResearch/hermes-agent/tar.gz/${pin.HERMES_COMMIT}`]
let archive
for (const url of urls) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(300_000) })
    if (!res.ok) throw new Error(`${res.status}`)
    const buf = Buffer.from(await res.arrayBuffer())
    if (createHash('sha256').update(buf).digest('hex') !== pin.HERMES_ARCHIVE_SHA256) throw new Error('SHA-256 mismatch')
    archive = buf
    console.log(`Hermes ${pin.HERMES_TAG} source from ${new URL(url).host} (verified)`)
    break
  } catch (e) {
    console.log(`  ${new URL(url).host}: ${e.message}`)
  }
}
if (!archive) throw new Error('could not download the Hermes source')
console.log('Unpacking the source (replacing the old one)...')
const tmp = mkdtempSync(join(dirname(src), 'hermes-src-'))
writeFileSync(join(tmp, 'src.tar.gz'), archive)
execFileSync(process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xzf', join(tmp, 'src.tar.gz'), '-C', tmp])
rmSync(src, { recursive: true, force: true, maxRetries: 3 })
renameSync(join(tmp, `hermes-agent-${pin.HERMES_COMMIT}`), src)
writeFileSync(join(src, '.tomo-pin'), `${pin.HERMES_COMMIT}\n`)
rmSync(tmp, { recursive: true, force: true })
