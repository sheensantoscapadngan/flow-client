// The browser pane's logic (app/docs/design.md section 16), kept free of Electron and React so it is
// tested on its own: the engine's app state, the address bar's path, where a link goes, the split's layout, and when
// Claude is the one driving.
import { toAppTabs, type AppTab } from './multi'
import { noMachinePaths, noTicks } from './display'
import type { LiveStatus, TaskStatus } from './types'
import { testingWords, toWorking, type Working } from './progress'
import type { RegistryEntry } from './intent'
import { waitOf } from './running'
import { toStackPages, type StackPage } from './pane-tabs'

export type AppStateName = 'none' | 'no_setup' | 'starting' | 'running' | 'failed' | 'stopped' | 'busy'
export type AppStep = 'building' | 'restoring' | 'starting' | 'waiting'
export type AppAction = 'start' | 'stop' | 'restart' | 'run-pr'

export interface AppHolder {
  slot: number
  task: string | null
  title: string | null
  kind: 'build' | 'review' | null
}

/** GET /api/tasks/<id>/app, as the renderer sees it: never a port, a host or a slot number. */
export interface AppState {
  state: AppStateName
  /** True when there is a page to show (the main process knows where). */
  ready: boolean
  error: string | null
  hasLog: boolean
  holders: AppHolder[]
  step: AppStep | null
  /** The code changed since the app started, and this stack does not reload it by itself. */
  changed: boolean
  /** The repository's stack, for "Set up acme/app" and the holders' rows. */
  stack: string | null
  /** A card across repositories: each repository's app (design.md section 20); one entry for a card of one. */
  apps?: AppTab[]
  /** What the software is (the stack profile's `kind`, STACK.md), so Try it opens what fits it: the browser pane for
   * web, a terminal for a CLI, the run log for a service or an agent, the output for a job. Web for an older profile. */
  kind: SoftwareKind
  /** The profile's few commands worth trying it with, for the terminal's suggestions. */
  tryCommands: string[]
  /** The running stack's pages beyond the app (shared/pane-tabs.ts): its other web apps, the mail inbox, its tools.
   * Each loads in the card's own session (main/preview.ts Previews.page); absent from an older flow. */
  pages?: StackPage[]
  /** It is not running because Flow stopped it to make room for another change's app (design.md section 16): `to`,
   * that change's title when the engine says it. The pane says so where it offers to start it again. */
  gaveWay?: { to: string | null }
}

/** What the pane says of an app that gave way, in place of "Starts this change on …": why it is not running, above
 * the button that starts it again. */
export function gaveWayLine(g: { to: string | null }): string {
  return `Flow stopped it to make room for ${g.to ? `“${g.to}”` : 'another change'}. Start it again whenever you need it.`
}

export type SoftwareKind = 'web' | 'cli' | 'service' | 'agent' | 'job'
export const SOFTWARE_KINDS: SoftwareKind[] = ['web', 'cli', 'service', 'agent', 'job']

/** A line of an app action as the renderer sees it: steps, the state, flow stack's output, and the end. */
export type AppLine =
  | { kind: 'step'; step: string }
  | { kind: 'state'; state: AppState }
  | { kind: 'output'; text: string }
  /** How far along the start is, and roughly how long is left (lib/flowpreview.py, shared/progress.ts). */
  | { kind: 'progress'; working: Working }
  /** `result`: what a Stop did ("stopped", "not running": nothing to stop, or "error"); an older flow leaves it out. */
  | { kind: 'exit'; code: number; error: string | null; state: AppState; result?: StopResult }

export type StopResult = 'stopped' | 'not running' | 'error'

/** What the pane says after a Stop, from what the engine says it did: never "stopped" when it didn't. */
export function stopNote(end: { code: number; error: string | null; result?: StopResult } | null, failed: string | null):
  { text: string; ok: boolean } {
  if (failed || !end) return { text: `Couldn't stop it: ${failed ?? 'Flow did not answer.'}`, ok: false }
  const result = end.result ?? (end.code === 0 ? 'stopped' : 'error')
  if (result === 'not running') return { text: "It wasn't running.", ok: true }
  if (result === 'error') return { text: end.error ? `Couldn't stop it: ${end.error}` : "Couldn't stop it. Try again.", ok: false }
  return { text: 'Stopped.', ok: true }
}

