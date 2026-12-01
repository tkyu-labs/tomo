// Files Tomo made (cards under an answer) and previews (0.4.0). Pictures through tomo-file://, Markdown / text in a
// panel with the app's Markdown renderer, PDF in a window of its own (main process), anything else in the default app.
// The main process checks every path (only the workshop and files a student added).
import { useEffect, useRef, useState } from 'react'
import { useCopy } from '../i18n'
import { Icon } from '../ui/Icon'
import { useEscape } from '../approvals'
import { formatBytes } from './Attachments'
import { Markdown } from './Markdown'

export type MadeFile = { path: string; name: string; size: number }
export type PreviewKind = 'image' | 'pdf' | 'markdown' | 'text'

export function previewKind(name: string): PreviewKind | null {
  const n = name.toLowerCase()
  if (/\.(png|jpe?g|gif|webp|bmp)$/.test(n)) return 'image'
  if (n.endsWith('.pdf')) return 'pdf'
  if (/\.(md|markdown)$/.test(n)) return 'markdown'
  if (/\.(txt|csv|tsv|log|json)$/.test(n)) return 'text'
  return null
}

export const fileUrl = (path: string) => `tomo-file://f/${encodeURIComponent(path)}`

/** What a click does: a preview when Tomo can show the file, else the default app. Returns a preview to show, if any. */
export async function openOrPreview(path: string, name: string): Promise<PreviewItem | null> {
  const kind = previewKind(name)
  if (kind === 'pdf') { await window.tomo.previewPdf(path); return null }
  if (kind === 'image') return { name, kind, url: fileUrl(path), path }
  if (kind === 'markdown' || kind === 'text') return { name, kind, text: await window.tomo.readTextFile(path), path }
  await window.tomo.openFile(path)
  return null
}

export type PreviewItem = { name: string; kind: PreviewKind; path?: string; url?: string; text?: string; size?: number }

export function FilePreview({ item, onClose }: { item: PreviewItem; onClose: () => void }) {
  const c = useCopy()
  useEscape(onClose)
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <div className={`modal file-preview ${item.kind}`} role="dialog" aria-modal="true" aria-labelledby="preview-title" onMouseDown={(e) => e.stopPropagation()} data-testid="file-preview" data-kind={item.kind}>
        <header className="file-preview-head">
          <div>
            <h2 id="preview-title" title={item.name}>{item.name}</h2>
            {item.size != null && <small>{formatBytes(item.size)}</small>}
          </div>
          {item.path && (
            <button className="secondary" data-testid="preview-open" onClick={() => void window.tomo.openFile(item.path!)}>
              <Icon name="external" size={13} /> {c('Open with default app', '用默认程序打开', '既定のアプリで開く')}
            </button>
          )}
          <button className="icon-button" aria-label={c('Close', '关闭', '閉じる')} data-testid="preview-close" onClick={onClose}><Icon name="close" size={15} /></button>
        </header>
        <div className="file-preview-body">
          {item.kind === 'image' && item.url && <img src={item.url} alt={item.name} data-testid="preview-image" />}
          {item.kind === 'markdown' && <div className="preview-markdown"><Markdown text={item.text ?? ''} /></div>}
          {item.kind === 'text' && <pre className="preview-text">{item.text}</pre>}
        </div>
      </div>
    </div>
  )
}

/** A file Tomo made, under the answer: click previews or opens it, drag it out, right-click for more. */
export function FileCard({ file, onPreview }: { file: MadeFile; onPreview: (p: PreviewItem) => void }) {
  const c = useCopy()
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const canPreview = !!previewKind(file.name)
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e))
  const open = () => { setError(null); void openOrPreview(file.path, file.name).then((p) => p && onPreview({ ...p, size: file.size })).catch(fail) }
  return (
    <>
      <button
        className="file-card" data-testid="file-card" data-preview={canPreview ? 'yes' : 'no'} draggable
        onDragStart={(e) => { e.preventDefault(); window.tomo.startDrag(file.path) }}
        onClick={open}
        onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }) }}
        title={canPreview
          ? c('Click to preview · drag to save it somewhere · right-click for more', '点击预览 · 拖出去保存 · 右键查看更多', 'クリックでプレビュー · ドラッグで保存 · 右クリックでその他')
          : c('Click to open · drag to save it somewhere · right-click for more', '点击打开 · 拖出去保存 · 右键查看更多', 'クリックで開く · ドラッグで保存 · 右クリックでその他')}
      >
        <span className="file-card-icon"><Icon name={previewKind(file.name) === 'image' ? 'image' : 'file'} size={18} /></span>
        <span className="file-card-text">
          <strong>{file.name.split('/').pop()}</strong>
          <small>{formatBytes(file.size)} · {c('made by Tomo', '由 Tomo 生成', 'Tomo が作成')}</small>
        </span>
        <span className="file-card-open"><Icon name="external" size={13} /></span>
      </button>
      {error && <p className="hatch-note error" role="alert">{error}</p>}
      {menu && (
        <FileMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}
          onOpen={() => { setMenu(null); void window.tomo.openFile(file.path).catch(fail) }}
          onSave={() => { setMenu(null); void window.tomo.saveFileAs(file.path).catch(fail) }}
          onReveal={() => { setMenu(null); void window.tomo.revealFile(file.path).catch(fail) }} />
      )}
    </>
  )
}

function FileMenu({ x, y, onClose, onOpen, onSave, onReveal }: { x: number; y: number; onClose: () => void; onOpen: () => void; onSave: () => void; onReveal: () => void }) {
  const c = useCopy()
  const ref = useRef<HTMLDivElement>(null)
  useEscape(onClose)
  useEffect(() => {
    ref.current?.querySelector('button')?.focus()
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose() }
    window.addEventListener('mousedown', away)
    return () => window.removeEventListener('mousedown', away)
  }, [onClose])
  return (
    <div className="language-menu chat-menu" role="menu" ref={ref} style={{ left: x, top: y, position: 'fixed' }} data-testid="file-menu">
      <button role="menuitem" data-testid="file-menu-open" onClick={onOpen}><span className="menu-check"><Icon name="external" size={12} /></span>{c('Open', '打开', '開く')}</button>
      <button role="menuitem" data-testid="file-menu-save" onClick={onSave}><span className="menu-check"><Icon name="copy" size={12} /></span>{c('Save as…', '另存为…', '名前を付けて保存…')}</button>
      <button role="menuitem" data-testid="file-menu-reveal" onClick={onReveal}><span className="menu-check"><Icon name="find" size={12} /></span>{c('Show in folder', '在文件夹中显示', 'フォルダーに表示')}</button>
    </div>
  )
}
