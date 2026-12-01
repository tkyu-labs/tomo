import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { AppState, ChatEvent, HistoryMessage, KeptRecordView, PackSummary, ProviderId } from '@shared/ipc'
import { EngineStatus, useEngineStatus } from './EngineStatus'
import { personalSiteName, pick } from '@shared/pack/types'
import { StreamUnmasker, unmask } from '@shared/privacy/masker'
import { useCopy, useLocale } from '../i18n'
import { Icon, isIconName } from '../ui/Icon'
import { Markdown } from './Markdown'
import { Card, type CardData } from './Card'
import { providerLabel } from '../setup/ProviderSheet'
import { attachmentKind, splitAttachments, type Attachment } from '@shared/attachments'
import { AttachmentChips, DropOverlay, FilesNotice } from './Attachments'
import { FileCard, FilePreview, openOrPreview, previewKind, type MadeFile, type PreviewItem } from './FileCards'
import { SlashMenu, matchSlash, slashEntries, slashQuery, splitSkillMessage, type SlashEntry } from './Slash'

import { SLOW_STEP_S, mergeSteps, stepGroup, stepText, type ToolStep } from './toolSteps'

export type { ToolStep }
export type Msg =
  | { role: 'user'; text: string; skill?: string }
  | { role: 'note'; text: string }
  | { role: 'assistant'; text: string; tools: ToolStep[]; streaming: boolean; cards?: CardData[]; fallback?: { provider: ProviderId; model: string; from: ProviderId }; personalSites?: string[]; keptRecords?: string[]; files?: MadeFile[] }
  | { role: 'error'; text: string }
  | { role: 'stopped' }

export interface ChatSession { id: string; title: string; messages: Msg[]; busy: boolean; loaded: boolean }

/** A stored chat as messages, one answer per question like the live chat: the turn's steps, cards and personal-data
 * notes, and its last reply (text written next to tool calls is commentary, as in the live chat). Text stays masked
 * here; the chat unmasks it when it renders. */
export function historyToMessages(rows: HistoryMessage[]): Msg[] {
  type Answer = Extract<Msg, { role: 'assistant' }>
  const out: Msg[] = []
  let answer: Answer | null = null
  const close = () => { if (answer && (answer.text || answer.tools.length || answer.cards?.length)) out.push(answer); answer = null }
  rows.forEach((r, i) => {
    if (r.role === 'user') { close(); const sk = splitSkillMessage(r.text); out.push(sk ? { role: 'user', text: sk.text, skill: sk.skill } : { role: 'user', text: r.text }); return }
    const m: Answer = (answer ??= { role: 'assistant', text: '', tools: [], streaming: false })
    if (r.role === 'assistant') { m.text = r.text; return }
    if (r.name === 'tomo_files') { m.files = [...(m.files ?? []), ...((r.args?.files ?? []) as MadeFile[])]; return }
    if (r.name === 'tomo_card' && r.args && typeof r.args.kind === 'string') {
      m.cards = [...(m.cards ?? []), { kind: r.args.kind, title: r.args.title as string | undefined, data: (r.args.data ?? {}) as Record<string, unknown> }]
    } else m.tools.push({ id: `h${i}`, name: r.name ?? 'tool', done: true, args: r.args })
    if (r.personalSite && !m.personalSites?.includes(r.personalSite)) m.personalSites = [...(m.personalSites ?? []), r.personalSite]
    if (r.keptRecord && !m.keptRecords?.includes(r.keptRecord)) m.keptRecords = [...(m.keptRecords ?? []), r.keptRecord]
  })
  close()
  return out
}

