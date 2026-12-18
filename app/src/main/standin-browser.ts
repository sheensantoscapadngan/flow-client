// The demo's stand-in for Flow's browser in a replay (design.md section 41, "In the app"): demo data has no browser of
// its own, so a demo replay's page is an invented one the demo source draws (fixtures-replay.ts), rendered here in an
// offscreen window and streamed to the pane the way LiveBrowser streams a real one: frames out, and the person's mouse
// and keys in only after they take over. The pane's renderer can't tell the two apart, so the demo goes through the
// same live view, take-over path and all. It follows the replay's page as the demo moves it on, until it is taken over.
import { BrowserWindow, type NativeImage } from 'electron'
import { PAGE_GONE, type LiveSource } from './cdp'
import type { LiveFrame, LiveInput, LiveStatus } from '../shared/types'

type Page = { url: string; html: string }

const SIZE = { width: 1280, height: 800 }
const FOLLOW_MS = 200

export class StandInBrowser implements LiveSource {
  private win: BrowserWindow | null = null
  private takenOver = false
  private status: LiveStatus = { state: 'connecting', takenOver: false }
  private shown: Page | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private stopped = false

  constructor(
    private page: () => Promise<Page | null>,
    private onFrame: (f: LiveFrame) => void,
    private onStatus: (s: LiveStatus) => void
  ) {}

  private setStatus(patch: Partial<LiveStatus>) {
    this.status = { ...this.status, ...patch, takenOver: this.takenOver }
    this.onStatus(this.status)
  }

  async start(): Promise<void> {
    this.setStatus({ state: 'connecting' })
    const first = await this.page().catch(() => null)
    if (!first) return this.setStatus({ state: 'none', message: PAGE_GONE })
    const win = new BrowserWindow({
      show: false, width: SIZE.width, height: SIZE.height, useContentSize: true,
      // No Node, no preload, nothing kept: an invented page and nothing else.
      webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'flow-demo-replay' }
    })
    this.win = win
    win.webContents.setFrameRate(15)
    win.webContents.on('paint', (_e, _dirty, image: NativeImage) => {
      if (this.stopped || image.isEmpty()) return
      this.onFrame({ data: image.toJPEG(75).toString('base64'), width: SIZE.width, height: SIZE.height })
    })
    // Its links go nowhere outside: a stand-in page has no web behind it.
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    await this.show(first)
    this.timer = setInterval(() => void this.follow(), FOLLOW_MS)
  }

  private async show(p: Page) {
    const win = this.win
    if (!win || win.isDestroyed()) return
    this.shown = p
    await win.loadURL(`data:text/html;charset=utf-8;base64,${Buffer.from(p.html).toString('base64')}`).catch(() => {})
    if (this.stopped) return
    win.webContents.invalidate()
    this.setStatus({ state: 'live', url: p.url, title: 'Flow’s browser', message: undefined })
  }

  /** The demo's replay moved its page on: shown, unless the person has it now. */
  private async follow() {
    if (this.stopped || this.takenOver) return
    const next = await this.page().catch(() => null)
    if (this.stopped || this.takenOver) return
    if (!next) {
      this.close()
      return this.setStatus({ state: 'closed', message: PAGE_GONE })
    }
    if (next.html !== this.shown?.html || next.url !== this.shown?.url) await this.show(next)
  }

  setTakeOver(on: boolean) {
    this.takenOver = on && this.status.state === 'live'
    this.setStatus({})
  }

  get isTakenOver() {
    return this.takenOver
  }

  async input(e: LiveInput): Promise<boolean> {
    const wc = this.win?.webContents
    if (!this.takenOver || !wc || wc.isDestroyed()) return false
    const at = (x: number, y: number) => ({
      x: Math.round(Math.min(Math.max(x, 0), 1) * SIZE.width),
      y: Math.round(Math.min(Math.max(y, 0), 1) * SIZE.height)
    })
    if (e.kind === 'mouse') {
      wc.sendInputEvent({ type: e.type === 'down' ? 'mouseDown' : e.type === 'up' ? 'mouseUp' : 'mouseMove', ...at(e.x, e.y),
        button: e.button ?? 'left', clickCount: e.type === 'move' ? 0 : (e.clickCount ?? 1) })
    } else if (e.kind === 'wheel') {
      wc.sendInputEvent({ type: 'mouseWheel', ...at(e.x, e.y), deltaX: -e.deltaX, deltaY: -e.deltaY })
    } else {
      wc.sendInputEvent({ type: e.type === 'down' ? 'keyDown' : 'keyUp', keyCode: e.key })
      if (e.type === 'down' && e.key.length === 1) wc.sendInputEvent({ type: 'char', keyCode: e.key })
    }
    return true
  }

  async capture(): Promise<string> {
    const wc = this.win?.webContents
    if (!wc || wc.isDestroyed()) return ''
    return (await wc.capturePage()).toPNG().toString('base64')
  }

  async history(dir: 'back' | 'forward' | 'reload'): Promise<boolean> {
    const wc = this.win?.webContents
    if (!this.takenOver || !wc || wc.isDestroyed()) return false
    if (dir === 'reload') wc.reload()
    else if (dir === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
    else if (dir === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
    else return false
    return true
  }

  /** A stand-in page has no web behind it: an address typed while taken over goes nowhere. */
  async navigate(_url: string): Promise<boolean> {
    return false
  }

  private close() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    this.win = null
  }

  async stop() {
    this.stopped = true
    this.takenOver = false
    this.close()
  }
}
