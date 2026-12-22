// The browser pane's main-process side (design.md section 16): where a card's app is, which session the webview
// uses, the engine's start/stop/restart, the live view of Claude's browser, captures, and the rules every webview
// follows. The renderer gets URLs from here and never builds one; it never sees a port or a host either.
//
// Where the app is, is a PreviewResolver. `local` (now): the slot's URL is loopback already (Chromium resolves
// slotN.localhost to 127.0.0.1), so the webview loads it as it is. `ssh` (with machines, section 13): the machine's
// SSH connection forwards the slot's web and API ports to local ephemeral ports, and the card's webview session gets
// a PAC proxy (session.fromPartition(partition).setProxy({ pacScript })) mapping slotN.localhost:<port> to the
// forward, so hostnames, cookies and the agent's view stay the same and nobody sees a port. The agent browser's CDP
// endpoint goes through the same forward (cdpEndpoint).
import { app, BrowserWindow, clipboard, ipcMain, session, shell, webContents, type IpcMainInvokeEvent, type Session, type WebContents } from 'electron'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { firstPage, linkTarget, paneMayHave, partitionFor, resolveAddress, toAppState, type AppAction, type AppLine, type AppState, type EngineSlot, type PaneTrust } from '../shared/browser'
import type { LiveFrame, LiveInput, LiveStatus, StreamLine } from '../shared/types'
import { LiveBrowser, type LiveSource } from './cdp'
import { StandInBrowser } from './standin-browser'
import { appSlot } from '../shared/multi'
import { toStackPages } from '../shared/pane-tabs'
import { demoApps } from './fixtures-multi'
import { demoKind } from './fixtures-chat'
import { DemoPages } from './fixtures-pages'
import { parseKey } from './homes'
import { APP_STEPS, DemoSteps } from './fixtures-progress'
import { toWorking } from '../shared/progress'
import type { DataSource } from './datasource'
import { watchUnanswered } from './unanswered'
import { appShortcut } from '../shared/shortcuts'
import { osOf } from '../shared/platform'
import { FILES_PARTITION, FILES_SCHEME, WEB_PARTITION } from '../shared/pane-tabs'
import { fileOf } from '../shared/pane-model'

export interface Resolved {
  /** What the webview loads first. */
  url: string
  /** Its persistent session: one per repository's stack and slot. */
  partition: string
}

export interface PreviewResolver {
  readonly kind: 'local' | 'ssh' | 'machines'
  /** The page and session for a running slot, after any forwards and proxy are in place; null when nothing runs. */
  resolve(slot: EngineSlot): Promise<Resolved | null>
  /** The agent browser's debugging endpoint as this Mac reaches it; `machine`: the machine that browser runs on. */
  cdpEndpoint(endpoint: string, machine?: string | null): Promise<string>
  dispose(): void
}