/** Applies one engine event to a session (pure, so it is unit-testable). */
export function applyEvent(s: ChatSession, e: ChatEvent, unmasker: StreamUnmasker, values: Record<string, string>): ChatSession {
  const msgs = [...s.messages]
  const lastIdx = msgs.length - 1
  const last = msgs[lastIdx]
  const current = last && last.role === 'assistant' && last.streaming ? { ...last, tools: [...last.tools] } : null
  const ensure = () => {
    if (current) return current
    const fresh: Extract<Msg, { role: 'assistant' }> = { role: 'assistant', text: '', tools: [], streaming: true }
    msgs.push(fresh)
    return fresh
  }
  switch (e.kind) {
    case 'title':
      return { ...s, title: unmask(e.title, values) }
    case 'delta': {
      const m = ensure()
      m.text += unmasker.push(e.text)
      break
    }
    case 'tool.start': {
      const m = ensure()
      if (e.name === 'tomo_card' && e.args && typeof e.args.kind === 'string') {
        m.cards = [...(m.cards ?? []), { kind: e.args.kind, title: e.args.title as string | undefined, data: (e.args.data ?? {}) as Record<string, unknown> }]
      } else m.tools.push({ id: e.toolId, name: e.name, done: false, args: e.args })
      break
    }
    case 'tool.complete': {
      const m = ensure()
      m.tools = m.tools.map((t) => (t.id === e.toolId ? { ...t, done: true, seconds: e.durationS } : t))
      if (e.personalSite && !m.personalSites?.includes(e.personalSite)) m.personalSites = [...(m.personalSites ?? []), e.personalSite]
      if (e.keptRecord && !m.keptRecords?.includes(e.keptRecord)) m.keptRecords = [...(m.keptRecords ?? []), e.keptRecord]
      break
    }
    case 'complete': {
      const m = ensure()
      m.text += unmasker.flush()
      // The streamed text also holds what the model wrote next to its tool calls (Hermes' "interim" commentary,
      // sometimes stray output like "{}"); the finished turn's text is the answer itself, so it replaces the stream.
      if (e.text?.trim() && (e.status ?? 'complete') === 'complete') m.text = unmask(e.text, values)
      else if (!m.text.trim() && e.text) m.text = unmask(e.text, values)
      m.streaming = false
      if (e.status === 'error' || e.error) msgs.push({ role: 'error', text: unmask(e.error ?? 'The AI provider returned an error.', values) })
      if (e.status === 'interrupted') msgs.push({ role: 'stopped' })
      if (current) msgs[lastIdx] = m
      return { ...s, messages: msgs, busy: false }
    }
    case 'fallback': {
      // the notice can come before or after `complete`: mark the answer of this turn
      const info = { provider: e.provider, model: e.model, from: e.from }
      if (current) { current.fallback = info; break }
      const at = msgs.map((m) => m.role).lastIndexOf('assistant')
      const target = msgs[at]
      if (target?.role === 'assistant') msgs[at] = { ...target, fallback: info }
      return { ...s, messages: msgs }
    }
    case 'files': {
      // after `complete`: the answer of this turn
      const at = msgs.map((m) => m.role).lastIndexOf('assistant')
      const target = msgs[at]
      if (target?.role === 'assistant') msgs[at] = { ...target, files: [...(target.files ?? []), ...e.files] }
      return { ...s, messages: msgs }
    }
    case 'error':
      msgs.push({ role: 'error', text: unmask(e.message, values) })
      return { ...s, messages: msgs, busy: false }
    default:
      return s
  }
  if (current) msgs[lastIdx] = current
  return { ...s, messages: msgs }
}

