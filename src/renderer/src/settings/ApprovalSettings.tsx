// Settings → Approvals: how flagged steps are decided (ask every time / Hermes' smart check) and a pause, done by Tomo
// (never Hermes approvals.mode "off": that would also approve tomo-privacy's own questions).
import { useEffect, useRef, useState } from 'react'
import { APPROVAL_PAUSE_CHOICES, type AppState } from '@shared/ipc'
import { useCopy } from '../i18n'
import { useApprovalPause, useEscape, usePauseLeft } from '../approvals'

export function ApprovalSettings({ state, busy, run }: { state: AppState; busy: string | null; run: (label: string, fn: () => Promise<unknown>, done?: string) => Promise<void> }) {
  const c = useCopy()
  const { paused, leftMin } = useApprovalPause(state)
  const left = usePauseLeft()
  const [confirmForever, setConfirmForever] = useState(false)
  const mode = state.approvals.mode
  const pauseLabel = (p: number | 'forever') =>
    p === 'forever' ? c('Until I turn them on again…', '直到我重新开启…', '再開するまで…')
      : p >= 1440 ? c('1 day', '1 天', '1 日')
        : p >= 60 ? c('1 hour', '1 小时', '1 時間')
          : c(`${p} minutes`, `${p} 分钟`, `${p} 分`)
  return (
    <section className="settings-section" data-testid="approval-settings">
      <h2>{c('Approvals', '操作审批', '操作の承認')}</h2>
      <p className="identity-note">{c(
        "Steps that change things on your computer, such as a command that deletes or moves files, are asked about first. Reading pages, files and your school's sites never needs an approval.",
        '会改动电脑的步骤（例如删除或移动文件的命令）会先问你。读取网页、文件和学校网站不需要审批。',
        'ファイルの削除や移動など、コンピューターに変更を加える手順は事前に確認します。ページやファイル、学校のサイトを読むだけなら承認は不要です。',
      )}</p>
      <div className="setting-row">
        <div>
          <strong>{c('When a step needs approval', '需要审批时', '承認が必要なとき')}</strong>
          <span>{mode === 'manual'
            ? c('You are asked every time.', '每次都会问你。', '毎回確認します。')
            : c(
              'A second AI check decides first: clearly safe steps run without asking, anything unclear still comes to you. Each check is one extra, small AI request.',
              '先由另一次 AI 检查来判断：明显安全的步骤直接执行，拿不准的仍然会问你。每次检查会多一次小的 AI 请求。',
              'まず別の AI チェックが判断します。明らかに安全な手順は確認なしで進め、判断がつかないものはあなたに確認します。チェックのたびに小さな AI リクエストが 1 回増えます。',
            )}</span>
        </div>
        <select className="setting-value setting-select" data-testid="approval-mode" disabled={!!busy} value={mode}
          onChange={(e) => void run('approval-mode', () => window.tomo.setApprovalMode(e.target.value === 'smart' ? 'smart' : 'manual'), c('Saved', '已保存', '保存しました'))}
          aria-label={c('When a step needs approval', '需要审批时', '承認が必要なとき')}>
          <option value="manual">{c('Ask me every time', '每次都问我', '毎回確認する')}</option>
          <option value="smart">{c('Judge safe steps automatically', '自动判断安全的操作', '安全な操作は自動で判断')}</option>
        </select>
      </div>
      <div className="setting-row" data-testid="approval-pause">
        <div>
          <strong>{c('Pause approvals', '暂停审批', '承認を一時停止')}</strong>
          <span>
            {paused
              ? c(`Paused: steps run without asking (${left(leftMin)}). `, `已暂停：不再询问，直接执行（${left(leftMin)}）。`, `一時停止中：確認せずに進めます（${left(leftMin)}）。`)
              : c('For a long task with many steps. ', '适合步骤很多的长任务。', '手順の多い長い作業のときに。')}
            {c('Questions about your personal information are always asked.', '涉及你个人信息的询问始终会弹出。', '個人情報に関する確認は常に表示されます。')}
          </span>
        </div>
        {paused ? (
          <button className="secondary" data-testid="approval-resume" disabled={!!busy} onClick={() => void run('approval-pause', () => window.tomo.pauseApprovals(null))}>
            {c('Turn on again', '重新开启', '再開する')}
          </button>
        ) : (
          <select className="setting-value setting-select" data-testid="approval-pause-select" disabled={!!busy} value=""
            onChange={(e) => {
              const v = e.target.value
              if (v === 'forever') setConfirmForever(true)
              else if (v) void run('approval-pause', () => window.tomo.pauseApprovals(Number(v)))
            }}
            aria-label={c('Pause approvals', '暂停审批', '承認を一時停止')}>
            <option value="" disabled>{c('Pause for…', '暂停…', '一時停止…')}</option>
            {APPROVAL_PAUSE_CHOICES.map((p) => <option key={p} value={String(p)}>{pauseLabel(p)}</option>)}
          </select>
        )}
      </div>
      {confirmForever && (
        <PauseForeverDialog onCancel={() => setConfirmForever(false)}
          onConfirm={() => { setConfirmForever(false); void run('approval-pause', () => window.tomo.pauseApprovals('forever')) }} />
      )}
    </section>
  )
}

function PauseForeverDialog({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  const c = useCopy()
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEscape(onCancel)
  useEffect(() => cancelRef.current?.focus(), [])
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onCancel}>
      <div className="modal approval-sheet" role="alertdialog" aria-modal="true" aria-labelledby="pause-forever-title" onMouseDown={(e) => e.stopPropagation()} data-testid="pause-forever-dialog">
        <h2 id="pause-forever-title">{c('Turn approvals off until you turn them on again?', '关闭审批，直到你重新开启？', '再開するまで承認をオフにしますか？')}</h2>
        <p className="modal-intro">{c(
          'Tomo will run steps that change things on your computer, such as deleting or moving files, without asking you first. Steps that could damage the system stay blocked, and questions about your personal information are still asked. You can turn approvals on again in Settings or from the note above the message box.',
          'Tomo 会直接执行会改动电脑的步骤（例如删除或移动文件），不再先问你。可能损坏系统的操作仍然会被拦下，涉及个人信息的询问也照常弹出。可以在设置里或输入框上方的提示里重新开启。',
          'ファイルの削除や移動など、コンピューターに変更を加える手順を確認なしで実行します。システムを壊しかねない操作は引き続きブロックされ、個人情報に関する確認も表示されます。設定か入力欄の上の表示から再開できます。',
        )}</p>
        <div className="modal-actions approval-actions">
          <button ref={cancelRef} className="secondary" onClick={onCancel}>{c('Cancel', '取消', 'キャンセル')}</button>
          <button className="danger-button solid" data-testid="pause-forever-confirm" onClick={onConfirm}>{c('Turn off', '关闭审批', 'オフにする')}</button>
        </div>
      </div>
    </div>
  )
}
