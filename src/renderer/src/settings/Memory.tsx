import { useEffect, useState } from 'react'
import type { IdentityField, KeptRecordView, MemoryTarget } from '@shared/ipc'
import { pick } from '@shared/pack/types'
import { unmask } from '@shared/privacy/masker'
import { useCopy, useLocale } from '../i18n'
import { Icon } from '../ui/Icon'

/** How a placeholder shows in the memory editor: a fixed token, so a name is never changed (and unmasked) there. */
function useTokens() {
  const c = useCopy()
  const names: Record<string, string> = {
    FULL_NAME: c('your name', '你的姓名', '氏名'), STUDENT_NUMBER: c('student number', '学号', '学籍番号'),
    PREFERRED_NAME: c('what to call you', '称呼', '呼び名'),
  }
  const token = (v: string) => `〔${names[v] ?? v.toLowerCase().replace(/_/g, ' ')}〕`
  return {
    toDraft: (e: string) => e.replace(/\{\{([A-Z_][A-Z0-9_]*)\}\}/g, (_, v: string) => token(v)),
    fromDraft: (d: string, vars: string[]) => vars.reduce((t, v) => t.split(token(v)).join(`{{${v}}}`), d),
    lost: (e: string, d: string) => [...e.matchAll(/\{\{([A-Z_][A-Z0-9_]*)\}\}/g)].map((m) => m[1]!).filter((v) => !d.includes(token(v))),
  }
}

/**
 * What Tomo remembers (Hermes USER.md and MEMORY.md): visible, editable, deletable. Shown with real values on this
 * screen only; the main process turns them back into placeholders before writing. Hermes reads memory when a chat
 * starts, so a change applies from the next chat.
 */
