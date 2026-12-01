import { useCallback, useEffect, useRef, useState } from 'react'
import type { PackSummary, SessionRow } from '@shared/ipc'
import { pick } from '@shared/pack/types'
import { useCopy, useLocale } from './i18n'
import { Icon, isIconName } from './ui/Icon'

// chat: `draft` (+ `n`, so each one is a new chat) is a question from a pack page put into the message box;
// `topicId` says which quick topic it came from (its greeting)
export type View = { kind: 'chat'; sessionId?: string; topicId?: string; draft?: string; n?: number } | { kind: 'settings' } | { kind: 'model' } | { kind: 'memory' }
  | { kind: 'overview' } | { kind: 'topic'; topicId: string }

export interface ChatActions {
  rename(id: string, title: string): void
  pin(id: string, pinned: boolean): void
  remove(id: string): void
}

export function Sidebar({ view, onView, pack, sessions, titles, actions }: {
  view: View
  onView: (v: View) => void
  pack?: PackSummary
  sessions: SessionRow[]
  titles: Record<string, string>
  actions: ChatActions
}) {
  const c = useCopy()
  const { locale } = useLocale()
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  useEffect(() => { if (searchOpen) searchRef.current?.focus() }, [searchOpen])
  const title = (s: SessionRow) => titles[s.id] || s.title || c('New chat', '新对话', '新しいチャット')
  const q = query.trim().toLowerCase()
  const visible = q ? sessions.filter((s) => title(s).toLowerCase().includes(q)) : sessions
  // only topics with a status card (a kept record) get an entry; every question is in the pack overview
  const topics = (pack?.manifest.ui?.quick_topics ?? []).filter((t) => t.record)
  const hasOverview = !!(pack?.manifest.skills?.length)
  // a recent chat's menu (right-click or its "⋯"), inline rename, delete confirmation
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<SessionRow | null>(null)
  const openMenu = (id: string, x: number, y: number) => setMenu({ id, x: Math.min(x, window.innerWidth - 190), y: Math.min(y, window.innerHeight - 120) })
  const finishRename = (s: SessionRow, value: string) => {
    setRenaming(null)
    if (value.trim() && value.trim() !== title(s)) actions.rename(s.id, value.trim())
  }
  // stable: the sidebar re-renders with every chat event, the menu's listeners stay
  const closeMenu = useCallback(() => setMenu(null), [setMenu])
  const menuRow = menu ? sessions.find((s) => s.id === menu.id) : undefined

  return (
    <aside className="sidebar" aria-label={c('Sidebar', '侧栏', 'サイドバー')} data-testid="sidebar">
      <div className="sidebar-head">
        <div className="brand">
          <div className="brand-mark">伴</div>
          <div className="sidebar-text">
            <strong>Tomo</strong>
            <span lang={pack ? 'ja' : undefined}>{pack ? pack.manifest.school.short : c('No school pack', '未启用学校包', 'パック未接続')}</span>
          </div>
        </div>
      </div>
      <nav className="sidebar-group" aria-label={c('Main', '主要', 'メイン')}>
        <button className="nav-item new-chat" data-testid="new-chat" onClick={() => onView({ kind: 'chat' })}>
          <Icon name="plus" />
          <span className="nav-item-label">{c('New chat', '新对话', '新しいチャット')}</span>
        </button>
        <button className={`nav-item ${view.kind === 'memory' ? 'current' : ''}`} onClick={() => onView({ kind: 'memory' })}>
          <Icon name="eye" />
          <span className="nav-item-label">{c('About you', '关于你', 'あなたについて')}</span>
        </button>
        <button className={`nav-item ${view.kind === 'settings' || view.kind === 'model' ? 'current' : ''}`} data-testid="nav-settings" onClick={() => onView({ kind: 'settings' })}>
          <Icon name="settings" />
          <span className="nav-item-label">{c('Settings', '设置', '設定')}</span>
        </button>
      </nav>
      {(topics.length > 0 || hasOverview) && (
        <nav className="sidebar-group" aria-label="Quick topics" data-testid="quick-topics">
          <p className="nav-label sidebar-text">
            {c('Quick topics', '快捷主题', 'クイックトピック')}
            <span className="nav-label-origin" lang="ja">{pack!.manifest.school.short}</span>
          </p>
          {hasOverview && (
            <button className={`nav-item ${view.kind === 'overview' ? 'current' : ''}`} data-testid="nav-overview" onClick={() => onView({ kind: 'overview' })} title={c('What Tomo can do with this pack', '这个能力包能做什么', 'このパックでできること')}>
              <Icon name="box" />
              <span className="nav-item-label">{c('Pack overview', '能力包总览', 'パックの概要')}</span>
            </button>
          )}
          {topics.map((t) => (
            <button key={t.id} className={`nav-item ${view.kind === 'topic' && view.topicId === t.id ? 'current' : ''}`} onClick={() => onView({ kind: 'topic', topicId: t.id })}>
              <Icon name={isIconName(t.icon) ? t.icon : 'chat'} />
              <span className="nav-item-label">{pick(t.label, locale)}</span>
            </button>
          ))}
        </nav>
      )}
      <div className="conversation-area">
        {searchOpen ? (
          <div className="sidebar-search" role="search">
            <Icon name="search" size={13} />
            <input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={c('Search chats', '搜索对话', '会話を検索')} aria-label={c('Search chats', '搜索对话', '会話を検索')}
              onKeyDown={(e) => { if (e.key === 'Escape') { setQuery(''); setSearchOpen(false) } }} onBlur={() => { if (!query) setSearchOpen(false) }} />
          </div>
        ) : (
          <div className="section-heading">
            <span>{c('Recent chats', '最近对话', '最近の会話')}</span>
            <button onClick={() => setSearchOpen(true)} aria-label={c('Search chats', '搜索对话', '会話を検索')}><Icon name="search" size={14} /></button>
          </div>
        )}
        <div className="conversation-list" data-testid="conversation-list">
          {visible.map((s) => renaming === s.id ? (
            <div key={s.id} className="conversation conversation-renaming">
              <input className="conversation-rename" data-testid="chat-rename" defaultValue={title(s)} autoFocus onFocus={(e) => e.currentTarget.select()}
                aria-label={c('Chat name', '对话名称', '会話の名前')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
                  if (e.key === 'Escape') { e.currentTarget.value = title(s); e.currentTarget.blur() }
                }}
                onBlur={(e) => finishRename(s, e.currentTarget.value)} />
            </div>
          ) : (
            <div key={s.id} className={`conversation-row ${menu?.id === s.id ? 'menu-open' : ''}`} data-testid="chat-row"
              onContextMenu={(e) => { e.preventDefault(); openMenu(s.id, e.clientX, e.clientY) }}>
              <button className={`conversation ${view.kind === 'chat' && view.sessionId === s.id ? 'active' : ''}`} onClick={() => onView({ kind: 'chat', sessionId: s.id })}>
                <span>
                  <span className="conversation-title">{s.pinned && <Icon name="pin" size={11} />}{title(s)}</span>
                  {s.startedAt ? <small>{new Date(s.startedAt * 1000).toLocaleDateString(locale === 'zh' ? 'zh-CN' : locale)}</small> : null}
                </span>
              </button>
              <button className="conversation-more" data-testid="chat-more" aria-haspopup="menu" aria-expanded={menu?.id === s.id}
                aria-label={c('Chat actions', '对话操作', '会話の操作')} title={c('Rename, pin or delete', '重命名、置顶或删除', '名前の変更・ピン留め・削除')}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect()
                  if (menu?.id === s.id) setMenu(null)
                  else openMenu(s.id, r.left, r.bottom + 4)
                }}>
                <Icon name="more" size={14} />
              </button>
            </div>
          ))}
          {q && visible.length === 0 && <p className="sidebar-search-empty">{c(`No chats match “${query.trim()}”`, `没有找到与“${query.trim()}”相关的对话`, `「${query.trim()}」に一致する会話はありません`)}</p>}
        </div>
      </div>
      {menu && menuRow && (
        <ChatMenu x={menu.x} y={menu.y} pinned={!!menuRow.pinned} onClose={closeMenu}
          onRename={() => { setRenaming(menuRow.id); setMenu(null) }}
          onPin={() => { actions.pin(menuRow.id, !menuRow.pinned); setMenu(null) }}
          onDelete={() => { setDeleting(menuRow); setMenu(null) }} />
      )}
      {deleting && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setDeleting(null)} onKeyDown={(e) => { if (e.key === 'Escape') setDeleting(null) }}>
          <div className="modal" role="alertdialog" aria-modal="true" data-testid="chat-delete-dialog" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-icon"><Icon name="trash" size={22} /></div>
            <h2>{c('Delete this chat?', '删除这个对话？', 'この会話を削除しますか？')}</h2>
            <p className="modal-intro">{c(
              `“${title(deleting)}” and its answers are deleted from this computer. This cannot be undone.`,
              `“${title(deleting)}”及其中的回答会从这台电脑上删除，删除后无法恢复。`,
              `「${title(deleting)}」とその回答をこのコンピューターから削除します。元に戻せません。`,
            )}</p>
            <div className="modal-actions">
              <button className="secondary" autoFocus onClick={() => setDeleting(null)}>{c('Cancel', '取消', 'キャンセル')}</button>
              <button className="danger-button" data-testid="chat-delete-confirm" onClick={() => { actions.remove(deleting.id); setDeleting(null) }}>{c('Delete', '删除', '削除')}</button>
            </div>
          </div>
        </div>
      )}
    </aside>
  )
}