export function Chat({ session, topicId, draft, pack, values, onSend, onStop, modelLabel, onOpenModel, engine, notice, files, onFiles, onCommand, onNote }: {
  /** a question from a pack page, put into the message box of this new chat */
  draft?: string
  /** the engine's state: until it is ready the chat says what is happening instead of a dead input */
  engine: AppState['engine']
  session?: ChatSession
  topicId?: string
  pack?: PackSummary
  values: Record<string, string>
  onSend: (text: string, attachments?: Attachment[]) => void
  onStop: () => void
  modelLabel: string
  onOpenModel: () => void
  /** shown above the message box (approvals paused) */
  notice?: ReactNode
  /** Settings → Privacy: files and images allowed, and the one-time notice accepted */
  files: AppState['files']
  onFiles: (change: { allowed: boolean }) => Promise<unknown>
  /** the slash menu's commands (allowlist in main): a pack skill with a question, or retry / undo / compress / steer */
  onCommand: (name: string, arg: string, skillTitle?: string) => Promise<{ kind: 'sent' | 'prefill' | 'note'; text?: string }>
  /** a note in the chat (what a command did, or why it could not) */
  onNote: (text: string) => void
}) {
  const c = useCopy()
  const { locale } = useLocale()
  const [message, setMessage] = useState(draft ?? '')
  const scrollRef = useRef<HTMLDivElement>(null)
  // a chat opened from a pack page is a plain new chat
  const topic = draft === undefined ? pack?.manifest.ui?.quick_topics?.find((q) => q.id === topicId) : undefined
  const busy = session?.busy ?? false
  const status = useEngineStatus(engine)
  const canAsk = status.kind === 'ready'
  const title = session?.title || (topic ? pick(topic.label, locale) : c('New chat', '新对话', '新しいチャット'))

  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTo({ top: el.scrollHeight })
  }, [session?.messages])

  // files: drop on the chat, paste into the box, or the paperclip; the first time a notice says what is not hidden
  const [attached, setAttached] = useState<Attachment[]>([])
  // files waiting for the notice while files and images are off (nothing is read or saved before the student allows it)
  const [pending, setPending] = useState<File[] | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [preview, setPreview] = useState<PreviewItem | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  // the File behind each chip in the box (a picture or a text file is previewed from it before it is sent)
  const boxFiles = useRef(new Map<string, File>())
  const previewSent = (path: string | undefined, name: string): boolean => {
    if (!path || !previewKind(name)) return false
    setFileError(null)
    void openOrPreview(path, name).then((p) => p && setPreview(p)).catch((e: unknown) => setFileError(e instanceof Error ? e.message : String(e)))
    return true
  }
  const previewBox = (a: Attachment): boolean => {
    const f = boxFiles.current.get(a.path)
    const kind = previewKind(a.name)
    if (!f || !kind || kind === 'pdf') return false
    if (kind === 'image') setPreview({ name: a.name, kind, url: URL.createObjectURL(f), size: a.size })
    else void f.text().then((text) => setPreview({ name: a.name, kind, text: text.slice(0, 200_000), size: a.size }))
    return true
  }
  const dragDepth = useRef(0)
  const fileInput = useRef<HTMLInputElement>(null)
  const add = (list: Attachment[]) => {
    if (!list.length) return
    setAttached((xs) => [...xs, ...list])
  }
  // a file from the computer (dropped, chosen or copied) is used where it is; a pasted picture is kept in the workshop
  const fromFiles = async (list: File[]) => {
    if (!list.length) return
    if (!files.allowed) { setPending(list); return }
    await addFiles(list)
  }
  const addFiles = async (list: File[]) => {
    const out: Attachment[] = []
    for (const f of list) {
      const path = window.tomo.pathForFile(f)
      const a = path ? { path, name: f.name, kind: attachmentKind(f.name, f.type), size: f.size } as Attachment
        : f.type.startsWith('image/') ? await window.tomo.savePasted(new Uint8Array(await f.arrayBuffer()), f.type) : null
      if (a) { boxFiles.current.set(a.path, f); out.push(a) }
    }
    add(out)
  }
  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('Files')

  // slash menu: "/" + a word lists the allowed commands; a skill or steer becomes a pill before the text, the others run
  const [command, setCommand] = useState<SlashEntry | null>(null)
  const [slashActive, setSlashActive] = useState(0)
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null)
  const slashQ = command ? null : slashQuery(message)
  const slashItems = slashQ !== null && slashDismissed !== message ? matchSlash(slashEntries(pack), slashQ) : null
  const [prevQ, setPrevQ] = useState(slashQ)
  if (prevQ !== slashQ) { setPrevQ(slashQ); setSlashActive(0) }
  if (slashDismissed !== null && message !== slashDismissed) setSlashDismissed(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  // the box grows with what is typed (up to ~8 lines, then it scrolls) and shrinks back after sending
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 196)}px`
  }, [message])
  // what a command did, or why it could not, in the student's language (Hermes' own notes are English and technical)
  const commandNote = (name: string, arg: string, ok: boolean): string | null => {
    if (name === 'compress') return ok ? c('The earlier part of this chat was turned into a summary.', '前面的对话已压缩成摘要。', '会話の前半を要約にまとめました。') : c('This chat is still short; there is nothing to shorten.', '这个对话还很短，不需要压缩。', 'まだ短い会話なので、圧縮する必要はありません。')
    if (name === 'steer') return ok ? c(`Note for Tomo: “${arg}”. It arrives before Tomo's next step.`, `给 Tomo 的补充：“${arg}”，会在下一步之前送达。`, `Tomo への追加：「${arg}」次の手順の前に伝わります。`) : null
    if (name === 'retry') return ok ? null : c('There is no answer to give again yet.', '还没有可以重新回答的内容。', 'やり直せる回答はまだありません。')
    if (name === 'undo') return ok ? null : c('There is no question to undo.', '没有可以撤回的问题。', '取り消せる質問はありません。')
    return ok ? null : c('Tomo could not use this skill now. Try again, or ask without it.', 'Tomo 现在无法使用这个技能，请重试，或不指定技能直接提问。', '今はこのスキルを使えません。もう一度試すか、スキルを指定せずに質問してください。')
  }
  const runCommand = (name: string, arg: string, title?: string) => {
    void onCommand(name, arg, title).then((r) => {
      if (r.kind === 'prefill' && r.text) setMessage(unmask(r.text, values))
      if (r.kind === 'note') { const n = commandNote(name, arg, true); if (n) onNote(n) }
    }).catch(() => { const n = commandNote(name, arg, false); if (n) onNote(n) })
  }
  const pickCommand = (e: SlashEntry) => {
    setMessage('')
    if (e.needsText) { setCommand(e); setTimeout(() => inputRef.current?.focus(), 0) }
    else runCommand(e.id, '')
  }

  const send = () => {
    const text = message.trim()
    if (command) {
      if (!text) return
      if (command.id !== 'steer' && busy) return
      setMessage('')
      const cmd = command
      setCommand(null)
      runCommand(cmd.id, text, cmd.kind === 'skill' ? pick(cmd.title, locale) : undefined)
      return
    }
    if ((!text && !attached.length) || busy) return
    setMessage('')
    const list = attached
    setAttached([])
    onSend(text, list)
  }

  const providerName = (id: ProviderId) => (id === 'custom' ? c('Custom endpoint', '自定义接口', 'カスタムエンドポイント') : providerLabel(id))
  const skillTitles = pack?.skillTitles ?? {}
  // one plain sentence per step; arguments arrive masked and are shown with the real values on the student's screen
  // the skill opened most recently before a step (in the same answer) names lookups and scripts done for it
  const skillBefore = (steps: ToolStep[], step: ToolStep) => {
    const i = steps.indexOf(step)
    const opened = steps.slice(0, i < 0 ? 0 : i).reverse().find((x) => x.name === 'skill_view')
    return opened ? String((opened.args?.name as string | undefined) ?? '').split('/')[0] : undefined
  }
  const stepLine = (t: ToolStep, steps: ToolStep[]) => unmask(pick(stepText(t, skillTitles, skillBefore(steps, t)), locale), values)

  return (
    <main
      className="main" data-testid="chat"
      onDragEnter={(e) => { if (!hasFiles(e)) return; dragDepth.current++; setDragOver(true) }}
      onDragOver={(e) => { if (hasFiles(e)) e.preventDefault() }}
      onDragLeave={() => { if (--dragDepth.current <= 0) { dragDepth.current = 0; setDragOver(false) } }}
      onDrop={(e) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        dragDepth.current = 0
        setDragOver(false)
        void fromFiles(Array.from(e.dataTransfer.files))
      }}
    >
      {dragOver && <DropOverlay />}
      {pending && <FilesNotice onCancel={() => setPending(null)} onContinue={() => { const list = pending; setPending(null); void onFiles({ allowed: true }).then(() => addFiles(list)).catch((e: unknown) => setFileError(e instanceof Error ? e.message : String(e))) }} />}
      {preview && <FilePreview item={preview} onClose={() => setPreview(null)} />}
      <header className="topbar">
        <div>
          <h1 data-testid="chat-title">{title}</h1>
          <span><i></i> {pack ? pick(pack.manifest.name, locale) : c('Tomo core', 'Tomo 基础', 'Tomoコア')}</span>
        </div>
      </header>
      <div className="chat-scroll" ref={scrollRef}>
        {status.kind !== 'ready' && <EngineStatus kind={status.kind} />}
        {!session?.messages.length && topic && (
          <div className="topic-empty">
            <div className="topic-icon"><Icon name={isIconName(topic.icon) ? topic.icon : 'chat'} size={24} /></div>
            <h2>{pick(topic.label, locale)}</h2>
            <p>{pick(topic.description, locale)}</p>
            <span className="suggestion-label">{c('Suggested questions', '推荐问题', 'おすすめの質問')}</span>
            <div className="prompt-chips">
              {topic.prompts.map((p) => (
                <button key={p.en} onClick={() => setMessage(pick(p, locale))}>
                  <Icon name="book" size={14} />
                  <span>{pick(p, locale)}</span>
                  <Icon name="chevron" size={13} />
                </button>
              ))}
            </div>
          </div>
        )}
        {!session?.messages.length && !topic && (
          <div className="topic-empty">
            <div className="topic-icon"><span className="brand-mark">伴</span></div>
            <h2>{c('What can I help with?', '有什么可以帮你？', '何をお手伝いしましょうか？')}</h2>
            <p>{c('Ask about courses, school rules, procedures or Japanese.', '可以问课程、校规、手续或日语相关的问题。', '科目、学校の規則、手続き、日本語について質問できます。')}</p>
          </div>
        )}
        {session?.messages.map((m, i) =>
          m.role === 'user' ? (
            ((sent) => (
              <div key={i} className="sent-turn">
                {m.skill && <span className="sent-command" data-testid="sent-command"><Icon name="box" size={11} /> {pack?.skillTitles?.[m.skill] ? pick(pack.skillTitles[m.skill]!, locale) : m.skill}</span>}
                <AttachmentChips items={sent.files} onOpen={(j) => previewSent(sent.files[j]!.path, sent.files[j]!.name)} />
                {sent.text && <div className="user-message new-message" data-testid="user-message">{sent.text}</div>}
              </div>
            ))(splitAttachments(unmask(m.text, values)))
          ) : m.role === 'assistant' ? (
            <div key={i} className="assistant-message" data-testid="assistant-message">
              <div className="assistant-avatar"><span>伴</span></div>
              <div className="answer">
                {m.tools.length > 0 && ((steps) => (
                  <details className="tool-summary answer-tool" data-testid="tool-steps">
                    <summary>
                      {m.tools.every((t) => t.done) ? <Icon name="check" size={14} /> : <span className="spinner" />}
                      {m.tools.map((t) => pick(stepGroup(t.name, t.args), locale)).filter((v, j, a) => a.indexOf(v) === j).join(' · ')}
                      {' · '}{c(`${steps.length} steps`, `${steps.length} 个步骤`, `${steps.length} ステップ`)}
                      <Icon name="chevron" size={13} />
                    </summary>
                    <ol className="tool-step-list">
                      {steps.map((t) => (
                        <li key={t.id} data-testid="tool-step" title={t.name}>
                          {t.done ? <Icon name="check" size={12} /> : <span className="spinner small" />}
                          <span className="tool-step-text">{stepLine(t, steps)}</span>
                          {t.seconds != null && t.seconds >= SLOW_STEP_S && <span className="tool-step-time">{c(`${t.seconds.toFixed(1)} s`, `${t.seconds.toFixed(1)} 秒`, `${t.seconds.toFixed(1)} 秒`)}</span>}
                        </li>
                      ))}
                    </ol>
                  </details>
                ))(mergeSteps(m.tools, (t) => `${t.name}|${pick(stepText(t, skillTitles, skillBefore(m.tools, t)), 'en')}`))}
                {m.text ? <div className="answer-body" data-testid="answer-text"><Markdown text={unmask(m.text, values)} /></div> : m.streaming && !m.cards?.length ? <p className="working-text">{c('Thinking…', '思考中…', '考えています…')}</p> : null}
                {m.cards?.map((card, j) => <Card key={j} card={card} values={values} />)}
                {m.files?.length ? (
                  <div className="file-cards" data-testid="file-cards">
                    {m.files.map((f) => <FileCard key={f.path} file={f} onPreview={setPreview} />)}
                  </div>
                ) : null}
                {m.personalSites?.length ? ((sites) => (
                  <p className="answer-fallback" data-testid="personal-used">
                    <Icon name="lock" size={12} />
                    {c(`Used your records from ${sites.join(', ')}`, `用到了你在 ${sites.join('、')} 上的记录`, `${sites.join('、')} のあなたの記録を使いました`)}
                  </p>
                ))([...new Set(m.personalSites.map((h) => personalSiteName(pack?.manifest, h)))]) : null}
                {m.keptRecords?.length ? <KeptRecordsUsed ids={m.keptRecords} /> : null}
                {m.fallback && (
                  <p className="answer-fallback" data-testid="fallback-mark">
                    <Icon name="info" size={12} />
                    {c(
                      `Answered by ${providerName(m.fallback.provider)} (${m.fallback.model}) · ${providerName(m.fallback.from)} was unavailable`,
                      `由 ${providerName(m.fallback.provider)}（${m.fallback.model}）回答 · ${providerName(m.fallback.from)} 暂不可用`,
                      `${providerName(m.fallback.provider)}（${m.fallback.model}）が回答 · ${providerName(m.fallback.from)} は利用できませんでした`,
                    )}
                  </p>
                )}
              </div>
            </div>
          ) : m.role === 'note' ? (
            <p key={i} className="turn-note" data-testid="turn-note">{unmask(m.text, values)}</p>
          ) : m.role === 'error' ? (
            <div key={i} className="allowance-alert-card" role="alert" data-testid="chat-error"><p>{m.text}</p></div>
          ) : (
            <p key={i} className="turn-stopped">{c('Stopped', '已停止', '停止しました')}</p>
          ),
        )}
      </div>
      <div className="composer-wrap">
        {notice}
        {slashItems && <SlashMenu items={slashItems} active={slashActive} locale={locale} onPick={pickCommand} onHover={setSlashActive} />}
        <div className={`composer ${busy ? 'lg-busy' : ''}`}>
          <AttachmentChips items={attached} onRemove={(j) => setAttached((xs) => xs.filter((_, k) => k !== j))} onOpen={(j) => previewBox(attached[j]!)} />
          {fileError && <p className="hatch-note error" role="alert">{fileError}</p>}
          {/* one row like Hermes' own app: add files · (a command) · text that grows to ~8 lines · model · send */}
          <div className="composer-tools composer-row">
            <button className="attach-button" data-testid="attach" aria-label={c('Add files', '添加文件', 'ファイルを追加')} title={c('Add files (or drop them here, or paste)', '添加文件（也可以直接拖进来或粘贴）', 'ファイルを追加（ドロップや貼り付けも可）')} onClick={() => fileInput.current?.click()}>
              <Icon name="paperclip" size={16} />
            </button>
            <input ref={fileInput} type="file" multiple hidden data-testid="attach-input" onChange={(e) => { void fromFiles(Array.from(e.target.files ?? [])); e.target.value = '' }} />
            {command && (
              <span className="command-pill" data-testid="command-pill" title={pick(command.summary, locale)}>
                <Icon name={command.kind === 'skill' ? 'box' : 'pen'} size={11} />
                {pick(command.title, locale)}
                <button aria-label={c('Remove', '移除', '外す')} onClick={() => setCommand(null)}><Icon name="close" size={10} /></button>
              </span>
            )}
            <textarea
              ref={inputRef}
              data-testid="composer"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onPaste={(e) => {
                // a copied file or a screenshot; plain text pastes as usual
                const list = Array.from(e.clipboardData.files)
                if (!list.length) return
                e.preventDefault()
                void fromFiles(list)
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (slashItems) {
                  if (e.key === 'ArrowDown' && slashItems.length) { e.preventDefault(); setSlashActive((x) => (x + 1) % slashItems.length); return }
                  if (e.key === 'ArrowUp' && slashItems.length) { e.preventDefault(); setSlashActive((x) => (x - 1 + slashItems.length) % slashItems.length); return }
                  if ((e.key === 'Enter' || e.key === 'Tab') && slashItems.length) { e.preventDefault(); pickCommand(slashItems[slashActive]!); return }
                  if (e.key === 'Escape') { e.preventDefault(); setSlashDismissed(message); return }
                }
                if (e.key === 'Backspace' && command && !message) { e.preventDefault(); setCommand(null); return }
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (canAsk) send() }
              }}
              placeholder={command ? (command.id === 'steer' ? c('What should Tomo also consider?', '要补充什么？', '何を伝えますか？') : c('Your question for this skill…', '输入要用这个技能回答的问题…', 'このスキルで答えてほしい質問…')) : !canAsk ? c('You can ask as soon as the AI engine is ready', 'AI 引擎就绪后就可以提问', 'AI エンジンの準備ができたら質問できます') : pack ? c(`Ask Tomo about ${pack.manifest.school.name.en}…`, `向 Tomo 询问 ${pack.manifest.school.name.zh} 的问题…`, `${pack.manifest.school.name.ja}について Tomo に質問…`) : c('Ask Tomo…', '问 Tomo…', 'Tomo に質問…')}
              rows={1}
            />
            <button className="model-chip" data-testid="model-chip" onClick={onOpenModel} title={c('Model & usage', '模型与用量', 'モデルと利用状況')}>{modelLabel}</button>
            {busy ? (
              <button className="send-button stop" data-testid="stop" onClick={onStop} aria-label={c('Stop', '停止', '停止')}><Icon name="stop" size={16} /></button>
            ) : (
              <button className="send-button" data-testid="send" disabled={(!message.trim() && !attached.length) || !canAsk} onClick={send} aria-label={c('Send', '发送', '送信')}><Icon name="send" size={18} /></button>
            )}
          </div>
        </div>
        {/* one quiet line under the box: what happens to identifiers, and that answers can be wrong */}
        <p className="disclaimer" data-testid="disclaimer">
          <span className="disclaimer-privacy"><Icon name="lock" size={11} /> {c('Your name and student number are replaced.', '你的姓名和学号会先替换再发送。', '氏名と学籍番号は送信前に置き換えます。')}</span>{c(' ', '', '')}
          {c('Tomo can make mistakes. Check important information.', 'Tomo 可能会出错，请核对重要的校务信息。', 'Tomoは間違えることがあります。重要な大学情報は確認してください。')}
        </p>
      </div>
    </main>
  )
}