/** What the pane loads first for a running slot: its `home` page when the profile names one on the app's own origin,
 * else the app's URL. */
export function firstPage(slot: Pick<EngineSlot, 'url' | 'home'>): string | null {
  if (!slot.url) return null
  try {
    if (slot.home && new URL(slot.home).origin === new URL(slot.url).origin) return slot.home
  } catch {
    // A malformed home: the app's URL.
  }
  return slot.url
}

/** What the engine says, read tolerantly (an older flow, a missing field). */
export interface EngineSlot {
  state?: string
  url?: string | null
  /** The page the pane opens first when it is not the app's root: the profile's `home` (an API with nothing at /). */
  home?: string | null
  api?: string | null
  error?: string | null
  log?: string | null
  holders?: { slot?: number; task?: string | null; title?: string | null; kind?: string | null }[]
  step?: string | null
  slot?: number | null
  stack?: string | null
  reloads?: boolean
  changed?: boolean
  kind?: string | null
  try_commands?: unknown
  /** Each repository's app of a card across repositories (lib/flowmulti.py Group). */
  apps?: unknown[]
  /** The machine the card runs on (the fan-out's label); absent for this Mac. */
  machine?: string | null
  /** A running slot's pages beyond the app (lib/flowstack.py Stack.pages), read by toStackPages. */
  pages?: unknown[]
  /** Not running because Flow stopped it to make room for another change's app (lib/flowpreview.py gave_way): when,
   * and that change's title. Gone once it is started again. */
  gave_way?: { at?: string | null; to?: string | null } | null
}

const STATES: AppStateName[] = ['none', 'no_setup', 'starting', 'running', 'failed', 'stopped', 'busy']
export const STEPS: AppStep[] = ['building', 'restoring', 'starting', 'waiting']
export const STEP_LABEL: Record<AppStep, string> = {
  building: 'Building',
  restoring: 'Restoring data',
  starting: 'Starting',
  waiting: 'Waiting for it to answer'
}

export function toAppState(raw: EngineSlot | null | undefined): AppState {
  const r = raw ?? {}
  const state = STATES.includes(r.state as AppStateName) ? (r.state as AppStateName) : 'none'
  return {
    state,
    ready: state === 'running' && Boolean(r.url),
    error: state === 'failed' ? plainError(r.error) : null,
    hasLog: Boolean(r.log),
    holders: (r.holders ?? []).map((h) => ({
      slot: Number(h.slot ?? 0),
      task: h.task ?? null,
      title: h.title ?? null,
      kind: h.kind === 'review' ? 'review' : h.kind === 'build' ? 'build' : null
    })),
    step: STEPS.includes(r.step as AppStep) ? (r.step as AppStep) : null,
    changed: Boolean(r.changed) && r.reloads === false,
    stack: r.stack ?? null,
    kind: SOFTWARE_KINDS.includes(r.kind as SoftwareKind) ? (r.kind as SoftwareKind) : 'web',
    tryCommands: Array.isArray(r.try_commands) ? r.try_commands.filter((c): c is string => typeof c === 'string' && c.trim() !== '').slice(0, 12) : [],
    ...(Array.isArray(r.apps) ? { apps: toAppTabs(r) } : {}),
    ...(Array.isArray(r.pages) ? { pages: toStackPages(r.pages) } : {}),
    // Only of an app that is down: one started again says nothing of an earlier stop.
    ...(r.gave_way && typeof r.gave_way === 'object' && state !== 'running' && state !== 'starting'
      ? { gaveWay: { to: typeof r.gave_way.to === 'string' && r.gave_way.to.trim() ? r.gave_way.to.trim() : null } } : {})
  }
}

/** The engine's one-line reason, shorn of paths and ports, with Flow's own files and commands in words
 * (shared/display.ts flowWords), and kept to 100 characters. */
export function plainError(e: string | null | undefined): string {
  const line = (e ?? '').split('\n').find((l) => l.trim())?.trim() ?? ''
  const clean = noTicks(noMachinePaths(line.replace(/https?:\/\/[^\s)]+/g, 'its address')))
    .replace(/\s{2,}/g, ' ')
    .trim()
  if (!clean) return 'Something stopped it. The log says what.'
  return clean.length > 100 ? `${clean.slice(0, 99).trimEnd()}…` : clean
}

