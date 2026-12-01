// What the window may do with files (0.4.0): open with the default app, show in the folder, save a copy, drag out,
// read a text file for the preview panel, preview a PDF in its own window, show pictures through tomo-file://.
// Every path is checked by the controller first: only files in Tomo's workshop or files a student added to a chat.
import { BrowserWindow, dialog, ipcMain, nativeImage, net, protocol, shell, type IpcMainEvent } from 'electron'
import { copyFileSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { IPC } from '@shared/ipc'

export const FILE_SCHEME = 'tomo-file'
const MAX_TEXT = 2 * 1024 * 1024

/** Before app ready: tomo-file:// behaves like a normal, secure scheme for <img>. */
export function registerFileScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: FILE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }])
}

/** After app ready: tomo-file://f/<encoded path> serves an allowed file, anything else is refused. */
export function serveFileScheme(check: (path: string) => string): void {
  protocol.handle(FILE_SCHEME, (req) => {
    try {
      const path = check(decodeURIComponent(new URL(req.url).pathname.slice(1)))
      return net.fetch(pathToFileURL(path).toString())
    } catch {
      return new Response('', { status: 403 })
    }
  })
}

/** A PDF in a window of its own: Chromium's viewer, sandboxed, no preload, nowhere else to go. */
function previewPdf(path: string, parent?: BrowserWindow): void {
  const win = new BrowserWindow({
    width: 900, height: 1000, title: basename(path), parent, autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, plugins: true, spellcheck: false },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e, url) => { if (url !== pathToFileURL(path).toString()) e.preventDefault() })
  void win.loadFile(path)
}

export function registerFileHandlers(opts: {
  check: (path: string) => string
  window: () => BrowserWindow | undefined
  iconPath: string
  /** where "Save as…" starts (Downloads, not Documents: OneDrive often backs Documents up without the student knowing) */
  saveDir: () => string
}): void {
  const handle = (channel: string, fn: (...args: never[]) => unknown) => ipcMain.handle(channel, (_e, ...args) => (fn as (...a: unknown[]) => unknown)(...args))
  handle(IPC.openFile, async (p: string) => {
    const err = await shell.openPath(opts.check(p))
    if (err) throw new Error(err)
  })
  handle(IPC.revealFile, (p: string) => shell.showItemInFolder(opts.check(p)))
  handle(IPC.saveFileAs, async (p: string) => {
    const file = opts.check(p)
    const win = opts.window()
    const options = { defaultPath: join(opts.saveDir(), basename(file)) }
    const r = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (r.canceled || !r.filePath) return null
    copyFileSync(file, r.filePath)
    return r.filePath
  })
  handle(IPC.readTextFile, (p: string) => {
    const file = opts.check(p)
    if (statSync(file).size > MAX_TEXT) throw new Error('too large to preview')
    return readFileSync(file, 'utf8')
  })
  handle(IPC.previewPdf, (p: string) => previewPdf(opts.check(p), opts.window()))
  // drag a file card out of the window (to the desktop or a folder): the OS copies the file
  ipcMain.on(IPC.startDrag, (e: IpcMainEvent, p: string) => {
    try {
      e.sender.startDrag({ file: opts.check(p), icon: nativeImage.createFromPath(opts.iconPath).resize({ width: 32, height: 32 }) })
    } catch { /* not a file Tomo may hand out */ }
  })
}
