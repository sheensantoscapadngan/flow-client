import { rememberBases } from '../shared/picks'
import type { MeaningAsk, ReadSeen } from '../shared/readmarks'
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, powerMonitor, protocol, session, shell } from 'electron'
import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { onHosts } from '../shared/tickets'
import { isGithubUrl } from '../shared/review'
import { partitionFor } from '../shared/browser'
import { METHODS, type MergeMethod } from '../shared/done'
import type { ActionName, ActionOptions, BatchDecision, CardRequest, DecisionChoice, DoctorItem, MachineInfo, OwnFinding, ReviewRequest, StreamLine } from '../shared/types'
import type { LanesPatch } from '../shared/lanes'
import { isLimit, LINE_MAX, LINE_MIN } from '../shared/line'
import type { TestingSettings } from '../shared/unblock'
import type { SavedLogin } from '../shared/test-logins'
import type { ModelsPatch, ToolId } from '../shared/models'
import type { ChatRepoRequest } from '../shared/chats'
import { cleanStart } from '../shared/chatchanges'
import { validHost } from '../shared/link'
import { installWebviewRules, LocalResolver, paneFavicon, Previews, registerPreviewIpc } from './preview'
import { chatFileRequest, chatFileResponse, lockDownFiles } from './chat-files'
import { FILES_PARTITION } from '../shared/pane-tabs'
import { MachineResolvers } from './preview-ssh'
import { flowPublicKey, SshManager } from './ssh'
import { linkDir } from './link'
import { startLink } from './link-flows'
import { helperScript, noMachine, placeFile, registerTerminalIpc, resolveWhere, terminalEnv, Terminals } from './terminals'
import { findPython, pythonProblem } from './python'
import { spawn } from 'node:child_process'
import { appCursorStore, Homes, machineSource, mergedSource } from './homes'
import { thisMachine } from '../shared/platform'
import { CatchUp } from './catchup'
import { Feed, FeedHolds } from './feed'
import { wireNotices, type WiredNotices } from './noticewire'
import { wireOverlay, type WiredOverlay } from './overlay'
import { TurnSharer } from './turnshare'
import { readAsked } from '../shared/askdock'
import { IMAGE_TYPES, MAX_IMAGE, offlineSource, type ChatOp, type DataSource, type SessionKind, type Upload } from './datasource'
import { FixtureSource } from './fixtures'
import { withNet } from './fixtures-net'
import { sendIntent } from './intents'
import { startsWork, type IntentBody, type IntentKind } from '../shared/intent'
import { flowRun, loginEnv, type RunResult } from './flow'
import { cachedFlight, checkEnv, DOCTOR_MAX_AGE, forgetDoctor, localDoctor } from './doctor'
import { linkNewSkills, resolveEngine, shouldLink, terminalCheckout, type Engine } from './engine'
import { filesToWatch, watchForUpdate } from './updated'
import { AutoUpdate, developerIdSigned, FakeUpdater, updatesOff, type Updater } from './autoupdate'
import { autoUpdater } from 'electron-updater'
import { ServiceSource } from './service'
import { machinesOf, registerMachinesIpc } from './machines'
import { registerMocksIpc } from './mocks'
import { behaviourDoc, commentDraft, fileAt, ownFinding, readBehaviour } from './behaviour'
import type { BehaviourWant, CommentAbout } from '../shared/behaviour'
import { askpassPath, SetupRunner, type SetupInput } from './setup'
import { registerRemoteSetupIpc } from './setup-remote'
import { LinuxSetupRunner } from './setup-linux'
import { DemoSetup } from './fixtures-setup'
import { forTerminalCheckout, onlyStopped, type SetupLine, type SetupRunId } from '../shared/setup'
import type { DecisionRequest, EvidenceRequest } from '../shared/record'
import type { DraftAsk } from '../shared/draft'
import type { CaseOp } from '../shared/tests'
import { chatCheckouts } from '../shared/terminal'
import type { StepMark, StepUnblock } from '../shared/step'
import type { AddressDecision, FixOptions } from '../shared/address'
import type { RoundReply } from '../shared/rounds'
import { installCrashGuard, logError, loggedErrors, setupLine } from './crash'
import { parseSupportSaved, supportFileName, type SupportSaved } from '../shared/support'

// A build made for the local update test (README, "Test an update locally") carries its test environment, since the copy
// Squirrel.Mac relaunches after an update gets none: its own user data, demo data and the local feed. Empty in every
// other build, so the feed override below is not even in their code.
declare const __FLOW_UPDATE_TEST_ENV__: string
if (__FLOW_UPDATE_TEST_ENV__) Object.assign(process.env, JSON.parse(__FLOW_UPDATE_TEST_ENV__))

// An error nothing caught goes to the app's log, never to Electron's raw dialog (crash.ts).
const logFile = () =>
  join(process.env.FLOW_APP_USER_DATA ? join(app.getPath('userData'), 'logs') : app.getPath('logs'), 'main.log')
installCrashGuard(logFile, !app.isPackaged)
// The e2e tests read what was logged in this run.
if (process.env.FLOW_APP_USER_DATA) (globalThis as { __flowLoggedErrors?: typeof loggedErrors }).__flowLoggedErrors = loggedErrors

// Tests and side-by-side runs keep their settings apart.
if (process.env.FLOW_APP_USER_DATA) app.setPath('userData', process.env.FLOW_APP_USER_DATA)

protocol.registerSchemesAsPrivileged([
  { scheme: 'flow-file', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }
])

interface Settings {
  repos?: string[]
  /** New card's last repository (its key: owner/name or path) and base branch. */
  newCard?: { repo?: string; base?: string }
  /** The base branch each repository's last change started from, by the same key. */
  bases?: Record<string, string>
  /** Notifications (shared/notice.ts NoticeSettings): this computer's own. */
  notices?: unknown
  /** Ask from anywhere (shared/overlay.ts OverlaySettings): this Mac's own. */
  overlay?: unknown
}

const windowColor = () => (nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff')

/** The `rev` of the answer a picker holds, when it asks for a newer one. */
const revOf = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

const settingsFile = () => join(app.getPath('userData'), 'settings.json')
function readSettings(): Settings {
  try {
    return JSON.parse(readFileSync(settingsFile(), 'utf8'))
  } catch {
    return {}
  }
}
function writeSettings(s: Settings) {
  mkdirSync(app.getPath('userData'), { recursive: true })
  writeFileSync(settingsFile(), JSON.stringify(s, null, 2))
}

let source: DataSource | null = null
let sourceNote = ''

// Demo data is for development and the e2e tests only (FLOW_APP_DEMO=1, or FLOW_APP_DATA=fixtures).
const demo = () => process.env.FLOW_APP_DEMO === '1' || process.env.FLOW_APP_DATA === 'fixtures'
/** A run for a test: its own user data, the demo data, or a hidden window. */
const isTestRun = () => process.env.FLOW_APP_DATA === 'fixtures' || Boolean(process.env.FLOW_APP_USER_DATA) || process.env.FLOW_APP_HIDDEN === '1'
/** How long the machines list waits for remote access while that is starting (it answers in about a second). */
const LINK_START_MS = 8000
// Remote access (main/link.ts) belongs to the person's own Flow: with demo data and in a test run it is off, unless
// the test brought a stand-in for its program (FLOW_APP_LINK). Such a run never reads or writes the person's own
// folder for it under their home folder: FLOW_APP_LINK_DIR is the test's, else an empty one in the run's user data.
const linkAllowed = () => !(demo() || isTestRun()) || Boolean(process.env.FLOW_APP_LINK)
if ((demo() || isTestRun()) && !process.env.FLOW_APP_LINK_DIR) process.env.FLOW_APP_LINK_DIR = join(app.getPath('userData'), 'link')
/** How long a click is kept and sent again while Flow can't be reached: the e2e tests shorten it on the demo data. */
const outboxWindow = () => {
  const ms = (globalThis as { __flowOutboxMs?: number }).__flowOutboxMs
  return process.env.FLOW_APP_DATA === 'fixtures' && typeof ms === 'number' ? { windowMs: ms, retryMs: Math.min(ms, 200) } : {}
}

// The engine: the copy of Flow the app came with (copied to Application Support on first launch of each build), or
// a checkout named by FLOW_APP_ENGINE in development. Resolved once.
const home = () => process.env.HOME || app.getPath('home')
const engineBase = () =>
  process.env.FLOW_APP_USER_DATA ? join(app.getPath('userData'), 'engine') : join(app.getPath('appData'), 'Flow', 'engine')
let engine: Engine | null | undefined
let engineError = ''
function getEngine(): Engine | null {
  if (engine !== undefined) return engine
  try {
    engine = resolveEngine({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, base: engineBase(), home: home() })
  } catch (e) {
    engine = null
    engineError = String((e as Error).message ?? e)
  }
  // Flow isn't in Terminal yet, or is linked to another copy than this one (an earlier build's, say) that is not the
  // person's own checkout: link this one (install.sh is safe to rerun), then check the Mac again so a review or run is
  // not held back by the old answer. flow home sees the new links by itself (flowapi.install_stamp).
  if (engine?.origin === 'bundled') {
    if (shouldLink(home(), engine.root)) execFile('/bin/sh', [join(engine.root, 'install.sh')], () => forgetDoctor())
    // The person's own checkout keeps Terminal; the skills it gained since it was linked are linked for them.
    else linkNewSkills(home(), engine.root)
  }
  return engine
}

/** python3 is a stub that pops up Apple's installer until the Command Line Tools are here, so nothing runs flow before.
 * On Linux there is no such stub: flow can run once python3 is there (setup's system packages bring it). */
let clt = false
/** Setting up an AI tool with demo data, which only acts it out. */
let demoSetup: DemoSetup | null = null
/** What flow waits on before anything runs it, said when it isn't there yet. */
const NEEDS_FIRST = process.platform === 'darwin' ? "Flow needs Apple's Command Line Tools first." : 'Flow needs Python 3 first (setup installs it).'
async function hasCommandLineTools(): Promise<boolean> {
  if (clt) return true
  const env = await loginEnv()
  const [cmd, args] = process.platform === 'darwin' ? ['xcode-select', ['-p']] : ['python3', ['--version']]
  return (clt = await new Promise((done) => execFile(cmd as string, args as string[], { env }, (err) => done(!err))))
}

async function connect(): Promise<DataSource> {
  sourceNote = ''
  if (demo()) {
    const f = new FixtureSource(join(app.getAppPath(), 'fixtures'), Number(process.env.FLOW_APP_SPEED || 1))
    demoSetup = new DemoSetup((tool, state) => f.haveTool(tool, state), Number(process.env.FLOW_APP_SPEED || 1))
    // The e2e tests read what the stand-in agent was sent.
    if (process.env.FLOW_APP_DATA === 'fixtures') (globalThis as { __flowFixtures?: FixtureSource }).__flowFixtures = f
    // The e2e tests' slow and failing calls (fixtures-net.ts), on the test data only.
    return (source = process.env.FLOW_APP_DATA === 'fixtures' ? withNet(f) : f)
  }
  const e = getEngine()
  if (!e) return (source = offlineSource(engineError || 'This copy of the app has no Flow in it.'))
  if (!(await hasCommandLineTools())) return (source = offlineSource(NEEDS_FIRST))
  const svc = new ServiceSource(e.flow)
  try {
    await svc.connect()
    return (source = svc)
  } catch (err) {
    sourceNote = `Flow did not start: ${String((err as Error).message ?? err)}`
    return (source = offlineSource(sourceNote))
  }
}

// One connection at a time: the first screen asks for several things at once, and each `flow home start` racing
// another can start two services and hand the app a token the running one does not hold.
let connecting: Promise<DataSource> | null = null

/** This Mac's flow home (or the demo data, or the offline source). */
async function own(): Promise<DataSource> {
  return source ?? (connecting ??= connect().finally(() => (connecting = null)))
}

/** Notifications, once the app is ready (noticewire.ts). */
let notices: WiredNotices | null = null
/** Ask from anywhere, on a Mac (overlay.ts). */
let overlay: WiredOverlay | null = null
/** Flow's own windows: the small one over other apps is not one a click or the Dock icon brings forward. */
const mainWindows = () => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && !overlay?.is(w))