export class LocalResolver implements PreviewResolver {
  readonly kind = 'local' as const
  async resolve(slot: EngineSlot): Promise<Resolved | null> {
    if (slot.state !== 'running' || !slot.url || !/^https?:\/\//.test(slot.url)) return null
    return { url: firstPage(slot) ?? slot.url, partition: partitionFor(slot.stack, slot.slot, slot.url) }
  }
  async cdpEndpoint(endpoint: string) {
    return endpoint
  }
  dispose() {}
}

type Streamed = (sender: WebContents, id: string, run: (onLine: (l: StreamLine) => void) => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>

export function toAppLine(l: StreamLine): AppLine | null {
  if (l.type !== 'flow') return null
  if (l.event === 'step' && typeof l.step === 'string') return { kind: 'step', step: l.step }
  // A card with several repositories also streams each repository's slot (with `repo`); the card's state is the group's.
  if (l.event === 'slot' && !l.repo) return { kind: 'state', state: toAppState(l.slot as EngineSlot) }
  if (l.event === 'output' && typeof l.text === 'string') return { kind: 'output', text: l.text }
  if (l.event === 'progress') {
    const working = toWorking(l)
    return working ? { kind: 'progress', working } : null
  }
  if (l.event === 'exit') {
    const state = toAppState(l.slot as EngineSlot)
    const result = l.result === 'stopped' || l.result === 'not running' || l.result === 'error' ? l.result : undefined
    return { kind: 'exit', code: Number(l.code ?? 1), error: l.error ? state.error ?? String(l.error) : null, state, ...(result ? { result } : {}) }
  }
  return null
}

// ------------------------------------------------------------------------------------------------ demo slots

/**
 * The app with demo data (FLOW_APP_DEMO / fixtures), or an engine without the /app route: a stand-in that walks the
 * same states with a little web app of its own. FLOW_APP_DEMO_APP (JSON, task name → none | no_setup | busy | fail |
 * running) sets where a card starts; FLOW_APP_DEMO_SPEED scales the steps.
 */
export class DemoSlots {
  private slots = new Map<string, EngineSlot & { built?: boolean }>()
  private server: Server | null = null
  private base = ''
  private plan: Record<string, string>
  private logs = new Map<string, string>()
  private pages = new DemoPages()

  constructor(private titles: () => Promise<{ name: string; title: string; kind: string }[]> = async () => []) {
    try {
      this.plan = JSON.parse(process.env.FLOW_APP_DEMO_APP || '{}')
    } catch {
      this.plan = {}
    }
  }

  private async serve(): Promise<string> {
    if (this.base) return this.base
    let warmFrom: number | undefined
    const server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0]
      const page = DEMO_PAGES[path]
      // A backend still starting: /api/warm answers 502 for its first 3 seconds, as a gateway does before the server
      // behind it is up (main/unanswered.ts reloads the page once it answers).
      if (path === '/api/warm') {
        warmFrom ??= Date.now()
        const up = Date.now() - warmFrom > 3000
        res.writeHead(up ? 200 : 502, { 'Content-Type': 'application/json' }).end(up ? '{"ok":true}' : '{"error":"bad gateway"}')
        return
      }
      if (path === '/favicon.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.from(DEMO_ICON, 'base64'))
        return
      }
      if (path.startsWith('/outside/')) {
        res.writeHead(302, { Location: `http://127.0.0.1:${(server.address() as AddressInfo).port}/signed-in` }).end()
        return
      }
      res.writeHead(page ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' }).end(demoPage(page ?? { title: 'Not found', body: '<h1>Not found</h1>' }))
    })
    this.server = server
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
    server.unref()
    this.base = `http://slot1.localhost:${(server.address() as AddressInfo).port}`
    return this.base
  }

  private get(task: string): EngineSlot & { built?: boolean } {
    let s = this.slots.get(task)
    if (!s) {
      const plan = this.plan[task] ?? 'none'
      const state = ['no_setup', 'busy', 'running', 'stopped'].includes(plan) ? plan : plan === 'changed' ? 'running' : 'none'
      s = { state, url: null, error: null, log: null, holders: [], stack: 'demo', slot: 1, reloads: plan !== 'changed', changed: plan === 'changed', ...demoKind(task) }
      this.slots.set(task, s)
    }
    return s
  }

  async app(task: string): Promise<EngineSlot> {
    const s = this.get(task)
    if (s.state === 'running' && !s.url) s.url = await this.serve()
    if (s.state === 'busy' && !s.holders?.length) s.holders = await this.holders(task)
    const apps = demoApps(task, s)
    // The stack's other pages while it runs: an admin and a mail inbox, and on a card of one app the app itself by
    // its own name, as a profile lists it (fixtures-pages.ts).
    const pages = s.state === 'running' && s.url
      ? [...(apps ? [] : [{ id: 'web', name: 'Acme', kind: 'app', url: s.url }]), ...(await this.pages.pages())]
      : undefined
    return { ...s, ...(apps ? { apps } : {}), ...(pages ? { pages } : {}) }
  }

  private async holders(task: string) {
    const others = (await this.titles()).filter((t) => t.name !== task).slice(0, 3)
    return others.map((t, i) => ({ slot: i + 1, task: t.name, title: t.title, kind: t.kind }))
  }

  async appLog(task: string) {
    return this.logs.get(task) ?? ''
  }

  /** Setting up how the repo runs finished (stack-init's done said ready): the app can start now. */
  setUp(task: string) {
    const s = this.get(task)
    if (s.state === 'no_setup') s.state = 'none'
  }

