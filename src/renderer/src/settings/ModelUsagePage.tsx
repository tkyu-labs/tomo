// Model & usage as its own page (as in the prototype): reached from Settings → Model & usage and from the model chip
// under the message box; "Settings" at the top goes back.
import { useState } from 'react'
import type { AppState } from '@shared/ipc'
import { useCopy } from '../i18n'
import { Icon } from '../ui/Icon'
import { ModelSettings } from './ModelSettings'

export function ModelUsagePage({ state, refresh, onBack }: { state: AppState; refresh: () => Promise<AppState>; onBack: () => void }) {
  const c = useCopy()
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const run = async (label: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(label)
    setNotice(null)
    try { await fn(); if (done) setNotice(done); await refresh() } catch (e) { setNotice(e instanceof Error ? e.message : String(e)) } finally { setBusy(null) }
  }
  return (
    <main className="standalone-page product-page" data-testid="model-page">
      <div className="page-back-row">
        <button className="page-back-btn" data-testid="model-page-back" onClick={onBack}>
          <Icon name="back" size={13} />
          {c('Settings', '设置', '設定')}
        </button>
      </div>
      <header className="page-header">
        <div>
          <span>AI</span>
          <h1>{c('Model & usage', '模型与用量', 'モデルと利用状況')}</h1>
          <p>{c('Choose the AI provider, model and how long it thinks before answering.', '选择 AI 服务、模型，以及回答前思考的深度。', 'AI サービスとモデル、回答前にどれだけ考えるかを選びます。')}</p>
        </div>
      </header>
      <div className="page-body settings-stack">
        {notice && <p className="hatch-note" role="status">{notice}</p>}
        <ModelSettings state={state} busy={busy} run={run} />
      </div>
    </main>
  )
}