// Every machine's cards as one (design.md section 13): set up once the app is ready (homes.ts, mergedSource).
let merge: ((base: DataSource) => DataSource) | null = null
let merged: { base: DataSource; source: DataSource } | null = null

/** The app's data: this Mac's home, merged with every other machine's once they are known. */
async function ds(): Promise<DataSource> {
  const base = await own()
  if (!merge) return base
  if (merged?.base !== base) merged = { base, source: merge(base) }
  return merged.source
}

// `flow version --json` changes only with the engine: asked once per engine, however often This Mac's page polls.
const versions = cachedFlight<RunResult>(DOCTOR_MAX_AGE)

/** `fresh`: run doctor now rather than answer from the last half minute's run (Check again, a repair ended). */
async function machine(fresh = false): Promise<MachineInfo> {
  const s = await ds()
  const m = await s.machine()
  const e = getEngine()
  let doctor: DoctorItem[] = []
  // This Mac comes from the app's own doctor run (with ~/bin first on the PATH it checks, as setup runs it), whatever
  // the data source, and only once python3 is real. Setup's checklist reads the same run (doctor.ts).
  if (e && !demo() && (await hasCommandLineTools())) {
    const r = await localDoctor(e.root, fresh)
    try {
      doctor = forTerminalCheckout(JSON.parse(r.stdout), terminalCheckout(home(), e.root), home())
    } catch {
      doctor = [{ level: 'fail', area: 'flow', message: `Flow’s check of this machine did not answer: ${(r.stderr || r.stdout).trim().slice(0, 300)}`, fix: null }]
    }
  } else doctor = m.doctor ?? []
  const info = e ? { origin: e.origin, commit: e.commit, root: e.root, dirty: false } : null
  // Which Flow this is, in the engine's own words (`flow version --json`): its commit, and for a checkout whether it
  // has changes of its own. The copy's folder name is only the fallback.
  if (e && info && !demo() && (await hasCommandLineTools())) {
    try {
      const v = JSON.parse((await versions.get(e.root, () => flowRun(e.flow, ['version', '--json']), fresh)).stdout) as { commit?: string; dirty?: boolean }
      if (v.commit) info.commit = v.commit
      info.dirty = Boolean(v.dirty)
    } catch {
      // An older engine without `version --json`: the folder's commit stands.
    }
  }
  return { ...m, engine: info, appVersion: app.getVersion(), doctor, note: [sourceNote, m.note].filter(Boolean).join(' ') || undefined }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 980,
    minHeight: 640,
    title: 'Flow',
    backgroundColor: windowColor(),
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset' as const,
          // Centred in the sidebar's 40px top strip.
          trafficLightPosition: { x: 14, y: 13 }
        }
      : {
          // Linux: the desktop's own title bar and window buttons; the menu bar shows with Alt (its shortcuts work
          // without it), and the window has Flow's icon.
          autoHideMenuBar: true,
          icon: app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(app.getAppPath(), 'resources', 'icon.png')
        }),
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      // Tests run the window hidden (FLOW_APP_HIDDEN=1), so a click on the desktop never lands in it; it must
      // still render at full speed.
      backgroundThrottling: process.env.FLOW_APP_HIDDEN !== '1'
    }
  })
  if (process.env.FLOW_APP_HIDDEN !== '1') win.once('ready-to-show', () => win.show())
  // On Linux a window never shown gets about one frame a second (X11 draws no unmapped window), so a test's every
  // click waits on it: the hidden window is shown there off the screen and without the keyboard.
  else if (process.platform !== 'darwin') win.once('ready-to-show', () => (win.setPosition(-10_000, -10_000), win.showInactive()))
  openPage(win)
  return win
}

/** The app's page in a window of Flow's own, and what every such window does; `hash` says which one it is (none: the
 * main one). */
function openPage(win: BrowserWindow, hash = '') {
  // The window's own errors, in the same log as the main process's.
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error') logError(logFile(), 'renderer', `${e.message} (${e.sourceId}:${e.lineNumber})`)
  })
  win.webContents.on('render-process-gone', (_e, d) => logError(logFile(), 'renderer', `The window's process ended: ${d.reason} (${d.exitCode})`))
  win.webContents.on('preload-error', (_e, path, err) => logError(logFile(), 'preload', `${path}: ${err.stack ?? err.message}`))
  // The hidden title bar shows the window's own color while the page loads and behind the traffic lights: keep it
  // the page's background in light and dark.
  const recolor = () => !win.isDestroyed() && win.setBackgroundColor(windowColor())
  nativeTheme.on('updated', recolor)
  win.on('closed', () => nativeTheme.off('updated', recolor))
  // Links leave the app for the user's browser; the app itself never navigates away.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  // A file dropped outside the chat box, or a link without a target, would replace the app with that page: the link
  // opens in the browser instead, and the drop does nothing.
  win.webContents.on('will-navigate', (e, url) => {
    e.preventDefault()
    if (/^https?:/.test(url)) shell.openExternal(url)
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL + (hash && `#${hash}`))
  else void win.loadFile(join(__dirname, '../renderer/index.html'), hash ? { hash } : undefined)
}

function streamTo(sender: Electron.WebContents, id: string) {
  return (line: StreamLine) => {
    if (!sender.isDestroyed()) sender.send('turn-line', { id, line })
  }
}

/**
 * Runs a streamed call: its lines go to the renderer on 'turn-line', and so does its result, last. An invoke's reply
 * can overtake messages sent before it, so the renderer waits for this end marker, not the reply, before it stops
 * listening; otherwise the last lines of a fast turn are lost.
 */
async function streamed(sender: Electron.WebContents, id: string, run: (onLine: (l: StreamLine) => void) => Promise<Record<string, unknown>>) {
  let r: Record<string, unknown>
  try {
    r = { ok: true, ...(await run(streamTo(sender, id))) }
  } catch (err) {
    r = { ok: false, error: String((err as Error).message ?? err) }
  }
  if (!sender.isDestroyed()) sender.send('turn-line', { id, end: r })
  return r
}

// A page carries its libraries inside it (bin/flow page_template, shared/vendor), so it loads nothing from anywhere.
const FILE_PAGE_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "img-src flow-file: data:; media-src flow-file:; font-src data:; form-action 'none'; base-uri 'none'"

// Pictures only from GitHub's and the trackers' avatar hosts, so a page cannot make the app fetch anything else.
const AVATAR_HOSTS = /^(avatars\.githubusercontent\.com|([a-z0-9-]+\.)*linear\.app|secure\.gravatar\.com)$/
const avatars = new Map<string, Promise<{ type: string; bytes: ArrayBuffer } | null>>()
/** A picture from the web, fetched once and kept: an https address `allowed` accepts, an image, at most `max` bytes. */
async function webPicture(u: string | null, allowed: (url: URL) => boolean, max: number): Promise<Response> {
  let url: URL
  try {
    url = new URL(u ?? '')
  } catch {
    return new Response('Not found', { status: 404 })
  }
  // Demo data and the tests never reach the network.
  if (demo() || url.protocol !== 'https:' || !allowed(url)) return new Response('Not found', { status: 404 })
  if (!avatars.has(url.href)) {
    if (avatars.size > 500) avatars.clear()
    avatars.set(url.href, fetch(url.href, { signal: AbortSignal.timeout(10_000) }).then(async (r) => {
      const type = r.headers.get('content-type') ?? ''
      if (!r.ok || !type.startsWith('image/')) {
        void r.body?.cancel().catch(() => {})
        return null
      }
      const bytes = await r.arrayBuffer()
      return bytes.byteLength <= max ? { type, bytes } : null
    }).catch(() => (avatars.delete(url.href), null)))
  }
  const hit = await avatars.get(url.href)
  return hit ? new Response(hit.bytes, { headers: { 'Content-Type': hit.type, 'Cache-Control': 'max-age=86400', 'X-Content-Type-Options': 'nosniff' } })
    : new Response('Not found', { status: 404 })
}
const avatar = (u: string | null) => webPicture(u, (url) => AVATAR_HOSTS.test(url.hostname), 2_000_000)
// An image a chat's reply shows from the web, once the person asked to see it (components/ChatFiles.tsx): any https
// host but this machine's and the local network's, so the window itself loads nothing from the web.
const LOCAL_HOST = /^(localhost|.*\.localhost|[\d.]+|\[.*\])$/i
const webImage = (u: string | null) => webPicture(u, (url) => !LOCAL_HOST.test(url.hostname), 10_000_000)

