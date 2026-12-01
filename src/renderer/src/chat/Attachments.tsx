// Files in the message box (0.4.0): chips, the overlay while dragging, the one-time notice and the "files are off"
// note. Wording from the prototype (tomo-ui prototype/src/files-approvals.tsx).
import { useEffect, useRef } from 'react'
import type { Attachment } from '@shared/attachments'
import { useCopy } from '../i18n'
import { Icon } from '../ui/Icon'
import { useEscape } from '../approvals'

export function formatBytes(n: number): string {
  if (n < 1000) return `${n} B`
  if (n < 1_000_000) return `${Math.round(n / 1000)} KB`
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)} MB`
  return `${(n / 1_000_000_000).toFixed(1)} GB`
}

/** The attachments of a message (in the box with a remove button, or on a sent message by name only). */
export function AttachmentChips({ items, onRemove, onOpen }: { items: (Pick<Attachment, 'name' | 'kind'> & Partial<Pick<Attachment, 'size'>>)[]; onRemove?: (i: number) => void; onOpen?: (i: number) => boolean }) {
  const c = useCopy()
  if (!items.length) return null
  return (
    <div className="attachment-chips" data-testid="attachment-chips">
      {items.map((a, i) => (
        <span key={`${a.name}-${i}`} className={`attachment-chip ${a.kind}`} title={a.name} data-testid="attachment-chip"
          onClick={(e) => { if (!(e.target as HTMLElement).closest('button') && onOpen?.(i)) e.currentTarget.blur() }}>
          <Icon name={a.kind === 'image' ? 'image' : 'file'} size={12} />
          <span className="attachment-name">{a.name}</span>
          {a.size != null && <small>{formatBytes(a.size)}</small>}
          {onRemove && (
            <button aria-label={c(`Remove ${a.name}`, `移除 ${a.name}`, `${a.name} を外す`)} onClick={() => onRemove(i)}>
              <Icon name="close" size={11} />
            </button>
          )}
        </span>
      ))}
    </div>
  )
}

/** Shown on the chat while a file is dragged over it. */
export function DropOverlay() {
  const c = useCopy()
  return (
    <div className="drop-overlay" data-testid="drop-overlay">
      <div>
        <Icon name="paperclip" size={22} />
        <strong>{c('Drop to add to your message', '松开即可添加到消息', 'ドロップしてメッセージに追加')}</strong>
        <span>{c('Tomo reads the file where it is; it is not copied.', 'Tomo 会直接读取原文件，不会复制。', 'ファイルはその場で読み、コピーはしません。')}</span>
      </div>
    </div>
  )
}

export function FilesOffNote({ onClose }: { onClose: () => void }) {
  const c = useCopy()
  return (
    <div className="toast-bar" role="status" data-testid="files-off">
      <Icon name="info" size={15} />
      <span>{c('Files and images are turned off (Settings → Privacy).', '文件和图片功能已关闭（设置 → 隐私）。', 'ファイルと画像はオフになっています（設定 → プライバシー）。')}</span>
      <button className="toast-close" onClick={onClose} aria-label="Close"><Icon name="close" size={14} /></button>
    </div>
  )
}

/** Before the first file or picture: what Tomo hides and what it cannot. Asked once per computer. */
export function FilesNotice({ onCancel, onContinue }: { onCancel: () => void; onContinue: () => void }) {
  const c = useCopy()
  const okRef = useRef<HTMLButtonElement>(null)
  useEscape(onCancel)
  useEffect(() => okRef.current?.focus(), [])
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onCancel}>
      <div className="modal approval-sheet" role="alertdialog" aria-modal="true" aria-labelledby="files-notice-title" onMouseDown={(e) => e.stopPropagation()} data-testid="files-notice">
        <h2 id="files-notice-title">{c('Before you send files and images', '发送文件和图片之前', 'ファイルや画像を送る前に')}</h2>
        <ul className="notice-list">
          <li>{c("In a file's text, Tomo replaces your name and student number, as in your messages.", '文件文字里的姓名和学号，Tomo 会像在消息里一样替换掉。', 'ファイルの文字に含まれる氏名と学籍番号は、メッセージと同じように置き換えます。')}</li>
          <li><strong>{c('Images are sent to the AI as they are.', '图片会原样发给 AI。', '画像はそのまま AI に送られます。')}</strong> {c('Tomo cannot hide anything in a picture (a student ID card or a screenshot of your grades, for example).', 'Tomo 无法遮挡图片里的任何内容（例如学生证或成绩截图）。', '画像の中の情報（学生証や成績のスクリーンショットなど）は隠せません。')}</li>
          <li>{c('Other personal details in a file (address, phone number, grades) are sent as they are too.', '文件里的其他个人信息（地址、电话、成绩）也会原样发送。', 'ファイル内のそのほかの個人情報（住所、電話番号、成績）もそのまま送られます。')}</li>
        </ul>
        <p className="modal-intro">{c("Remove or cover what you don't want to share before you send it. Tomo asks this only once; you can turn files off in Settings → Privacy.", '不想分享的内容，请在发送前自己删掉或遮住。只问这一次，可以在设置 → 隐私里关闭文件功能。', '共有したくない部分は、送る前に削除するか隠してください。確認はこの一度だけで、設定 → プライバシーでファイル機能をオフにできます。')}</p>
        <div className="modal-actions approval-actions">
          <button className="secondary" onClick={onCancel}>{c('Cancel', '取消', 'キャンセル')}</button>
          <button className="primary" ref={okRef} data-testid="files-notice-ok" onClick={onContinue}>{c('I understand, continue', '明白了，继续', 'わかりました、続ける')}</button>
        </div>
      </div>
    </div>
  )
}
