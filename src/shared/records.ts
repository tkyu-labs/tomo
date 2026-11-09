/**
 * Kept records: what a pack's skill read in one of the pack's personal-data systems (a portal, an LMS …) and asked
 * Tomo to keep, so the student need not sign in again for the same page. School-agnostic: the pack declares which
 * records may be kept (pack.yaml permissions.records, each tied to a site of personal_origins), the skill decides the
 * period name and until when a record stays valid (e.g. from the school calendar); Tomo stores them encrypted
 * (secrets.bin), shows them in Memory and deletes them when they expire.
 */

/** A record's content: blocks chosen by the skill. Anything else is shown as indented "label: value" text. */
export type RecordBlock =
  | { type: 'fields'; items: [string, string][] }
  | { type: 'table'; title?: string; columns: string[]; rows: string[][] }
  | { type: 'text'; text: string }

export interface KeptRecord {
  id: string
  /** pack that declared it; removed with the pack */
  pack: string
  /** permissions.records[].id */
  kind: string
  /** the site it was read on (one of the pack's personal_origins) */
  origin: string
  /** the period it belongs to, as the skill names it (e.g. "2026年度 後学期"); one record per kind and period */
  period: string
  /** the page it was read from */
  sourceUrl: string
  /** the page's own "as of" note, if any */
  asOf?: string
  /** content as the skill sent it (normally RecordBlock[]) */
  blocks: unknown[]
  /** ISO time it was read (kept) */
  readAt: string
  /** ISO date or time from which it is no longer used (and deleted) */
  expiresAt: string
  /** the student asked for a fresh read: not used any more; the next keep replaces it */
  again?: boolean
}

export const RECORD_MAX_BYTES = 64 * 1024
export const RECORDS_MAX = 200

/** Blocks as the renderer shows them: known shapes as they are, anything else as one text block. */
export function displayBlocks(blocks: unknown[]): RecordBlock[] {
  return blocks.map((b) => {
    if (isBlock(b)) return b
    return { type: 'text', text: plainText(b) }
  })
}

function isStrings(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string')
}

export function isBlock(b: unknown): b is RecordBlock {
  if (!b || typeof b !== 'object') return false
  const o = b as Record<string, unknown>
  if (o.type === 'text') return typeof o.text === 'string'
  if (o.type === 'fields') return Array.isArray(o.items) && o.items.every((i) => isStrings(i) && i.length === 2)
  if (o.type === 'table') {
    return (o.title === undefined || typeof o.title === 'string') && isStrings(o.columns) && Array.isArray(o.rows) && o.rows.every(isStrings)
  }
  return false
}

/** Indented "label: value" lines for content that is not a known block. */
export function plainText(v: unknown, depth = 0): string {
  const pad = '  '.repeat(depth)
  if (v === null || v === undefined) return ''
  if (typeof v !== 'object') return pad + String(v)
  if (Array.isArray(v)) return v.map((x) => plainText(x, depth)).filter(Boolean).join('\n')
  return Object.entries(v as Record<string, unknown>).map(([k, x]) =>
    x !== null && typeof x === 'object' ? `${pad}${k}:\n${plainText(x, depth + 1)}` : `${pad}${k}: ${x ?? ''}`).join('\n')
}