  async appAction(task: string, body: { action: AppAction; slot?: number }, onLine: (l: StreamLine) => void) {
    const s = this.get(task)
    const speed = Number(process.env.FLOW_APP_DEMO_SPEED || 1)
    const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms / speed))
    const emit = (patch: Partial<EngineSlot>) => {
      Object.assign(s, patch)
      onLine({ type: 'flow', event: 'slot', slot: { ...s } })
    }
    const exit = (code: number, error: string | null, result?: string) =>
      onLine({ type: 'flow', event: 'exit', code, error, log: s.log, slot: { ...s }, ...(result ? { result } : {}) })
    const log: string[] = []
    if (body.action === 'stop') {
      if (body.slot) {
        // Stopping a holder frees a slot for this card.
        s.holders = []
        emit({ state: 'none' })
        return exit(0, null, 'stopped')
      }
      const was = s.state === 'running' || s.state === 'starting'
      emit({ state: 'stopped', url: null, changed: false })
      return exit(0, null, was ? 'stopped' : 'not running')
    }
    if (s.state === 'no_setup') return exit(1, 'This repository has no stack profile yet.')
    if (s.state === 'busy') return exit(1, null)
    emit({ state: 'starting', error: null, step: null })
    const steps = body.action === 'restart' ? ['starting', 'waiting'] : ['restoring', 'starting', 'waiting']
    // The same progress lines as the engine's start (lib/flowpreview.py, shared/progress.ts).
    const progress = new DemoSteps('app', APP_STEPS, body.action === 'restart' ? 3 : 1)
    for (const step of steps) {
      emit({ step })
      onLine({ type: 'flow', event: 'step', step })
      progress.step(APP_STEPS.findIndex((s) => s[0] === step) + 1)
      onLine({ type: 'flow', event: 'progress', ...progress.event() })
      log.push(`flow stack: slot 1: ${step}`)
      await wait(700)
      if (step === 'starting' && this.plan[task] === 'fail' && !s.built) {
        s.built = true // the next try works, as a Retry after fixing something would
        log.push('Error response from daemon: container acme-api exited (3)', "flow stack: the app's container exited (code 3)")
        this.logs.set(task, log.join('\n'))
        emit({ state: 'failed', step: null, error: 'It stopped while it was starting.', log: 'logs/app-slot-start.log' })
        progress.end('failed')
        onLine({ type: 'flow', event: 'progress', ...progress.event() })
        return exit(1, s.error ?? null)
      }
    }
    this.logs.set(task, log.join('\n'))
    progress.end('done')
    onLine({ type: 'flow', event: 'progress', ...progress.event() })
    emit({ state: 'running', step: null, url: await this.serve(), changed: false, reloads: true })
    return exit(0, null)
  }

  dispose() {
    this.server?.close()
    this.pages.dispose()
  }
}

const DEMO_PAGES: Record<string, { title: string; body: string }> = {
  '/warming-up': {
    title: 'Dashboard',
    body: `<h1>Dashboard</h1><div class=card id=warm>Loading…</div>
<script>fetch('/api/warm').then(r => r.ok ? r.json() : Promise.reject()).then(() => { document.getElementById('warm').textContent = 'Ready' }, () => {})</script>`
  },
  '/': {
    title: 'Projects',
    body: `<h1>Projects</h1><div class=card>Three projects, last changed today.</div>
<div class=card><a href='/settings/members' id=members>Manage members</a> · <a href='/help' target='_blank' id=newtab>Open help in a new window</a>
· <a href='mailto:help@example.com' id=mail>Email support</a> · <a href='/outside/login' id=signin>Sign in with Example</a></div>`
  },
  '/settings/members': {
    title: 'Members',
    body: `<h1>Members</h1><div class=card><table><tr><td>Ada Byron</td><td>ada@example.com</td><td>Admin</td></tr>
<tr><td>Grace Hopper</td><td>grace@example.com</td><td>Member</td></tr><tr><td>Alan Kay</td><td>alan@example.com</td><td>Member</td></tr></table></div>
<button id=export onclick="this.textContent='members.csv downloaded'">Export as CSV</button>`
  },
  '/help': { title: 'Help', body: '<h1>Help</h1><div class=card>Ask in #support, or write to help@example.com.</div>' },
  '/signed-in': { title: 'Signed in', body: '<h1>Signed in</h1><div class=card>You are signed in. <a href="/">Back to Acme</a>.</div>' },
  // For the pane's saved test logins and their Fill (flow#6): a hidden field first, as real sign-in pages have.
  '/login': { title: 'Sign in', body: '<h1>Welcome back</h1><div class=card><input type=text name=search style="display:none"> <input type=email name=email placeholder=Email> <input type=password name=password placeholder=Password> <button>Continue with Email</button></div>' }
}

