import { createDecipheriv } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { PackManifest } from '@shared/pack/types'
import { displayBlocks, plainText, type KeptRecord } from '@shared/records'
import { checkPut, prune, upsert, usable, writeMirror } from './records'

const manifest = {
  id: 'example-u', permissions: {
    network: [], browser_origins: [], personal_data: [], computer_use: false,
    personal_origins: ['portal.example-u.ac.jp'],
    records: [{ id: 'portal.self-check', origin: 'portal.example-u.ac.jp' }, { id: 'lms.notices', origin: 'lms.example-u.ac.jp' }],
  },
} as unknown as PackManifest
const now = new Date('2026-11-09T10:00:00Z')
const input = (over: Record<string, unknown> = {}) => ({
  kind: 'portal.self-check', period: '2026年度 後学期', source_url: 'https://portal.example-u.ac.jp/campusweb/x.do',
  as_of: '※2026年度前学期終了時点の結果です。', expires_at: '2027-04-01',
  blocks: [{ type: 'fields', items: [['判定学年', '2年']] }], ...over,
})
const rec = (over: Partial<KeptRecord> = {}): KeptRecord => ({
  id: 'r1', pack: 'example-u', kind: 'portal.self-check', origin: 'portal.example-u.ac.jp', period: '2026年度 後学期',
  sourceUrl: 'https://portal.example-u.ac.jp/', blocks: [], readAt: '2026-11-01T00:00:00Z', expiresAt: '2027-04-01T00:00:00Z', ...over,
})

describe('checkPut', () => {
  it('keeps a declared kind read on its site', () => {
    const r = checkPut(input(), manifest, 'granted', now)
    expect('record' in r && r.record).toMatchObject({ pack: 'example-u', kind: 'portal.self-check', origin: 'portal.example-u.ac.jp',
      period: '2026年度 後学期', expiresAt: '2027-04-01T00:00:00.000Z', readAt: now.toISOString() })
  })

  it('refuses what the pack did not declare or that came from elsewhere', () => {
    const err = (r: ReturnType<typeof checkPut>) => ('error' in r ? r.error : '')
    expect(err(checkPut(input({ kind: 'portal.timetable' }), manifest, 'granted', now))).toMatch(/not a record this pack may keep/)
    expect(err(checkPut(input({ source_url: 'https://evil.example.com/' }), manifest, 'granted', now))).toMatch(/source_url/)
    // declared, but its site is not one of the pack's personal-data sites
    expect(err(checkPut(input({ kind: 'lms.notices', source_url: 'https://lms.example-u.ac.jp/' }), manifest, 'granted', now))).toMatch(/not a personal-data site/)
    expect(err(checkPut(input(), manifest, 'ask', now))).toMatch(/not allowed/)
    expect(err(checkPut(input({ expires_at: '2026-11-01' }), manifest, 'granted', now))).toMatch(/future/)
    expect(err(checkPut(input({ expires_at: 'next term' }), manifest, 'granted', now))).toMatch(/date/)
    expect(err(checkPut(input({ blocks: [] }), manifest, 'granted', now))).toMatch(/blocks/)
    expect(err(checkPut(input({ blocks: [{ type: 'text', text: 'x'.repeat(70_000) }] }), manifest, 'granted', now))).toMatch(/larger/)
    expect(err(checkPut(input(), undefined, 'granted', now))).toMatch(/no school pack/)
  })
})

describe('keeping and using', () => {
  it('replaces the record of the same kind and period, keeps other periods', () => {
    const list = upsert(upsert([rec()], rec({ id: 'r2', period: '2026年度 前学期' })), rec({ id: 'r3', again: undefined }))
    expect(list.map((r) => r.id).sort()).toEqual(['r2', 'r3'])
  })

  it('drops expired records and other packs, and gives the engine nothing without consent or after "read again"', () => {
    const list = [rec(), rec({ id: 'old', expiresAt: '2026-11-01T00:00:00Z' }), rec({ id: 'other', pack: 'other-u' }), rec({ id: 'again', kind: 'x', again: true })]
    expect(prune(list, 'example-u', now).map((r) => r.id)).toEqual(['r1', 'again'])
    expect(usable(list, 'example-u', 'granted', now).map((r) => r.id)).toEqual(['r1'])
    expect(usable(list, 'example-u', 'ask', now)).toEqual([])
  })
})

describe('the plugin copy', () => {
  let dir = ''
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

  it('is AES-256-GCM with the given key and holds only what the plugin needs', () => {
    dir = mkdtempSync(join(tmpdir(), 'tomo-records-'))
    const file = join(dir, 'tomo', 'records.enc')
    const key = Buffer.alloc(32, 7)
    writeMirror(file, key, [rec({ blocks: [{ type: 'text', text: '修得単位数 60' }] })])
    const box = JSON.parse(readFileSync(file, 'utf8')) as { v: number; iv: string; tag: string; data: string }
    expect(box.v).toBe(1)
    expect(readFileSync(file, 'utf8')).not.toContain('修得')
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'))
    d.setAuthTag(Buffer.from(box.tag, 'base64'))
    const plain = JSON.parse(Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8'))
    expect(plain.records[0]).toEqual({ id: 'r1', kind: 'portal.self-check', origin: 'portal.example-u.ac.jp', period: '2026年度 後学期',
      source_url: 'https://portal.example-u.ac.jp/', blocks: [{ type: 'text', text: '修得単位数 60' }], read_at: '2026-11-01T00:00:00Z', expires_at: '2027-04-01T00:00:00Z' })
  })
})

describe('display', () => {
  it('shows known blocks as they are and anything else as indented text', () => {
    const table = { type: 'table', columns: ['科目名'], rows: [['線形代数']] }
    expect(displayBlocks([table, { type: 'chart', data: { a: 1 } }])).toEqual([table, { type: 'text', text: 'type: chart\ndata:\n  a: 1' }])
    expect(plainText(['x', { k: 'v' }])).toBe('x\nk: v')
  })
})