/** Steps for the Starting state: done, current, or still to come. Building shows only when it happened. */
export function stepRows(step: AppStep | null, built: boolean): { step: AppStep; label: string; status: 'done' | 'current' | 'todo' }[] {
  const steps = STEPS.filter((s) => s !== 'building' || built || step === 'building')
  const at = step ? steps.indexOf(step) : -1
  return steps.map((s, i) => ({ step: s, label: STEP_LABEL[s], status: i < at ? 'done' : i === at ? 'current' : 'todo' }))
}

export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// ------------------------------------------------------------------------------------------------ addresses

/** What the address bar shows for `url` in an app at `base`: the path only, or for a page elsewhere (a sign-in) its
 * host before the path, so the person can tell they left the app. */
export function displayAddress(url: string, base: string | null): { path: string; outside: string | null } {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return { path: '', outside: null }
  }
  if (u.protocol === 'about:') return { path: '', outside: null }
  const path = `${u.pathname}${u.search}${u.hash}` || '/'
  let same = false
  try {
    same = base != null && new URL(base).origin === u.origin
  } catch {
    same = false
  }
  return { path, outside: same ? null : u.hostname }
}

/** The URL for what the person typed in the address bar: a path in the app, or a pasted full URL of the same app (only
 * its path is kept). Anything else (another site, a scheme) is refused with null. */
export function resolveAddress(input: string, base: string): string | null {
  const text = input.trim()
  if (!text) return null
  let origin: URL
  try {
    origin = new URL(base)
  } catch {
    return null
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) {
    try {
      const u = new URL(text)
      if (u.origin !== origin.origin && !(u.hostname === origin.hostname && !u.port)) return null
      return new URL(`${u.pathname}${u.search}${u.hash}`, origin).toString()
    } catch {
      return null
    }
  }
  const path = text.startsWith('/') ? text : `/${text}`
  return new URL(path, origin).toString()
}

/** Middle truncation for long paths: the start and the end both say something. */
export function middle(text: string, max = 64): string {
  if (text.length <= max) return text
  const keep = max - 1
  return `${text.slice(0, Math.ceil(keep / 2))}…${text.slice(text.length - Math.floor(keep / 2))}`
}

/** A page's path that fits in `max` characters, keeping what names the page. Ids in the path shorten first
 * ("/organizations/cb85…/projects"), then the query, and only then the middle. */
export function fitPath(path: string, max: number): string {
  if (path.length <= max) return path
  const at = path.indexOf('?')
  const [p, q] = at < 0 ? [path, ''] : [path.slice(0, at), path.slice(at + 1)]
  const short = p.split('/').map((seg) => (seg.length >= 12 && /\d/.test(seg) && /^[\w.-]+$/.test(seg) ? `${seg.slice(0, 4)}…` : seg)).join('/')
  for (const out of [q ? `${short}?${q}` : short, q ? `${short}?…` : short]) if (out.length <= max) return out
  return middle(q ? `${short}?…` : short, max)
}

/**
 * Whose code a pane's page is: the person's own app (a build card's) or a PR someone else wrote (a review card's). A
 * PR's page gets the strict rules; the person's own app is treated as any browser tab would treat it. Unknown is
 * strict.
 */
export type PaneTrust = 'own' | 'review'

// A PR's page leaves the pane for the system only for an email, a call or a text. Any other scheme (file:,
// javascript:, smb:, which makes Finder mount a share and can hand over this Mac's credentials, an app's own) goes
// nowhere.
const SYSTEM = new Set(['mailto:', 'tel:', 'sms:'])
// The person's own app also opens other apps by their schemes (slack:, zoommtg:, vscode:, …), but never these, in any
// pane: local files and script, the browser's own schemes, and those that mount a share or open a remote session
// (and Terminal's own).
const BLOCKED = new Set(['javascript:', 'file:', 'data:', 'blob:', 'chrome:', 'devtools:', 'view-source:', 'flow-file:', 'about:', 'chrome-extension:',
  'smb:', 'afp:', 'nfs:', 'cifs:', 'ftp:', 'ftps:', 'sftp:', 'webdav:', 'webdavs:', 'vnc:', 'rdp:', 'ssh:', 'telnet:', 'x-man-page:'])

