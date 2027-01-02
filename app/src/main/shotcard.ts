// The card a screenshot brings (design.md section 59): a small window where notifications appear, with the picture and
// one thing to do with it, which goes by itself. It never has the keyboard: the person goes on with what they were doing.
import { BrowserWindow, ipcMain, screen } from 'electron'

const SIZE = { width: 300, height: 72 }
const EDGE = 16

export interface ShotCardWire {
  test: boolean
  preload: string
  color: () => string
  openPage: (win: BrowserWindow, hash: string) => void
  /** The shortcut, which takes the screenshot too. */
  keys: () => string
  /** Ask Flow was clicked. */
  ask: () => void
}

export class ShotCard {
  private win: BrowserWindow | null = null
  private png: Uint8Array | null = null
  private late: ReturnType<typeof setTimeout> | null = null

  /** `stays`: how long it shows (ms). */
  constructor(private o: ShotCardWire, private stays = 6_000) {
    const mine = (e: { sender: Electron.WebContents }) => this.win !== null && e.sender.id === this.win.webContents.id
    ipcMain.handle('shot-card', (e) => (mine(e) && this.png ? { png: this.png, keys: o.keys() } : null))
    ipcMain.on('shot-card-ready', (e) => mine(e) && this.show())
    ipcMain.on('shot-card-ask', (e) => {
      if (!mine(e)) return
      this.hide()
      o.ask()
    })
    ipcMain.on('shot-card-hide', (e) => mine(e) && this.hide())
  }

  is(w: BrowserWindow) {
    return w === this.win
  }

  offer(png: Uint8Array) {
    this.png = png
    this.stay()
    if (this.win) this.win.webContents.send('shot-card-taken')
    else this.win = this.make()
  }

  hide() {
    this.stay()
    this.png = null
    if (!this.win?.isDestroyed()) this.win?.hide()
  }

  private stay() {
    if (this.late) clearTimeout(this.late)
    this.late = null
  }

  /** Goes once its time is up; under the pointer it waits for the person. */
  private leave(after = this.stays) {
    this.stay()
    this.late = setTimeout(() => (this.pointed() ? this.leave(500) : this.hide()), after)
  }

  private pointed() {
    const b = this.win?.getBounds()
    const p = screen.getCursorScreenPoint()
    return b !== undefined && p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height
  }

  /** Its page has the picture: no empty card, and no old one, is ever seen. */
  private show() {
    const w = this.win
    if (!w || !this.png) return
    // At the top: macOS shows its own thumbnail of the screenshot in the bottom corner.
    const { x, y, width } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    w.setBounds({ ...SIZE, x: x + width - SIZE.width - EDGE, y: y + EDGE })
    if (!this.o.test) w.showInactive()
    this.leave()
  }

  private make() {
    const w = new BrowserWindow({
      ...SIZE, show: false, frame: false, type: 'panel', title: 'Screenshot', backgroundColor: this.o.color(), alwaysOnTop: true, resizable: false,
      movable: false, fullscreenable: false, minimizable: false, maximizable: false, focusable: false, acceptFirstMouse: true,
      webPreferences: { preload: this.o.preload, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: !this.o.test }
    })
    w.excludedFromShownWindowsMenu = true
    w.on('page-title-updated', (e) => e.preventDefault())
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    // The next screenshot, or a screen being shared, is not to have it in it.
    w.setContentProtection(true)
    w.webContents.on('render-process-gone', () => w.destroy())
    w.on('closed', () => {
      if (this.win !== w) return
      this.stay()
      this.win = this.png = null
    })
    this.o.openPage(w, 'screenshot')
    return w
  }
}
