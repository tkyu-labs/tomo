import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AppState, EngineRequest, MigrationState, Prefs, SessionRow, UpdateStatus } from '@shared/ipc'
import { pick } from '@shared/pack/types'
import { StreamUnmasker } from '@shared/privacy/masker'
import { applyEvent, Chat, historyToMessages, type ChatSession } from './chat/Chat'
import { RequestDialog } from './chat/RequestDialog'
import { PauseNote } from './approvals'
import { withAttachments, type Attachment } from '@shared/attachments'
import { htmlLang, LocaleContext, type Locale } from './i18n'
import { Memory } from './settings/Memory'
import { ModelUsagePage } from './settings/ModelUsagePage'
import { Settings } from './settings/Settings'
import { MigrationScreen } from './setup/Migration'
import { EngineSetupScreen } from './setup/EngineSetup'
import { UnlockScreen } from './setup/Portable'
import { Setup } from './setup/Setup'
import { Sidebar, type ChatActions, type View } from './Sidebar'
import { PackOverview, TopicPage } from './PackPages'
import { Banner, bannerKey, type BannerNotice } from './ui/Banner'
import { ScaleRoot } from './ui/scale'

const APP_NAME = 'Tomo（伴）'

export function App() {
  const [state, setState] = useState<AppState | null>(null)
  const [locale, setLocaleState] = useState<Locale>('en')
  const [view, setView] = useState<View>({ kind: 'chat' })
  const [sessions, setSessions] = useState<Record<string, ChatSession>>({})
  const [rows, setRows] = useState<SessionRow[]>([])
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)
  useEffect(() => { void window.tomo.updateStatus().then(setUpdate); return window.tomo.onUpdateStatus(setUpdate) }, [])
  const [packReview, setPackReview] = useState(false)
  const [values, setValues] = useState<Record<string, string>>({})
  const [requests, setRequests] = useState<EngineRequest[]>([])
  const unmaskers = useRef(new Map<string, StreamUnmasker>())
  const valuesRef = useRef(values)
  valuesRef.current = values

  const refresh = useCallback(async () => {
    const s = await window.tomo.getState()
    setState(s)
    return s
  }, [])

  // initial load: main's default is the OS language until the student picks one
  useEffect(() => {
    void refresh().then((s) => setLocaleState(s.prefs.locale))
  }, [refresh])

  const setLocale = useCallback((l: Locale) => {
    setLocaleState(l)
    void window.tomo.setPrefs({ locale: l })
  }, [])
  // "The AI engine is ready" stays for a moment, then the chat
  const refreshSoon = useCallback(() => { setTimeout(() => void refresh(), 1200) }, [refresh])
  const setPrefs = useCallback(async (p: Partial<Prefs>) => {
    await window.tomo.setPrefs(p)
    await refresh()
  }, [refresh])

  useEffect(() => { document.documentElement.lang = htmlLang(locale) }, [locale])
  useEffect(() => { void window.tomo.appInfo().then((i) => { document.documentElement.dataset.platform = i.platform }) }, [])
  useEffect(() => { if (state) document.documentElement.dataset.theme = state.prefs.theme }, [state])

  const ready = state?.setupDone && state.engine.state === 'ready'
  const loadRows = useCallback(() => { void window.tomo.listSessions().then(setRows).catch(() => undefined) }, [])
  useEffect(() => {
    if (!ready) return
    void window.tomo.displayValues().then(setValues)
    loadRows()
  }, [ready, loadRows])

  useEffect(() => window.tomo.onEngineState(() => void refresh()), [refresh])
  useEffect(() => window.tomo.onPackUpdate(() => void refresh()), [refresh])
  // the migration after an update: live progress; the chat opens when it is done
  const [migration, setMigration] = useState<MigrationState | null>(null)
  useEffect(() => window.tomo.onMigration((m) => {
    // finished: show "Update finished" for a moment, then the chat
    if (!m.active && m.tasks.start === 'done' && !m.error) {
      setMigration({ ...m, active: true })
      setTimeout(() => { setMigration(m); void refresh() }, 1200)
    } else {
      setMigration(m)
      if (!m.active) void refresh()
    }
  }), [refresh])
  useEffect(() => window.tomo.onNavigate((page) => setView({ kind: page })), [])
  useEffect(() => window.tomo.onEngineRequest((r) => setRequests((q) => [...q, r])), [])
  useEffect(() => window.tomo.onChatEvent((sessionId, e) => {
    let u = unmaskers.current.get(sessionId)
    if (!u) { u = new StreamUnmasker(valuesRef.current); unmaskers.current.set(sessionId, u) }
    const unm = u
    setSessions((all) => {
      const s = all[sessionId] ?? { id: sessionId, title: '', messages: [], busy: true, loaded: true }
      return { ...all, [sessionId]: applyEvent(s, e, unm, valuesRef.current) }
    })
    if (e.kind === 'complete' || e.kind === 'title') { unmaskers.current.delete(sessionId); if (e.kind === 'title') loadRows() }
  }), [loadRows])

  // open a stored chat: load its history once
  useEffect(() => {
    if (view.kind !== 'chat' || !view.sessionId || sessions[view.sessionId]?.loaded) return
    const id = view.sessionId
    void window.tomo.history(id).then((msgs) => {
      const row = rows.find((r) => r.id === id)
      setSessions((all) => ({
        ...all,
        [id]: {
          id, title: row?.title ?? '', busy: false, loaded: true,
          messages: historyToMessages(msgs),
        },
      }))
    })
  }, [view, sessions, rows])

  const current = view.kind === 'chat' && view.sessionId ? sessions[view.sessionId] : undefined

  // window title: "{chat} — Tomo（伴）" (macOS) / "{chat} - Tomo（伴）" (Windows), plain app name otherwise
  useEffect(() => {
    const sep = navigator.userAgent.includes('Windows') ? ' - ' : ' — '
    const t = current?.title
    document.title = t ? `${t}${sep}${APP_NAME}` : APP_NAME
  }, [current?.title])

  const send = async (text: string, topic?: string, attachments: Attachment[] = []) => {
    let id = view.kind === 'chat' ? view.sessionId : undefined
    if (!id) {
      id = await window.tomo.createSession()
      setView({ kind: 'chat', sessionId: id, topicId: view.kind === 'chat' ? view.topicId : undefined })
    }
    const sid = id
    unmaskers.current.set(sid, new StreamUnmasker(valuesRef.current))
    setSessions((all) => {
      const s = all[sid] ?? { id: sid, title: '', messages: [], busy: false, loaded: true }
      return { ...all, [sid]: { ...s, busy: true, messages: [...s.messages, { role: 'user', text: withAttachments(text, attachments) }, { role: 'assistant', text: '', tools: [], streaming: true }] } }
    })
    try {
      await window.tomo.send(sid, text, topic, attachments)
      loadRows()
    } catch (e) {
      setSessions((all) => ({ ...all, [sid]: { ...all[sid]!, busy: false, messages: [...all[sid]!.messages, { role: 'error', text: e instanceof Error ? e.message : String(e) }] } }))
    }
  }

  // The slash menu (allowlist in main). A skill question shows like a message with the skill's name; "answer again"
  // drops the last answer first; "undo" reloads the chat (Hermes rewound it). Notes and failures come back to the chat
  // (in the student's language) through addNote.
  const command = async (name: string, arg: string, skillTitle?: string) => {
    let id = view.kind === 'chat' ? view.sessionId : undefined
    if (!id) {
      id = await window.tomo.createSession()
      setView({ kind: 'chat', sessionId: id, topicId: view.kind === 'chat' ? view.topicId : undefined })
    }
    const sid = id
    const placeholder = { role: 'assistant' as const, text: '', tools: [], streaming: true }
    const before = sessions[sid]
    const asks = !!skillTitle || (name === 'steer' && !before?.busy)
    unmaskers.current.set(sid, new StreamUnmasker(valuesRef.current))
    setSessions((all) => {
      const s = all[sid] ?? { id: sid, title: '', messages: [], busy: false, loaded: true }
      if (asks) return { ...all, [sid]: { ...s, busy: true, messages: [...s.messages, { role: 'user', text: arg, ...(skillTitle ? { skill: name } : {}) }, placeholder] } }
      if (name === 'retry') {
        const lastUser = s.messages.map((m) => m.role).lastIndexOf('user')
        return { ...all, [sid]: { ...s, busy: true, messages: [...s.messages.slice(0, lastUser + 1), placeholder] } }
      }
      return all
    })
    const settle = () => setSessions((all) => {
      const s = all[sid]
      if (!s) return all
      const msgs = s.messages.filter((m) => !(m.role === 'assistant' && m.streaming && !m.text && !m.tools.length))
      return { ...all, [sid]: { ...s, busy: false, messages: msgs } }
    })
    try {
      const r = await window.tomo.command(sid, name, arg)
      if (r.kind === 'prefill') setSessions((all) => ({ ...all, [sid]: { ...(all[sid] ?? { id: sid, title: '' }), busy: false, loaded: false, messages: [] } }))
      if (r.kind === 'note') settle()
      loadRows()
      return r
    } catch (e) {
      settle()
      throw e
    }
  }
  const addNote = (text: string) => {
    const sid = view.kind === 'chat' ? view.sessionId : undefined
    if (!sid) return
    setSessions((all) => (all[sid] ? { ...all, [sid]: { ...all[sid]!, messages: [...all[sid]!.messages, { role: 'note', text }] } } : all))
  }

  // Recent chats' menu. Rename also updates the open chat's title (live titles win over the list's).
  const chatActions: ChatActions = {
    rename: (id, title) => {
      setSessions((all) => (all[id] ? { ...all, [id]: { ...all[id]!, title } } : all))
      void window.tomo.renameSession(id, title).catch(() => undefined).finally(loadRows)
    },
    pin: (id, pinned) => { void window.tomo.pinSession(id, pinned).finally(loadRows) },
    remove: (id) => {
      void window.tomo.deleteSession(id).catch(() => undefined).finally(() => {
        setSessions((all) => { const rest = { ...all }; delete rest[id]; return rest })
        unmaskers.current.delete(id)
        // the open chat was deleted: a new chat
        setView((v) => (v.kind === 'chat' && v.sessionId === id ? { kind: 'chat' } : v))
        loadRows()
      })
    },
  }

  // a question from a pack page: a new chat with it in the message box (the student sends it, maybe changed)
  const asked = useRef(0)
  const ask = (text: string, topicId?: string) => setView({ kind: 'chat', draft: text, topicId, n: ++asked.current })

  const titles = useMemo(() => Object.fromEntries(Object.values(sessions).filter((s) => s.title).map((s) => [s.id, s.title])), [sessions])

  // one banner at a time: a ready app update first, then a pack update waiting for review, then pack news
  const pu = state?.packUpdate
  const packName = state?.pack ? pick(state.pack.manifest.name, locale) : ''
  const notice: BannerNotice | null =
    update?.state === 'ready' && update.available ? { kind: 'app-ready', version: update.available }
      : update?.state === 'portable-available' && update.available ? { kind: 'app-portable', version: update.available }
      : pu?.available && state?.pack ? { kind: pu.available.addedAccess.length ? 'pack-review' : 'pack-available', name: packName, version: pu.available.version }
        : pu?.installed && state?.pack ? { kind: 'pack-updated', name: packName, version: pu.installed.version }
          : null
  const onBanner = () => {
    if (!notice) return
    if (notice.kind === 'app-ready' || notice.kind === 'app-portable') return void window.tomo.installUpdate()
    if (notice.kind === 'pack-available') return void window.tomo.installPackUpdate().then(refresh)
    setDismissed(bannerKey(notice))
    setView({ kind: 'settings' })
    if (notice.kind === 'pack-review') setPackReview(true)
  }

  if (!state) return null
  return (
    <LocaleContext.Provider value={{ locale, setLocale }}>
      <ScaleRoot scale={state.prefs.uiScale}>
        {(migration ?? state.migration).active ? (
          <MigrationScreen m={migration ?? state.migration} />
        ) : state.portable.enabled && state.portable.hasPassword && !state.portable.unlocked ? (
          <UnlockScreen onUnlocked={() => void refresh()} />
        ) : !state.setupDone || state.hatchPending ? (
          <Setup state={state} refresh={refresh} onDone={() => void refresh()} />
        ) : !state.engine.installed ? (
          // after setup, an engine that is still being installed has its own screen (the chat opens when it is done)
          <EngineSetupScreen initial={state.engine.progress} onDone={refreshSoon} />
        ) : (
          <div className="app-shell page-mode">
            <Sidebar view={view} onView={setView} pack={state.pack} sessions={rows} titles={titles} actions={chatActions} />
            <div className="main-column">
            {notice && bannerKey(notice) !== dismissed && <Banner notice={notice} onAction={onBanner} onDismiss={() => setDismissed(bannerKey(notice))} />}
            {view.kind === 'settings' ? (
              <Settings state={state} refresh={refresh} onPrefs={(p) => void setPrefs(p)} packReview={packReview} onPackReview={setPackReview} onOpenModel={() => setView({ kind: 'model' })} />
            ) : view.kind === 'model' ? (
              <ModelUsagePage state={state} refresh={refresh} onBack={() => setView({ kind: 'settings' })} />
            ) : view.kind === 'overview' ? (
              <PackOverview pack={state.pack} onAsk={ask} />
            ) : view.kind === 'topic' ? (
              <TopicPage key={view.topicId} pack={state.pack} topicId={view.topicId} values={values} onAsk={ask} />
            ) : view.kind === 'memory' ? (
              <Memory values={values} keepsRecords={!!state.pack?.manifest.permissions.records?.length} onIdentityChange={() => void window.tomo.displayValues().then(setValues)} />
            ) : (
              <Chat
                key={view.sessionId ?? `new-${view.topicId ?? ''}-${view.n ?? 0}`}
                draft={view.draft}
                session={current}
                topicId={view.topicId}
                pack={state.pack}
                engine={state.engine}
                values={values}
                onSend={(t, topic, files) => void send(t, topic, files)}
                onStop={() => view.sessionId && void window.tomo.interrupt(view.sessionId)}
                modelLabel={state.provider?.model ?? ''}
                onOpenModel={() => setView({ kind: 'model' })}
                notice={<PauseNote state={state} refresh={refresh} />}
                files={state.files}
                onFiles={(change) => window.tomo.setFiles(change).then(refresh)}
                onCommand={command}
                onNote={addNote}
              />
            )}
            </div>
          </div>
        )}
        {requests[0] && <RequestDialog request={requests[0]} values={values} pack={state.pack} onDone={() => { setRequests((q) => q.slice(1)); void refresh() }} />}
      </ScaleRoot>
    </LocaleContext.Provider>
  )
}