const DATE_LOCALE = { en: 'en-US', zh: 'zh-CN', ja: 'ja-JP' } as const

/** Under an answer that used kept records: which system, period and read date, and "Read again". */
function KeptRecordsUsed({ ids }: { ids: string[] }) {
  const c = useCopy()
  const { locale } = useLocale()
  const [records, setRecords] = useState<KeptRecordView[] | null>(null)
  const key = ids.join(',')
  useEffect(() => { void window.tomo.keptRecords().then(setRecords) }, [key])
  const used = (records ?? []).filter((r) => ids.includes(r.id))
  const date = (iso: string) => new Date(iso).toLocaleDateString(DATE_LOCALE[locale], { month: 'short', day: 'numeric' })
  const again = async () => {
    for (const r of used) await window.tomo.readRecordAgain(r.id)
    setRecords(await window.tomo.keptRecords())
  }
  return (
    <p className="answer-fallback" data-testid="kept-used">
      <Icon name="lock" size={12} />
      {used.length
        ? used.map((r) => c(`Used your saved ${r.system} records (${r.period}, read ${date(r.readAt)})`, `使用了已保存的 ${r.system} 资料（${r.period}，${date(r.readAt)} 读取）`, `保存済みの ${r.system} の情報を使いました（${r.period}、${date(r.readAt)}に読み取り）`)).join(' · ')
        : c('Used information saved from a school system', '使用了从学校系统保存的资料', '学校のシステムから保存した情報を使いました')}
      {used.length > 0 && (used.every((r) => r.again)
        ? <span className="kept-again-note" data-testid="kept-again-done">{c('Read again next time', '下次使用时重新读取', '次回読み取り直します')}</span>
        : <button className="link-button" data-testid="kept-read-again" onClick={() => void again()}><Icon name="refresh" size={12} />{c('Read again', '重新读取', '読み取り直す')}</button>)}
    </p>
  )
}
