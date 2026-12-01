// Files Tomo made in a turn (0.4.0): the workshop before and after the turn; new or changed files (outside
// downloads/ and pasted/) become file cards. Kept per chat in <data>/chat-files.json, with the turn they belong to and
// the files the student added, so a reopened chat shows its cards again and those files may be previewed.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export interface MadeFile { path: string; name: string; size: number }

/** Not results: school files fetched to read, intermediates (downloads/) and pasted screenshots (pasted/). */
const SKIP = new Set(['downloads', 'pasted', 'node_modules', '__pycache__', '.venv', 'venv', '.git'])
const MAX_ENTRIES = 5000
const MAX_DEPTH = 4

export type Snapshot = Map<string, string>

/** path → size:mtime of the files in the workshop that can be results (bounded walk). */
export function snapshotWorkshop(root: string): Snapshot {
  const out: Snapshot = new Map()
  const walk = (dir: string, depth: number) => {
    if (depth > MAX_DEPTH || out.size >= MAX_ENTRIES) return
    let names: string[]
    try { names = readdirSync(dir) } catch { return }
    for (const n of names) {
      if (n.startsWith('.') || (depth === 0 && SKIP.has(n)) || SKIP.has(n)) continue
      const p = join(dir, n)
      let st
      try { st = statSync(p) } catch { continue }
      if (st.isDirectory()) walk(p, depth + 1)
      else if (st.isFile()) out.set(p, `${st.size}:${st.mtimeMs}`)
      if (out.size >= MAX_ENTRIES) return
    }
  }
  walk(root, 0)
  return out
}

export function changedFiles(root: string, before: Snapshot): MadeFile[] {
  const after = snapshotWorkshop(root)
  return [...after].filter(([p, v]) => before.get(p) !== v).map(([p]) => ({ path: p, name: relative(root, p).split(sep).join('/'), size: statSync(p).size }))
}

/** `path` lies inside `root` (after resolving `..`). */
export function inside(path: string, root: string): boolean {
  if (!isAbsolute(path)) return false
  const rel = relative(resolve(root), resolve(path))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

type Entry = { turn: number; files: MadeFile[] }
type Stored = Record<string, { made?: Entry[]; added?: string[] }>

export class ChatFiles {
  constructor(private readonly file: string) {}
  private read(): Stored {
    try { return existsSync(this.file) ? (JSON.parse(readFileSync(this.file, 'utf8')) as Stored) : {} } catch { return {} }
  }
  private write(s: Stored): void {
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file + '.tmp', JSON.stringify(s))
    renameSync(this.file + '.tmp', this.file)
  }
  /** Files made in `turn` (1-based: the n-th question of the chat). */
  addMade(chat: string, turn: number, files: MadeFile[]): void {
    if (!files.length) return
    const s = this.read()
    const c = (s[chat] ??= {})
    const made = (c.made ??= [])
    const e = made.find((x) => x.turn === turn)
    if (e) e.files = [...e.files.filter((f) => !files.some((g) => g.path === f.path)), ...files]
    else made.push({ turn, files })
    this.write(s)
  }
  made(chat: string): Entry[] { return this.read()[chat]?.made ?? [] }
  addAdded(chat: string, paths: string[]): void {
    if (!paths.length) return
    const s = this.read()
    const c = (s[chat] ??= {})
    c.added = [...new Set([...(c.added ?? []), ...paths])]
    this.write(s)
  }
  /** Every file a student added to any chat (they may be previewed, opened and shown in their folder). */
  allAdded(): Set<string> { return new Set(Object.values(this.read()).flatMap((c) => c.added ?? [])) }
  /** A deleted chat: its record goes (the files stay; the workshop is cleared in Settings → Storage). */
  forget(chat: string): void { const s = this.read(); if (s[chat]) { delete s[chat]; this.write(s) } }
}
