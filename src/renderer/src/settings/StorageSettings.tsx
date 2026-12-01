// Settings → Storage (0.4.0): the workshop (open in Finder / File Explorer, empty) and the caches. Sizes come from the
// main process; what is listed is exactly what is deleted. Wording from the prototype; rows avoid repeating "Tomo".
import { useEffect, useRef, useState } from 'react'
import type { StorageInfo } from '@shared/ipc'
import { useCopy } from '../i18n'
import { useEscape } from '../approvals'
import { formatBytes } from '../chat/Attachments'

export function StorageSettings() {
  const c = useCopy()
  const [info, setInfo] = useState<StorageInfo | null>(null)
  const [confirm, setConfirm] = useState<'cache' | 'workshop' | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  useEffect(() => { void window.tomo.storage().then(setInfo) }, [])
  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setNote(null)
    try { await fn() } catch (e) { setNote(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  if (!info) return null
  const w = info.workshop
  const total = w.downloads + w.made
  const cache = info.cache.runtime + info.cache.browser
  return (
    <section className="settings-section" data-testid="storage-settings">
      <h2>{c('Storage', '存储空间', 'ストレージ')}</h2>
      {note && <p className="hatch-note" role="status" data-testid="storage-note">{note}</p>}
      <div className="setting-row" data-testid="workshop-row">
        <div>
          <strong>{c('Workshop', '工作目录', '作業フォルダ')} · {formatBytes(total)}</strong>
          <span>{c(
            'Where the work happens: school files downloaded to look things up, files made for you and screenshots you pasted. Never emptied automatically.',
            '也就是干活的地方：为了查资料下载的学校文件、为你生成的文件，以及你粘贴的截图。不会自动清空。',
            '作業する場所です。調べるためにダウンロードした学校のファイル、あなたのために作ったファイル、貼り付けたスクリーンショットがあります。自動で空にすることはありません。',
          )}</span>
          <ul className="storage-list">
            <li><span>{c('Downloaded school files (downloads)', '下载的学校文件（downloads）', 'ダウンロードした学校のファイル（downloads）')}</span><small>{formatBytes(w.downloads)}</small></li>
            <li><span>{c(`Files made for you and screenshots (${w.madeCount})`, `为你生成的文件和截图（${w.madeCount} 个）`, `作ったファイルとスクリーンショット（${w.madeCount} 件）`)}</span><small>{formatBytes(w.made)}</small></li>
          </ul>
        </div>
        <div className="row-actions">
          <button className="secondary" data-testid="open-workshop" onClick={() => void run(() => window.tomo.openWorkshop())}>{c('Open folder', '打开文件夹', 'フォルダーを開く')}</button>
          <button className="danger-button" data-testid="clear-workshop" disabled={busy || total === 0} onClick={() => setConfirm('workshop')}>{c('Empty…', '清空…', '空にする…')}</button>
        </div>
      </div>
      <div className="setting-row" data-testid="cache-row">
        <div>
          <strong>{c('Cache', '缓存', 'キャッシュ')} · {formatBytes(cache)}</strong>
          <span>{c('Files that can be downloaded or rebuilt again; they grow back a little with use. Clearing them does not touch your chats, memory, keys, the AI engine, school pack or sign-ins.', '可以重新下载或重建的文件，使用中会慢慢重新生成。清理不会影响对话、记忆、Key、AI 引擎、能力包和登录状态。', '取り直したり作り直したりできるファイルで、使ううちに少しずつ戻ります。会話・メモリ・キー・AI エンジン・学校パック・ログインには影響しません。')}</span>
          <ul className="storage-list">
            <li><span>{c('Runtime cache', '运行缓存', '実行キャッシュ')}</span><small>{formatBytes(info.cache.runtime)}</small></li>
            <li><span>{c('Browser cache', '浏览器缓存', 'ブラウザのキャッシュ')}</span><small>{formatBytes(info.cache.browser)}</small></li>
          </ul>
        </div>
        <button className="secondary" data-testid="clear-cache" disabled={busy || cache === 0} onClick={() => setConfirm('cache')}>{c('Clear cache…', '清理缓存…', 'キャッシュを削除…')}</button>
      </div>
      {confirm === 'cache' && (
        <Confirm
          title={c(`Clear ${formatBytes(cache)} of cache?`, `清理 ${formatBytes(cache)} 缓存？`, `${formatBytes(cache)} のキャッシュを削除しますか？`)}
          items={[`${c('Runtime cache', '运行缓存', '実行キャッシュ')} · ${formatBytes(info.cache.runtime)}`, `${c('Browser cache', '浏览器缓存', 'ブラウザのキャッシュ')} · ${formatBytes(info.cache.browser)}`]}
          note={c('The browser window and the AI engine are closed first and the engine starts again right after. Your sign-ins stay. The next steps that need these files may take a little longer.', '会先关闭浏览器窗口和 AI 引擎，清理完马上重新启动引擎。登录状态会保留。接下来用到这些文件的步骤可能会慢一点。', '先にブラウザウィンドウと AI エンジンを閉じ、削除が終わるとすぐにエンジンを起動し直します。ログインはそのままです。次にこれらを使う手順は少し時間がかかることがあります。')}
          action={c('Clear', '清理', '削除')}
          onCancel={() => setConfirm(null)}
          onConfirm={() => { setConfirm(null); void run(async () => {
            const r = await window.tomo.clearCache()
            setInfo(r.storage)
            if (r.left.length) setNote(c(`${r.left.length} folders were still in use; they are deleted when Tomo starts next time.`, `有 ${r.left.length} 个文件夹仍在使用中，下次启动 Tomo 时删除。`, `${r.left.length} 個のフォルダーが使用中でした。次に Tomo を起動したときに削除します。`))
          }) }}
        />
      )}
      {confirm === 'workshop' && (
        <EmptyWorkshop info={info} onCancel={() => setConfirm(null)} onEmpty={(all) => { setConfirm(null); void run(async () => setInfo(await window.tomo.emptyWorkshop(all ? 'all' : 'downloads'))) }} />
      )}
    </section>
  )
}

function Confirm({ title, items, note, action, onCancel, onConfirm }: { title: string; items: string[]; note: string; action: string; onCancel: () => void; onConfirm: () => void }) {
  const c = useCopy()
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEscape(onCancel)
  useEffect(() => cancelRef.current?.focus(), [])
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onCancel}>
      <div className="modal approval-sheet" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" onMouseDown={(e) => e.stopPropagation()} data-testid="confirm-sheet">
        <h2 id="confirm-title">{title}</h2>
        <ul className="notice-list">{items.map((x) => <li key={x}>{x}</li>)}</ul>
        <p className="modal-intro">{note}</p>
        <div className="modal-actions approval-actions">
          <button ref={cancelRef} className="secondary" onClick={onCancel}>{c('Cancel', '取消', 'キャンセル')}</button>
          <button className="primary" data-testid="confirm-sheet-ok" onClick={onConfirm}>{action}</button>
        </div>
      </div>
    </div>
  )
}