export function Memory({ values, keepsRecords = false, onIdentityChange }: { values: Record<string, string>; keepsRecords?: boolean; onIdentityChange: () => void }) {
  const c = useCopy()
  const [user, setUser] = useState<string[] | null>(null)
  const [notes, setNotes] = useState<string[] | null>(null)
  const [forget, setForget] = useState(false)
  const [saved, setSaved] = useState(false)
  const [fromSetup, setFromSetup] = useState<string[]>([])
  useEffect(() => {
    void window.tomo.setupMemory().then(setFromSetup)
    void window.tomo.userMemory('user').then(setUser)
    void window.tomo.userMemory('notes').then(setNotes)
  }, [])
  const identityChanged = () => { onIdentityChange(); void window.tomo.userMemory('user').then(setUser); setSaved(true) }

  const save = async (target: MemoryTarget, entries: string[]) => {
    const stored = await window.tomo.saveMemory(target, entries.map((e) => unmask(e, values)))
    if (target === 'user') setUser(stored)
    else setNotes(stored)
    setSaved(true)
  }

  return (
    <main className="standalone-page product-page" data-testid="memory">
      <header className="page-header">
        <div>
          <span>{c('MEMORY', '记忆', 'メモリー')}</span>
          <h1>{c('What Tomo remembers', 'Tomo 记住的内容', 'Tomo が覚えていること')}</h1>
          <p>{c('You can change or delete anything here. Your name and student number are stored only as placeholders; they are shown here from this computer’s encrypted store.', '这里的内容都可以修改或删除。姓名和学号只以占位符保存；这里显示的是本机加密存储中的真实值。', 'ここにある内容はすべて変更・削除できます。氏名と学籍番号はプレースホルダーとしてのみ保存され、ここでは端末の暗号化領域から表示しています。')}</p>
        </div>
      </header>
      <div className="page-body">
        {saved && <p className="hatch-note" data-testid="memory-saved"><Icon name="check" size={13} /> {c('Saved. It applies from your next chat.', '已保存，从下一个对话开始生效。', '保存しました。次のチャットから反映されます。')}</p>}
        <IdentitySection onChange={identityChanged} />
        <MemorySection title={c('About you', '关于你', 'あなたについて')} target="user" entries={user} values={values} onSave={save} fromSetup={fromSetup} />
        <RecordsSection values={values} keepsRecords={keepsRecords} />
        <MemorySection title={c("Tomo's notes", 'Tomo 的笔记', 'Tomo のメモ')} target="notes" entries={notes} values={values} onSave={save} />
        <div className="memory-forget">
          <button className="danger-button" data-testid="memory-forget" disabled={!user?.length && !notes?.length} onClick={() => setForget(true)}>{c('Forget everything…', '全部忘记…', 'すべて忘れる…')}</button>
        </div>
      </div>
      {forget && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setForget(false)}>
          <div className="modal" role="alertdialog" aria-modal="true" data-testid="memory-forget-dialog" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-icon"><Icon name="trash" size={22} /></div>
            <h2>{c('Forget everything Tomo remembers?', '让 Tomo 忘记全部内容？', 'Tomo が覚えていることをすべて忘れますか？')}</h2>
            <p className="modal-intro">{c('Tomo learns about you again from your chats. Your chats, keys and school pack stay.', 'Tomo 会在之后的对话中重新了解你。对话、Key 和学校能力包都会保留。', 'Tomo はこれからのチャットで改めてあなたを知っていきます。チャット、キー、学校パックは残ります。')}</p>
            <div className="modal-actions">
              <button className="secondary" onClick={() => setForget(false)}>{c('Cancel', '取消', 'キャンセル')}</button>
              <button className="danger-button" data-testid="memory-forget-confirm" onClick={() => void Promise.all([save('user', []), save('notes', [])]).then(() => setForget(false))}>{c('Forget', '忘记', '忘れる')}</button>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}

/**
 * Name, student number, … are edited only here (never inside a memory entry): stored encrypted, and from then on masked
 * wherever they appear. Every field may stay empty.
 */
function IdentitySection({ onChange }: { onChange: () => void }) {
  const c = useCopy()
  const { locale } = useLocale()
  const [fields, setFields] = useState<IdentityField[] | null>(null)
  const [draft, setDraft] = useState<Record<string, string | Record<string, string>>>({})
  const [busy, setBusy] = useState(false)
  const [newLabel, setNewLabel] = useState('')
  const [newValue, setNewValue] = useState('')
  const [newIsName, setNewIsName] = useState(false)
  useEffect(() => { void window.tomo.identities().then((f) => { setFields(f); setDraft(Object.fromEntries(f.map((x) => [x.id, x.value]))) }) }, [])
  if (!fields) return null
  const alias: Record<string, string> = { name: c('Name (kanji or romaji)', '姓名（汉字或罗马字）', '氏名（漢字・ローマ字）'), furigana: c('Furigana', 'フリガナ', 'フリガナ') }
  const changed = fields.filter((f) => JSON.stringify(draft[f.id]) !== JSON.stringify(f.value))
  const save = async () => {
    setBusy(true)
    try {
      for (const f of changed) await window.tomo.setIdentity(f.id, draft[f.id]!)
      setFields(await window.tomo.identities())
      onChange()
    } finally { setBusy(false) }
  }
  const addDetail = async () => {
    setBusy(true)
    try {
      await window.tomo.addPersonal(newLabel, newValue, newIsName)
      setNewLabel(''); setNewValue(''); setNewIsName(false)
      const f = await window.tomo.identities()
      setFields(f); setDraft(Object.fromEntries(f.map((x) => [x.id, x.value])))
      onChange()
    } finally { setBusy(false) }
  }
  return (
    <section className="settings-section" data-testid="identity">
      <h2>{c('Personal details Tomo hides', 'Tomo 替你遮盖的个人信息', 'Tomo が隠す個人情報')}</h2>
      <p className="identity-note">{c('Kept encrypted on this computer and replaced before anything reaches the AI. Change them only here. Add anything else that could identify you (school mail, phone, residence card number …).', '加密保存在这台电脑上，交给 AI 之前一律替换掉，只能在这里修改。其他能认出你的信息（学校邮箱、电话、在留卡号码……）也可以加进来。', 'このコンピューターに暗号化して保存し、AI に届く前に必ず置き換えます。変更はここでだけ行えます。あなたを特定できるほかの情報（学校のメール、電話番号、在留カード番号など）も追加できます。')}</p>
      {fields.map((f) => (
        <div className="setting-row identity-row" key={f.id} data-testid={`identity-${f.id}`}>
          <div><strong>{f.label[locale]}</strong></div>
          <div className="identity-inputs">
            {f.aliases ? f.aliases.map((a) => (
              <input key={a} className="catalog-search-input" data-testid={`identity-${f.id}-${a}`} aria-label={alias[a]} placeholder={alias[a]} value={(draft[f.id] as Record<string, string>)?.[a] ?? ''}
                onChange={(e) => setDraft((d) => ({ ...d, [f.id]: { ...(d[f.id] as Record<string, string>), [a]: e.target.value } }))} />
            )) : (
              <input className="catalog-search-input" data-testid={`identity-${f.id}`} aria-label={f.label[locale]} value={(draft[f.id] as string) ?? ''} onChange={(e) => setDraft((d) => ({ ...d, [f.id]: e.target.value }))} />
            )}
          </div>
        </div>
      ))}
      <div className="setting-row identity-actions">
        <button className="primary" data-testid="identity-save" disabled={!changed.length || busy} onClick={() => void save()}>{c('Save', '保存', '保存')}</button>
      </div>
      <div className="setting-row identity-row identity-add" data-testid="identity-add">
        <div><strong>{c('Add a detail', '添加个人信息', '情報を追加')}</strong></div>
        <div className="identity-inputs">
          <input className="catalog-search-input" data-testid="identity-add-label" placeholder={c('What it is (school mail)', '名称（学校邮箱）', '名前（学校のメール）')} value={newLabel} onChange={(e) => setNewLabel(e.target.value)} />
          <input className="catalog-search-input" data-testid="identity-add-value" placeholder={c('Value', '内容', '内容')} value={newValue} autoComplete="off" spellCheck={false} onChange={(e) => setNewValue(e.target.value)} />
        </div>
        <label className="private-add-name"><input type="checkbox" checked={newIsName} onChange={(e) => setNewIsName(e.target.checked)} /> {c('a name', '人名', '人名')}</label>
        <button className="secondary" data-testid="identity-add-save" disabled={!newLabel.trim() || !newValue.trim() || busy} onClick={() => void addDetail()}>{c('Add', '添加', '追加')}</button>
      </div>
    </section>
  )
}

function MemorySection({ title, target, entries, values, onSave, fromSetup = [] }: {
  title: string; target: MemoryTarget; entries: string[] | null; values: Record<string, string>; onSave: (t: MemoryTarget, e: string[]) => Promise<void>
  /** entries the first-run questions wrote: marked so the student sees where they came from */
  fromSetup?: string[]
}) {
  const c = useCopy()
  const tokens = useTokens()
  const [editing, setEditing] = useState<number | null>(null)
  const [draft, setDraft] = useState('')
  const replace = (i: number, text: string | null) => {
    const next = [...(entries ?? [])]
    if (text === null) next.splice(i, 1)
    else next[i] = text
    setEditing(null)
    void onSave(target, next)
  }
  return (
    <section className="settings-section" data-testid={`memory-${target}`}>
      <h2>{title}</h2>
      {entries === null ? <div className="setting-row"><span className="spinner" /></div> : entries.length === 0 ? (
        <div className="setting-row"><div><span>{c('Nothing yet.', '还没有内容。', 'まだありません。')}</span></div></div>
      ) : entries.map((e, i) => (
        <div className="setting-row" key={`${i}-${e}`} data-testid="memory-entry">
          {editing === i ? (
            <>
              <div className="memory-edit-box">
                <textarea className="catalog-search-input memory-edit" data-testid="memory-edit" value={draft} autoFocus onChange={(ev) => setDraft(ev.target.value)} />
                {/* the line is always there (hidden when not needed): typing never moves the row */}
                {(
                  <p className="hatch-note" data-testid={tokens.lost(e, draft).length > 0 ? 'memory-token-lost' : undefined} style={{ visibility: tokens.lost(e, draft).length > 0 ? 'visible' : 'hidden' }}>{c('To change a hidden detail (name, student number, …), use "Personal details Tomo hides" above, so Tomo keeps hiding it.', '要修改被遮盖的信息（姓名、学号等），请在上方的"Tomo 替你遮盖的个人信息"里修改，这样 Tomo 才能继续替你遮盖。', '隠している情報（氏名、学籍番号など）を変えるときは、上の「Tomo が隠す個人情報」で変更してください。Tomo が引き続き隠せるようにするためです。')}</p>
                )}
              </div>
              <div className="row-actions">
                <button className="secondary" onClick={() => setEditing(null)}>{c('Cancel', '取消', 'キャンセル')}</button>
                <button className="primary" data-testid="memory-save" disabled={!draft.trim()} onClick={() => replace(i, tokens.fromDraft(draft, [...e.matchAll(/\{\{([A-Z_][A-Z0-9_]*)\}\}/g)].map((m) => m[1]!)))}>{c('Save', '保存', '保存')}</button>
              </div>
            </>
          ) : (
            <>
              <div><strong>{unmask(e, values)}</strong></div>
              {fromSetup.includes(e) && <span className="tag-v2" data-testid="from-setup-tag">{c('From first-run setup', '来自初始化', '初期設定より')}</span>}
              {e.includes('{{') && <span className="tag-v2" data-testid="masked-tag" title={`${c('Saved as', '保存为', '保存形式')}: ${e}`}><Icon name="lock" size={12} />{c('Masked', '已遮蔽', 'マスク済み')}</span>}
              <div className="row-actions">
                <button className="secondary" data-testid="memory-edit-open" onClick={() => { setDraft(tokens.toDraft(e)); setEditing(i) }}>{c('Edit', '修改', '編集')}</button>
                <button className="secondary" data-testid="memory-delete" onClick={() => replace(i, null)}>{c('Delete', '删除', '削除')}</button>
              </div>
            </>
          )}
        </div>
      ))}
    </section>
  )
}

const DATE_LOCALE = { en: 'en-US', zh: 'zh-CN', ja: 'ja-JP' } as const

/**
 * What the pack's skills kept from its personal-data systems (src/shared/records.ts): school-agnostic, each record
 * names its system, period, read date and the date it is used until. Hidden when the pack keeps nothing.
 */
function RecordsSection({ values, keepsRecords }: { values: Record<string, string>; keepsRecords: boolean }) {
  const c = useCopy()
  const { locale } = useLocale()
  const [records, setRecords] = useState<KeptRecordView[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const load = () => void window.tomo.keptRecords().then(setRecords)
  useEffect(load, [])
  if (records === null || (!records.length && !keepsRecords)) return null
  const day = (iso: string, opts: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleDateString(DATE_LOCALE[locale], opts)
  // "used until" is the day before the record expires (it stops being used at the start of expiresAt)
  const until = (iso: string) => day(new Date(new Date(iso).getTime() - 1).toISOString(), { year: 'numeric', month: 'short', day: 'numeric' })
  return (
    <section className="settings-section" data-testid="kept-records">
      <h2>{c('Saved from school systems', '从学校系统保存的资料', '学校のシステムから保存した情報')}</h2>
      <p className="identity-note records-note">{c('What Tomo read in your school’s systems and kept encrypted on this computer, so it does not have to sign in every time. Each item is used until the date shown, then deleted.', 'Tomo 从学校系统读到并加密保存在这台电脑上的资料，这样不用每次都重新登录。每条资料只用到所示日期，之后自动删除。', 'Tomo が学校のシステムで読み取り、このコンピューターに暗号化して保存した情報です。毎回サインインしなくて済むようにしています。それぞれ表示の日付まで使い、その後削除します。')}</p>
      <div className="records-list">
        {records.map((r) => (
          <article className="record-card" key={r.id} data-testid="kept-record">
            <div className="record-head">
              <span className="record-icon"><Icon name="lock" size={15} /></span>
              <div className="record-title">
                <h3 lang="ja">{r.label ? pick(r.label, locale) : r.kind}</h3>
                {/* each part stays on one line; the line breaks only between parts */}
                <span className="record-meta">
                  {[r.system, r.period, c(`read ${day(r.readAt, { month: 'short', day: 'numeric' })}`, `${day(r.readAt, { month: 'short', day: 'numeric' })} 读取`, `${day(r.readAt, { month: 'short', day: 'numeric' })}に読み取り`),
                    c(`used until ${until(r.expiresAt)}`, `使用至 ${until(r.expiresAt)}`, `${until(r.expiresAt)}まで使用`)].map((part, i) => (
                    <span key={i} lang={i === 1 ? 'ja' : undefined}>{i > 0 && ' · '}{part}</span>
                  ))}
                </span>
              </div>
              <div className="record-actions">
                <button className="secondary" data-testid="kept-record-view" onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? c('Hide', '收起', '閉じる') : c('View', '查看', '表示')}</button>
                <button className="secondary" data-testid="kept-record-again" disabled={r.again} onClick={() => void window.tomo.readRecordAgain(r.id).then(load)}>
                  {r.again ? c('Read again next time', '下次使用时重新读取', '次回読み取り直します') : c('Read again', '重新读取', '読み取り直す')}
                </button>
                <button className="secondary" data-testid="kept-record-delete" onClick={() => void window.tomo.deleteRecord(r.id).then(load)}>{c('Delete', '删除', '削除')}</button>
              </div>
            </div>
            {open === r.id && (
              <div className="record-body" lang="ja" data-testid="kept-record-body">
                {r.blocks.map((b, i) =>
                  b.type === 'fields' ? (
                    <dl className="record-fields" key={i}>{b.items.map(([k, v], j) => <div key={j}><dt>{unmask(k, values)}</dt><dd>{unmask(v, values)}</dd></div>)}</dl>
                  ) : b.type === 'table' ? (
                    <div className="record-block" key={i}>
                      {b.title && <h4>{unmask(b.title, values)}</h4>}
                      <table className="record-table">
                        <thead><tr>{b.columns.map((h, j) => <th key={j}>{unmask(h, values)}</th>)}</tr></thead>
                        <tbody>{b.rows.map((row, j) => <tr key={j}>{row.map((v, k) => <td key={k}>{unmask(v, values)}</td>)}</tr>)}</tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="record-text" key={i}>{unmask(b.text, values)}</p>
                  ),
                )}
              </div>
            )}
          </article>
        ))}
        {!records.length && <p className="records-empty identity-note" data-testid="kept-records-empty">{c('Nothing saved. Tomo reads the pages again when you ask.', '没有保存的资料。你提问时 Tomo 会重新读取。', '保存している情報はありません。質問されたときに読み取ります。')}</p>}
      </div>
    </section>
  )
}
