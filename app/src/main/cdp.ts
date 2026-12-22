// The live browser pane: a small Chrome DevTools Protocol client. It finds the agent's page on a debugging endpoint
// (http://127.0.0.1:<port>), streams Page.startScreencast frames, and, only while the person has taken over, turns
// their mouse and keys into Input.dispatch* calls. No Electron here, so it runs under vitest against a real Chrome.

import type { LiveFrame, LiveInput, LiveStatus } from '../shared/types'
import { httpFetch, refused } from './http'

export type { LiveFrame, LiveInput, LiveStatus }

interface Target {
  id: string
  type: string
  url: string
  title: string
  webSocketDebuggerUrl?: string
}

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void }

/** A target's socket URL at the endpoint's host and port: through a forward (another machine's browser), Chrome may
 * name its own port, which this Mac cannot reach. */
export function throughEndpoint(socketUrl: string, endpoint: string): string {
  try {
    const ws = new URL(socketUrl)
    const ep = new URL(endpoint)
    ws.host = ep.host
    return ws.toString()
  } catch {
    return socketUrl
  }
}

/** The agent's page among the endpoint's targets: the most recently active real page (Chrome lists those first). */
export function pickTarget(targets: Target[]): Target | null {
  const pages = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl && !/^(devtools|chrome-extension):/.test(t.url))
  return pages[0] ?? null
}

const BUTTON_MASK = { left: 1, right: 2, middle: 4 } as const

/** What the pane's live view drives: Flow's browser over CDP (LiveBrowser), or the demo's stand-in page
 * (standin-browser.ts). Input counts only while the person has taken over. */
export interface LiveSource {
  start(): Promise<void>
  setTakeOver(on: boolean): void
  readonly isTakenOver: boolean
  input(e: LiveInput): Promise<boolean>
  capture(): Promise<string>
  history(dir: 'back' | 'forward' | 'reload'): Promise<boolean>
  navigate(url: string): Promise<boolean>
  stop(): Promise<void>
}

/** The words for a pinned tab that is not there (a replay's page closed). */
export const PAGE_GONE = 'The replay’s page was closed in Flow’s browser.'

export class LiveBrowser implements LiveSource {
  private ws: WebSocket | null = null
  private nextId = 1
  private pending = new Map<number, Pending>()
  private size = { width: 1280, height: 800 }
  private buttons = 0
  private takenOver = false
  private status: LiveStatus = { state: 'connecting', takenOver: false }
  private closedByUs = false
  /** The page shown, and the timer that follows Claude to another tab (a test pass opens tabs of its own). */
  private current: string | null = null
  private watch: ReturnType<typeof setInterval> | null = null
  private moving = false

  constructor(
    private endpoint: string,
    private onFrame: (f: LiveFrame) => void,
    private onStatus: (s: LiveStatus) => void,
    /** `pin`: one tab only (a replay's, by its target id): never another, and said when it is gone. `again`: the
     * endpoint asked for again when nothing listens at it (another machine's, whose forward was lost). */
    private opts: { maxWidth?: number; maxHeight?: number; quality?: number; pin?: string; again?: () => Promise<string> } = {}
  ) {}

  private setStatus(patch: Partial<LiveStatus>) {
    this.status = { ...this.status, ...patch, takenOver: this.takenOver }
    this.onStatus(this.status)
  }

  async start(): Promise<void> {
    this.setStatus({ state: 'connecting' })
    let targets: Target[]
    try {
      targets = await this.targets()
    } catch (e) {
      // Its address and port are Flow's business, here or on another machine: the line says only what happened.
      console.warn(`live browser: no answer at ${this.endpoint}: ${(e as Error).message}`)
      this.setStatus({ state: 'error', message: 'Flow’s browser didn’t answer. Try again in a moment.' })
      return
    }
    const target = this.opts.pin ? (pickTarget(targets.filter((t) => t.id === this.opts.pin)) ?? null) : pickTarget(targets)
    if (!target) {
      this.setStatus({ state: 'none', message: this.opts.pin ? PAGE_GONE : 'The agent’s browser has no page open.' })
      return
    }
    // A pinned tab stays: nothing to follow.
    if (this.opts.pin) return this.open(target)
    await this.open(target)
    this.watch ??= setInterval(() => void this.follow(), 1500)
  }