/** Only the downloaded school files (default; fetched again when needed), or everything. */
function EmptyWorkshop({ info, onCancel, onEmpty }: { info: StorageInfo; onCancel: () => void; onEmpty: (all: boolean) => void }) {
  const c = useCopy()
  const [all, setAll] = useState(false)
  const w = info.workshop
  useEscape(onCancel)
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onCancel}>
      <div className="modal data-sheet" role="dialog" aria-modal="true" aria-labelledby="workshop-title" onMouseDown={(e) => e.stopPropagation()} data-testid="workshop-sheet">
        <h2 id="workshop-title">{c('Empty the workshop', '清空工作目录', '作業フォルダを空にする')}</h2>
        <div className="check-list">
          <label className="check-row">
            <input type="radio" name="workshop-scope" checked={!all} onChange={() => setAll(false)} data-testid="workshop-downloads" />
            <div>
              <strong>{c(`Only downloaded school files · ${formatBytes(w.downloads)}`, `只删下载的学校文件 · ${formatBytes(w.downloads)}`, `ダウンロードした学校のファイルだけ · ${formatBytes(w.downloads)}`)}</strong>
              <span>{c('Downloaded again when a question needs them.', '问题需要时会重新下载。', '必要になればもう一度ダウンロードします。')}</span>
            </div>
          </label>
          <label className="check-row">
            <input type="radio" name="workshop-scope" checked={all} onChange={() => setAll(true)} data-testid="workshop-all" />
            <div>
              <strong>{c(`Everything · ${formatBytes(w.downloads + w.made)}`, `全部 · ${formatBytes(w.downloads + w.made)}`, `すべて · ${formatBytes(w.downloads + w.made)}`)}</strong>
              <span>{c(
                `Also the ${w.madeCount} files made for you and your pasted screenshots: their cards in your chats can no longer be opened. Save what you want to keep first (right-click a card → Save as…).`,
                `连同为你生成的 ${w.madeCount} 个文件和你粘贴的截图：对话里它们的卡片将打不开。想保留的请先保存（右键卡片 → 另存为…）。`,
                `作成した ${w.madeCount} 件のファイルと貼り付けたスクリーンショットも削除します。会話内のカードは開けなくなります。残したいものは先に保存してください（カードを右クリック → 名前を付けて保存…）。`,
              )}</span>
            </div>
          </label>
        </div>
        <p className="modal-intro">{c('Your chats and the files on your computer that you added to a chat are not affected.', '对话本身，以及你电脑里的原文件都不受影响。', '会話と、会話に追加したコンピューター上の元のファイルには影響しません。')}</p>
        <div className="modal-actions approval-actions">
          <button className="secondary" onClick={onCancel}>{c('Cancel', '取消', 'キャンセル')}</button>
          <button className="danger-button solid" data-testid="workshop-empty" onClick={() => onEmpty(all)}>{c('Delete', '删除', '削除')}</button>
        </div>
      </div>
    </div>
  )
}
