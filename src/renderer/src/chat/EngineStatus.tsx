// The chat while the AI engine is not ready (after setup): never a dead input without a word. (An engine that is
// still being installed has its own screen: ../setup/EngineSetup.tsx.) Starting shows that it is on its way and, past
// a minute, that it is slower than usual; failed says so plainly. Slow and failed offer Try again and Copy diagnostics. Memory,
// Settings and the school pack stay usable meanwhile; only asking waits.
import { useEffect, useState } from 'react'
import type { AppState, EngineProgress } from '@shared/ipc'
import { useCopy } from '../i18n'
import { Icon } from '../ui/Icon'

export type EngineStatusKind = 'ready' | 'starting' | 'slow' | 'failed'
const SLOW_AFTER_MS = 60_000

/** What the chat shows for the engine, with live install progress and the "slower than usual" timer. */
export function useEngineStatus(engine: AppState['engine']): { kind: EngineStatusKind; progress?: EngineProgress } {
  const [live, setLive] = useState<EngineProgress | undefined>()
  // "slower than usual": a timer per state (and error), so a new state starts counting again
  const key = `${engine.state}|${engine.error ?? ''}`
  const [slowFor, setSlowFor] = useState<string | null>(null)
  useEffect(() => window.tomo.onEngineProgress(setLive), [])
  useEffect(() => {
    if (engine.state === 'ready') return
    const t = setTimeout(() => setSlowFor(key), SLOW_AFTER_MS)
    return () => clearTimeout(t)
  }, [key, engine.state])
  const progress = live ?? engine.progress
  return { kind: engineStatusKind(engine, progress, slowFor === key), progress }
}

/** The rule (pure, unit-tested): failed before starting; slow only after a minute of starting. */
export function engineStatusKind(engine: Pick<AppState['engine'], 'state' | 'installed' | 'error'>, progress: EngineProgress | undefined, slow: boolean): EngineStatusKind {
  if (engine.state === 'ready') return 'ready'
  if (engine.error || progress?.stage === 'error') return 'failed'
  return slow ? 'slow' : 'starting'
}

export function EngineStatus({ kind }: { kind: Exclude<EngineStatusKind, 'ready'> }) {
  const c = useCopy()
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const copy = {
    starting: {
      title: c('Starting the AI engine…', '正在启动 AI 引擎…', 'AI エンジンを起動しています…'),
      text: c('This usually takes a few seconds.', '通常只需要几秒钟。', '通常は数秒で終わります。'),
    },
    slow: {
      title: c('The AI engine is taking longer than usual', 'AI 引擎启动得比平时慢', 'AI エンジンの起動にいつもより時間がかかっています'),
      text: c('Tomo keeps trying. If it stays like this, try again, or copy the diagnostics and send them to us.', 'Tomo 还在继续尝试。如果一直这样，可以重试，或者复制诊断信息发给我们。', 'Tomo は続けて試しています。このままなら再試行するか、診断情報をコピーして送ってください。'),
    },
    failed: {
      title: c('The AI engine did not start', 'AI 引擎没有启动', 'AI エンジンが起動しませんでした'),
      text: c('Nothing was lost. Try again; if it still does not start, copy the diagnostics and send them to us.', '没有丢失任何内容。请重试；如果还是不行，复制诊断信息发给我们。', 'データは失われていません。再試行してください。それでも起動しない場合は、診断情報をコピーして送ってください。'),
    },
  }[kind]
  const retry = async () => {
    setBusy(true)
    try { await window.tomo.restartEngine() } catch { /* the state says what happened */ } finally { setBusy(false) }
  }
  const copyDiagnostics = async () => {
    await navigator.clipboard.writeText(await window.tomo.diagnostics())
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }
  return (
    <div className="engine-status" role="status" data-status={kind} data-testid="engine-status">
      <div className="engine-status-head">
        {kind === 'failed' ? <Icon name="info" size={18} /> : <span className="spinner" />}
        <strong>{copy.title}</strong>
      </div>
      <p>{copy.text}</p>
      {(kind === 'slow' || kind === 'failed') && (
        <div className="engine-status-actions">
          <button className="secondary" data-testid="engine-diagnostics" onClick={() => void copyDiagnostics()}>
            {copied ? c('Copied', '已复制', 'コピーしました') : c('Copy diagnostics', '复制诊断信息', '診断情報をコピー')}
          </button>
          <button className="primary" data-testid="engine-retry" disabled={busy} onClick={() => void retry()}>{c('Try again', '重试', '再試行')}</button>
        </div>
      )}
    </div>
  )
}