  private async targets(): Promise<Target[]> {
    try {
      return await this.list()
    } catch (e) {
      if (!this.opts.again || !refused(e)) throw e
      this.endpoint = await this.opts.again()
      return this.list()
    }
  }

  private async list(): Promise<Target[]> {
    // node:http, not fetch: see http.ts.
    const r = await httpFetch(`${this.endpoint.replace(/\/$/, '')}/json/list`, { signal: AbortSignal.timeout(3000) })
    return (await r.json()) as Target[]
  }

  /** Shows the page Claude is on: when it opens or picks another tab (Chrome lists the most recently active first), or
   * closes the one shown. Not while the person has taken over, whose input goes to the page they see. */
  private async follow(gone = false) {
    if (this.closedByUs || (this.takenOver && !gone) || (this.moving && !gone)) return
    this.moving = true
    try {
      await this.move(gone)
    } finally {
      this.moving = false
    }
  }

  private async move(gone: boolean) {
    if (this.opts.pin) return this.setStatus({ state: 'closed', message: PAGE_GONE })
    // A closed tab can stay listed for a moment: never go back to it.
    const shown = this.current
    const next = pickTarget((await this.targets().catch(() => [])).filter((t) => !gone || t.id !== shown))
    if (this.closedByUs || (!gone && (!next || next.id === this.current))) return
    if (!next) return this.setStatus({ state: 'closed', message: 'The agent’s page closed.' })
    const old = this.ws
    this.ws = null
    this.rejectPending()
    old?.close()
    this.takenOver = false
    await this.open(next)
  }

  private rejectPending() {
    for (const p of this.pending.values()) p.reject(new Error('the page closed'))
    this.pending.clear()
  }

  private open(target: Target): Promise<void> {
    return new Promise((resolve) => {
      const ws = new WebSocket(throughEndpoint(target.webSocketDebuggerUrl!, this.endpoint))
      this.ws = ws
      this.current = target.id
      ws.onopen = async () => {
        try {
          await this.send('Page.enable')
          const metrics = await this.send('Page.getLayoutMetrics').catch(() => null)
          const vp = metrics?.cssVisualViewport ?? metrics?.layoutViewport
          if (vp) this.size = { width: vp.clientWidth, height: vp.clientHeight }
          await this.send('Page.startScreencast', {
            format: 'jpeg',
            quality: this.opts.quality ?? 70,
            maxWidth: this.opts.maxWidth ?? 1600,
            maxHeight: this.opts.maxHeight ?? 1200,
            everyNthFrame: 1
          })
          this.setStatus({ state: 'live', url: target.url, title: target.title, message: undefined })
        } catch (e) {
          this.setStatus({ state: 'error', message: (e as Error).message })
        }
        resolve()
      }
      ws.onmessage = (ev) => ws === this.ws && this.receive(String(ev.data))
      ws.onerror = () => {
        if (this.status.state === 'connecting') {
          this.setStatus({ state: 'error', message: 'Could not connect to the agent’s page.' })
          resolve()
        }
      }
      ws.onclose = () => {
        // A page left for another tab is closed by follow(), which has already moved on.
        if (ws !== this.ws) return
        this.rejectPending()
        this.takenOver = false
        // Claude closed the tab shown: show the one it is on now, if any.
        if (!this.closedByUs) void this.follow(true)
      }
    })
  }

