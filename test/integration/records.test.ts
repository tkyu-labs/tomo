// Kept records end to end with the pinned Hermes and tomo-privacy: tomo_records_put reaches Tomo through Hermes'
// approval request (checked like the controller does), Tomo writes the encrypted copy in Node, and tomo_records_get
// in the engine (Python) opens it and returns the record, masked and marked.
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { HermesClient } from '../../src/main/hermes/client'
import type { HermesProcess } from '../../src/main/hermes/process'
import { checkPut, writeMirror } from '../../src/main/records/records'
import type { PackManifest } from '../../src/shared/pack/types'
import type { KeptRecord } from '../../src/shared/records'
// @ts-expect-error plain JS test helper
import { startStubModel } from '../stub-model/server.mjs'
import { installPlugins, makeTestHome, startHermes, stubConfig, type TestHome } from '../helpers/hermes'

const NAME = 'Lin Mei'
const manifest = {
  id: 'example-u',
  permissions: { network: [], browser_origins: [], personal_data: [], computer_use: false, personal_origins: ['portal.example-u.ac.jp'],
    records: [{ id: 'portal.self-check', origin: 'portal.example-u.ac.jp' }] },
} as unknown as PackManifest
type StubRequest = { body: { messages: { role: string; content: unknown }[] } }
let stub: { url: string; requests: StubRequest[]; close(): Promise<void> }
let home: TestHome
let hermes: HermesProcess
const key = randomBytes(32)
let file = ''
const kept: KeptRecord[] = []
const descriptions: string[] = []

beforeAll(async () => {
  stub = await startStubModel()
  home = makeTestHome(stubConfig(stub.url, 'plugins:\n  enabled: [tomo-privacy]\nplatform_toolsets:\n  cli: [terminal, tomo]\ntools:\n  tool_search:\n    enabled: "off"\n'))
  installPlugins(home, ['tomo-privacy'])
  file = join(home.hermesHome, 'tomo', 'records.enc')
  writeMirror(file, key, [])
  const payload = {
    identifiers: [{ name: 'FULL_NAME', values: [NAME], kind: 'name', label: 'name' }],
    personal: { origins: ['portal.example-u.ac.jp'], consent: 'granted' },
    records: { key: key.toString('base64'), file, kinds: [{ id: 'portal.self-check', origin: 'portal.example-u.ac.jp' }] },
  }
  hermes = startHermes(home, {
    privatePayload: JSON.stringify(payload),
    onServerRequest: async (method, params) => {
      if (method !== 'approval') throw new Error('unexpected ' + method)
      // what the controller does for kind "records-put" (keepRecord): check, keep, rewrite the copy
      const description = String((params as { description?: string }).description ?? '')
      descriptions.push(description)
      const input = (JSON.parse(description.slice(description.indexOf('{'), description.lastIndexOf('}') + 1)) as { record: unknown }).record
      const r = checkPut(input, manifest, 'granted')
      if ('error' in r) return { choice: 'deny' }
      kept.push(r.record)
      writeMirror(file, key, kept)
      return { choice: 'once' }
    },
  })
  await hermes.start()
})
afterAll(async () => { await hermes?.stopAndWait(); await stub?.close(); home?.cleanup() })

const toolResult = (marker: string) => [...stub.requests].reverse().flatMap((r) => r.body.messages).find((m) => m.role === 'tool' && JSON.stringify(m.content).includes(marker))

describe('kept records through the engine', () => {
  it('keeps a record through the approval channel and reads it back from the encrypted copy', async () => {
    const client = new HermesClient(hermes)
    const { session_id: id } = await client.createSession()
    const put = { kind: 'portal.self-check', period: '2026年度 後学期', source_url: 'https://portal.example-u.ac.jp/campusweb/a.do',
      expires_at: '2999-04-01', blocks: [{ type: 'fields', items: [['学生氏名', NAME], ['判定学年', '2年']] }] }
    await client.runTurn(id, `TOOL:tomo_records_put ARGS:${JSON.stringify(put)}`)
    expect(descriptions.some((d) => d.includes('"records-put"'))).toBe(true)
    expect(descriptions.join('\n')).not.toContain(NAME)
    expect(kept).toHaveLength(1)

    const events = await client.runTurn(id, 'TOOL:tomo_records_get ARGS:{"kind":"portal.self-check"}')
    const result = toolResult('kept record used')
    const text = JSON.stringify(result?.content)
    expect(text).toContain('判定学年')
    expect(text).toContain('{{FULL_NAME}}')
    expect(text).not.toContain(NAME)
    // the main process sees which record the answer used
    expect(events.some((e) => e.kind === 'tool.complete' && e.keptRecord === kept[0]!.id)).toBe(true)
  }, 120_000)
})