/** What a PR's page in the pane may have; Electron grants every permission unless told otherwise, and the pane has
 * no prompt. Only what a web app needs to work in a browser tab without a prompt there: fullscreen, pointer lock,
 * writing to the clipboard, its own storage and background work, keeping the screen on, and files the person picks.
 * Never reading the clipboard (the person's copied keys and tokens), the camera, microphone or screen, location,
 * notifications, devices (USB, HID, serial, MIDI) or the local network. */
const REVIEW_ALLOWED = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write', 'storage-access', 'top-level-storage-access',
  'persistent-storage', 'background-sync', 'background-fetch', 'periodic-background-sync', 'screen-wake-lock', 'fileSystem'])

/** Whether a page in the pane may have a permission. The person's own app has what it asks for (macOS still asks
 * about the camera, microphone and location); opening another app goes by linkTarget, with `externalURL` the link. */
export function paneMayHave(permission: string, trust: PaneTrust, externalURL?: string): boolean {
  if (permission === 'openExternal') return externalURL != null && linkTarget(externalURL, trust) === 'system'
  return trust === 'own' || REVIEW_ALLOWED.has(permission)
}

/** Where a link goes: the pane (web pages, sign-ins elsewhere included), the system (mailto:, tel:, sms:, and for
 * the person's own app other apps' schemes), or nowhere (everything else). */
export function linkTarget(url: string, trust: PaneTrust): 'pane' | 'system' | 'block' {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return 'block'
  }
  if (u.protocol === 'http:' || u.protocol === 'https:') return 'pane'
  if (SYSTEM.has(u.protocol)) return 'system'
  return trust === 'own' && !BLOCKED.has(u.protocol) ? 'system' : 'block'
}

/** The webview's storage: one persistent session per repository's stack and slot, so the person signs in once. */
export function partitionFor(stack: string | null | undefined, slot: number | string | null | undefined, url?: string | null): string {
  const clean = (v: string) => v.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'default'
  if (stack && slot != null) return `persist:slot-${clean(stack)}-${clean(String(slot))}`
  // An engine without the stack's name: the slot's host and port are as unique.
  try {
    const u = new URL(url ?? '')
    return `persist:slot-${clean(u.host)}`
  } catch {
    return 'persist:slot-default'
  }
}

// ------------------------------------------------------------------------------------------------ the split

/** What the person chose for the pane: closed, open beside the card, or filling the window. */
export type PaneLayout = 'closed' | 'split' | 'full'
/** How an open pane shows: beside the card, as a sheet over it where the two don't fit side by side, or alone. */
export type PaneShape = 'closed' | 'split' | 'sheet' | 'full'

export const LEFT_MIN = 440
export const PANE_MIN = 480
export const SNAP_CLOSED = 320

/** Below this window width the open pane is a sheet over the card's right side, not a column beside it. */
export const SHEET_BELOW = 1200

/** The pane and the card don't fit side by side: a small window, or not the room for both where they are (a wide
 * sidebar or list of chats beside them). `room` is null until the pane is open to measure. */
export function paneNarrow(windowWidth: number, room: number | null): boolean {
  return windowWidth < SHEET_BELOW || (room !== null && room < LEFT_MIN + PANE_MIN)
}

/** Only a pane beside the card depends on the room: one that fills the window fills it at any width, and stays so as
 * the window is resized. */
export function paneShape(layout: PaneLayout, narrow: boolean): PaneShape {
  return layout === 'split' && narrow ? 'sheet' : layout
}

/** What Esc does to the pane: filling the window, it goes back beside the card or over it; a sheet closes; beside the
 * card, Esc is not the pane's (null). */
export function escPane(shape: PaneShape): PaneLayout | null {
  return shape === 'full' ? 'split' : shape === 'sheet' ? 'closed' : null
}