  private receive(raw: string) {
    let msg: any
    try {
      msg = JSON.parse(raw)
    } catch {
      return
    }
    if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message ?? 'CDP error'))
      else p.resolve(msg.result ?? {})
      return
    }
    if (msg.method === 'Page.screencastFrame') {
      const { data, metadata, sessionId } = msg.params
      void this.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
      if (metadata?.deviceWidth) this.size = { width: metadata.deviceWidth, height: metadata.deviceHeight }
      this.onFrame({ data, width: this.size.width, height: this.size.height })
    } else if (msg.method === 'Page.frameNavigated' && !msg.params?.frame?.parentId) {
      this.setStatus({ url: msg.params.frame.url })
    } else if (msg.method === 'Inspector.detached') {
      this.setStatus({ state: 'closed', message: 'Another tool took the agent’s page.' })
    }
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('not connected'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
  }

  /** Take over (forward input) or hand back (stop forwarding). The agent keeps its page either way. */
  setTakeOver(on: boolean) {
    this.takenOver = on && this.status.state === 'live'
    if (!this.takenOver && this.buttons) {
      this.buttons = 0
    }
    this.setStatus({})
  }

  get isTakenOver() {
    return this.takenOver
  }

  /** Forwards one input event, only while taken over. Returns whether it was sent. */
  async input(e: LiveInput): Promise<boolean> {
    if (!this.takenOver) return false
    const at = (x: number, y: number) => ({
      x: Math.round(Math.min(Math.max(x, 0), 1) * this.size.width),
      y: Math.round(Math.min(Math.max(y, 0), 1) * this.size.height)
    })
    if (e.kind === 'mouse') {
      const button = e.button ?? 'left'
      if (e.type === 'down') this.buttons |= BUTTON_MASK[button]
      if (e.type === 'up') this.buttons &= ~BUTTON_MASK[button]
      await this.send('Input.dispatchMouseEvent', {
        type: e.type === 'down' ? 'mousePressed' : e.type === 'up' ? 'mouseReleased' : 'mouseMoved',
        ...at(e.x, e.y),
        button: e.type === 'move' ? (this.buttons ? button : 'none') : button,
        buttons: this.buttons,
        clickCount: e.type === 'move' ? 0 : (e.clickCount ?? 1),
        modifiers: e.modifiers ?? 0
      })
    } else if (e.kind === 'wheel') {
      await this.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel', ...at(e.x, e.y), deltaX: e.deltaX, deltaY: e.deltaY, modifiers: e.modifiers ?? 0
      })
    } else {
      const printable = e.key.length === 1
      const modifiers = e.modifiers ?? 0
      const typing = printable && !(modifiers & (2 | 4)) // no Ctrl or Meta
      if (e.type === 'down') {
        await this.send('Input.dispatchKeyEvent', {
          type: typing ? 'keyDown' : 'rawKeyDown',
          key: e.key, code: e.code, windowsVirtualKeyCode: e.keyCode ?? 0, modifiers,
          ...(typing ? { text: e.key, unmodifiedText: e.key } : e.key === 'Enter' ? { text: '\r' } : {})
        })
      } else {
        await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: e.key, code: e.code, windowsVirtualKeyCode: e.keyCode ?? 0, modifiers })
      }
    }
    return true
  }

  /** The page as a PNG (base64), what "Comment on this screen" attaches while Claude's browser is shown. */
  async capture(): Promise<string> {
    const r = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    return String(r.data ?? '')
  }

  /** Back, forward or reload in the agent's page; only while the person has taken over. */
  async history(dir: 'back' | 'forward' | 'reload'): Promise<boolean> {
    if (!this.takenOver) return false
    if (dir === 'reload') {
      await this.send('Page.reload')
      return true
    }
    const h = await this.send('Page.getNavigationHistory')
    const entry = h.entries?.[h.currentIndex + (dir === 'back' ? -1 : 1)]
    if (!entry) return false
    await this.send('Page.navigateToHistoryEntry', { entryId: entry.id })
    return true
  }

  /** Opens a URL in the agent's page; only while the person has taken over. */
  async navigate(url: string): Promise<boolean> {
    if (!this.takenOver || !/^https?:\/\//.test(url)) return false
    await this.send('Page.navigate', { url })
    return true
  }

  async stop() {
    this.closedByUs = true
    this.takenOver = false
    if (this.watch) clearInterval(this.watch)
    this.watch = null
    try {
      await this.send('Page.stopScreencast')
    } catch {
      // already gone
    }
    this.ws?.close()
    this.ws = null
  }
}
