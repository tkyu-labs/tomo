// The AI engine's install after setup (development's first start, or an install the first run did not finish): its
// own screen, like the update screen, instead of a chat nobody can use yet. Steps with live progress from the
// installer; a failure says nothing is lost and offers Try again / Copy diagnostics. When it is done, the chat opens.
import { useEffect, useState } from 'react'
import type { EngineProgress } from '@shared/ipc'
import { useCopy } from '../i18n'
import { Icon } from '../ui/Icon'

type Task = 'download' | 'unpack' | 'install' | 'browser'
const TASKS: Task[] = ['download', 'unpack', 'install', 'browser']
type TaskState = 'pending' | 'running' | 'done' | 'error'

/** Task states from the installer's stage (the stage before an error is the step that failed). */
export function engineTasks(stage: EngineProgress['stage'] | undefined, failedAt: Task | undefined): Record<Task, TaskState> {
  const at = stage === 'error' ? failedAt ?? 'download' : stage === 'done' ? undefined : stage ?? 'download'
  const index = at ? TASKS.indexOf(at) : TASKS.length
  return Object.fromEntries(TASKS.map((t, i) => [t, i < index ? 'done' : i > index ? 'pending' : stage === 'error' ? 'error' : 'running'])) as Record<Task, TaskState>
}

export function EngineSetupScreen({ initial, onDone }: { initial?: EngineProgress; onDone: () => void }) {
  const c = useCopy()
  const [p, setP] = useState<EngineProgress | undefined>(initial)
  const [failedAt, setFailedAt] = useState<Task | undefined>()
  useEffect(() => window.tomo.onEngineProgress((e) => {
    setP((prev) => {
      if (e.stage === 'error' && prev && prev.stage !== 'error' && prev.stage !== 'done') setFailedAt(prev.stage)
      return e
    })
    if (e.stage === 'done') onDone()
  }), [onDone])
  const tasks = engineTasks(p?.stage, failedAt)
  const failed = p?.stage === 'error'
  const done = p?.stage === 'done'
  const percent = p?.percent ?? 0
  const label: Record<Task, [string, string]> = {
    download: [c('Download the AI engine', '下载 AI 引擎', 'AI エンジンをダウンロード'), tasks.download === 'running' ? `${percent}%` : tasks.download === 'error'
      ? c('Could not download it. Check the internet connection and try again.', '没能下载。请检查网络连接后重试。', 'ダウンロードできませんでした。インターネット接続を確認して再試行してください。')
      : c("From Tomo's download site", '来自 Tomo 的下载站', 'Tomo のダウンロードサイトから')],
    unpack: [c('Unpack', '解压', '展開'), c("Into Tomo's own folder; nothing else on this computer changes", '放进 Tomo 自己的文件夹，电脑上的其他东西不受影响', 'Tomo 専用のフォルダーへ。ほかには何も変更しません')],
    install: [c('Install Python and its packages', '安装 Python 和依赖包', 'Python とパッケージをインストール'), tasks.install === 'running' ? `${percent}%` : c('Only for Tomo, separate from any Python you have', '只给 Tomo 用，和你电脑上的 Python 互不影响', 'Tomo 専用で、ほかの Python とは別です')],
    browser: [c('Install the browser part', '安装浏览器组件', 'ブラウザ部品をインストール'), c('Lets Tomo open school pages in a window you can see', '让 Tomo 能在你看得见的窗口里打开学校网页', '見えるウィンドウで学校のページを開くために使います')],
  }
  const retry = () => { setFailedAt(undefined); setP({ stage: 'download', percent: 0 }); void window.tomo.restartEngine().catch(() => undefined) }
  const copy = () => void window.tomo.diagnostics().then((d) => navigator.clipboard?.writeText(`${p?.detail ?? ''}\n\n${d}`))
  return (
    <main className="standalone-page onboarding-page migration-page" data-testid="engine-setup">
      <div className="hatch-shell">
        <div className="hatch-brand"><div className="brand-mark">伴</div><strong>Tomo</strong></div>
        <div className="setup-card">
          <h1>{done ? c('The AI engine is ready', 'AI 引擎已就绪', 'AI エンジンの準備ができました') : failed ? c('The AI engine could not be installed', 'AI 引擎没能装好', 'AI エンジンをインストールできませんでした') : c('Getting the AI engine ready', '正在准备 AI 引擎', 'AI エンジンを準備しています')}</h1>
          <p>{done
            ? c('Opening Tomo…', '正在打开 Tomo…', 'Tomo を開いています…')
            : failed
              ? c('Nothing was lost. Try again, or copy the diagnostics for help.', '没有丢失任何内容。可以重试，或复制诊断信息寻求帮助。', 'データは失われていません。再試行するか、診断情報をコピーして問い合わせてください。')
              : c('Only needed once. It takes a minute or two; please keep Tomo open.', '只有第一次需要，大约一两分钟，请不要关闭 Tomo。', '最初の一度だけです。1〜2 分かかります。Tomo を閉じずにお待ちください。')}</p>
          <div className="usage-progress-bar migration-progress" role="progressbar" aria-valuenow={done ? 100 : percent} aria-valuemin={0} aria-valuemax={100} data-testid="engine-setup-progress">
            <div className={`usage-progress-fill ${failed ? 'warn' : ''}`} style={{ width: `${done ? 100 : percent}%` }} />
          </div>
          <ul className="task-list">
            {TASKS.map((t) => (
              <li key={t} className={`task ${tasks[t]}`} data-testid={`engine-setup-${t}`}>
                <span className="task-mark" aria-hidden="true">
                  {tasks[t] === 'done' ? <Icon name="check" size={11} /> : tasks[t] === 'error' ? <Icon name="close" size={10} /> : tasks[t] === 'running' ? <span className="spinner" /> : null}
                </span>
                <div><strong>{label[t][0]}</strong><span>{label[t][1]}</span></div>
              </li>
            ))}
          </ul>
          {failed && (
            <div className="task-actions">
              <button className="secondary" data-testid="engine-setup-diagnostics" onClick={copy}>{c('Copy diagnostics', '复制诊断信息', '診断情報をコピー')}</button>
              <button className="primary" data-testid="engine-setup-retry" onClick={retry}>{c('Try Again', '重试', '再試行')}</button>
            </div>
          )}
        </div>
      </div>
    </main>
  )
}