app.whenReady().then(() => {
  // A packaged app takes its icon from the bundle (build/icon.icns); run from source, the Dock would show Electron's.
  if (!app.isPackaged && process.platform === 'darwin') app.dock?.setIcon(join(app.getAppPath(), 'resources', 'icon.png'))
  // A card's media may be read by the page, not only shown (a screenshot that is one colour is left out, ui/flat.ts).
  // A card's own page (a follow-up round, in a sandboxed frame) shows text written from a PR, and the frame can read
  // every flow-file answer too, so it is kept from sending anything anywhere: its scripts and styles inline only,
  // its pictures and recordings from the card, no requests of its own (FILE_PAGE_CSP).
  const readable = (r: Response) => {
    const headers = new Headers(r.headers)
    headers.set('Access-Control-Allow-Origin', '*')
    headers.set('Content-Security-Policy', FILE_PAGE_CSP)
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers })
  }
  protocol.handle('flow-file', async (req) => {
    // flow-file://task/<task>/<path inside the task folder>
    const url = new URL(req.url)
    // flow-file://avatar/?u=<https URL>: a person's picture from GitHub or a tracker, fetched once and kept.
    if (url.host === 'avatar') return avatar(url.searchParams.get('u'))
    // flow-file://image/?u=<https URL>: a picture a chat's reply shows from the web, once the person asked for it.
    if (url.host === 'image') return webImage(url.searchParams.get('u'))
    // flow-file://<chat>/<path>: a picture in a chat's own folder, shown in its reply. The rest of the folder opens
    // only in the pane's files profile (lockDownFiles).
    const chatFile = chatFileRequest(req.url)
    if (chatFile) return chatFileResponse(await ds(), chatFile, req.headers.get('range'), { images: true })
    // flow-file://sent/<chat>/<id>: a picture the person sent in a repository chat.
    if (url.host === 'sent') {
      const [chat, id, ...more] = url.pathname.slice(1).split('/').map(decodeURIComponent)
      const d = await ds()
      return chat && id && !more.length && d.chatPicture ? readable(await d.chatPicture(chat, id)) : new Response('Not found', { status: 404 })
    }
    // flow-file://favicon/<webview>?u=<icon>: a pane tab's icon (preview.ts).
    if (url.host === 'favicon') return paneFavicon(Number(url.pathname.slice(1)), url.searchParams.get('u') ?? '')
    // flow-file://record/<card>/<path>?repo=<repo>: a finished card's media, from the record's store.
    if (url.host === 'record') {
      const [, card, ...path] = decodeURIComponent(url.pathname).split('/')
      const repo = url.searchParams.get('repo') ?? ''
      const d = await ds()
      if (!card || !path.length || [card, ...path].includes('..') || !d.recordMedia) return new Response('Not found', { status: 404 })
      return readable(await d.recordMedia(repo, card, path.join('/'), req.headers.get('range')))
    }
    const [, task, ...rest] = decodeURIComponent(url.pathname).split('/')
    if (url.host !== 'task' || !task || !rest.length || [task, ...rest].includes('..')) return new Response('Not found', { status: 404 })
    return readable(await (await ds()).file(task, rest.join('/'), req.headers.get('range')))
  })

  // The pane's profile for what an agent made in a chat: that chat's folder only, nothing on this machine or network.
  lockDownFiles(session.fromPartition(FILES_PARTITION), ds)

  ipcMain.handle('machine', (_e, fresh?: boolean) => machine(Boolean(fresh)))

  // Setting up this Mac: the main process alone, since flow may not be here yet.
  const setupOpts = {
    askpass: askpassPath(app.getAppPath(), process.resourcesPath, app.isPackaged),
    engine: () => {
      const e = getEngine()
      return e ? { root: e.root, error: null } : { root: null, error: engineError || 'This copy of the app has no Flow in it.' }
    },
    openExternal: (url: string) => {
      if (/^https:\/\//.test(url)) void shell.openExternal(url)
    }
  }
  const setup = process.platform === 'darwin' ? new SetupRunner(setupOpts) : new LinuxSetupRunner(setupOpts)
  // Another machine's setup (section 13): the same checklist, its commands over SSH. A machine it puts Flow on joins
  // this Mac's list (its own source: the merged one passes on only the list's calls).
  const machineSetup = registerRemoteSetupIpc(streamed, { ...setupOpts, engineCommit: () => getEngine()?.commit ?? null, demo,
    logStep: (host, step, ok, error) => logError(logFile(), 'setup', setupLine(host, step, ok, error)),
    added: async (host) => machinesOf(await own()).remember?.(host) })
  app.on('before-quit', () => (setup.stopAll(), machineSetup.stopAll()))
  // Remote access's program (below) ends with the app, also on the restarts that leave without `before-quit`.
  let stopLink = () => {}

  // This app replaced on disk under the running process (npm run package, a new Flow.app copied in): say so and offer a
  // restart, rather than keep showing the old build without a word.
  let updated = false
  watchForUpdate(filesToWatch(app.isPackaged, process.resourcesPath), () => {
    updated = true
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('app-updated', true)
  }, Number(process.env.FLOW_APP_UPDATE_POLL_MS || 3000))
  ipcMain.handle('app-updated', () => updated)
  // Flow updating itself from GitHub Releases (autoupdate.ts): checks, downloads in the background, and offers Restart.
  const updates = startUpdates()
  ipcMain.handle('update-state', async () => (await updates).state())
  ipcMain.handle('update-check', async () => (await updates).check())
  ipcMain.handle('update-restart', async () => {
    setup.stopAll()
    const u = await updates
    // Restart leaves at once when a version is ready (the tests' stand-in with app.exit, which skips `before-quit`).
    if (u.state().phase === 'ready') stopLink()
    u.restart()
  })
  ipcMain.handle('app-restart', () => {
    setup.stopAll()
    stopLink()
    app.relaunch()
    app.exit(0)
  })
  ipcMain.handle('setup-state', async (_e, fresh?: boolean) => {
    const s = await setup.state(Boolean(fresh))
    notices?.setUp(s.done || Boolean(onlyStopped(s)))
    return s
  })
  // Whether to look at all on start: not with demo data (no probing the Mac from fixture tests), and not with
  // FLOW_APP_SETUP=0 (tests of the boards on a stand-in Mac that is not set up).
  const setsUp = process.env.FLOW_APP_SETUP !== '0' && !demo()
  ipcMain.handle('setup-auto', () => setsUp)
  ipcMain.handle('setup-ai-tools', () => process.env.FLOW_APP_SETUP !== '0')
  ipcMain.handle('setup-run', (e, id: string, step: SetupRunId, input: SetupInput) =>
    streamed(e.sender, id, async (onLine) => {
      if (demo()) {
        await ds()
        const r = await demoSetup!.run(step, input ?? {}, onLine as unknown as (l: SetupLine) => void)
        if (!r.ok) throw new Error(r.error ?? 'That step did not finish.')
        return {}
      }
      const r = await setup.run(step, input ?? {}, onLine as unknown as (l: SetupLine) => void)
      logError(logFile(), 'setup', setupLine(null, step, r.ok, r.error))
      // The step changed the Mac (or tried to): the checklist's next look runs doctor again.
      forgetDoctor()
      if (!r.ok) throw new Error(r.error ?? 'That step did not finish.')
      source = null
      return {}
    }))
  ipcMain.handle('setup-input', (_e, step: string, text: string) => (demo() ? demoSetup?.input(step, text) ?? false : setup.input(step, text)))
  ipcMain.handle('setup-stop', (_e, step: string) => (demo() ? demoSetup?.stop(step) ?? false : setup.stop(step)))
  ipcMain.handle('setup-identity', () => setup.identityDefaults())
  ipcMain.handle('reconnect', async () => {
    source = null
    await ds()
    return machine(true)
  })
  // What the board and a card poll every few seconds. A failure (Flow stopped, a machine offline) comes back as a value
  // the preload throws again in the window, so Electron does not log "Error occurred in handler" on every poll.
  const polled = <A extends unknown[], T>(channel: string, run: (...a: A) => Promise<T>) =>
    ipcMain.handle(channel, async (_e, ...a) => {
      try {
        return { ok: true, value: await run(...(a as A)) }
      } catch (err) {
        return { ok: false, error: String((err as Error)?.message ?? err) }
      }
    })
  polled('tasks', async () => {
    const d = await ds()
    const asked = Date.now()
    const tasks = await d.tasks()
    if (d.kind !== 'none') notices?.windowListed(tasks, asked)
    return tasks
  })
  polled('task', async (name: string) => (await ds()).task(name))
  // A card's progress alone, every second while it runs; null when its Flow has no such route (an older engine).
  polled('task-progress', async (name: string) => {
    const s = await ds()
    return s.progress ? s.progress(name) : null
  })
  polled('transcript', async (name: string, session: string) => (await ds()).transcript(name, session as SessionKind))
  const shared = new TurnSharer(() => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).map((w) => w.webContents))
  ipcMain.handle('turns-now', () => shared.now())
  const sends = new WeakSet<Electron.WebContents>()
  /** A window that sends turns: loaded again, its page is a new one. */
  const sender = (w: Electron.WebContents) => {
    if (!sends.has(w)) w.on('did-navigate', () => shared.left(w.id))
    sends.add(w)
    return w
  }
  ipcMain.handle('turn', (e, id: string, name: string, session: string, message: string, attachments: unknown, at?: unknown, asked?: unknown, files?: unknown) =>
    streamed(sender(e.sender), id, (told) => shared.run(e.sender.id, { id, name, session }, { text: message, files: Array.isArray(files) ? files : [] }, told, async (onLine) => {
      const ids = Array.isArray(attachments) ? attachments.filter((a): a is string => typeof a === 'string') : []
      const reply = notices?.turn(name, session, readAsked(asked))
      const heard = (l: StreamLine) => (reply?.line(l), onLine(l))
      try {
        await (await ds()).turn(name, session as SessionKind, message, ids, heard, typeof at === 'string' && at ? { at } : undefined)
      } catch (err) {
        void reply?.end(false)
        throw err
      }
      void reply?.end(true)
      return {}
    })))
  ipcMain.handle('copy-text', (_e, text: unknown) => clipboard.writeText(String(text ?? '')))
  ipcMain.handle('stop-turn', (e, name: string, session: string) => result(() => shared.stop(e.sender.id, name, session, async () => (await ds()).stopTurn(name, session as SessionKind))))
  ipcMain.handle('warm-turn', (_e, name: string, session: string) => result(async () => (await ds()).warmTurn?.(name, session as SessionKind)))
  ipcMain.handle('models', (_e, machine: string | null) =>
    result(async () => {
      const s = await ds()
      if (!s.models) throw new Error("This Flow can't choose models yet.")
      return s.models(machine || null)
    }))
  ipcMain.handle('check-model', (_e, machine: string | null, runner: ToolId, model: string) =>
    result(async () => (await (await ds()).checkModel?.(machine || null, runner, String(model))) ?? null))
  ipcMain.handle('set-models', (_e, machine: string | null, patch: ModelsPatch) =>
    result(async () => {
      const s = await ds()
      if (!s.setModels) throw new Error("This Flow can't choose models yet.")
      const view = await s.setModels(machine || null, patch)
      // Doctor asks for the tools in use: This Mac's checks are asked again.
      if (!machine) forgetDoctor()
      return view
    }))
  const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string').slice(0, 200) : [])
  ipcMain.handle('lanes', (_e, machine: string | null, repos: unknown) =>
    result(async () => {
      const s = await ds()
      if (!s.lanes) throw new Error("This Flow can't choose review lanes yet.")
      return s.lanes(machine || null, strings(repos))
    }))
  ipcMain.handle('set-lanes', (_e, machine: string | null, patch: LanesPatch, repos: unknown) =>
    result(async () => {
      const s = await ds()
      if (!s.setLanes) throw new Error("This Flow can't choose review lanes yet.")
      return s.setLanes(machine || null, patch, strings(repos))
    }))
  ipcMain.handle('testing', (_e, machine: string | null) =>
    result(async () => {
      const s = await ds()
      return s.testing ? s.testing(machine || null) : null
    }))
  ipcMain.handle('set-testing', (_e, machine: string | null, patch: TestingSettings) =>
    result(async () => {
      const s = await ds()
      if (!s.setTesting) throw new Error("This Flow can't change how it tests yet.")
      const setup = patch?.auto_setup
      if (typeof setup !== 'boolean') throw new Error('auto_setup is true or false')
      return s.setTesting(machine || null, { auto_setup: setup })
    }))
  ipcMain.handle('storage', (_e, machine: string | null) =>
    result(async () => {
      const s = await ds()
      return s.storage ? s.storage(machine || null) : null
    }))
  ipcMain.handle('set-storage', (_e, machine: string | null, trim: unknown) =>
    result(async () => {
      const s = await ds()
      if (!s.setStorage) throw new Error("This Flow can't change this yet.")
      if (typeof trim !== 'boolean') throw new Error('trim is true or false')
      return s.setStorage(machine || null, { trim })
    }))
  // A machine's line (design.md section 55): how many changes it works on at a time, and a new number for it.
  ipcMain.handle('line', (_e, machine: string | null) =>
    result(async () => {
      const s = await ds()
      return s.line ? s.line(machine || null) : null
    }))
  ipcMain.handle('set-line', (_e, machine: string | null, limit: unknown) =>
    result(async () => {
      const s = await ds()
      if (!s.setLine) throw new Error("This Flow can't change this yet.")
      if (!isLimit(limit)) throw new Error(`The number is a whole one from ${LINE_MIN} to ${LINE_MAX}`)
      return s.setLine(machine || null, limit)
    }))
  ipcMain.handle('repair-undo', (_e, name: string) =>
    result(async () => {
      const s = await ds()
      if (!s.repairUndo) throw new Error('This copy of Flow is too old for that. Update Flow, then try again.')
      return s.repairUndo(name)
    }))
  /** A file the window sends for a message, checked as the agent can take it. */
  const toUpload = (file: { name?: unknown; type?: unknown; bytes?: unknown }): Upload => {
    const bytes = file?.bytes instanceof Uint8Array ? file.bytes : file?.bytes instanceof ArrayBuffer ? new Uint8Array(file.bytes) : null
    const fileName = typeof file?.name === 'string' && file.name.trim() ? file.name.trim().slice(0, 200) : 'pasted'
    const type = typeof file?.type === 'string' ? file.type : ''
    if (!bytes) throw new Error(`${fileName} could not be read.`)
    if (type.startsWith('image/') && !IMAGE_TYPES.includes(type)) throw new Error(`${fileName}: only PNG, JPEG, GIF and WebP images can be attached.`)
    if (IMAGE_TYPES.includes(type) && bytes.length > MAX_IMAGE) throw new Error(`${fileName} is over 5 MB, the most an attached image can be.`)
    return { name: fileName, type, bytes }
  }
  ipcMain.handle('upload', (_e, name: string, file: { name?: unknown; type?: unknown; bytes?: unknown }) =>
    result(async () => (await ds()).upload(name, toUpload(file))))
  // Chats (design.md section 37): a card's extra chats, and chats about a repository before there is a card. Each
  // answers null where this Flow has none yet, and the window hides them.
  const chatOp = (op: unknown): ChatOp => (op === 'close' || op === 'reopen' ? op : 'rename')
  const chatTitle = (t: unknown) => (typeof t === 'string' ? t.replace(/\s+/g, ' ').trim().slice(0, 120) : undefined)
  polled('chats', async (name: string) => {
    const d = await ds()
    return d.chats ? d.chats(String(name)) : null
  })
  ipcMain.handle('chat-new', (_e, name: string, title?: unknown) => result(async () => {
    const d = await ds()
    if (!d.chatNew) throw new Error("This Flow can't keep more than one chat yet. Update Flow.")
    return d.chatNew(String(name), chatTitle(title))
  }))
  ipcMain.handle('chat-set', (_e, name: string, id: string, op: unknown, title?: unknown) => result(async () => {
    const d = await ds()
    if (!d.chatSet) throw new Error("This Flow can't keep more than one chat yet. Update Flow.")
    return d.chatSet(String(name), String(id), chatOp(op), chatTitle(title))
  }))
  const repoChats = async () => {
    const d = await ds()
    if (!d.repoChats) throw new Error("This Flow can't keep chats yet. Update Flow.")
    return d as Required<Pick<DataSource, 'repoChats' | 'repoChatNew' | 'repoChatAddRepos' | 'repoChatUpload' | 'repoChatBrief' | 'repoChatDismiss' | 'repoChatBuild' | 'repoChatSet'>>
  }
  polled('repo-chats', async () => {
    const d = await ds()
    return d.repoChats ? d.repoChats() : null
  })
  const chatRepoList = (repos: unknown) => (Array.isArray(repos) ? repos : []).flatMap((r): ChatRepoRequest[] => {
    const o = r && typeof r === 'object' ? (r as Record<string, unknown>) : {}
    // `pr` or `branch`: what the chat reads of it (design.md section 38, "Reading a branch", "Reading a pull request").
    const read = Number.isInteger(o.pr) && Number(o.pr) > 0 ? { pr: Number(o.pr) }
      : typeof o.branch === 'string' && o.branch.trim() ? { branch: o.branch.trim() } : {}
    return typeof o.repo === 'string' && o.repo ? [{ repo: o.repo, ...read }] : typeof o.github === 'string' && o.github ? [{ github: o.github, ...read }] : []
  }).slice(0, 3)
  // The repositories picked come first next time, in Chat and in New change.
  const rememberRepos = (list: ChatRepoRequest[]) => {
    const s = readSettings()
    const paths = list.flatMap((r) => ('repo' in r ? [r.repo] : []))
    if (paths.length) writeSettings({ ...s, repos: [...paths, ...(s.repos ?? []).filter((r) => !paths.includes(r))].slice(0, 12) })
  }
  // A chat may start with no repository (flow#7); it takes them later with repo-chat-repos.
  // On another machine when the window names one (design.md section 37, "On another machine"): only a name ssh
  // could take as a host gets as far as the source, which makes the chat only on a machine Flow has.
  const chatMachine = (machine: unknown) => (typeof machine === 'string' && machine !== 'local' && validHost(machine) ? machine : null)
  ipcMain.handle('repo-chat-new', (_e, repos: unknown, machine: unknown) => result(async () => {
    const list = chatRepoList(repos)
    const chat = await (await repoChats()).repoChatNew(list, chatMachine(machine))
    rememberRepos(list)
    return chat
  }))
  ipcMain.handle('repo-chat-repos', (_e, id: string, repos: unknown) => result(async () => {
    const list = chatRepoList(repos)
    if (!list.length) throw new Error('Pick a repository to add.')
    const chat = await (await repoChats()).repoChatAddRepos(String(id), list)
    rememberRepos(list)
    return chat
  }))
  // The branches a chat can read of a repository; null where this Flow cannot read a chosen branch (no picker then).
  ipcMain.handle('repo-chat-branches', (_e, repo: unknown, after: unknown, machine: unknown) => result(async () => {
    const d = await ds()
    return d.repoChatBranches && typeof repo === 'string' && repo ? d.repoChatBranches(repo, revOf(after), chatMachine(machine)) : null
  }))
  ipcMain.handle('repo-chat-branch', (_e, id: string, repo: unknown) => result(async () => {
    const d = await ds()
    if (!d.repoChatSetBranch) throw new Error("This Flow can't read another branch yet. Update Flow.")
    const [one] = chatRepoList([repo])
    if (!one) throw new Error('Name the repository whose branch to read.')
    return d.repoChatSetBranch(String(id), one)
  }))
  // What GitHub says of a pasted pull request; null where this Flow cannot read one in a chat.
  ipcMain.handle('repo-chat-pull', (_e, pr: unknown) => result(async () => {
    const d = await ds()
    return d.repoChatPull && typeof pr === 'string' && pr ? d.repoChatPull(pr) : null
  }))
  ipcMain.handle('repo-chat-newer', (_e, id: string) => result(async () => {
    const d = await ds()
    return d.repoChatNewer ? d.repoChatNewer(String(id)) : []
  }))
  ipcMain.handle('repo-chat-upload', (_e, id: string, file: { name?: unknown; type?: unknown; bytes?: unknown }) =>
    result(async () => (await repoChats()).repoChatUpload(String(id), toUpload(file))))
  ipcMain.handle('repo-chat-brief', (_e, id: string) => result(async () => (await repoChats()).repoChatBrief(String(id))))
  ipcMain.handle('repo-chat-dismiss', (_e, id: string, change?: unknown) =>
    result(async () => (await repoChats()).repoChatDismiss(String(id), typeof change === 'string' && change ? change : undefined)))
  // Every picked change in one request (shared/chatchanges.ts): the starts go on in Flow whatever the window does.
  ipcMain.handle('repo-chat-build', (e, sid: string, id: string, body: unknown) =>
    streamed(e.sender, sid, async (onLine) => ({ task: await (await repoChats()).repoChatBuild(String(id), cleanStart(body), onLine) })))
  ipcMain.handle('repo-chat-set', (_e, id: string, op: unknown, title?: unknown) => result(async () =>
    (await repoChats()).repoChatSet(String(id), op === 'delete' ? 'delete' : chatOp(op), chatTitle(title))))
  ipcMain.handle('fix', (e, id: string, name: string, key: string | null, opts?: FixOptions) => {
    notices?.clicked(name, 'starts')
    return streamed(e.sender, id, async (onLine) => ((await (await ds()).fix(name, key, onLine, opts)), {}))
  })
  ipcMain.handle('done', (e, id: string, name: string, session: SessionKind) =>
    streamed(e.sender, id, async (onLine) => {
      notices?.clicked(name, 'starts')
      await (await ds()).done(name, session, (l) => {
        // The stand-in app (demo data, an older flow) learns the repo can run now, as the engine's /app route does.
        if (session === 'stack-init' && l.type === 'flow' && l.event === 'done' && l.outcome === 'ready') previews.demo.setUp(name)
        onLine(l)
      })
      return {}
    }))
  const result = async <T>(run: () => Promise<T>): Promise<{ ok: boolean; error?: string; value?: T }> => {
    try {
      const value = await run()
      return value === undefined ? { ok: true } : { ok: true, value }
    } catch (err) {
      // Something the person clicked failed: the app's log keeps it for Save logs for support.
      logError(logFile(), 'call', err)
      return { ok: false, error: String((err as Error).message ?? err) }
    }
  }
  // Every click as an intent (main/intents.ts): sent to the card's owner, or by its older call; kept and sent again
  // while Flow can't be reached. Never throws: a failure is an answer, with its reason.
  ipcMain.handle('intent', async (_e, name: string, body: IntentBody) => {
    notices?.clicked(name, startsWork(body.kind as IntentKind) ? 'starts' : 'other')
    return sendIntent(await ds(), name, body, outboxWindow())
  })
  ipcMain.handle('cancel-intent', async (_e, name: string, id: string) => result(async () => {
    const d = await ds()
    if (!d.cancelIntent) throw new Error('This copy of Flow is too old for that. Update Flow, then try again.')
    return d.cancelIntent(name, id)
  }))
  ipcMain.handle('stop-entry', async (_e, name: string, entry: string, confirm: boolean) => result(async () => {
    notices?.clicked(name, 'stops')
    const d = await ds()
    // A Flow without an owner stops everything on the card, as its Stop always did.
    if (!d.stopEntry) return d.action(name, 'stop')
    return d.stopEntry(name, entry, Boolean(confirm))
  }))
  ipcMain.handle('action', async (_e, name: string, action: ActionName, opts?: ActionOptions) =>
    result(async () => {
      notices?.clicked(name, action === 'stop' ? 'stops' : 'starts')
      return (await ds()).action(name, action, opts)
    }))
  ipcMain.handle('decide', async (_e, name: string, subject: string, choice: DecisionChoice, reason: string) =>
    result(async () => (await ds()).decide(name, subject, choice, reason)))
  ipcMain.handle('decide-batch', async (_e, name: string, items: BatchDecision[]) =>
    result(async () => (await ds()).decideBatch(name, items)))
  // A plan review finding's answer: an engine older than the route has none (the row says why it was refused).
  ipcMain.handle('plan-answer', async (_e, name: string, id: string, answer: 'change' | 'keep' | 'undo', text: string) => result(async () => {
    const d = await ds()
    if (!d.planAnswer) throw new Error("This Flow can't take answers to the plan review here yet. Update Flow.")
    return d.planAnswer(name, id, answer, text)
  }))
  ipcMain.handle('rename', async (_e, name: string, title: string) => result(async () => (await ds()).rename(name, title)))
  ipcMain.handle('dismiss-stop', async (_e, name: string, code: string) => result(async () => (await ds()).dismissStop(name, code)))
  // Read marks: an engine older than the route has none, and keeps none (the app says so where it marks).
  ipcMain.handle('read-marks', async (_e, name: string) => result(async () => {
    const d = await ds()
    if (!d.readMarks) throw new Error("This Flow can't keep read marks yet. Update Flow.")
    return d.readMarks(name)
  }))
  ipcMain.handle('mark-read', async (_e, name: string, key: string, hash: string | null, seen: unknown) => result(async () => {
    const d = await ds()
    if (!d.markRead) throw new Error("This Flow can't keep read marks yet. Update Flow.")
    return d.markRead(name, key, hash, seen && typeof seen === 'object' && !Array.isArray(seen) ? seen as ReadSeen : null)
  }))
  ipcMain.handle('read-meaning', async (_e, name: string, pairs: unknown) => result(async () => {
    const d = await ds()
    if (!d.readMeaning) throw new Error("This Flow can't check what a change means yet. Update Flow.")
    return d.readMeaning(name, Array.isArray(pairs) ? pairs as MeaningAsk[] : [])
  }))
  ipcMain.handle('edit-draft', async (_e, name: string, n: number, body: string) =>
    result(async () => (await ds()).editDraft(name, n, body)))
  ipcMain.handle('refresh-pr', async (_e, name: string) => result(async () => (await ds()).refreshPr(name)))
  // A card's end (design.md section 23): merge, mark done, reopen; each writes only after the person confirmed.
  const ending = async () => {
    const d = await ds()
    if (!d.mergeCheck || !d.merge || !d.markDone || !d.reopen) throw new Error("This Flow can't finish changes yet. Update Flow.")
    return d as Required<Pick<DataSource, 'mergeCheck' | 'merge' | 'markDone' | 'reopen'>> & DataSource
  }
  ipcMain.handle('merge-check', async (_e, name: string, fresh?: boolean) => result(async () => (await ending()).mergeCheck(name, Boolean(fresh))))
  // A card's terminals (its pane, keyed by the card's key) end with it: here or over ssh on its machine, their shells
  // would otherwise outlive the card in a worktree that is gone. Done and delete close them before the worktree is
  // removed; a merge only once it went through, so a merge GitHub refused keeps them.
  ipcMain.handle('card-merge', (e, id: string, name: string, method: MergeMethod | null) =>
    streamed(e.sender, id, async (onLine) => {
      await (await ending()).merge(name, METHODS.includes(method as MergeMethod) ? method : null, onLine)
      terminals.closeCard(name)
      return {}
    }))
  ipcMain.handle('card-done', (e, id: string, name: string, force: boolean) =>
    streamed(e.sender, id, async (onLine) => {
      const d = await ending()
      terminals.closeCard(name)
      await d.markDone(name, force === true, onLine)
      return {}
    }))
  ipcMain.handle('card-reopen', async (_e, name: string) => result(async () => (await ending()).reopen(name)))
  // Deleting a card (design.md section 23): what it removes, for the confirm (null from an engine without the route),
  // then the delete itself, only once the person confirmed.
  ipcMain.handle('card-delete-check', async (_e, name: string) => result(async () => (await ds()).deleteCheck?.(name) ?? null))
  ipcMain.handle('card-delete', (e, id: string, name: string, force: boolean) =>
    streamed(e.sender, id, async (onLine) => {
      const d = await ds()
      if (!d.deleteCard) throw new Error("This Flow can't delete cards yet. Update Flow.")
      terminals.closeCard(name)
      await d.deleteCard(name, force === true, onLine)
      return {}
    }))
  ipcMain.handle('done-browser', async (_e, name: string, stack: string, slot: number) =>
    result(async () => (await ds()).doneBrowser?.(name, String(stack), Number(slot))))
  // The browser pane's profile of a slot a done card gave back: its sign-ins and storage go with the slot's data.
  ipcMain.handle('clear-slot-profile', async (_e, stack: string, slot: number) => result(async () => {
    const profile = session.fromPartition(partitionFor(String(stack), Number(slot)))
    await profile.clearStorageData()
    await profile.clearCache()
  }))
  ipcMain.handle('reviews-waiting', async () => result(async () => (await ds()).reviewsWaiting(readSettings().repos ?? [])))
  // The Review board's inbox (design.md section 6): read from GitHub through flow, nothing cloned until Start review.
  const inboxOf = async () => {
    const d = await ds()
    if (!d.inbox) throw new Error('This Flow has no review inbox yet. Update Flow.')
    return d
  }
  const inboxKey = (key: unknown) => {
    if (typeof key !== 'string' || !/^[\w.-]+\/[\w.-]+#\d+$/.test(key)) throw new Error('A PR is owner/name#number.')
    return key
  }
  // One waiting inbox request per window. A new one, the board going away (inbox-stop), or the page reloading ends the
  // one before, rather than leave it open on flow home for up to a minute.
  const waiting = new Map<number, AbortController>()
  const watched = new Set<number>()
  const stopWaiting = (id: number) => {
    waiting.get(id)?.abort()
    waiting.delete(id)
  }
  ipcMain.handle('inbox', async (e, opts: { fresh?: boolean; after?: number; wait?: number } = {}) => {
    const wait = typeof opts?.wait === 'number' ? opts.wait : undefined
    const id = e.sender.id
    let ctl: AbortController | undefined
    if (wait) {
      stopWaiting(id)
      waiting.set(id, (ctl = new AbortController()))
      if (!watched.has(id)) {
        watched.add(id)
        e.sender.on('did-start-navigation', (n) => n.isMainFrame && !n.isSameDocument && stopWaiting(id))
        e.sender.once('destroyed', () => {
          stopWaiting(id)
          watched.delete(id)
        })
      }
    }
    try {
      return await result(async () => {
        const inbox = await (await inboxOf()).inbox!({ fresh: opts?.fresh === true,
          after: typeof opts?.after === 'number' ? opts.after : undefined, wait, signal: ctl?.signal })
        notices?.windowInbox(inbox)
        return inbox
      })
    } finally {
      if (ctl && waiting.get(id) === ctl) waiting.delete(id)
    }
  })
  ipcMain.handle('inbox-stop', (e) => stopWaiting(e.sender.id))
  ipcMain.handle('inbox-preview', async (_e, key: unknown) => result(async () => (await inboxOf()).inboxPreview!(inboxKey(key))))
  ipcMain.handle('inbox-glance', async (_e, key: unknown, head: unknown, start: unknown) =>
    result(async () => (await inboxOf()).inboxGlance!(inboxKey(key), typeof head === 'string' && /^[0-9a-f]{7,40}$/.test(head) ? head : null, start === true)))
  ipcMain.handle('inbox-hide', async (_e, key: unknown) => result(async () => (await inboxOf()).inboxHide!(inboxKey(key))))
  // New review's start (the inbox starts through its intent): answered once handed over, saying meanwhile whose Flow
  // update it waits for.
  ipcMain.handle('inbox-start', (e, id: string, key: unknown, machine: unknown, related: unknown) =>
    streamed(e.sender, id, async (onLine) => (await inboxOf()).inboxStart!(inboxKey(key), typeof machine === 'string' ? machine : undefined,
      Array.isArray(related) ? related.map(String).slice(0, 4) : undefined, true,
      (m) => onLine({ type: 'flow', event: 'waits', machine: m }))))
  ipcMain.handle('clone', (e, id: string, repo: string) =>
    streamed(e.sender, id, async (onLine) => ({ path: await (await ds()).clone(String(repo ?? ''), onLine) })))
  ipcMain.handle('create-review', async (_e, req: ReviewRequest) => {
    const s = readSettings()
    if (req.repo) writeSettings({ ...s, repos: [req.repo, ...(s.repos ?? []).filter((r) => r !== req.repo)].slice(0, 12) })
    return result(async () => (await ds()).createReview(req)).then((r) => ({ ok: r.ok, error: r.error, task: r.value }))
  })
  // New card's pickers (design.md section 14): repositories, a repository's branches, the tickets assigned to you.
  ipcMain.handle('repos', async (_e, q: unknown, after: unknown) =>
    result(async () => ({ ...(await (await ds()).repos(typeof q === 'string' ? q.slice(0, 300) : '', readSettings().repos ?? [], revOf(after))), home: home() })))
  ipcMain.handle('branches', async (_e, repo: unknown, after: unknown) =>
    result(async () => (await ds()).branches(String(repo ?? ''), revOf(after))))
  ipcMain.handle('my-tickets', async () => result(async () => (await ds()).myTickets()))
  ipcMain.handle('create-card', async (e, id: string, req: CardRequest) => {
    const s = readSettings()
    // A card across repositories remembers its own (the first), as a one-repository card does.
    const first = req.repos?.[0]
    const path = first ? first.repo : req.repo
    const key = first ? (first.repo ?? first.github) : (req.repo ?? req.github)
    writeSettings({
      ...s,
      ...(path ? { repos: [path, ...(s.repos ?? []).filter((r) => r !== path)].slice(0, 12) } : {}),
      ...(key ? { newCard: { repo: key, base: first ? first.base : req.base } } : {}),
      bases: rememberBases(s.bases, (req.repos?.length ? req.repos : [req]).map((r) => ({ key: r.repo ?? r.github, base: r.base })))
    })
    return streamed(e.sender, id, async (onLine) => ({ task: await (await ds()).createCard(req, onLine) }))
  })
  ipcMain.handle('related-pr', (e, id: string, name: string, pr: string) =>
    streamed(e.sender, id, async (onLine) => {
      const d = await ds()
      if (!d.relatedPr) throw new Error("This Flow can't add a related PR yet.")
      await d.relatedPr(String(name ?? ''), String(pr ?? '').slice(0, 500), onLine)
      return {}
    }))
  ipcMain.handle('diff', async (_e, name: string, since?: string | null) => (await ds()).diff(name, since))
  // The Behaviour view's walkthrough and, until status has the plan's criteria, plan.md (src/main/behaviour.ts).
  ipcMain.handle('behaviour', async (_e, name: string, want: BehaviourWant) => readBehaviour(await ds(), name, want ?? {}))
  ipcMain.handle('behaviour-doc', async (_e, name: string, force: boolean) => behaviourDoc(await ds(), name, force))
  ipcMain.handle('comment-draft', async (_e, name: string, about: CommentAbout, text: string | null) => commentDraft(await ds(), name, about, text))
  // A finding of the reviewer's own: Add a finding, Raise as finding on a highlight, the pane's Raise a finding.
  ipcMain.handle('own-finding', (_e, name: string, f: OwnFinding) => result(async () => ownFinding(await ds(), name, {
    text: String(f?.text ?? ''), file: typeof f?.file === 'string' ? f.file : null, line: typeof f?.line === 'number' ? f.line : null,
    screenshot: typeof f?.screenshot === 'string' ? f.screenshot : null, path: typeof f?.path === 'string' ? f.path : null,
    pictures: strings(f?.pictures)
  })))
  ipcMain.handle('file-at', async (_e, name: string, path: string, repo: string, rev: string) => fileAt(await ds(), name, path, repo, rev))
  // The living record (design.md section 19): a repository's record, and decisions and observations people record.
  ipcMain.handle('record', async (_e, repo: unknown, q: unknown) =>
    result(async () => {
      const d = await ds()
      if (!d.record) throw new Error("This Flow doesn't keep a record yet.")
      return d.record(typeof repo === 'string' && repo ? repo : null, typeof q === 'string' ? q : '')
    }))
  // Words inside every card (design.md section 44), for ⌘K's "In cards": null from a Flow without the route.
  ipcMain.handle('search-cards', async (_e, q: unknown) =>
    result(async () => {
      const d = await ds()
      return typeof q === 'string' && q.trim() && d.searchCards ? d.searchCards(q.trim().slice(0, 200)) : null
    }))
  ipcMain.handle('record-recent', async (_e, repo: unknown) =>
    result(async () => {
      const d = await ds()
      // An older Flow: the page reads the feed from the record instead.
      return d.recordRecent ? d.recordRecent(typeof repo === 'string' && repo ? repo : null) : null
    }))
  ipcMain.handle('record-behaviour', async (_e, repo: unknown, uid: unknown) =>
    result(async () => {
      const d = await ds()
      if (!d.recordBehaviour || typeof uid !== 'string') throw new Error("This Flow doesn't link behaviors across changes yet.")
      return d.recordBehaviour(typeof repo === 'string' && repo ? repo : null, uid)
    }))
  ipcMain.handle('record-decision', async (_e, body: DecisionRequest) =>
    result(async () => ((await ds()).recordDecision?.(body) ?? { recorded: false })))
  ipcMain.handle('add-evidence', async (_e, body: EvidenceRequest) =>
    result(async () => ((await ds()).addEvidence?.(body) ?? { recorded: false })))
  ipcMain.handle('draft-record', async (_e, name: string, ask: DraftAsk) =>
    result(async () => ((await ds()).draftRecord?.(name, ask) ?? null)))
  ipcMain.handle('cases', async (_e, name: string, op: CaseOp) => result(async () => ((await ds()).cases?.(name, op) ?? null)))
  ipcMain.handle('mark-step', async (_e, name: string, id: string, mark: StepMark) => result(async () => {
    const source = await ds()
    return source.markStep ? source.markStep(name, id, mark) : false
  }))
  ipcMain.handle('unblock-step', async (_e, name: string, id: string, unblock: StepUnblock) => result(async () => {
    const source = await ds()
    return source.unblockStep ? source.unblockStep(name, id, unblock) : false
  }))
  ipcMain.handle('remember-setup', async (_e, name: string, id: string) => result(async () => {
    const source = await ds()
    return source.rememberSetup ? source.rememberSetup(name, id) : false
  }))
  // Test again (design.md section 19): these tests, or every one, now or once the card is free. An engine without the
  // route answers null, and the app starts the run as it did before.
  const scenarioIds = (x: unknown): string[] | null => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : null)
  ipcMain.handle('retest', async (_e, name: string, scenarios: unknown) => result(async () => {
    const source = await ds()
    return source.retest ? source.retest(name, scenarioIds(scenarios)) : null
  }))
  ipcMain.handle('retest-cancel', async (_e, name: string, scenarios: unknown) => result(async () => {
    const source = await ds()
    if (!source.retestCancel) throw new Error('This version of Flow cannot cancel a waiting test yet; update it.')
    return source.retestCancel(name, scenarioIds(scenarios))
  }))
  // Replay a test in Flow's browser (design.md section 41): the card's recordings and their replays (null: this Flow
  // has no such route), one started or refused in plain words, and one stopped or taken over.
  const testId = (x: unknown) => (typeof x === 'string' && /^[THX]\d+$/.test(x) ? x : null)
  ipcMain.handle('replay', async (_e, name: string) => result(async () => ((await ds()).replay?.(name) ?? null)))
  ipcMain.handle('replay-start', async (_e, name: string, scenario: unknown) => result(async () => {
    const source = await ds()
    const id = testId(scenario)
    if (!id) throw new Error('No such test.')
    if (!source.replayStart) return { started: false, reason: 'old', message: 'This copy of Flow is too old to replay a test. Update Flow, then try again.' }
    return source.replayStart(name, id)
  }))
  ipcMain.handle('replay-stop', async (_e, name: string, takeOver: unknown, scenario: unknown) => result(async () => {
    const source = await ds()
    if (!source.replayStop) return { result: 'not running' }
    return source.replayStop(name, takeOver === true, testId(scenario) ?? undefined)
  }))
  // The change's chat (design.md section 25): what the person adds for the pull request, kept until Flow posts it.
  ipcMain.handle('pr-add', async (_e, name: string, where: unknown, body: unknown) => result(async () => {
    const source = await ds()
    if (!source.prAdd) throw new Error('This version of Flow cannot keep notes for the pull request yet; update it.')
    return source.prAdd(name, { where: where === 'description' ? 'description' : 'comment', body: String(body ?? '') })
  }))
  ipcMain.handle('pr-drop', async (_e, name: string, id: string) => result(async () => (await ds()).prDrop?.(name, String(id))))
  // Try it's terminal (design.md section 26): one command at a time in the change's worktree.
  ipcMain.handle('try-run', (e, id: string, name: string, ask: { command?: unknown; log?: unknown }) =>
    streamed(e.sender, id, async (onLine) => {
      const source = await ds()
      if (!source.tryRun) throw new Error('This version of Flow has no terminal for Try it yet; update it.')
      await source.tryRun(name, ask?.log === true ? { log: true } : { command: String(ask?.command ?? '') }, onLine)
      return {}
    }))
  ipcMain.handle('try-stop', async (_e, name: string, log?: boolean) =>
    result(async () => (await ds()).tryStop?.(name, log === true) ?? { result: 'not running' }))
  ipcMain.handle('address', async (_e, name: string, opts?: { fresh?: boolean }) => result(async () => ((await ds()).address?.(name, opts) ?? null)))
  ipcMain.handle('address-decide', async (_e, name: string, key: string, body: AddressDecision) =>
    result(async () => {
      const s = await ds()
      if (!s.addressDecide) throw new Error('This Flow cannot answer review comments yet.')
      return s.addressDecide(name, key, body)
    }))
  ipcMain.handle('address-redraft', async (_e, name: string, key: string, hint: string) =>
    result(async () => {
      const s = await ds()
      if (!s.addressRedraft) throw new Error('This Flow cannot answer review comments yet.')
      return s.addressRedraft(name, key, hint)
    }))
  ipcMain.handle('logins', async (_e, name: string) =>
    result(async () => {
      const s = await ds()
      if (!s.logins) throw new Error('This Flow cannot keep test logins yet.')
      return s.logins(name)
    }))
  ipcMain.handle('logins-save', async (_e, name: string, logins: SavedLogin[]) =>
    result(async () => {
      const s = await ds()
      if (!s.saveLogins) throw new Error('This Flow cannot keep test logins yet.')
      return s.saveLogins(name, logins)
    }))
  ipcMain.handle('address-undo', async (_e, name: string, key: string) =>
    result(async () => {
      const s = await ds()
      if (!s.addressUndo) throw new Error('This Flow cannot take back its decisions yet.')
      return s.addressUndo(name, key)
    }))
  ipcMain.handle('address-post', async (_e, name: string, replies: { key: string; text: string }[], push: boolean) =>
    result(async () => {
      const s = await ds()
      if (!s.addressPost) throw new Error('This Flow cannot post replies yet.')
      return s.addressPost(name, replies, push)
    }))
  ipcMain.handle('post-replies', async (_e, name: string, replies: RoundReply[]) =>
    result(async () => {
      const s = await ds()
      if (!s.postReplies) throw new Error('This Flow cannot post replies on your review yet.')
      return s.postReplies(name, replies)
    }))
  ipcMain.handle('post-comments', async (_e, name: string, drafts: string[][]) =>
    result(async () => {
      const s = await ds()
      return s.postComments ? s.postComments(name, drafts) : null
    }))
  ipcMain.handle('raise-finding', async (_e, name: string, id: string) =>
    result(async () => {
      const s = await ds()
      if (!s.raiseFinding) throw new Error('This Flow cannot keep a new finding yet.')
      return s.raiseFinding(name, id)
    }))
  ipcMain.handle('settings', () => readSettings())
  ipcMain.handle('set-settings', (_e, patch: Settings) => {
    writeSettings({ ...readSettings(), ...patch })
    source = null
    return readSettings()
  })
  ipcMain.handle('pick-folder', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'], message: 'Choose the repository' })
    return r.canceled ? null : r.filePaths[0]
  })
  // Troubleshooting in Settings (design.md section 34): Flow's own logs for its developer, the diagnostics as text, and
  // the app's logs folder. The engine builds both from its allowlist (lib/flowsupport.py); demo data has fixtures.
  const supportArgs = () => ['--app-logs', dirname(logFile()), '--app-version', app.getVersion()]
  const supportEngine = async () => {
    const e = getEngine()
    if (!e) throw new Error(engineError || 'This copy of the app has no Flow in it.')
    if (!(await hasCommandLineTools())) throw new Error(NEEDS_FIRST)
    return e
  }
  const supportFailed = (r: RunResult) =>
    new Error((r.stderr || r.stdout).trim().split('\n').pop()?.replace(/^flow: /, '') || 'Flow did not answer.')
  let supportSaved: string | null = null
  ipcMain.handle('support-diagnostics', () => result(async () => {
    let text: string
    if (demo()) text = readFileSync(join(app.getAppPath(), 'fixtures', 'support', 'diagnostics.txt'), 'utf8')
    else {
      // Its doctor checks This Mac as This Mac's page does (checkEnv).
      const r = await flowRun((await supportEngine()).flow, ['support-bundle', '--summary', ...supportArgs()], undefined, await checkEnv())
      if (r.code !== 0) throw supportFailed(r)
      text = r.stdout
    }
    clipboard.writeText(text)
    return text
  }))
  ipcMain.handle('support-save', (e) => result(async (): Promise<SupportSaved | null> => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const folder = existsSync(app.getPath('downloads')) ? app.getPath('downloads') : app.getPath('desktop')
    const options = { defaultPath: join(folder, supportFileName(new Date())), buttonLabel: 'Save',
      filters: [{ name: 'Zip', extensions: ['zip'] }] }
    const pick = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (pick.canceled || !pick.filePath) return null
    let saved: SupportSaved
    if (demo()) {
      const fixtures = join(app.getAppPath(), 'fixtures', 'support')
      copyFileSync(join(fixtures, 'flow-logs.zip'), pick.filePath)
      saved = { ...parseSupportSaved(readFileSync(join(fixtures, 'saved.json'), 'utf8')), path: pick.filePath }
    } else {
      const r = await flowRun((await supportEngine()).flow, ['support-bundle', '--out', pick.filePath, '--json', ...supportArgs()], undefined, await checkEnv())
      if (r.code !== 0) throw supportFailed(r)
      saved = parseSupportSaved(r.stdout)
    }
    supportSaved = saved.path
    return saved
  }))
  // Only the file just saved: the window names no path of its own.
  ipcMain.handle('support-show', () => {
    if (supportSaved) shell.showItemInFolder(supportSaved)
  })
  ipcMain.handle('support-logs-folder', async () => {
    const folder = dirname(logFile())
    mkdirSync(folder, { recursive: true })
    return shell.openPath(folder)
  })
  ipcMain.handle('open-external', (_e, url: string) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url)
  })
  // The Dock's progress bar: the most advanced running command (0..1), or none. Kept for tests as flowDockProgress.
  ipcMain.on('dock-progress', (e, f: unknown) => {
    const value = typeof f === 'number' && Number.isFinite(f) ? Math.min(1, Math.max(0, f)) : -1
    ;(globalThis as { flowDockProgress?: number }).flowDockProgress = value
    BrowserWindow.fromWebContents(e.sender)?.setProgressBar(value)
  })
  // Connections (design.md section 11): the sources the engine reports, connected with a pasted key. The key goes
  // from the field straight to the service and is never kept, logged or shown here.
  ipcMain.handle('connections', async () => (await ds()).connections().catch(() => []))
  ipcMain.handle('connection-connect', async (_e, source: string, key: string) => {
    if (typeof key !== 'string' || !key.trim()) return { ok: false, error: 'Paste the key first.' }
    try {
      await (await ds()).connectSource(source, key.trim())
      return { ok: true }
    } catch (err) {
      return { ok: false, error: (err as Error).message.split(key.trim()).join('…') }
    }
  })
  ipcMain.handle('connection-disconnect', async (_e, source: string) => {
    try {
      await (await ds()).disconnectSource(source)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })
  ipcMain.handle('ticket', async (_e, ref: string, repo?: string) =>
    (await ds()).ticket(ref, repo || undefined).catch((err: Error) => ({ kind: 'error' as const, message: err.message })))
  // A ticket chip or a key page: only an https page on a host one of the connected sources says is its own.
  ipcMain.handle('open-source-url', async (_e, url: unknown) => {
    const hosts = (await (await ds()).connections().catch(() => [])).flatMap((c) => c.hosts)
    if (!onHosts(url, hosts)) return false
    await shell.openExternal(url as string)
    return true
  })
  // PR chips and review links: GitHub pages only, opened in the person's default browser.
  ipcMain.handle('open-github', async (_e, url: unknown) => {
    if (!isGithubUrl(url)) return false
    await shell.openExternal(url)
    return true
  })

  // The browser pane (design.md section 16): the card's app, Claude's browser live, and every webview's rules.
  // A card on another machine (section 13) goes through that machine's SSH connection: made when its app is first
  // asked for, checked again when the Mac wakes.
  // FLOW_APP_SSH_CONTROL: the connections' ControlPath, for tests (a stand-in ssh; never the person's ~/.ssh).
  const ssh = new SshManager({ env: loginEnv, flow: getEngine()?.flow, controlPath: process.env.FLOW_APP_SSH_CONTROL || undefined,
    log: (line) => logError(logFile(), 'connection', line) })
  const resolvers = new MachineResolvers(new LocalResolver(), ssh)
  const previews = new Previews(ds, resolvers)
  registerPreviewIpc(previews, streamed)
  // Other machines (design.md section 13): the Machines page, New card's Runs on, the board's queued cards.
  // Forget machine also takes a machine off remote access when it is reached through it (link-flows.ts).
  registerMachinesIpc(ds, streamed, { forget: (host, plain) => link.flows.forget(host, plain), before: () => link.settled(LINK_START_MS) })
  registerMocksIpc(ds, resolvers)
  installWebviewRules()
  // Every machine's cards as one (section 13): the boards list them all, each card's calls go to its own home, and
  // each card's event cursor is kept in the user data folder. The machines are the registry's (`flow machines`);
  // the demo data has none, except FLOW_APP_MACHINES (hosts, comma-separated) for tests with a stand-in ssh.
  const homes = new Homes(own, { store: appCursorStore(app.getPath('userData')) })
  const testHosts = process.env.FLOW_APP_MACHINES
  merge = (base) => mergedSource(homes, base, {
    hosts: async () => testHosts != null ? testHosts.split(',').map((h) => h.trim()).filter(Boolean)
      : base.kind === 'service' ? (await machinesOf(base).list(false)).filter((m) => !m.this && m.host).map((m) => m.host!) : [],
    remote: (host) => machineSource(host, ssh, getEngine()?.flow)
  })
  // After a sleep, and when a machine comes back: the connections woken, then every card's events since its cursor,
  // to the windows (catchup.ts). The renderer refreshes what shows those cards.
  const catchUp = new CatchUp(homes, ssh, (c) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('caught-up', c)
  }, (on) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('catching-up', on)
  })
  powerMonitor.on('resume', () => {
    notices?.woke()
    // Remote access's program first: the connections catchUp wakes may go through it.
    link.wake()
    void catchUp.resume()
  })
  // Push (shared/feed.ts, feed.ts): one stream per machine for the cards the windows watch and, while a board is open,
  // the boards. Each window's watches are its own, let go when it reloads or closes.
  const feed = new Feed({ source: (m) => homes.sourceOf(m), machines: () => homes.machines() })
  const holds = new FeedHolds(feed)
  homes.onMachines(() => feed.machinesChanged())
  const toWindows = (channel: string, v: unknown) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, v)
  }
  feed.onPush((p) => toWindows('card-push', p))
  feed.onState((st) => toWindows('feed-state', st))
  // Notifications and the number on the icon (design.md "Notifications"). The demo data and every test run record what
  // they would show. A test asks for the boards to be watched, with waits it need not sit through.
  const testRun = process.env.FLOW_APP_DATA === 'fixtures' || Boolean(process.env.FLOW_APP_USER_DATA) || process.env.FLOW_APP_HIDDEN === '1'
  // Remote access (docs/shapes-link.md): its program runs only while the app does and only once it is set up; its
  // state goes to every window on each change. Never with demo data or in a test run without a stand-in.
  const link = startLink({
    appPath: app.getAppPath(), resourcesPath: process.resourcesPath, packaged: app.isPackaged, allowed: linkAllowed(), dir: linkDir(),
    ssh, env: loginEnv, log: (line) => logError(logFile(), 'remote-access', line), send: (v) => toWindows('link-state', v),
    forgetMachine: async (host) => machinesOf(await ds()).forget(host),
    // The cached list is enough: a machine added a moment ago by its address was added through the same list.
    machines: async () => (await machinesOf(await ds()).list(false)).filter((m) => !m.this).map((m) => m.host ?? m.id),
    // Flow's own key is the only one a machine that joins lets in. It is made under the home folder when there is
    // none: with demo data and in a test run under the app's own data folder, never the real home.
    flowKey: async () => (demo() || testRun ? flowPublicKey(await loginEnv(), app.getPath('userData')) : flowPublicKey(await loginEnv())),
    busy: (host) => machineSetup.open(host) || terminals.list().some((t) => t.machine === host && (t.state === 'starting' || t.state === 'running'))
  })
  stopLink = link.stop
  app.on('before-quit', () => link.stop())
  // The demo data and the tests count as answered: Flow's question whether to notify is a bar over every page, which
  // would move the layout in every other test and screenshot. `ask` is quick, on a Mac nobody answered yet.
  const asked = process.env.FLOW_APP_NOTICES === 'ask'
  const quick = process.env.FLOW_APP_NOTICES === 'quick' || asked
  notices = wireNotices({
    record: demo() || testRun, watch: !testRun || quick, asks: process.platform === 'darwin' && (asked || !(demo() || testRun)),
    times: quick ? { settle: 400, burst: 300, wake: 300, soon: 50, again: Array<number>(30).fill(500) } : undefined,
    ds, feed, machines: () => homes.machines(), openWindow: createWindow, aside: (w) => overlay?.is(w) ?? false, watching: (chat) => overlay?.shows(chat) ?? false,
    settings: { read: () => readSettings().notices, write: (n) => writeSettings({ ...readSettings(), notices: n }) }
  })
  if (process.platform === 'darwin') overlay = wireOverlay({
    test: (demo() || testRun) && process.env.FLOW_APP_OVERLAY !== 'real', preload: join(__dirname, '../preload/index.js'),
    color: windowColor, openPage, windows: mainWindows, log: (line) => logError(logFile(), 'overlay', line),
    settings: { read: () => readSettings().overlay, write: (s) => writeSettings({ ...readSettings(), overlay: s }) },
    openChat: (id, file) => notices?.open({ at: 'chat', id, ...(file ? { file } : {}) })
  })
  // Setup says when it is done as the window asks where it stands; without one there is nothing to wait for.
  if (!setsUp) notices.setUp(true)
  const holders = new Set<number>()
  ipcMain.handle('feed-watch', (e, key: unknown) => {
    if (typeof key !== 'string' || !key) throw new Error('No card to watch.')
    const wc = e.sender
    const owner = wc.id
    if (!holders.has(owner)) {
      holders.add(owner)
      wc.on('did-start-navigation', (d) => {
        if (d.isMainFrame && !d.isSameDocument) holds.release(owner)
      })
      wc.once('destroyed', () => {
        holders.delete(owner)
        holds.release(owner)
      })
    }
    return holds.watch(owner, key)
  })
  ipcMain.handle('feed-unwatch', (e, key: unknown) => {
    if (typeof key === 'string') holds.unwatch(e.sender.id, key)
  })
  // Terminals (design.md, "Terminals"): lib/flowpty.py per terminal, run by the Python flow runs on; a card's opens in
  // its folder, on its machine over that machine's connection. They outlive the window and end when the app quits.
  // A terminal on a machine (the panel's "+▾", a machine's page): only one of Flow's own machines, however the window
  // named it. The ones the boards already read are known at once; any other is looked for in the list (30 s old at
  // most). The demo data's machines are not real hosts, so theirs is a throwaway folder here.
  const termMachine = async (id: string): Promise<'ssh' | 'demo' | null> => {
    if (homes.machines().includes(id)) return 'ssh'
    const base = await ds()
    if (!(await machinesOf(base).list(false)).some((m) => !m.this && m.id === id)) return null
    return base.kind === 'service' ? 'ssh' : 'demo'
  }
  const terminals = new Terminals({
    resolve: (where, again) => resolveWhere(where, {
      demo: demo(), home: home(),
      task: async (key) => (await ds()).task(key),
      repos: async () => { const r = await (await ds()).repos('', readSettings().repos ?? []); return [...r.recent, ...r.local] },
      // This computer's chats only: a chat on another machine names folders there, and its machine is not asked
      // (or waited for) to open a folder here.
      chatRepos: async () => chatCheckouts((await (await own()).repoChats?.())?.filter((c) => !c.machine)),
      replay: async (card, scenario) => {
        const source = await ds()
        if (!source.replayTerminal) throw new Error('This copy of Flow is too old to replay this test. Update Flow, then try again.')
        return source.replayTerminal(card, scenario)
      },
      sshCommand: (host, command, now) => ssh.ttyCommand(host, command, now),
      machine: termMachine
    }, again),
    // A file pasted into a terminal goes where its shell runs: a card's to the card (on its machine), kept by its Flow
    // as a chat's upload is; the others' into the app's own folder here.
    place: (where, file) => placeFile(where, file, {
      dir: join(app.getPath('userData'), 'terminal-files'), here: thisMachine,
      upload: async (card, f) => (await ds()).upload(card, f),
      toMachine: async (machine, f) => {
        const how = await termMachine(machine)
        if (!how) throw new Error(noMachine(machine))
        return how === 'demo' ? null : ((await homes.sourceOf(machine)) ?? machineSource(machine, ssh, getEngine()?.flow)).upload('', f)
      }
    }),
    spawn: async (args) => {
      const env = terminalEnv(await loginEnv())
      const py = await findPython(env)
      if (!py.python) throw new Error(pythonProblem(py.tried))
      const helper = helperScript(getEngine()?.root ?? null, app.getAppPath(), app.isPackaged)
      if (!helper) throw new Error('This copy of the app has no terminal in it.')
      return spawn(py.python, [helper, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] })
    },
    emit: (channel, payload) => {
      for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, payload)
    }
  })
  registerTerminalIpc(ipcMain, terminals)
  app.on('before-quit', () => terminals.dispose())
  app.on('before-quit', () => {
    feed.dispose()
    homes.flush()
    previews.dispose()
    ssh.dispose()
  })

  createWindow()
  app.on('activate', () => {
    if (mainWindows().length === 0) createWindow()
  })
})