/** The pane's share of the room, dragged by its left edge: where it starts, its least, and what it leaves beside it. */
export interface PaneRule { start: number; min: number; rest: number }
export const PANE_BESIDE: PaneRule = { start: 0.5, min: PANE_MIN, rest: LEFT_MIN }
/** The sheet leaves a strip of the dimmed card, so it still reads as over the card and a click there closes it. */
export const PANE_SHEET: PaneRule = { start: 0.7, min: 440, rest: 64 }

/** The widest the pane goes in `room`. */
export function paneMax(room: number, rule: PaneRule): number {
  return Math.max(rule.min, room - rule.rest)
}

/** The pane's share of the room after a drag to `px`: kept within what it and the card need, or closed when dragged
 * under SNAP_CLOSED. */
export function dragTo(px: number, room: number, rule: PaneRule = PANE_BESIDE): { layout: PaneLayout; ratio: number } {
  if (px < SNAP_CLOSED) return { layout: 'closed', ratio: rule.start }
  return { layout: 'split', ratio: room ? Math.min(Math.max(px, rule.min), paneMax(room, rule)) / room : rule.start }
}

export interface PaneMemory {
  layout: PaneLayout
  ratio: number
}

/** The layout a card opens with. The pane alone is a moment's look, not a place to come back to: a card left with the
 * pane alone opens with the pane beside it, so the card itself always shows (2026-12-14). */
export function readMemory(raw: string | null | undefined): PaneMemory {
  try {
    const v = JSON.parse(raw ?? '') as Partial<PaneMemory>
    const layout = v.layout === 'split' || v.layout === 'full' ? 'split' : 'closed'
    const ratio = typeof v.ratio === 'number' && v.ratio > 0.15 && v.ratio < 0.85 ? v.ratio : 0.5
    return { layout, ratio }
  } catch {
    return { layout: 'closed', ratio: 0.5 }
  }
}

// ------------------------------------------------------------------------------------------------ who drives

type Testing = Pick<TaskStatus, 'running' | 'test' | 'working' | 'entries'>

/** A test pass (or a review's test, a look at the screens) runs now. Only from what a live process says: the command
 * holding the card, or the pass the engine reports while its process is alive (`test.running`). Never from a stage's
 * saved status, which a pass killed part-way leaves saying "running" for good. */
export function testRuns(s: Pick<Testing, 'running' | 'test'> | null | undefined): boolean {
  if (!s) return false
  return (s.running ?? []).some((r) => r.command === 'test' || r.command === 'ui') || Boolean(s.test?.running)
}

/** Flow is in the browser: a test runs (testRuns) while the agent browser is open. */
export function claudeDriving(s: Pick<Testing, 'running' | 'test'> | null | undefined, agentBrowser: boolean): boolean {
  return agentBrowser && testRuns(s)
}

/** What the running test is doing, for the pane's toolbar: "Testing 4 of 19: Export orders as CSV", from the progress
 * of the command that runs it (the card's, or its own entry's); "Flow is trying it" while the engine says no more. */
export function testingLine(s: Pick<Testing, 'working' | 'entries'> | null | undefined): string {
  for (const w of [s?.working, ...(s?.entries ?? []).map((e) => e.working)]) {
    const words = testingWords(toWorking(w))
    if (words) return words
  }
  return 'Flow is trying it'
}

/** The running entry that tests (a test pass, or the test step of a build or a review), which the pane's Stop ends. */
export function testEntry(s: Pick<Testing, 'entries'> | null | undefined): RegistryEntry | null {
  return (s?.entries ?? []).find((e) => !e.pending && !e.reserve && !waitOf(e) && /^running\.(.+\.)?(test|ui)$/.test(e.what?.code ?? '')) ?? null
}

/** Flow's browser is up with no page open in it (nothing has used it yet, or whatever did is gone). */
export function liveBlank(s: Pick<LiveStatus, 'state' | 'url'>): boolean {
  return s.state === 'live' && (!s.url || s.url === 'about:blank')
}

/** The dot on the toggle while the pane is closed. */
export function toggleDot(state: AppStateName | null, driving: boolean): 'running' | 'starting' | 'failed' | null {
  if (driving || state === 'starting') return 'starting'
  if (state === 'running') return 'running'
  if (state === 'failed') return 'failed'
  return null
}