function ChatMenu({ x, y, pinned, onClose, onRename, onPin, onDelete }: {
  x: number; y: number; pinned: boolean; onClose: () => void; onRename: () => void; onPin: () => void; onDelete: () => void
}) {
  const c = useCopy()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector('button')?.focus()
    const shut = onClose
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) shut() }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') shut() }
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', esc)
    window.addEventListener('blur', shut)
    return () => { window.removeEventListener('mousedown', away); window.removeEventListener('keydown', esc); window.removeEventListener('blur', shut) }
  }, [onClose])
  return (
    <div className="language-menu chat-menu" role="menu" ref={ref} style={{ left: x, top: y }} data-testid="chat-menu">
      <button role="menuitem" data-testid="chat-menu-rename" onClick={onRename}><span className="menu-check"><Icon name="pen" size={12} /></span>{c('Rename', '重命名', '名前を変更')}</button>
      <button role="menuitem" data-testid="chat-menu-pin" onClick={onPin}><span className="menu-check"><Icon name="pin" size={12} /></span>{pinned ? c('Unpin', '取消置顶', 'ピン留めを外す') : c('Pin', '置顶', 'ピン留め')}</button>
      <div className="menu-separator" role="separator" />
      <button role="menuitem" className="menu-danger" data-testid="chat-menu-delete" onClick={onDelete}><span className="menu-check"><Icon name="trash" size={12} /></span>{c('Delete', '删除', '削除')}</button>
    </div>
  )
}