/** The updater for this copy: electron-updater in a signed package, a stand-in in tests, or none (autoupdate.ts). */
async function startUpdates(): Promise<AutoUpdate> {
  const send = (v: unknown) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('update-state', v)
  }
  const log = (message: string) => logError(logFile(), 'update', message)
  const feed = __FLOW_UPDATE_TEST_ENV__ ? process.env.FLOW_APP_UPDATE_FEED : undefined
  const fake = process.env.FLOW_APP_UPDATE_FAKE
  // The .app folder: Contents/MacOS/Flow is the executable.
  const bundle = join(app.getPath('exe'), '..', '..', '..')
  // On Linux only an AppImage updates itself (electron-updater replaces the file APPIMAGE names).
  const mac = process.platform === 'darwin'
  const signed = app.isPackaged && !fake && !feed ? (mac ? await developerIdSigned(bundle) : Boolean(process.env.APPIMAGE)) : false
  const off = updatesOff({ packaged: app.isPackaged, signed, feed, fake, env: process.env, os: mac ? 'mac' : 'linux' })
  const updater: Updater | null = off ? null
    : fake && !app.isPackaged ? new FakeUpdater(fake, () => (app.relaunch(), app.exit(0)), Number(process.env.FLOW_APP_UPDATE_FAKE_MS || 300))
    : releases(log, feed)
  const updates = new AutoUpdate({ updater, current: app.getVersion(), send, log,
    firstMs: Number(process.env.FLOW_APP_UPDATE_FIRST_MS) || undefined })
  updates.start()
  return updates
}

/** electron-updater on the GitHub Releases in electron-builder.yml's `publish`, or on a test build's local feed. */
function releases(log: (message: string) => void, feed: string | undefined): Updater {
  // Only what went wrong goes to the log; a check that finds nothing says nothing.
  autoUpdater.logger = { info: () => {}, debug: () => {}, warn: (m: unknown) => log(String(m)), error: (m: unknown) => log(String(m)) }
  if (feed) autoUpdater.setFeedURL({ provider: 'generic', url: feed })
  return autoUpdater
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
