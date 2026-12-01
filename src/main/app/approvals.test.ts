import { describe, expect, it } from 'vitest'
import { ApprovalBurst, activePause } from './controller'
import { buildHermesConfig } from '../setup/config'

describe('approvals paused', () => {
  const now = 1_800_000_000_000
  it('is paused until the time, forever, or not at all', () => {
    expect(activePause(now + 60_000, now)).toBe(now + 60_000)
    expect(activePause(now - 1, now)).toBeNull() // expired: asks again
    expect(activePause('forever', now)).toBe('forever')
    expect(activePause(null, now)).toBeNull()
    expect(activePause(undefined, now)).toBeNull()
  })
})

describe('approval burst', () => {
  it('flags the 6th request within 5 minutes in one chat, not in another chat, not after the window', () => {
    const b = new ApprovalBurst()
    const t = 1_000_000
    const first = [0, 1, 2, 3, 4].map((i) => b.add('a', t + i * 1000))
    expect(first).toEqual([false, false, false, false, false])
    expect(b.add('a', t + 5000)).toBe(true)
    expect(b.add('b', t + 5000)).toBe(false)
    const late = new ApprovalBurst()
    for (let i = 0; i < 5; i++) late.add('a', t + i * 60_000)
    expect(late.add('a', t + 6 * 60_000)).toBe(false) // only 3 of the 5 are still within 5 minutes
  })
})

describe('approvals.mode in config.yaml', () => {
  const provider = { id: 'deepseek' as const, model: 'deepseek-chat' }
  const mode = (c: Record<string, unknown>) => (c.approvals as { mode: string }).mode
  it('is manual by default, smart when chosen, never off', () => {
    expect(mode(buildHermesConfig({ provider }))).toBe('manual')
    expect(mode(buildHermesConfig({ provider, approvalMode: 'smart' }))).toBe('smart')
    // @ts-expect-error a value Tomo never offers falls back to manual
    expect(mode(buildHermesConfig({ provider, approvalMode: 'off' }))).toBe('manual')
  })
})
