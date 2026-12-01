// Approvals paused (Settings → Approvals or the approval dialog after a burst): how long is left, and the note above
// the message box. The main process answers Hermes' approval requests while paused (controller onServerRequest).
import { useEffect, useState } from 'react'
import type { AppState } from '@shared/ipc'
import { useCopy } from './i18n'
import { Icon } from './ui/Icon'

/** Re-renders every 15 s so "23 min left" counts down; an expired pause shows as not paused. */
export function useApprovalPause(state: AppState): { paused: boolean; leftMin: number | null } {
  const until = state.approvals.pausedUntil
  // the clock is read when the pause changes (a pause set just now shows "30 min", not 31) and every 15 s after
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t0 = window.setTimeout(() => setNow(Date.now()), 0)
    const t = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => { window.clearTimeout(t0); window.clearInterval(t) }
  }, [until])
  if (until === 'forever') return { paused: true, leftMin: null }
  if (typeof until === 'number' && until > now) return { paused: true, leftMin: Math.ceil((until - now) / 60_000) }
  return { paused: false, leftMin: null }
}

export function usePauseLeft(): (leftMin: number | null) => string {
  const c = useCopy()
  return (leftMin) => {
    if (leftMin === null) return c('until you turn them on', '直到你重新开启', '再開するまで')
    if (leftMin >= 120) { const h = Math.round(leftMin / 60); return c(`${h} h left`, `还剩 ${h} 小时`, `残り ${h} 時間`) }
    return c(`${leftMin} min left`, `还剩 ${leftMin} 分钟`, `残り ${leftMin} 分`)
  }
}

export function useEscape(onEscape: () => void): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onEscape() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onEscape])
}

/** Above the message box while approvals are paused: how long, and turn them on again in one click. */
export function PauseNote({ state, refresh }: { state: AppState; refresh: () => Promise<unknown> }) {
  const c = useCopy()
  const { paused, leftMin } = useApprovalPause(state)
  const left = usePauseLeft()
  if (!paused) return null
  return (
    <div className="pause-note" role="status" data-testid="pause-note">
      <Icon name="clock" size={13} />
      <span>{c('Approvals paused', '审批已暂停', '承認を一時停止中')} · {left(leftMin)}</span>
      <button className="link-button inline" data-testid="pause-note-resume" onClick={() => void window.tomo.pauseApprovals(null).then(refresh)}>{c('Turn on', '重新开启', '再開')}</button>
    </div>
  )
}