/** The demo app's tab icon: one blue pixel. */
const DEMO_ICON = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQTX79HwAElwJzVt2vfAAAAABJRU5ErkJggg=='

function demoPage(p: { title: string; body: string }) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${p.title}</title><link rel="icon" href="/favicon.png"><style>
body{font:15px -apple-system,system-ui,sans-serif;margin:0;background:#f6f6f4;color:#1d1d1f}header{background:#1f2430;color:#fff;
padding:14px 24px;display:flex;gap:18px;align-items:center}header b{margin-right:12px}header a{color:#cfd3dc;text-decoration:none}
main{padding:28px 24px;max-width:760px}.card{background:#fff;border:1px solid #e6e6e3;border-radius:10px;padding:18px 20px;margin-bottom:14px}
td{padding:8px 14px 8px 0;border-bottom:1px solid #eee}a{color:#2b59c3}button{font:inherit;padding:8px 14px;border-radius:8px;border:1px solid #ccc;background:#fff}
</style></head><body><header><b>Acme</b><a href="/">Projects</a><a href="/settings/members">Members</a></header><main>${p.body}</main></body></html>`
}

// ------------------------------------------------------------------------------------------------ the service

export class Previews {
  private last = new Map<string, EngineSlot>()
  readonly demo: DemoSlots
  private live: { browser: LiveSource; owner: WebContents } | null = null

  constructor(private ds: () => Promise<DataSource>, private resolver: PreviewResolver = new LocalResolver()) {
    this.demo = new DemoSlots(async () => (await (await ds()).tasks()).map((t) => ({ name: t.name, title: t.title, kind: t.kind })))
  }

  /** The engine's /app route, or the stand-in where there is none (demo data, an older flow). A card on another
   * machine always goes to its own home. */
  private async source(task: string): Promise<Pick<Required<DataSource>, 'app' | 'appAction' | 'appLog'>> {
    const s = await this.ds()
    if ((s.kind === 'fixtures' && !parseKey(task).machine) || !s.app || !s.appAction || !s.appLog) return this.demo
    return s as Required<DataSource>
  }

  async state(task: string): Promise<AppState> {
    const src = await this.source(task)
    try {
      const raw = await src.app(task)
      this.last.set(task, raw)
      return toAppState(raw)
    } catch (e) {
      // A flow without the route answers 404: the stand-in takes over for good.
      if (/not found|404|no such endpoint/i.test(String((e as Error).message))) {
        const raw = await this.demo.app(task)
        this.last.set(task, raw)
        return toAppState(raw)
      }
      throw e
    }
  }

  /** Where the card's app is; `repo`: that repository's app, for a card across repositories (design.md section 20). */
  async open(task: string, repo?: string): Promise<Resolved | null> {
    const raw = this.last.get(task) ?? (await this.state(task), this.last.get(task))
    const which = raw && repo ? (appSlot(raw, repo) as EngineSlot | null) : raw
    const r = which ? await this.resolver.resolve(which) : null
    // The slot now serves this card's code: the person's own (a build card) or a PR's (a review card).
    if (r) trustSlot(r.partition, await this.trustOf(task))
    return r
  }

  /**
   * One of the stack's pages beyond the app (its admin, its mail inbox, a database admin; AppState.pages), by its id:
   * the page's own URL, in the session of the app it belongs to (that repository's on a card across several). Resolving
   * that app puts the page in reach: on this Mac it loads as it is; on another machine its port joins the ports the
   * card's proxy reaches (preview-ssh.ts), as a mock's does. Null when the app isn't running or has no such page.
   */
  async page(task: string, id: string): Promise<Resolved | null> {
    const find = (raw: EngineSlot | undefined) => toStackPages(raw?.pages).find((p) => p.id === id)
    let raw = this.last.get(task)
    if (!raw || !find(raw)) {
      await this.state(task)
      raw = this.last.get(task)
    }
    const page = find(raw)
    if (!raw || !page) return null
    const app = page.repo ? (appSlot(raw, page.repo) as EngineSlot | null) : raw
    const r = app ? await this.resolver.resolve({ ...app, pages: [page] }) : null
    if (!r) return null
    trustSlot(r.partition, await this.trustOf(task))
    return { url: page.url, partition: r.partition }
  }

  /** A build card's app is the person's own; anything else, or a card that cannot be read, is treated as a PR's. */
  private async trustOf(task: string): Promise<PaneTrust> {
    const kind = await (await this.ds()).task(task).then((s) => s.task?.kind, () => null)
    return kind === 'build' ? 'own' : 'review'
  }

  /** The URL for what the person typed in the address bar, in this card's app (that repository's) only. */
  async go(task: string, input: string, repo?: string): Promise<string | null> {
    const r = await this.open(task, repo)
    return r ? resolveAddress(input, r.url) : null
  }

  async action(task: string, action: AppAction, slot: number | undefined, onLine: (l: AppLine) => void) {
    const src = await this.source(task)
    await src.appAction(task, slot ? { action, slot } : { action }, (l) => {
      if (l.type === 'flow' && (l.event === 'slot' || l.event === 'exit') && l.slot) this.last.set(task, l.slot as EngineSlot)
      const line = toAppLine(l)
      if (line) onLine(line)
    })
  }

  async log(task: string) {
    return (await this.source(task)).appLog(task)
  }

  // ---------------------------------------------------------------------------------------------- Claude's browser
  // One live view at a time: the window that opened it gets the frames. Input goes through only while taken over;
  // LiveBrowser enforces that, so a renderer cannot drive the agent's page without the person's click.

  /** Whether Claude's browser is open; `task`: on that card's machine. */
  async agentBrowser(task?: string): Promise<boolean> {
    return (await (await this.ds()).browser(task).catch(() => ({ running: false }))).running
  }

  /** Where the live view connects for a card: its machine's agent browser, forwarded over that machine's ssh. */
  async liveEndpoint(task?: string): Promise<{ endpoint: string } | { message: string }> {
    const info = await (await this.ds()).browser(task).catch((e) => ({ running: false, endpoint: null, error: String(e?.message ?? e) }))
    if (!info.endpoint) return { message: 'error' in info ? info.error : 'Flow’s browser is not open. It opens while Flow tests the change.' }
    return { endpoint: await this.resolver.cdpEndpoint(info.endpoint, 'machine' in info ? info.machine : null) }
  }

  async stopLive() {
    const l = this.live
    this.live = null
    await l?.browser.stop()
  }

  /** `page`: one tab of the browser only, a replay's (design.md section 41); the demo data's own made-up ones are its
   * stand-in page (standin-browser.ts). */
  async startLive(owner: WebContents, task?: string, page?: string): Promise<LiveStatus> {
    await this.stopLive()
    let last: LiveStatus = { state: 'connecting', takenOver: false }
    const onFrame = (frame: LiveFrame) => !owner.isDestroyed() && owner.send('live-frame', frame)
    const onStatus = (status: LiveStatus) => {
      last = status
      if (!owner.isDestroyed()) owner.send('live-status', status)
    }
    const s = await this.ds()
    const standIn = page && task && s.replayStandIn ? await s.replayStandIn(task, page).catch(() => null) : null
    let browser: LiveSource
    if (standIn) {
      browser = new StandInBrowser(() => s.replayStandIn!(task!, page!), onFrame, onStatus)
    } else {
      const at = await this.liveEndpoint(task)
      if ('message' in at) return { state: 'none', takenOver: false, message: at.message }
      // Another machine's is reached through a forward, which can be lost and put back while it shows.
      const again = async () => {
        const now = await this.liveEndpoint(task)
        if ('message' in now) throw new Error(now.message)
        return now.endpoint
      }
      browser = new LiveBrowser(at.endpoint, onFrame, onStatus, { ...(page ? { pin: page } : {}), ...(task && parseKey(task).machine ? { again } : {}) })
    }
    this.live = { browser, owner }
    owner.once('destroyed', () => this.live?.owner === owner && void this.stopLive())
    await browser.start()
    return last
  }

  liveOf(sender: WebContents) {
    return this.live?.owner === sender ? this.live.browser : null
  }

  dispose() {
    void this.stopLive()
    this.demo.dispose()
    this.resolver.dispose()
  }
}

// ------------------------------------------------------------------------------------------------ rules and IPC

/** Each webview's icons, as its page names them. */
const favicons = new Map<number, string[]>()
const MAX_FAVICON = 256 * 1024

/**
 * flow-file://favicon/<webview>?u=<icon>: a pane tab's icon, fetched through that webview's own session (its proxy
 * for another machine's app, its cookies), and only an icon that page named. The window loads no image from a local
 * server itself, so its content policy needs none.
 */
export async function paneFavicon(id: number, u: string): Promise<Response> {
  const none = () => new Response('Not found', { status: 404 })
  const wc = Number.isInteger(id) ? webContents.fromId(id) : undefined
  if (!wc || wc.isDestroyed() || wc.getType() !== 'webview' || !/^https?:\/\//.test(u) || !favicons.get(id)?.includes(u)) return none()
  try {
    const r = await wc.session.fetch(u, { signal: AbortSignal.timeout(5000) })
    const type = r.headers.get('content-type') ?? ''
    if (!r.ok || !type.startsWith('image/')) {
      void r.body?.cancel().catch(() => {})
      return none()
    }
    const bytes = await r.arrayBuffer()
    return bytes.byteLength <= MAX_FAVICON ? new Response(bytes, { headers: { 'Content-Type': type } }) : none()
  } catch {
    return none()
  }
}

/** Whose code each slot's session serves now (Previews.open); a session nobody said is strict. */
const trusted = new WeakMap<Session, PaneTrust>()
function trustSlot(partition: string, trust: PaneTrust) {
  // Electron's session exists only in the app's main process; the unit tests run Previews without one.
  if (session) trusted.set(session.fromPartition(partition), trust)
}
const trustOf = (ses: Session): PaneTrust => trusted.get(ses) ?? 'review'

const guarded = new WeakSet<Session>()
/** A slot's session (its webviews and their sign-in popups), and the kept profile for typed addresses: the permissions
 * paneMayHave allows for whose code it serves, asked at the time (a typed address is nobody's own, so strict), and no
 * devices (the pane has no chooser for one either way). */
function guardPermissions(ses: Session) {
  if (guarded.has(ses)) return
  guarded.add(ses)
  ses.setPermissionRequestHandler((_wc, permission, callback, details) =>
    callback(paneMayHave(permission, trustOf(ses), 'externalURL' in details ? details.externalURL : undefined)))
  ses.setPermissionCheckHandler((_wc, permission) => paneMayHave(permission, trustOf(ses)))
  ses.setDevicePermissionHandler(() => false)
}

/** Which of the pane's profiles a webview's session is. */
type Profile = 'slot' | 'web' | 'files'
function profileOf(ses: Session): Profile {
  if (ses === session.fromPartition(FILES_PARTITION)) return 'files'
  if (ses === session.fromPartition(WEB_PARTITION)) return 'web'
  return 'slot'
}

/** The webview a partition and a first page may attach as: a slot's session with a web page, the kept web profile with
 * a web page, or the files profile with a chat's file only. Anything else is refused. */
export function attachable(partition: string | undefined, src: string | undefined): boolean {
  const p = partition ?? ''
  const at = src ?? ''
  if (p === FILES_PARTITION) return at.startsWith(`${FILES_SCHEME}://`)
  const web = /^https?:|^about:blank$/.test(at)
  return web && (p === WEB_PARTITION || /^persist:slot-[\w.-]+$/.test(p))
}

/** Whether two addresses are files of the same chat. */
const sameChat = (a: string, b: string) => {
  const x = fileOf(a)
  return x != null && x.chat === fileOf(b)?.chat
}

/** Every webview: no Node, no preload, and only the pane's profiles (attachable). In a slot's session or the web
 * profile, new-window links become tabs in the pane, a sign-in popup keeps its opener in a small window, and other
 * schemes go to the system or nowhere (linkTarget, by whose code the slot serves). A chat's file stays in its own
 * chat's folder: a file of another chat or a web link from it opens as a tab of its own (a web tab in the web
 * profile), never in place. */
export function installWebviewRules() {
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-attach-webview', (event, prefs, params) => {
      delete prefs.preload
      prefs.nodeIntegration = false
      prefs.nodeIntegrationInSubFrames = false
      prefs.contextIsolation = true
      prefs.sandbox = true
      prefs.webSecurity = true
      prefs.allowRunningInsecureContent = false
      if (params.partition === FILES_PARTITION) {
        // A PDF shows in Chromium's own viewer.
        prefs.plugins = true
        prefs.spellcheck = false
      }
      if (!attachable(params.partition, params.src)) event.preventDefault()
    })
    if (contents.getType() !== 'webview') return
    const profile = profileOf(contents.session)
    const id = contents.id
    // The files profile's own session rules (no permissions, no request but its chat's folder) are the chat files'
    // (main/chat-files.ts lockDownFiles): a session takes one such handler.
    if (profile !== 'files') guardPermissions(contents.session)
    // A page whose server is not answering yet reloads once it answers (main/unanswered.ts): the stack's own pages.
    if (profile === 'slot') watchUnanswered(contents)
    // Flow's own shortcuts reach Flow while the page has the keyboard (shared/shortcuts.ts).
    contents.on('before-input-event', (event, input) => {
      const key = appShortcut(input, osOf(process.platform))
      if (!key) return
      event.preventDefault()
      contents.hostWebContents?.send('app-shortcut', key)
    })
    contents.on('page-favicon-updated', (_e, icons) => favicons.set(id, icons))
    contents.once('destroyed', () => favicons.delete(id))
    const newTab = (url: string) => contents.hostWebContents?.send('app-new-tab', { from: contents.id, url })
    if (profile === 'files') {
      const own = (url: string) => sameChat(url, contents.getURL())
      contents.setWindowOpenHandler(({ url }) => {
        if (own(url) || /^https?:/.test(url)) newTab(url)
        else if (linkTarget(url, 'review') === 'system') void shell.openExternal(url)
        return { action: 'deny' }
      })
      contents.on('will-navigate', (event, url) => {
        if (own(url)) return
        event.preventDefault()
        if (/^https?:/.test(url)) newTab(url)
        else if (linkTarget(url, 'review') === 'system') void shell.openExternal(url)
      })
      // A file redirects nowhere but to the files scheme (the protocol handler never sends it anywhere else).
      contents.on('will-redirect', (event, url) => !url.startsWith(`${FILES_SCHEME}://`) && event.preventDefault())
      return
    }
    contents.setWindowOpenHandler(({ url, disposition }) => {
      const where = linkTarget(url, trustOf(contents.session))
      if (where === 'system') void shell.openExternal(url)
      if (where !== 'pane') return { action: 'deny' }
      // window.open with a size (an OAuth popup) needs its opener to hand the sign-in back.
      if (disposition === 'new-window')
        return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 700, autoHideMenuBar: true,
          webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } } }
      newTab(url)
      return { action: 'deny' }
    })
    contents.on('will-navigate', (event, url) => {
      const where = linkTarget(url, trustOf(contents.session))
      if (where === 'pane') return
      event.preventDefault()
      if (where === 'system') void shell.openExternal(url)
    })
  })
}

