// Kept records (src/shared/records.ts): the main process owns them (secrets.bin, category `records`). The privacy
// plugin in the engine cannot open secrets.bin, so:
// - keeping: the plugin hands a record over through Hermes' approval request (kind "records-put", answered by Tomo
//   without a dialog), the same channel tomo_private_add uses; this module checks it against the pack's declaration;
// - reading: Tomo writes the records the engine may use into an AES-256-GCM file whose key it gives the plugin at
//   engine start (TOMO_PRIVATE, removed from the environment at once). The file is rewritten whenever the records
//   change (kept, deleted, "read again", consent, pack), so the plugin always sees the current state.
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { PackManifest } from '@shared/pack/types'
import { RECORD_MAX_BYTES, RECORDS_MAX, type KeptRecord } from '@shared/records'

export interface PutInput {
  kind: string
  period: string
  source_url: string
  as_of?: string
  expires_at: string
  blocks: unknown[]
}

const hostOf = (url: string): string => {
  try { return new URL(url).hostname.toLowerCase() } catch { return '' }
}
const onSite = (host: string, origin: string): boolean => host === origin || host.endsWith('.' + origin)

/** A keep request checked against the pack: a declared kind, read on that kind's site, a valid future expiry. */
export function checkPut(input: unknown, manifest: PackManifest | undefined, consent: string, now = new Date()): { record: KeptRecord } | { error: string } {
  if (!manifest) return { error: 'no school pack is installed' }
  if (consent !== 'granted') return { error: 'the student has not allowed Tomo to read personal data' }
  const p = (input ?? {}) as Partial<PutInput>
  const kind = (manifest.permissions.records ?? []).find((k) => k.id === p.kind)
  if (!kind) return { error: `"${String(p.kind)}" is not a record this pack may keep (pack.yaml permissions.records)` }
  const origin = kind.origin.toLowerCase()
  if (!(manifest.permissions.personal_origins ?? []).map((o) => o.toLowerCase()).includes(origin)) return { error: `${origin} is not a personal-data site of this pack` }
  if (typeof p.source_url !== 'string' || !onSite(hostOf(p.source_url), origin)) return { error: `source_url must be a page on ${origin}` }
  const period = typeof p.period === 'string' ? p.period.trim().slice(0, 80) : ''
  if (!period) return { error: 'period is required (e.g. the term)' }
  const expires = typeof p.expires_at === 'string' ? new Date(p.expires_at) : new Date(NaN)
  if (Number.isNaN(expires.getTime())) return { error: 'expires_at must be a date (YYYY-MM-DD) or time' }
  if (expires <= now) return { error: 'expires_at is not in the future' }
  if (!Array.isArray(p.blocks) || !p.blocks.length) return { error: 'blocks must be a non-empty list' }
  if (Buffer.byteLength(JSON.stringify(p.blocks)) > RECORD_MAX_BYTES) return { error: `the record is larger than ${RECORD_MAX_BYTES / 1024} KB; keep only what later questions need` }
  return {
    record: {
      id: randomUUID(), pack: manifest.id, kind: kind.id, origin, period, sourceUrl: p.source_url,
      asOf: typeof p.as_of === 'string' && p.as_of.trim() ? p.as_of.trim().slice(0, 200) : undefined,
      blocks: p.blocks, readAt: now.toISOString(), expiresAt: expires.toISOString(),
    },
  }
}

/** One record per pack, kind and period: a new one replaces the old (also one marked "read again"). */
export function upsert(records: KeptRecord[], rec: KeptRecord): KeptRecord[] {
  const rest = records.filter((r) => !(r.pack === rec.pack && r.kind === rec.kind && r.period === rec.period))
  return [...rest, rec].slice(-RECORDS_MAX)
}

/** Records still valid for this pack (expired ones and other packs' are dropped). */
export function prune(records: KeptRecord[], packId: string | undefined, now = new Date()): KeptRecord[] {
  return records.filter((r) => r.pack === packId && new Date(r.expiresAt) > now)
}

/** What the engine may use: valid, not marked "read again", and only while personal data may be read. */
export function usable(records: KeptRecord[], packId: string | undefined, consent: string, now = new Date()): KeptRecord[] {
  return consent === 'granted' ? prune(records, packId, now).filter((r) => !r.again) : []
}

/** The plugin's copy: {"v":1,"iv","tag","data"} (base64), AES-256-GCM with the per-start key. */
export function writeMirror(file: string, key: Buffer, records: KeptRecord[]): void {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const plain = JSON.stringify({ records: records.map(({ id, kind, origin, period, sourceUrl, asOf, blocks, readAt, expiresAt }) => ({ id, kind, origin, period, source_url: sourceUrl, as_of: asOf, blocks, read_at: readAt, expires_at: expiresAt })) })
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  mkdirSync(dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  writeFileSync(tmp, JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }), { mode: 0o600 })
  renameSync(tmp, file)
}

export function removeMirror(file: string): void {
  rmSync(file, { force: true })
}
