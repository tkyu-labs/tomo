// The slash menu (0.4.0): an allowlist only — the pack's skills (by their names in any language or their id) and four
// chat commands; main runs them through Hermes' command.dispatch. Anything else starting with "/" is a normal message.
import { useEffect, useRef } from 'react'
import type { PackSummary } from '@shared/ipc'
import { pick, type I18n } from '@shared/pack/types'
import { useCopy, type Locale } from '../i18n'
import { Icon } from '../ui/Icon'

export type SlashEntry = { id: string; kind: 'skill' | 'chat'; title: I18n; summary: I18n; needsText: boolean }

const CHAT: SlashEntry[] = [
  { id: 'retry', kind: 'chat', needsText: false,
    title: { en: 'Answer again', zh: '重新回答', ja: 'もう一度答える' },
    summary: { en: 'Tomo answers your last question again.', zh: '让 Tomo 重新回答上一个问题。', ja: '直前の質問にもう一度答えます。' } },
  { id: 'undo', kind: 'chat', needsText: false,
    title: { en: 'Undo last question', zh: '撤回上一个问题', ja: '直前の質問を取り消す' },
    summary: { en: 'Removes your last question and its answer, and puts the question back in the box to edit.', zh: '撤回上一轮问答，把问题放回输入框，方便修改后重新发送。', ja: '直前の質問と回答を取り消し、質問を入力欄に戻します。' } },
  { id: 'compress', kind: 'chat', needsText: false,
    title: { en: 'Shorten this chat', zh: '压缩对话', ja: '会話を圧縮' },
    summary: { en: 'Turns the earlier part of a long chat into a summary, so answers come faster and cost less.', zh: '把较长对话的前面部分压缩成摘要，回答更快、更省钱。', ja: '長い会話の前半を要約にまとめ、回答を速く安くします。' } },
  { id: 'steer', kind: 'chat', needsText: true,
    title: { en: 'Add a note while Tomo works', zh: '补充说明', ja: '作業中に追加で伝える' },
    summary: { en: 'Tomo reads it before its next step, without stopping what it is doing.', zh: 'Tomo 会在下一步之前看到，不会打断正在做的事。', ja: '作業を止めずに、次の手順の前に伝わります。' } },
]

export function slashEntries(pack?: PackSummary): SlashEntry[] {
  const skills = (pack?.manifest.skills ?? []).filter((id) => pack?.skillTitles?.[id]).map((id): SlashEntry => ({
    id, kind: 'skill', needsText: true, title: pack!.skillTitles![id]!, summary: pack!.skillSummaries?.[id] ?? { en: '', zh: '', ja: '' },
  }))
  return [...skills, ...CHAT]
}

/** "/" plus a word without spaces opens the menu; the word filters by id and by the name in any of the three languages. */
export function slashQuery(message: string): string | null {
  const m = message.match(/^\/(\S*)$/)
  return m ? m[1]!.toLowerCase() : null
}
export function matchSlash(entries: SlashEntry[], query: string): SlashEntry[] {
  if (!query) return entries
  return entries.filter((e) => e.id.toLowerCase().includes(query) || (['en', 'zh', 'ja'] as const).some((l) => (e.title[l] ?? '').toLowerCase().includes(query)))
}

/** A message Hermes built for a skill command (stored in the chat): the skill's id and the student's own words. */
const SKILL_HEAD = /^\[IMPORTANT: The user has invoked the "([^"]+)" skill/
const SKILL_INSTRUCTION = 'The user has provided the following instruction alongside the skill invocation: '
export function splitSkillMessage(text: string): { skill: string; text: string } | null {
  const m = SKILL_HEAD.exec(text)
  if (!m) return null
  const i = text.lastIndexOf(SKILL_INSTRUCTION)
  return { skill: m[1]!, text: i >= 0 ? text.slice(i + SKILL_INSTRUCTION.length).trim() : '' }
}

export function SlashMenu({ items, active, locale, onPick, onHover }: { items: SlashEntry[]; active: number; locale: Locale; onPick: (e: SlashEntry) => void; onHover: (i: number) => void }) {
  const c = useCopy()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' }) }, [active])
  const skills = items.filter((e) => e.kind === 'skill'), chat = items.filter((e) => e.kind === 'chat')
  const row = (e: SlashEntry) => {
    const i = items.indexOf(e)
    return (
      <button key={e.id} role="option" aria-selected={i === active} data-index={i} data-id={e.id} className={`slash-item ${i === active ? 'active' : ''}`}
        onMouseDown={(ev) => { ev.preventDefault(); onPick(e) }} onMouseEnter={() => onHover(i)}>
        <span className="slash-icon"><Icon name={e.kind === 'skill' ? 'box' : e.id === 'retry' ? 'refresh' : e.id === 'undo' ? 'back' : e.id === 'compress' ? 'file' : 'pen'} size={13} /></span>
        <span className="slash-text"><strong>{pick(e.title, locale)}</strong><small>{pick(e.summary, locale)}</small></span>
        <code>/{e.id}</code>
      </button>
    )
  }
  return (
    <div className="slash-menu" role="listbox" ref={ref} data-testid="slash-menu">
      {items.length === 0 && <p className="slash-empty">{c('No command with that name; it will be sent as a normal message.', '没有这个命令，会作为普通消息发送。', '該当するコマンドはありません。通常のメッセージとして送ります。')}</p>}
      {skills.length > 0 && <p className="slash-head">{c('Use a skill', '使用技能', 'スキルを使う')}</p>}
      {skills.map(row)}
      {chat.length > 0 && <p className="slash-head">{c('This chat', '这个对话', 'この会話')}</p>}
      {chat.map(row)}
    </div>
  )
}