/**
 * A page's developer tools in a window of their own, over Flow at a normal size: a child of Flow's window, so macOS
 * keeps it floating there even when Flow is full screen, instead of opening it as a full-screen space of its own
 * (2026-12-14). One per page; asking again brings it forward.
 */
const devtoolsWindows = new Map<number, BrowserWindow>()
function openDevtools(e: IpcMainInvokeEvent, wc: WebContents | null) {
  if (!wc) return
  const open = devtoolsWindows.get(wc.id)
  if (open && !open.isDestroyed()) return open.focus()
  const parent = BrowserWindow.fromWebContents(e.sender) ?? undefined
  const b = parent?.getBounds()
  const width = 960, height = 640
  const win = new BrowserWindow({
    parent, width, height, fullscreenable: false, title: 'Developer tools',
    ...(b ? { x: Math.round(b.x + (b.width - width) / 2), y: Math.round(b.y + (b.height - height) / 2) } : {})
  })
  devtoolsWindows.set(wc.id, win)
  win.on('closed', () => {
    devtoolsWindows.delete(wc.id)
    if (!wc.isDestroyed()) wc.closeDevTools()
  })
  wc.setDevToolsWebContents(win.webContents)
  wc.openDevTools({ mode: 'detach' })
  wc.once('devtools-closed', () => !win.isDestroyed() && win.close())
}

