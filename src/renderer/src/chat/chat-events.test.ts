import { describe, expect, it } from 'vitest'
import { StreamUnmasker } from '@shared/privacy/masker'
import { applyEvent, type ChatSession } from './Chat'

const run = (events: Parameters<typeof applyEvent>[1][]) => {
  const un = new StreamUnmasker({})
  return events.reduce<ChatSession>((s, e) => applyEvent(s, e, un, {}), { id: 's', title: '', messages: [{ role: 'user', text: 'hi' }], busy: true, loaded: true })
}
const fallback = { kind: 'fallback' as const, provider: 'deepseek' as const, model: 'deepseek-chat', from: 'gakuen' as const }

describe('fallback mark', () => {
  it('marks the answer when the notice comes during the turn', () => {
    const s = run([{ kind: 'delta', text: 'Hello' }, fallback, { kind: 'complete', text: '' }])
    expect(s.messages.at(-1)).toMatchObject({ role: 'assistant', text: 'Hello', fallback: { provider: 'deepseek', from: 'gakuen' } })
  })

  it('marks the finished answer when the notice comes after it, without adding a message', () => {
    const s = run([{ kind: 'delta', text: 'Hello' }, { kind: 'complete', text: '' }, fallback])
    expect(s.messages).toHaveLength(2)
    expect(s.messages.at(-1)).toMatchObject({ role: 'assistant', fallback: { model: 'deepseek-chat' } })
  })
})

describe('the finished answer', () => {
  it('replaces text streamed next to tool calls (e.g. a stray "{}") with the turn\'s answer', () => {
    const s = run([{ kind: 'delta', text: '{}' }, { kind: 'delta', text: '\n\nThe answer' }, { kind: 'complete', text: 'The answer', status: 'complete' }])
    expect(s.messages.at(-1)).toMatchObject({ role: 'assistant', text: 'The answer', streaming: false })
  })

  it('keeps the streamed text of an interrupted turn', () => {
    const s = run([{ kind: 'delta', text: 'Half an ans' }, { kind: 'complete', text: '', status: 'interrupted' }])
    expect(s.messages[1]).toMatchObject({ role: 'assistant', text: 'Half an ans' })
  })
})

describe('a reopened chat', () => {
  it('gets back its steps, cards and personal-data notes, one answer per question', async () => {
    const { historyToMessages } = await import('./Chat')
    const msgs = historyToMessages([
      { role: 'user', text: 'Which courses use Adobe?' },
      { role: 'assistant', text: '{}' },
      { role: 'tool', text: '', name: 'terminal', args: { command: 'curl …' } },
      { role: 'tool', text: '', name: 'tomo_card', args: { kind: 'sources', data: { items: [{ title: 'シラバス' }] } } },
      { role: 'tool', text: '', name: 'browser_console', args: {}, personalSite: 'portal.example-u.ac.jp' },
      { role: 'assistant', text: 'Four courses, {{PREFERRED_NAME}}.' },
      { role: 'user', text: 'Thanks' },
      { role: 'assistant', text: 'You are welcome.' },
    ])
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(msgs[1]).toMatchObject({ text: 'Four courses, {{PREFERRED_NAME}}.', cards: [{ kind: 'sources' }], personalSites: ['portal.example-u.ac.jp'] })
    expect((msgs[1] as { tools: { name: string; done: boolean }[] }).tools.map((t) => [t.name, t.done])).toEqual([['terminal', true], ['browser_console', true]])
  })
})
