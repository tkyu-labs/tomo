import { describe, expect, it } from 'vitest'
import { engineStatusKind } from './EngineStatus'

describe('the chat while the engine is not ready', () => {
  const e = (state: 'stopped' | 'starting' | 'ready' | 'crashed', installed = true, error?: string) => ({ state, installed, error })
  it('says what is happening in every state', () => {
    expect(engineStatusKind(e('ready'), undefined, false)).toBe('ready')
    expect(engineStatusKind(e('stopped', false), { stage: 'install', percent: 40 }, false)).toBe('preparing')
    expect(engineStatusKind(e('stopped'), undefined, false)).toBe('starting') // before the first start
    expect(engineStatusKind(e('starting'), undefined, true)).toBe('slow')
    expect(engineStatusKind(e('stopped', true, 'gateway not ready after 120000 ms'), undefined, false)).toBe('failed')
    expect(engineStatusKind(e('stopped', false), { stage: 'error', percent: 30, detail: 'offline' }, false)).toBe('failed')
    expect(engineStatusKind(e('crashed', true, 'gateway exited with code 1'), undefined, true)).toBe('failed')
  })
})