/** A webview of the window that asks: never another window's, never the app itself. */
function guestOf(e: IpcMainInvokeEvent, id: unknown): WebContents | null {
  const wc = typeof id === 'number' ? webContents.fromId(id) : undefined
  return wc && wc.getType() === 'webview' && wc.hostWebContents === e.sender ? wc : null
}

export function registerPreviewIpc(previews: Previews, streamed: Streamed) {
  ipcMain.handle('app-state', (_e, task: string) => previews.state(String(task)))
  const given = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
  ipcMain.handle('app-open', (_e, task: string, repo?: string) => previews.open(String(task), given(repo)))
  ipcMain.handle('app-page', (_e, task: string, id: string) => previews.page(String(task), String(id ?? '')))
  ipcMain.handle('app-go', (_e, task: string, input: string, repo?: string) => previews.go(String(task), String(input ?? ''), given(repo)))
  ipcMain.handle('app-log', (_e, task: string) => previews.log(String(task)).catch((err: Error) => err.message))
  ipcMain.handle('app-action', (e, id: string, task: string, action: AppAction, slot?: number) =>
    streamed(e.sender, id, async (onLine) => {
      if (!['start', 'stop', 'restart', 'run-pr'].includes(action)) throw new Error('No such action.')
      await previews.action(String(task), action, typeof slot === 'number' ? slot : undefined, onLine as unknown as (l: AppLine) => void)
      return {}
    }))
  ipcMain.handle('app-agent', (_e, task?: string) => previews.agentBrowser(given(task)))
  // "Comment on this screen": the visible page of one of this window's webviews, as PNG bytes.
  ipcMain.handle('app-capture', async (e, id: number) => {
    const wc = guestOf(e, id)
    if (!wc) return null
    return new Uint8Array((await wc.capturePage()).toPNG())
  })
  ipcMain.handle('app-devtools', (e, id: number) => openDevtools(e, guestOf(e, id)))
  ipcMain.handle('app-copy', (_e, url: string) => {
    if (/^https?:\/\//.test(String(url))) clipboard.writeText(String(url))
  })
  ipcMain.handle('app-external', (_e, url: string) => {
    if (/^https?:\/\//.test(String(url))) void shell.openExternal(String(url))
  })
  // Claude's browser, live.
  ipcMain.handle('live-start', (e, task?: string, page?: string) => previews.startLive(e.sender, given(task), given(page)))
  ipcMain.handle('live-stop', (e) => (previews.liveOf(e.sender) ? previews.stopLive() : undefined))
  ipcMain.handle('live-takeover', (e, on: boolean) => {
    const b = previews.liveOf(e.sender)
    b?.setTakeOver(Boolean(on))
    return b?.isTakenOver ?? false
  })
  ipcMain.handle('live-input', async (e, input: LiveInput) => previews.liveOf(e.sender)?.input(input).catch(() => false) ?? false)
  ipcMain.handle('live-history', async (e, dir: 'back' | 'forward' | 'reload') =>
    previews.liveOf(e.sender)?.history(dir).catch(() => false) ?? false)
  ipcMain.handle('live-navigate', async (e, url: string) => previews.liveOf(e.sender)?.navigate(String(url)).catch(() => false) ?? false)
  ipcMain.handle('live-capture', async (e) => {
    const b = previews.liveOf(e.sender)
    if (!b) return null
    const data = await b.capture().catch(() => '')
    return data ? new Uint8Array(Buffer.from(data, 'base64')) : null
  })
}
