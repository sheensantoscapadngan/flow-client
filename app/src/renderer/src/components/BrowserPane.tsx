// The browser pane (design.md section 16): one browser per card, beside the conversation (⌘B). It
// shows the card's app in the person's own signed-in webview, or Claude's browser live while Claude tests, with
// Take over. It starts the app on demand and says every state in plain words. Ports, hosts and slot numbers never
// show: the main process hands over the URL, and the address bar shows the path.
import {
  Camera, Check, ChevronLeft, ChevronRight, Copy, Loader2, PanelRight, Play, RotateCw, X
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  claudeDriving, displayAddress, dragTo, elapsed, escPane, PANE_BESIDE, PANE_SHEET, paneMax, paneNarrow, paneShape, readMemory, stopNote, liveBlank, stepRows, testEntry,
  gaveWayLine, testingLine, testRuns, toggleDot, type AppLine, type AppState, type PaneLayout, type PaneMemory, type PaneShape
} from '../../../shared/browser'
import { readSheetRatio } from '../../../shared/sheet'
import { LIVE_TAB, type PaneTarget, type StackPage } from '../../../shared/pane-tabs'
import {
  appName, fileName, fullAddress, liveDriver, pageAsked, pageAt, pageMissing, pageTabs, PAGES_WAIT, paneFor, pathOf, placeLive, routeTyped,
  suggest, targetKey, toRequest, webName, type OpenDetail, type PaneRequest, type Route, type Suggestion
} from '../../../shared/pane-model'
import type { LiveFrame, LiveStatus, TaskStatus } from '../../../shared/types'
import { heldNow, mayStart, startsByItself, TRY_TITLE, type TryHeld } from '../../../shared/tryit'
import { flow, READ_EACH_TIME } from '../api'
import { ask as askFlow } from '../ask'
import { useResource } from '../resource'
import { appState, appStreaming } from '../resources'
import { startPoll, windowShown } from '../../../shared/poll'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { SizeHandle, useRoom } from '../ui/column'
import { useStored } from '../ui/stored'
import type { Tone } from '../ui/badge'
import { useAppTabs } from './AppTabs'
import {
  AddressField, IconButton, makeTab, newWindowFrom, NewTabPage, Overflow, recentFiles, TabStrip, tabKey, useTabs, useUnseenMail,
  WebTab, type StripTab, type Tab
} from './PaneTabs'
import { NoStack, StackSetup, useStackSetupOpen } from './StackSetup'
import { useEscape } from '../ui/escape'
import { SplitCtx, type Split } from './splitLayout'
import { PaneTools } from './PaneTools'
import { ProgressBar } from './Progress'
import { TestLogins, useTestAccess } from './TestLogins'
import { fillScript } from '../../../shared/test-logins'
import { ownPane, startsOnTry, TryPane } from './TryIt'
import { active, whenWords, type Working } from '../../../shared/progress'
import { keys, mod, thisMachine } from '../os'
import { setPaneAddress, useChatDriving } from '../chat-browser'
import { stopWork } from '../intent'
import { newTerminalIn } from './Terminal'
import { ReplayTab } from './Replay'
import { loadReplays } from '../replay'

// ------------------------------------------------------------------------------------------------ layout and ⌘B

const memoryKey = (task: string) => `flow.browser.${task}`

function remember(task: string, m: PaneMemory) {
  try {
    localStorage.setItem(memoryKey(task), JSON.stringify(m))
  } catch {
    // private window, storage off: the pane still works, it just forgets
  }
}

function recall(task: string): PaneMemory {
  try {
    return readMemory(localStorage.getItem(memoryKey(task)))
  } catch {
    return readMemory(null)
  }
}

// The person stopped this card's app themselves: a review's pane then waits for Run this PR instead of starting it
// again by itself (shared/tryit.ts startsByItself), until they start it.
const stoppedKey = (task: string) => `flow.app-stopped.${task}`

function stoppedByYou(task: string): boolean {
  try {
    return localStorage.getItem(stoppedKey(task)) === '1'
  } catch {
    return false
  }
}

function markStopped(task: string, stopped: boolean) {
  try {
    if (stopped) localStorage.setItem(stoppedKey(task), '1')
    else localStorage.removeItem(stoppedKey(task))
  } catch {
    // storage off: a review's pane may start its app again by itself
  }
}

// ------------------------------------------------------------------------------------------------ open a tab from elsewhere

const OPEN_EVENT = 'flow:open-in-pane'
interface Pending {
  req: PaneRequest
  n: number
}
/** What each pane (a card's name, or a repository chat's folder key) is asked to open, oldest first. A path or a page
 * waits for the app; only the latest of those is kept. */
const requests = new Map<string, Pending[]>()
let requestCount = 0
const waits = (r: PaneRequest) => r.kind === 'path' || r.kind === 'page'
// Registered at load, so it runs before any pane's listener: the panes read what this wrote.
window.addEventListener(OPEN_EVENT, (e) => {
  const d = (e as CustomEvent<OpenDetail>).detail
  const req = toRequest(d)
  const key = paneFor(d.task, req)
  const list = (requests.get(key) ?? []).filter((p) => !(waits(req) && waits(p.req)))
  requests.set(key, [...list, { req, n: ++requestCount }])
})

export function onRequest(l: (pane: string) => void) {
  const h = (e: Event) => {
    const d = (e as CustomEvent<OpenDetail>).detail
    l(paneFor(d.task, toRequest(d)))
  }
  window.addEventListener(OPEN_EVENT, h)
  return () => window.removeEventListener(OPEN_EVENT, h)
}

/**
 * Opens something in a pane, for anything else in Flow. `openInPane(task, path)` (a path in the card's app, like
 * "/settings/members"; "" for the app from its start, as Try it) is the older form and still works, such as the
 * walkthrough's "Open in the app". `openInPane(task, target)` opens a PaneTarget: one of the stack's pages, a chat's
 * file (always in the pane of the chat that made it: a card's for a card's chat, the chat's own ChatPane for a
 * repository chat), or a web address. For a repository chat's own pane, `task` is the chat's folder key
 * (`repo-chat:<id>`, ChatPane.tsx). The pane opens beside the card (full width when both do not fit); the app starts
 * for a path or a page if it is not running (a review runs its PR), and the page loads once the app is up. While
 * Claude is using the app, a path waits until Claude finishes.
 */
export function openInPane(task: string, target: string | PaneTarget) {
  const detail: OpenDetail = typeof target === 'string' ? { task, path: target } : { task, target }
  window.dispatchEvent(new CustomEvent<OpenDetail>(OPEN_EVENT, { detail }))
}

/** What waits to open in this pane, and a way to say one opened. */
export function useOpenRequests(pane: string): [Pending[], (n: number) => void] {
  const [list, setList] = useState<Pending[]>(() => requests.get(pane) ?? [])
  useEffect(() => {
    setList(requests.get(pane) ?? [])
    return onRequest((k) => k === pane && setList(requests.get(pane) ?? []))
  }, [pane])
  const done = useCallback((n: number) => {
    const left = (requests.get(pane) ?? []).filter((p) => p.n !== n)
    if (left.length) requests.set(pane, left)
    else requests.delete(pane)
    setList(left)
  }, [pane])
  return [list, done]
}

/** Remembers the layout; closing the pane drops what still waits to open in it, so it does not open again. */
function keep(task: string, m: PaneMemory) {
  remember(task, m)
  if (m.layout === 'closed') requests.delete(task)
}

// One layout per pane while it is on screen, shared by everything that shows or changes it (the card or chat around
// the pane, and the pane's own Fill the window and close), so they never disagree.
const layouts = new Map<string, PaneMemory>()
const layoutSubs = new Map<string, Set<() => void>>()
const layoutOf = (task: string) => layouts.get(task) ?? (layouts.set(task, recall(task)), layouts.get(task)!)
function changeLayout(task: string, update: (m: PaneMemory) => PaneMemory) {
  const was = layoutOf(task)
  const next = update(was)
  if (next === was) return
  layouts.set(task, next)
  layoutSubs.get(task)?.forEach((l) => l())
}

/** A pane's layout and a way to change it, without the keys and requests usePaneLayout also answers: for the pane
 * itself (ChatPane, closing with its last tab). */
export function usePaneMemory(task: string) {
  const mem = useSyncExternalStore(
    useCallback((l: () => void) => {
      const subs = layoutSubs.get(task) ?? (layoutSubs.set(task, new Set()), layoutSubs.get(task)!)
      subs.add(l)
      return () => {
        subs.delete(l)
        // Out of sight: the next look reads what was remembered (readMemory), so a card left with the pane alone
        // comes back with the pane beside it.
        if (!subs.size) layouts.delete(task)
      }
    }, [task]),
    () => layoutOf(task)
  )
  const setMem = useCallback((update: (m: PaneMemory) => PaneMemory) => changeLayout(task, update), [task])
  const set = useCallback((patch: Partial<PaneMemory>) => setMem((m) => {
    const next = { ...m, ...patch }
    keep(task, next)
    return next
  }), [setMem])
  return { mem, setMem, set, layout: mem.layout, ratio: mem.ratio }
}

const onResize = (l: () => void) => (window.addEventListener('resize', l), () => window.removeEventListener('resize', l))

/** What a card or a chat knows of its pane, and what BrowserSplit lays it out by. */
export interface PaneAt {
  layout: PaneLayout
  /** How it shows in the room there is (shared/browser.ts paneShape). */
  shape: PaneShape
  narrow: boolean
  ratio: number
  set: (patch: Partial<PaneMemory>) => void
  open: () => void
  toggle: () => void
  /** The card is out of sight: the pane alone, or the sheet over it. `showCard` brings it back (the title in the top bar). */
  covered: boolean
  showCard: () => void
  /** The room the card and the pane share, as BrowserSplit measures it. */
  onRoom: (room: number) => void
}

/** The card's pane layout, remembered per card. ⌘T and ⌘B are the top bar's (TryIt.tsx TryItButton): open or close.
 * `there`: the pane has something to show (a chat's has nothing until the chat opens something); without it the pane is
 * closed, whatever is remembered. */
export function usePaneLayout(task: string, there = true): PaneAt {
  const { mem, setMem, set } = usePaneMemory(task)
  const layout: PaneLayout = there ? mem.layout : 'closed'
  const [room, setRoom] = useState<number | null>(null)
  // Only the side of the line matters: a window or a column being dragged draws the card again when it crosses it.
  const narrow = useSyncExternalStore(onResize, () => paneNarrow(window.innerWidth, room))
  const shape = paneShape(layout, narrow)
  const onRoom = useCallback((r: number) => setRoom((was) => (was !== null && paneNarrow(Infinity, was) === paneNarrow(Infinity, r) ? was : r)), [])
  // From the layout as it is when pressed, not as it was when this was made: a press right after another acts on it.
  const change = useCallback((next: (now: PaneLayout) => PaneLayout) => setMem((m) => {
    const to = next(m.layout)
    if (to === m.layout) return m
    const now = { ...m, layout: to }
    keep(task, now)
    return now
  }), [task, setMem])
  const open = useCallback(() => change((now) => (now === 'closed' ? 'split' : now)), [change])
  // openInPane: open the pane if it is closed.
  useEffect(() => {
    const l = (t: string) => t === task && open()
    if (requests.get(task)?.length) open()
    return onRequest(l)
  }, [task, open])
  // Esc: the sheet closes; the full pane goes back beside the card, or over it. The bottom layer: anything opened over
  // the card (a slide-over, a menu, a dialog) closes first. A field or the page in the pane keeps its own Esc.
  useEscape(() => {
    const a = document.activeElement
    if (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || a?.tagName === 'WEBVIEW') return false
    const next = escPane(shape)
    if (!next) return false
    set({ layout: next })
  }, layout !== 'closed')
  const showCard = useCallback(() => set({ layout: narrow ? 'closed' : 'split' }), [set, narrow])
  // The top bar's button opens and closes, nothing more: the pane alone is its own Fill the window's (2026-12-14:
  // a click that took the pane over the whole card left them stuck).
  const toggle = useCallback(() => change((now) => (now === 'closed' ? 'split' : 'closed')), [change])
  return { layout, shape, narrow, ratio: mem.ratio, set, open, toggle, covered: shape === 'full' || shape === 'sheet', showCard, onRoom }
}

/** The top bar's quiet toggle, when there is nothing to try but the pane still has a use (TryIt.tsx TryItButton).
 * Named in words (an icon alone did not say it was the browser): pressed while open; a dot says how the app is while
 * closed. */
export function BrowserToggle({ layout, onClick, dot }: { layout: PaneLayout; onClick: () => void; dot: ReturnType<typeof toggleDot> }) {
  const open = layout !== 'closed'
  return (
    <button type="button" onClick={onClick} title={`Browser ${keys('⌘B')}`} aria-pressed={open} data-testid="browser-toggle"
      className={cn('relative inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] text-muted outline-none transition-colors duration-150 ease-out hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-4',
        open && 'bg-hover text-text')}>
      <PanelRight strokeWidth={1.75} />
      Browser
      {!open && dot && (
        <span data-testid="browser-dot" data-tone={dot}
          className={cn('size-1.5 rounded-full', dot === 'running' ? 'bg-ready' : dot === 'failed' ? 'bg-failed' : 'bg-running animate-[pulse_2s_ease-in-out_infinite]')} />
      )}
    </button>
  )
}

/** How much of the card the sheet covers, for every pane: the window is what makes it a sheet, not the card. */
const SHEET_KEY = 'flow.pane.sheet'

/**
 * The card's body beside the pane: split, the pane alone (full), or the body alone (closed). Where the two don't fit side
 * by side (shared/browser.ts paneNarrow) an open pane is a sheet over the card's right side, which it dims. Beside the
 * card or over it, the pane is sized by its left edge (ui/column.tsx), and dragging that far enough right closes it.
 * The body's and the pane's place in the tree is the same in every layout, closed included (the body's wrappers draw no
 * box then, so the page scrolls as before), so opening, filling or closing the pane never rebuilds the card and never
 * loads the page in the pane again: an open row's pane, a box being typed in, a recording playing all stay. The page
 * keeps how far it was scrolled when its scrolling area changes with the layout.
 */
export function BrowserSplit({ at, pane, children }: { at: PaneAt; pane: ReactNode; children: ReactNode }) {
  const { shape, narrow, ratio, set, onRoom } = at
  const box = useRef<HTMLDivElement>(null)
  const closed = shape === 'closed'
  const asSheet = shape === 'sheet'
  const measured = useRoom(box, { on: !closed })
  useLayoutEffect(() => {
    if (!closed && measured !== null) onRoom(measured)
  }, [closed, measured, onRoom])
  const [kept, keepSheet] = useStored(SHEET_KEY)
  const rule = asSheet ? PANE_SHEET : PANE_BESIDE
  const share = asSheet ? readSheetRatio(kept) ?? rule.start : ratio
  const room = measured ?? 0
  const max = paneMax(room, rule)
  const width = Math.round(Math.min(Math.max(share * room, rule.min), max))
  const resize = (to: number | null, done: boolean) =>
    asSheet ? keepSheet(to === null ? null : String(to), done) : set({ ratio: to ?? rule.start })
  const size = (px: number, done: boolean, was: number) => {
    const next = dragTo(px, room, rule)
    if (next.layout !== 'closed') return resize(next.ratio, done)
    // Dragged shut: open again, it is as wide as it was.
    if (done) (resize(was / room, true), set({ layout: 'closed' }))
  }
  // Where the body scrolls: the page's own area while closed, the body's column while open. How far it was scrolled
  // is kept as it scrolls, and given to the other when the layout changes.
  const left = useRef<HTMLDivElement>(null)
  const scrolled = useRef(0)
  const scroller = useCallback(() => (shape === 'closed' ? box.current?.closest<HTMLElement>('.content') ?? null : shape === 'full' ? null : left.current), [shape])
  useEffect(() => {
    const el = scroller()
    if (!el) return
    const keep = () => void (scrolled.current = el.scrollTop)
    el.addEventListener('scroll', keep, { passive: true })
    return () => el.removeEventListener('scroll', keep)
  }, [scroller])
  const was = useRef(shape)
  useLayoutEffect(() => {
    if (was.current === shape) return
    was.current = shape
    const el = scroller()
    if (el) el.scrollTop = scrolled.current
  }, [shape, scroller])
  const split = useMemo<Split>(() => ({ shape, narrow, set: (layout) => set({ layout }) }), [shape, narrow, set])
  return (
    <SplitCtx.Provider value={split}>
    <div ref={box} className={cn(closed ? 'contents' : 'h-full min-h-0 w-full', !closed && (asSheet ? 'relative' : 'flex'))}
      data-testid={closed ? undefined : 'browser-split'} data-layout={closed ? undefined : shape}>
      <div ref={left} className={cn(closed ? 'contents' : 'browser-left overflow-y-auto', !closed && (asSheet ? 'h-full' : 'min-w-0 flex-1'), shape === 'full' && 'hidden')}>{children}</div>
      {!closed && <>
      {/* The card under the sheet is dimmed, so its cut-off left part reads as behind the sheet, not as a column
          beside it. A click there closes the sheet, as Close and Esc do. */}
      {asSheet && (
        <div className="absolute inset-0 z-20 animate-[fade-in_140ms_ease-out] bg-overlay" onClick={() => set({ layout: 'closed' })}
          aria-hidden data-testid="sheet-scrim" />
      )}
      <div className={cn('flex min-w-0', asSheet ? 'absolute inset-y-0 right-0 z-30 shadow-[-12px_0_32px_-16px_rgb(0_0_0/0.35)]'
        : cn('relative flex-col', shape === 'full' ? 'flex-1' : 'flex-none'))}
        style={shape === 'full' ? undefined : { width: `${share * 100}%`, minWidth: rule.min, maxWidth: `calc(100% - ${rule.rest}px)` }}
        data-testid={asSheet ? 'browser-sheet' : undefined}>
        {shape !== 'full' && (
          <SizeHandle edge="left" grip={asSheet} size={width} min={rule.min} max={max} onSize={size} onReset={() => resize(null, true)}
            label="Resize the browser" testid={asSheet ? 'sheet-handle' : 'browser-handle'} />
        )}
        {pane}
      </div>
      </>}
    </div>
    </SplitCtx.Provider>
  )
}

// ------------------------------------------------------------------------------------------------ the app's state

/** The card's app as the engine has it, polled while the pane or the toggle shows it, plus its live start. Kept per
 * card (renderer/src/resources.ts), so the card opened again shows its app at once. */
export function useAppState(task: string, every = 2500) {
  const st = useResource(appState, task, { every, arg: undefined })
  const app = st.value ?? null
  const setApp = useCallback((next: AppState | null | ((a: AppState | null) => AppState | null)) =>
    appState.seed(task, typeof next === 'function' ? next(appState.get(task).value ?? null) : next, { own: true }), [task])
  const [busy, setBusy] = useState<{ started: number; built: boolean; log: string[]; working?: Working } | null>(null)
  const [failed, setError] = useState<string | null>(null)
  const error = failed ?? (st.note ? st.error : null)

  const act = useCallback(async (action: 'start' | 'stop' | 'restart' | 'run-pr', slot?: number) => {
    // A stop of this card's own app is remembered; any start forgets it (another card's slot, `slot`, is not this one).
    if (action !== 'stop') markStopped(task, false)
    else if (slot == null) markStopped(task, true)
    appStreaming(task, action !== 'stop' || slot != null)
    if (action !== 'stop') setBusy({ started: Date.now(), built: false, log: [] })
    let end: Extract<AppLine, { kind: 'exit' }> | null = null
    const r = await flow().app.action(task, action, slot, (l) => {
      if (l.kind === 'state') setApp(l.state)
      else if (l.kind === 'step') {
        setApp((a) => (a ? { ...a, state: 'starting', step: l.step as AppState['step'] } : a))
        if (l.step === 'building') setBusy((b) => (b ? { ...b, built: true } : b))
      } else if (l.kind === 'output') setBusy((b) => (b ? { ...b, log: [...b.log.slice(-300), l.text] } : b))
      else if (l.kind === 'progress') setBusy((b) => (b ? { ...b, working: l.working } : b))
      else if (l.kind === 'exit') {
        end = l
        setApp(l.state)
      }
    })
    appStreaming(task, false)
    setBusy(null)
    setError(r.ok ? null : (r.error ?? 'Flow did not answer.'))
    return { end: end as Extract<AppLine, { kind: 'exit' }> | null, failed: r.ok ? null : (r.error ?? 'Flow did not answer.') }
  }, [task, setApp])

  return { app, busy, error, act }
}

// ------------------------------------------------------------------------------------------------ the pane

export interface PaneProps {
  task: string
  kind: 'build' | 'review'
  status: TaskStatus | null
  /** The screenshot of the visible page and the path it shows. */
  onCapture: (shot: File, path: string) => void
  onOpenCard?: (task: string, kind: 'build' | 'review') => void
  app: ReturnType<typeof useAppState>
  /** Drawn over the page's foot, e.g. the review card's comment on a screenshot. */
  overlay?: ReactNode
  /** A review the person started, whose PR's code Flow may run: the pane starts its app by itself when it is not
   * running, instead of offering Run this PR (shared/tryit.ts startsByItself). */
  runsItself?: boolean
  /** There is nothing to try yet (shared/tryit.ts tryHeld): why, shown where the app would be while it is not running
   * or starting, with the way on when there is one. A PR's code Flow may not run yet is started by nothing here
   * (mayStart), whatever opened the pane. */
  held?: PaneHeld | null
  /** One row under the toolbar while the card's software shows: the tests it owes, with Run the tests (Retest.tsx
   * RunTests). */
  notice?: ReactNode
}

/** What the pane says while there is nothing to try yet: a title, why in a line, and the way on (Run their code). */
export interface PaneHeld {
  state: TryHeld
  title: string
  line: ReactNode
  action?: ReactNode
}

function HeldNote({ held }: { held: PaneHeld }) {
  return <Empty title={held.title} line={held.line} testid="try-held">{held.action}</Empty>
}

const NO_PAGES: StackPage[] = []
const RESET: Partial<Tab> = { src: null, partition: null, base: null, url: '', wc: null, title: '', favicon: null, back: false, forward: false, failed: null, next: undefined }

export function BrowserPane({ task, kind, status, onCapture, onOpenCard, app: appState, overlay, runsItself = false, held: heldBy = null, notice = null }: PaneProps) {
  const { app, busy, act } = appState
  // What holds Try it back, while it shows (never over an app that runs or starts anyway).
  const held = heldBy && heldNow(heldBy.state, app) ? heldBy : null
  // A card across repositories: an app tab per repository's app (none of this for a card of one).
  const { apps: appTabs } = useAppTabs(task, app)
  const ops = useTabs(task)
  const { tabs, setTabs, active, setActive, tab, views, view, patch, close, load } = ops
  const [agent, setAgent] = useState(false)
  const [taken, setTaken] = useState(false)
  const [logOpen, setLogOpen] = useState(false)
  const [flash, setFlash] = useState(false)
  const [note, setNote] = useState<{ text: string; ok: boolean; testid: string } | null>(null)
  const [changedHidden, setChangedHidden] = useState(false)
  const [width, setWidth] = useState(800)
  const root = useRef<HTMLDivElement>(null)
  const [livePath, setLivePath] = useState<string>('')
  // The accounts and values Flow's tests used, for the person to go through it themselves (Test logins).
  const testAccess = useTestAccess(task, status)

  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Is Claude's browser open? Asked while a test may be running.
  const testing = testRuns(status)
  useEffect(() => {
    if (!testing) return setAgent(false)
    let alive = true
    const poll = startPoll(() => flow().app.agent(task).then((a) => alive && setAgent(a)), { every: 3000, active: windowShown })
    return () => {
      alive = false
      poll.stop()
    }
  }, [testing, task])
  const driving = claudeDriving(status, agent)
  // A card's chat is using Flow's browser now (chat-browser.ts): its live tab says so, with Take over.
  const chatDriving = useChatDriving(task)

  // ---------------------------------------------------------------------------------------------- the pane's own tabs
  // One app tab per app (a card across repositories has several), then the stack's pages, then whatever opened.
  const readyOf = (repo: string | undefined) => (appTabs.length ? appTabs.find((a) => a.repo === repo)?.ready ?? false : app?.ready ?? false)
  const anyReady = appTabs.length ? appTabs.some((a) => a.ready) : (app?.ready ?? false)
  // A state line without the pages (a start's own lines) keeps the ones known while the stack runs.
  const known = useRef<StackPage[] | null>(null)
  if (!anyReady) known.current = null
  else if (app?.pages) known.current = app.pages
  const pages = known.current ?? NO_PAGES
  const appTabsNow = tabs.filter((t) => t.kind === 'app')
  const shownPages = pageTabs(pages, appTabsNow.map((t) => t.base))
  const repos: (string | undefined)[] = appTabs.length ? appTabs.map((a) => a.repo) : [undefined]
  const fixed = [...repos.map((r) => `app:${r ?? ''}`), ...shownPages.map((p) => `page:${p.id}`)].join('\n')
  useEffect(() => {
    setTabs((ts) => {
      const own = fixed.split('\n').map((key) => ts.find((t) => tabKey(t) === key)
        ?? (key.startsWith('app:') ? makeTab('app', { repo: key.slice(4) || undefined }) : makeTab('page', { page: key.slice(5) })))
      const next = [...own, ...ts.filter((t) => t.kind !== 'app' && t.kind !== 'page')]
      return next.length === ts.length && next.every((t, i) => t === ts[i]) ? ts : next
    })
  }, [fixed, setTabs])
  // The shown tab is always one there is: the first app's, when it closed or was never chosen.
  useEffect(() => {
    if (!tabs.length) return
    if (active == null || !tabs.some((t) => t.id === active)) setActive(tabs[0].id)
  }, [tabs, active, setActive])
  // The app tab Flow's paths go to: the one shown last (the primary app's at first).
  const lastApp = useRef<number | null>(null)
  if (tab?.kind === 'app') lastApp.current = tab.id
  const primary = appTabs.find((a) => a.primary)?.repo
  const appTab = appTabsNow.find((t) => t.id === lastApp.current) ?? appTabsNow.find((t) => t.repo === primary) ?? appTabsNow[0] ?? null
  const repo = appTab?.repo

  // Each app's address, from the main process, once it is ready (so a page of the stack that is one of the card's apps
  // shows once); its page loads once it is shown (or asked for), and goes when it stops.
  const resolving = useRef(new Set<number>())
  useEffect(() => {
    for (const t of appTabsNow) {
      if (!readyOf(t.repo)) {
        if (t.src || t.partition) (views.current.delete(t.id), patch(t.id, RESET))
        continue
      }
      const shown = t.id === active || t.id === appTab?.id
      if (t.base && !t.src && shown) patch(t.id, { src: t.base, url: t.base })
      if (t.base || resolving.current.has(t.id)) continue
      resolving.current.add(t.id)
      void flow().app.open(task, t.repo).then((o) => {
        resolving.current.delete(t.id)
        if (o) patch(t.id, { partition: o.partition, base: o.url, ...(shown ? { src: o.url, url: o.url } : {}) })
      }, () => resolving.current.delete(t.id))
    }
  }) // eslint-disable-line react-hooks/exhaustive-deps
  // A page's own address and session, once it is shown.
  useEffect(() => {
    if (tab?.kind !== 'page' || tab.src || tab.failed || resolving.current.has(tab.id)) return
    const id = tab.id
    resolving.current.add(id)
    void flow().app.page(task, tab.page!).then((o) => {
      resolving.current.delete(id)
      patch(id, o ? { src: o.url, url: o.url, partition: o.partition, base: o.url } : { failed: 'This page isn’t answering. The stack may be restarting.' })
    }, () => resolving.current.delete(id))
  }, [tab, task, patch])

  // The mail tab counts what arrived since the person last looked; looking at it clears that.
  const unseen = useUnseenMail(task, shownPages, tab?.kind === 'page' ? tab.page ?? null : null)
  const pick = (id: number) => {
    const t = tabs.find((x) => x.id === id)
    // New mail shows when the inbox comes back into view.
    if (t?.kind === 'page' && t.page && unseen[t.page] && t.wc != null) views.current.get(id)?.reload()
    setActive(id)
  }

  // Stop says what it did, as the engine has it: stopped, it wasn't running, or why it couldn't.
  const stop = async (slot?: number) => {
    const { end, failed } = await act('stop', slot)
    const said = stopNote(end, failed)
    setNote({ ...said, testid: 'stop-note' })
    if (said.ok) setTimeout(() => setNote((n) => (n?.testid === 'stop-note' && n.text === said.text ? null : n)), 6000)
  }

  // When Claude finishes, the person's own view comes back at the path Claude was on.
  const wasDriving = useRef(false)
  useEffect(() => {
    const was = wasDriving.current
    wasDriving.current = driving
    if (!was || driving) return
    setTaken(false)
    setNote({ text: 'Flow finished', ok: true, testid: 'claude-finished' })
    const at = appTab
    if (livePath && at?.src) void flow().app.go(task, livePath, at.repo).then((u) => u && load(at.id, u))
    const t = setTimeout(() => setNote(null), 6000)
    return () => clearTimeout(t)
  }, [driving]) // eslint-disable-line react-hooks/exhaustive-deps

  // When a chat stops using Flow's browser, its tab says so and stays, for the person to look at or take over.
  const wasChatDriving = useRef(false)
  useEffect(() => {
    const was = wasChatDriving.current
    wasChatDriving.current = chatDriving
    if (!was || chatDriving) return
    setNote({ text: 'Flow finished. The page stays here; Take over to use it.', ok: true, testid: 'chat-finished' })
    const t = setTimeout(() => setNote((n) => (n?.testid === 'chat-finished' ? null : n)), 6000)
    return () => clearTimeout(t)
  }, [chatDriving])

  // A page whose server is not answering yet: the main process asks again and reloads it once it answers
  // (main/unanswered.ts); meanwhile the pane says so, instead of leaving the page's own spinner to explain it.
  const [unanswered, setUnanswered] = useState<{ wc: number; gaveUp: boolean } | null>(null)
  useEffect(
    () =>
      flow().app.onUnanswered(({ from, waiting, answered }) =>
        setUnanswered((u) => (waiting ? { wc: from, gaveUp: false } : !answered ? { wc: from, gaveUp: true } : u?.wc === from ? null : u))),
    []
  )

  // New-window links from one of this pane's pages open as a tab here: a link to one of the stack's pages opens its
  // named tab.
  const latest = useRef({ ops, pages, shownPages })
  latest.current = { ops, pages, shownPages }
  useEffect(
    () =>
      flow().app.onNewTab(({ from, url }) => {
        const { ops: o, shownPages: sp } = latest.current
        newWindowFrom(o, from, url, (u) => {
          const p = pageAt(u, sp)
          const t = p && o.tabs.find((x) => x.kind === 'page' && x.page === p.id)
          if (!p || !t) return false
          showPageTab(t.id, p, pathOf(u))
          return true
        })
      }),
    [] // eslint-disable-line react-hooks/exhaustive-deps
  )

  /** Shows a page's tab, at a path in it when one is given. */
  const showPageTab = (id: number, p: StackPage, path: string) => {
    setActive(id)
    if (path && path !== '/') load(id, new URL(path, p.url).toString())
  }
  /** Shows an app's tab, at a path in it when one is given. */
  const showApp = (r: string | undefined, path: string) => {
    const t = tabs.find((x) => x.kind === 'app' && x.repo === r)
    if (!t) return
    setActive(t.id)
    if (path && readyOf(r)) void flow().app.go(task, path, r).then((u) => u && load(t.id, u))
  }
  const loadedApps = appTabsNow.filter((t) => t.base).map((t) => ({ repo: t.repo, url: t.base! }))
  /** Opens a route: a named tab, or a web address in its own tab (in place in a web tab or a new tab). */
  const follow = (r: Route, from: Tab | null) => {
    const blank = from?.kind === 'new' ? from : null
    if (r.to === 'here') {
      if (from?.kind === 'app') void flow().app.go(task, r.path, from.repo).then((u) => u && load(from.id, u))
      else if (from?.base) load(from.id, new URL(r.path, from.base).toString())
      return
    }
    if (r.to === 'app') showApp(r.repo, r.path)
    else if (r.to === 'page') {
      const p = shownPages.find((x) => x.id === r.id)
      const t = tabs.find((x) => x.kind === 'page' && x.page === r.id)
      if (p && t) showPageTab(t.id, p, r.path)
    } else {
      const open = tabs.find((t) => tabKey(t) === targetKey({ kind: 'url', url: r.url }))
      if (open) setActive(open.id)
      else if (blank) return ops.settleNew(blank.id, r.url)
      else if (from?.kind === 'web' && !from.base) return load(from.id, r.url)
      else ops.openWeb(r.url)
    }
    if (blank) ops.settleNew(blank.id, null)
  }

  /** A test played again in Flow's browser, in its own tab beside the card's app (design.md section 41): one at a time,
   * as the browser plays one at a time, so a new replay takes the tab over. "Show the replay" of the one in it shows it. */
  const showReplay = (r: Extract<PaneRequest, { kind: 'replay' }>) => {
    const ask = { scenario: r.scenario, name: r.name, since: r.since, at: Date.now(), term: r.term ?? null, taken: false }
    const open = tabs.find((t) => t.kind === 'replay')
    if (open) {
      if (!(r.since === null && open.replay?.scenario === r.scenario)) {
        if (open.replay?.term && open.replay.term !== ask.term) void flow().terminal.close(open.replay.term)
        patch(open.id, { replay: ask })
      }
      return setActive(open.id)
    }
    const t = makeTab('replay', { replay: ask })
    setTabs((ts) => (ts.some((x) => x.kind === 'replay') ? ts : placeLive(ts, t)))
    setActive(t.id)
  }

  /** Flow's browser as a tab of its own, beside the card's app, shown: what a card's chat drives (chat-browser.ts). */
  const showLive = () => {
    const open = tabs.find((t) => t.kind === 'live')
    if (open) return setActive(open.id)
    const t = makeTab('live')
    setTabs((ts) => (ts.some((x) => x.kind === 'live') ? ts : placeLive(ts, t)))
    setActive(t.id)
  }

  /** A tab's ×. Closing a replay's tab ends it: a replay still playing stops where it is, and one the person took over
   * is done with, so Flow's own test runs can use the browser again (design.md section 41). */
  const closeTab = (id: number) => {
    const t = tabs.find((x) => x.id === id)
    if (t?.kind === 'replay') {
      // Its terminal first: closed, whatever runs in it ends, even before Flow heard of the replay.
      if (t.replay?.term) void flow().terminal.close(t.replay.term)
      void askFlow(task, 'replay.stop', { take_over: false }).then(() => loadReplays(task)).catch(() => {})
    }
    close(id)
  }

  // ---------------------------------------------------------------------------------------------- open requests
  // openInPane: a file or an address opens at once; a path or a page starts the app if it is not running (once per
  // request) and opens once it is up.
  const [wanted, opened] = useOpenRequests(task)
  const waiting = wanted.find((w) => w.req.kind === 'path' || w.req.kind === 'page') ?? null
  useEffect(() => {
    for (const w of wanted) {
      if (w.req.kind === 'live') (showLive(), opened(w.n))
      else if (w.req.kind === 'replay') (showReplay(w.req), opened(w.n))
      else if (w.req.kind === 'file') (ops.openFile(w.req.chat, w.req.path, w.req.seen ?? READ_EACH_TIME), opened(w.n))
      else if (w.req.kind === 'url') {
        const r = routeTyped(w.req.url, { inApp: false, apps: loadedApps, pages: shownPages })
        if (r) follow(r, null)
        opened(w.n)
      }
    }
  }, [wanted]) // eslint-disable-line react-hooks/exhaustive-deps
  const startedFor = useRef<number | null>(null)
  useEffect(() => {
    // A PR's code Flow may not run yet starts for nothing, whatever asked: the pane says why instead.
    if (!waiting || !app || busy || driving || !mayStart(heldBy?.state)) return
    // Try it starts the software; a CLI's terminal runs it itself (design.md section 26).
    if (['none', 'stopped', 'failed'].includes(app.state) && startedFor.current !== waiting.n && startsOnTry(app.kind)) {
      startedFor.current = waiting.n
      void act(kind === 'review' ? 'run-pr' : 'start')
    }
  }, [waiting, app, busy, driving, act, kind, heldBy?.state])
  // A review the person started runs its PR's app by itself: no Run this PR to press (shared/tryit.ts startsByItself).
  // Once while the pane shows the card, until it runs, so a start that fails or is stopped shows that, with its button,
  // instead of starting over and over.
  const selfStart = startsByItself({ runsItself, app, stoppedByYou: stoppedByYou(task), flowStarting: testing })
  const [selfTried, setSelfTried] = useState<string | null>(null)
  useEffect(() => {
    if (app?.state === 'running' && selfTried === task) setSelfTried(null)
    if (!selfStart || selfTried === task || busy || waiting) return
    setSelfTried(task)
    void act('run-pr')
  }, [selfStart, app?.state, busy, waiting, act, task, selfTried])
  // Until the start's own steps come in, the pane says it is starting; a try that ended without running says why.
  const startingItself = selfStart && (selfTried !== task || busy != null)
  const pageUp = readyOf(repo) && appTab?.wc != null
  useEffect(() => {
    if (!waiting || driving || waiting.req.kind !== 'path') return
    const req = waiting.req
    if (!pageUp || !appTab) return
    opened(waiting.n)
    startedFor.current = null
    setActive(appTab.id)
    // No path (Try it): the pane's first page is the app's own start, already loading; a second load would undo a
    // page the person went to meanwhile.
    if (req.path) void flow().app.go(task, req.path, appTab.repo).then((u) => u && load(appTab.id, u))
  }, [waiting, pageUp, driving]) // eslint-disable-line react-hooks/exhaustive-deps
  // One of the stack's pages, asked for before its tab is there: kept until it is, and said when it isn't coming.
  const askedPage = waiting?.req.kind === 'page' && !driving ? waiting.req.id : null
  const running = app?.state === 'running'
  const now = askedPage === null ? null : pageAsked(askedPage, { running, listed: known.current, appUrls: appTabsNow.map((t) => t.base) })
  const askedTab = now === 'page' ? tabs.find((t) => t.kind === 'page' && t.page === askedPage)?.id
    : now === 'app' ? (appTabsNow.find((t) => t.base && pageAt(t.base, pages)?.id === askedPage) ?? appTab)?.id : undefined
  useEffect(() => {
    if (!waiting || askedPage === null) return
    const missing = () => (opened(waiting.n), setNote({ text: pageMissing(askedPage), ok: false, testid: 'page-missing' }))
    if (askedTab !== undefined) {
      opened(waiting.n)
      setActive(askedTab)
      setNote((n) => (n?.testid === 'page-missing' ? null : n))
    } else if (now === 'none') missing()
    else if (running) {
      const t = setTimeout(missing, PAGES_WAIT)
      return () => clearTimeout(t)
    }
  }, [waiting, askedPage, now, askedTab, running, opened, setActive])

  // ---------------------------------------------------------------------------------------------- "+"
  const [draft, setDraft] = useState('')
  const [marked, setMarked] = useState(-1)
  const [focusAt, setFocusAt] = useState<number | null>(null)
  const plus = () => {
    setDraft('')
    setMarked(-1)
    ops.openNew()
    setFocusAt(Date.now())
  }
  const appNames = appTabsNow.map((t) => ({ repo: t.repo, name: appTabName(t) }))
  const items = tab?.kind === 'new' ? suggest(draft, { apps: appNames, pages: shownPages, recent: recentFiles(), pane: task, terminal: true }) : []
  const choose = (s: Suggestion) => {
    const from = tab
    if (s.kind === 'go') return follow({ to: 'web', url: s.url }, from)
    // A terminal opens in the card's terminals panel, below the pane (Terminal.tsx), not as a tab here.
    if (s.kind === 'terminal') {
      if (from?.kind === 'new') ops.settleNew(from.id, null)
      return newTerminalIn(task)
    }
    if (s.kind === 'app') follow({ to: 'app', repo: s.repo, path: '' }, from)
    else if (s.kind === 'page') follow({ to: 'page', id: s.id, path: '' }, from)
    else {
      ops.openFile(s.chat, s.path, READ_EACH_TIME)
      if (from?.kind === 'new') ops.settleNew(from.id, null)
    }
  }

  // ---------------------------------------------------------------------------------------------- what shows
  function appTabName(t: Tab) {
    const a = appTabs.find((x) => x.repo === t.repo)
    if (ownPane(app)) return TRY_TITLE[app!.kind]
    return a && appTabs.length > 1 ? a.label : appName(app?.apps?.[0]?.label ?? app?.stack?.split('/').pop(), pages, t.base)
  }
  const strip: StripTab[] = tabs.map((t) => {
    if (t.kind === 'app') {
      const a = appTabs.length > 1 ? appTabs.find((x) => x.repo === t.repo) : undefined
      const word = a ? (WORD[a.state] ?? a.state) : null
      return { id: t.id, name: appTabName(t), icon: 'app', closable: false, terminal: ownPane(app),
        ...(a && word ? { state: { tone: TONE[a.state] ?? 'neutral', word, pulse: a.state === 'starting' }, repoIcon: !a.web } : {}) }
    }
    if (t.kind === 'page') {
      const p = pages.find((x) => x.id === t.page)
      return { id: t.id, name: p?.name ?? 'Page', icon: p?.kind ?? 'tool', count: t.page ? unseen[t.page] : 0, closable: false }
    }
    if (t.kind === 'file') return { id: t.id, name: fileName(t.file?.path ?? ''), icon: 'file', closable: true }
    if (t.kind === 'new') return { id: t.id, name: 'New tab', icon: 'web', closable: true }
    if (t.kind === 'replay') return { id: t.id, name: 'Replay', icon: 'replay', closable: true }
    if (t.kind === 'live')
      return { id: t.id, name: LIVE_TAB, icon: 'live', closable: true,
        ...(chatDriving ? { state: { tone: 'running' as Tone, word: 'Flow is using it', pulse: true } } : {}) }
    return { id: t.id, name: webName(t.title, t.url), icon: 'web', favicon: t.favicon, closable: true }
  })
  // Something opened beside the app: a file, an address, or, for software with no web UI, a page once it was asked for.
  const extra = tabs.some((t) => t.kind === 'page' ? ownPane(app) && (t.id === active || t.src !== null) : t.kind !== 'app')
  const onApp = tab?.kind === 'app'
  // Flow's browser shows live: in the app's own tab while Flow tests the change, or in its own tab (a chat drives it).
  const testLive = driving && onApp
  const onLive = tab?.kind === 'live'
  const onReplay = tab?.kind === 'replay' && tab.replay != null
  const live = testLive || onLive
  // Whoever drives it now: Flow while it tests or a chat uses it, the person once they take over.
  const who = liveDriver(testLive || chatDriving, taken)
  // The entry that runs the test, which the toolbar's Stop ends.
  const tester = testEntry(status)
  const appUp = onApp && readyOf(tab.repo) && Boolean(tab.src)
  // The shown tab has a page of its own (not the app's empty state, not the new tab's suggestions).
  const showPage = !live && tab != null && tab.kind !== 'new' && (onApp ? appUp : Boolean(tab.src))
  const showStrip = !testLive && (appTabs.length > 1 || anyReady || extra)
  const address = live
    ? { path: livePath, outside: null }
    : !tab || tab.kind === 'new'
      ? { path: '', outside: null }
      : tab.kind === 'file'
        ? { path: tab.file?.path ?? '', outside: null }
        : (tab.kind === 'app' || tab.kind === 'page') && !(tab.src && tab.base && showPage)
          // Before the page is up: the path that will load.
          ? { path: (onApp && waiting?.req.kind === 'path' ? waiting.req.path : '') || '/', outside: null }
          : tab.base
            ? displayAddress(tab.url, tab.base)
            : { path: fullAddress(tab.url), outside: null }
  const readOnly = live ? !taken : !tab || tab.kind === 'file' || ((tab.kind === 'app' || tab.kind === 'page') && !showPage)
  // The page a card's chat starts at when it drives the browser: the app's or a stack page's the pane shows (the live
  // tab keeps the one before it; anything else, the app's first page).
  const shownUrl = (onApp || tab?.kind === 'page') && showPage ? tab!.url : onLive ? undefined : null
  useEffect(() => {
    if (shownUrl !== undefined) setPaneAddress(task, shownUrl)
  }, [task, shownUrl])
  useEffect(() => () => setPaneAddress(task, null), [task])

  const shotLabel = kind === 'review' ? 'Raise a finding' : 'Screenshot to chat'
  const capture = async () => {
    let bytes: Uint8Array | null = null
    let path = ''
    if (live) {
      bytes = await flow().live.capture()
      path = livePath
    } else if (tab?.wc != null) {
      bytes = await flow().app.capture(tab.wc)
      path = tab.kind === 'file' ? fileName(tab.file?.path ?? '') : address.path
    }
    if (!bytes) return
    setFlash(true)
    setTimeout(() => setFlash(false), 120)
    const name = `Screen ${path || '/'}`.replace(/[/\\:]+/g, ' ').replace(/\s+/g, ' ').trim()
    onCapture(new File([bytes as Uint8Array<ArrayBuffer>], `${name}.png`, { type: 'image/png' }), path || '/')
    if (kind === 'build') {
      setNote({ text: 'Screenshot added to your message. Say what’s wrong with it in the chat.', ok: true, testid: 'shot-note' })
      setTimeout(() => setNote((n) => (n?.testid === 'shot-note' ? null : n)), 5000)
    }
  }

  const go = async (input: string) => {
    if (live) {
      if (!taken) return
      const u = await flow().app.go(task, input, repo)
      if (u) void flow().live.navigate(u)
      return
    }
    const r = routeTyped(input, { inApp: tab?.kind === 'app' || tab?.kind === 'page' || Boolean(tab?.kind === 'web' && tab.base), apps: loadedApps, pages: shownPages })
    if (r) return follow(r, tab)
    // Words that are not an address, in a new tab: the first thing it offers for them.
    if (tab?.kind === 'new' && items[0]) choose(items[0])
  }
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (tab?.kind !== 'new' || !items.length) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setMarked((m) => (e.key === 'ArrowDown' ? Math.min(items.length - 1, m + 1) : Math.max(-1, m - 1)))
      return true
    }
    if (e.key === 'Enter' && marked >= 0 && items[marked]) {
      e.preventDefault()
      choose(items[marked])
      return true
    }
    return false
  }

  const wide = width >= 640
  const changed = Boolean(app?.changed) && !changedHidden && onApp && appUp && !driving
  // Anything but a web UI opens Try it's own pane: a terminal, a run log, a job's output (TryIt.tsx). With files or
  // pages opened beside it, it is the first tab.
  const tryPane = ownPane(app) && !driving
  // What the pane has to say for a moment (Flow finished, a page that isn't there), under its toolbar.
  const said = note && (
    <div className={cn('flex min-h-7 flex-none items-center gap-2 border-b border-border bg-surface-2 px-3 py-1 text-xs', note.ok ? 'text-muted' : 'text-failed')}
      role="status" data-testid={note.testid}>
      {note.ok && <Check className="size-3.5 flex-none text-ready" />}<span className="min-w-0 flex-1">{note.text}</span>
      {!note.ok && <IconButton label="Dismiss" small onClick={() => setNote(null)}><X /></IconButton>}
    </div>
  )
  if (tryPane && !extra) return <TryPane task={task} status={status} app={appState} held={held && <HeldNote held={held} />} notice={<>{said}{notice}</>} />

  return (
    <div ref={root} className="relative flex min-h-0 min-w-0 flex-1 flex-col border-l border-border bg-surface" data-testid="browser-pane" data-state={app?.state ?? 'loading'}>
      {showStrip && (
        <TabStrip tabs={strip} active={active} onPick={pick} onClose={closeTab} onNew={plus}
          onBrokenIcon={(id) => patch(id, { favicon: null })} />
      )}
      {!(tryPane && onApp) && !onReplay && (
      <div className="flex h-9 flex-none items-center gap-1 border-b border-border px-2" data-testid="browser-toolbar">
        {live && who === 'flow' ? (
          <>
            {/* What Flow is on, from the running pass's own progress, and a way to end it. */}
            <span className="flex min-w-0 max-w-[55%] flex-none items-center gap-1.5 px-1.5 text-xs text-text" data-testid="claude-driving">
              <span className="size-1.5 flex-none rounded-full bg-running animate-[pulse_2s_ease-in-out_infinite]" />
              <span className="truncate">{testLive ? testingLine(status) : 'Flow is using it'}</span>
            </span>
            {testLive && tester?.stopping && <span className="flex-none px-1.5 text-xs text-muted" data-testid="stop-test" data-state="stopping">Stopping</span>}
            {testLive && tester && !tester.stopping && (
              <Button variant="ghost" size="sm" data-testid="stop-test" data-intent="stop"
                onClick={() => void stopWork(task, tester.id, (text) => setNote({ text, ok: false, testid: 'stop-note' }))}>Stop</Button>
            )}
          </>
        ) : live && who === 'idle' ? (
          <span className="flex-none px-1.5 text-xs text-muted" data-testid="live-idle">{LIVE_TAB}</span>
        ) : (
          <>
            {live && <span className="flex-none px-1.5 text-xs text-text" data-testid="you-driving">You're in control</span>}
            <IconButton label="Back" disabled={live ? false : !showPage || !tab?.back} onClick={() => (live ? void flow().live.history('back') : view()?.goBack())}><ChevronLeft /></IconButton>
            <IconButton label="Forward" disabled={live ? false : !showPage || !tab?.forward} onClick={() => (live ? void flow().live.history('forward') : view()?.goForward())}><ChevronRight /></IconButton>
            <IconButton label="Reload" disabled={!live && !showPage} onClick={() => (live ? void flow().live.history('reload') : view()?.reload())}><RotateCw /></IconButton>
          </>
        )}
        {/* Before the page is up, the row keeps its shape: the path that will load, read-only. */}
        <AddressField key={tab?.id ?? 0} path={address.path} outside={address.outside} readOnly={readOnly} onGo={(v) => void go(v)}
          placeholder={tab?.kind === 'new' ? 'Type an address, or pick a page' : undefined}
          focus={tab?.kind === 'new' ? focusAt : null} onDraft={(v) => (setDraft(v), setMarked(-1))} onKey={onKey} />
        {/* Shown whatever the app's state: the person may want the account before starting it. The
            credentials Flow used under the hood can be copied from here. */}
        {(onApp || !tab) && (
          <TestLogins task={task} access={testAccess} scenarios={status?.test?.scenarios} wide={width >= 520}
            onFill={appUp && !driving ? async (l) => {
              const v = view()
              return v ? String(await v.executeJavaScript(fillScript(l.user, l.password))) : 'none'
            } : undefined} />
        )}
        {(showPage || live) && (
          // Named for what it does: a screenshot of this page into the chat (into a review comment on a review), where
          // the person says what is wrong with it ("Comment on this screen" did not say so).
          <Button variant="ghost" size="sm" onClick={() => void capture()} data-testid="comment-screen"
            title={kind === 'review' ? 'Takes a screenshot of this page and raises a finding of your own with it' : 'Takes a screenshot of this page and adds it to your message'}
            aria-label={shotLabel} className={cn(!wide && 'w-7 px-0')}>
            <Camera strokeWidth={1.75} />{wide && shotLabel}
          </Button>
        )}
        {live && (
          <Button variant="outline" size="sm" onClick={async () => setTaken(await flow().live.takeOver(!taken))} data-testid="takeover"
            title={taken ? undefined : 'Your clicks and keys go to Flow’s browser until you hand back (Shift+Esc).'}>
            {taken ? 'Hand back' : 'Take over'}
          </Button>
        )}
        {/* No Mocks button: the stack's mail inbox and its other pages are tabs of their own, and Claude reads what the
            stand-ins caught behind the scenes. */}
        {showPage && <Overflow url={tab?.url ?? null} wc={tab?.wc ?? null} />}
        {!driving && onApp && app?.state === 'starting' && <Button variant="ghost" size="sm" onClick={() => void stop()} data-testid="stop-app">Stop</Button>}
        {/* The pane over the whole card and back, in sight, so filling the window is never hidden. */}
        <PaneTools />
      </div>
      )}

      {onApp && !tryPane && !held && notice}
      {changed && (
        <div className="flex h-7 flex-none items-center gap-2 border-b border-border bg-surface-2 px-3 text-xs text-muted" data-testid="code-changed">
          <span>Code changed</span>
          <span aria-hidden>·</span>
          <Button variant="link" size="sm" className="text-xs" onClick={() => void act('restart').then(() => setChangedHidden(false))} data-testid="restart">Restart</Button>
          <span className="flex-1" />
          <IconButton label="Dismiss" small onClick={() => setChangedHidden(true)}><X /></IconButton>
        </div>
      )}
      {said}

      {showPage && tab?.kind !== 'file' && unanswered && tab?.wc === unanswered.wc && (
        <div className="flex min-h-7 flex-none items-center gap-2 border-b border-border bg-surface-2 px-3 py-1 text-xs text-muted"
          role="status" data-testid="app-unanswered" data-state={unanswered.gaveUp ? 'gave-up' : 'waiting'}>
          {unanswered.gaveUp ? <span className="size-1.5 flex-none rounded-full bg-failed" /> : <Loader2 className="size-3.5 flex-none animate-spin" />}
          <span className="min-w-0 flex-1">
            {unanswered.gaveUp
              ? 'The app still isn’t answering.'
              : testing
                ? 'The app is restarting for Flow’s tests. This page reloads once it answers.'
                : 'The app isn’t answering yet. It may be starting. This page reloads once it answers.'}
          </span>
          {unanswered.gaveUp && (
            <>
              <Button variant="link" size="sm" className="text-xs" onClick={() => setLogOpen(true)}>Show the log</Button>
              <IconButton label="Dismiss" small onClick={() => setUnanswered(null)}><X /></IconButton>
            </>
          )}
        </div>
      )}
      <div className="relative min-h-0 flex-1 bg-bg">
        {/* Every tab's page stays loaded while another shows; an app's goes while Claude drives it or it stops. */}
        {tabs.map((t) => t.src && t.partition && !(t.kind === 'app' && (driving || !readyOf(t.repo) || tryPane)) && (
          <WebTab key={t.id} tab={t} visible={t.id === active && !live}
            onRef={(el) => (el ? views.current.set(t.id, el) : views.current.delete(t.id))} onPatch={(p) => patch(t.id, p)} />
        ))}
        {live ? (
          <LiveView task={task} taken={taken} onTaken={setTaken} onPath={setLivePath} base={appTab?.base ?? null} driving={who === 'flow'} />
        ) : onApp && tryPane ? (
          <div className="absolute inset-0 flex [&>[data-testid=try-pane]]:border-l-0"><TryPane task={task} status={status} app={appState} held={held && <HeldNote held={held} />} notice={notice} /></div>
        ) : tab?.kind === 'new' ? (
          <NewTabPage items={items} marked={marked} onPick={choose} />
        ) : tab?.kind === 'page' && !tab.src && !tab.failed ? (
          <Centered><Loader2 className="size-4 animate-spin text-muted" aria-label="Loading" /></Centered>
        ) : !tab || (onApp && !appUp) ? (
          <AppEmpty task={task} app={app} kind={kind} busy={busy} act={act} onStop={stop} onLog={() => setLogOpen(true)} onOpenCard={onOpenCard} selfStart={startingItself} held={held} />
        ) : null}
        {!live && tab?.failed && (
          <Centered>
            <Empty title={tab.kind === 'file' ? 'This file didn’t open' : 'This page didn’t load'} line={tab.failed}>
              <Button variant="outline" size="sm" onClick={() => (tab.src ? view()?.reload() : patch(tab.id, { failed: null }))}>Try again</Button>
            </Empty>
          </Centered>
        )}
        {/* A replay's tab: its own toolbar, its steps beside the page or the terminal (Replay.tsx). */}
        {onReplay && tab?.replay && (
          <div className="absolute inset-0 flex flex-col" data-testid="replay-pane">
            <ReplayTab task={task} ask={tab.replay} taken={tab.replay.taken}
              onTaken={() => patch(tab.id, { replay: { ...tab.replay!, taken: true } })} onCancel={() => closeTab(tab.id)} />
          </div>
        )}
        {flash && <div className="pointer-events-none absolute inset-0 bg-white/20" data-testid="capture-flash" />}
        {overlay}
        {logOpen && <LogDrawer task={task} lines={busy?.log} onClose={() => setLogOpen(false)} />}
      </div>
    </div>
  )
}

const TONE: Record<string, Tone> = { running: 'ready', starting: 'running', failed: 'failed' }
const WORD: Record<string, string> = { running: 'Running', starting: 'Starting', failed: "Didn't start", stopped: 'Stopped', none: 'Not running', busy: 'Waiting for a slot' }

function Centered({ children }: { children: ReactNode }) {
  return <div className="absolute inset-0 flex items-start justify-center overflow-y-auto bg-bg px-4 pt-16">{children}</div>
}

function Empty({ title, line, children, testid }: { title: string; line?: ReactNode; children?: ReactNode; testid?: string }) {
  return (
    <div className="flex w-full max-w-[340px] flex-col items-center gap-1.5 text-center" data-testid={testid}>
      <div className="text-[13px] font-medium text-text">{title}</div>
      {line && <div className="text-xs text-muted">{line}</div>}
      {children && <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2">{children}</div>}
    </div>
  )
}

function AppEmpty({ task, app, kind, busy, act, onStop, onLog, onOpenCard, selfStart = false, held = null }: {
  task: string
  app: AppState | null
  kind: 'build' | 'review'
  busy: ReturnType<typeof useAppState>['busy']
  act: ReturnType<typeof useAppState>['act']
  onStop: (slot?: number) => Promise<void>
  onLog: () => void
  onOpenCard?: (task: string, kind: 'build' | 'review') => void
  /** It starts by itself now (a review the person started): its steps, never a Run this PR to press first. */
  selfStart?: boolean
  /** There is nothing to try yet: said in place of the app's own states, none of which can be acted on meanwhile. */
  held?: PaneHeld | null
}) {
  const [tick, setTick] = useState(0)
  // Setting up how the repo runs stays on screen until the app starts, whatever the app's state does meanwhile.
  const settingUp = useStackSetupOpen(task)
  const starting = app?.state === 'starting' || selfStart
  useEffect(() => {
    if (!starting) return
    const t = setInterval(() => setTick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [starting])
  const startedAt = useRef<number | null>(null)
  if (starting && startedAt.current == null) startedAt.current = busy?.started ?? Date.now()
  if (!starting) startedAt.current = null
  void tick
  const working = starting && active(busy?.working) ? busy!.working! : null

  if (!app)
    return (
      <Centered>
        <div className="flex w-full max-w-[340px] flex-col items-center gap-2" aria-busy>
          <div className="h-4 w-32 animate-pulse rounded bg-surface-2" />
          <div className="h-3 w-48 animate-pulse rounded bg-surface-2" />
        </div>
      </Centered>
    )
  if (held) return <Centered><HeldNote held={held} /></Centered>
  const startAction = kind === 'review' ? 'run-pr' : 'start'
  if (settingUp && app.state !== 'starting' && app.state !== 'running') return <StackSetup task={task} onReady={() => void act(startAction)} />
  switch (selfStart ? 'starting' : app.state) {
    case 'starting':
      return (
        <Centered>
          <div className="flex w-full max-w-[340px] flex-col gap-3" data-testid="app-starting">
            <div className="flex items-baseline justify-between">
              <div className="text-[13px] font-medium text-text">Starting it</div>
              {/* How long is left once the start says (a build gives its own estimate), else how long it has taken. */}
              {working && whenWords(working)
                ? <div className="text-xs text-muted" data-testid="app-time-left">{whenWords(working)}</div>
                : <div className="text-xs tabular-nums text-muted" data-testid="elapsed">{elapsed(Date.now() - (startedAt.current ?? Date.now()))}</div>}
            </div>
            {working && <ProgressBar w={working} testid="app-progress" />}
            <div className="flex flex-col" role="list">
              {stepRows(app.step, Boolean(busy?.built)).map((r) => (
                <div key={r.step} role="listitem" data-status={r.status} data-testid="app-step"
                  className={cn('flex h-7 items-center gap-2.5 text-[13px]', r.status === 'todo' ? 'text-faint' : 'text-text')}>
                  <span className="inline-flex size-3.5 flex-none items-center justify-center">
                    {r.status === 'done' ? <Check className="size-3.5" /> : r.status === 'current' ? <Loader2 className="size-3.5 animate-spin text-muted" /> : <span className="size-1.5 rounded-full bg-faint" />}
                  </span>
                  {r.label}
                </div>
              ))}
            </div>
            <div className="flex items-center gap-3">
              <Button variant="link" size="sm" className="text-xs text-muted" onClick={onLog}>Show log</Button>
            </div>
          </div>
        </Centered>
      )
    case 'failed':
      return (
        <Centered>
          <Empty title="It didn't start" line={app.error} testid="app-failed">
            <Button variant="outline" size="sm" onClick={() => void act(startAction)} data-testid="retry">Retry</Button>
            {app.hasLog && <Button variant="ghost" size="sm" onClick={onLog} data-testid="show-log">Show log</Button>}
          </Empty>
        </Centered>
      )
    case 'no_setup':
      return (
        <Centered>
          <NoStack task={task} onReady={() => void act(startAction)} />
        </Centered>
      )
    case 'busy':
      return (
        <Centered>
          <div className="flex w-full max-w-[340px] flex-col gap-2" data-testid="app-busy">
            <div className="text-center text-[13px] font-medium text-text">{app.holders.length} others are running</div>
            <div className="text-center text-xs text-muted">Stop one to try this {kind === 'review' ? 'pull request' : 'change'}.</div>
            <div className="mt-2 flex flex-col divide-y divide-border rounded-[10px] border border-border">
              {app.holders.map((h) => (
                <div key={h.slot} className="flex h-12 items-center gap-2 px-3" data-testid="holder">
                  <div className="flex min-w-0 flex-1 flex-col">
                    {h.task ? (
                      <button type="button" className="min-w-0 truncate text-left text-[13px] text-text hover:underline focus-visible:underline focus-visible:outline-none"
                        onClick={() => onOpenCard?.(h.task!, h.kind ?? 'build')}>{h.title ?? h.task}</button>
                    ) : (
                      <span className="truncate text-[13px] text-text">{h.title ?? 'Started outside Flow'}</span>
                    )}
                    <span className="truncate text-xs text-muted">{[h.kind === 'review' ? 'Review' : h.kind === 'build' ? 'Build' : null, app.stack].filter(Boolean).join(' · ')}</span>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => void onStop(h.slot)} data-testid="holder-stop">Stop</Button>
                </div>
              ))}
            </div>
          </div>
        </Centered>
      )
    default:
      return (
        <Centered>
          <Empty title="Not running" testid="app-none"
            line={app?.gaveWay ? gaveWayLine(app.gaveWay) : kind === 'review' ? `Starts this pull request on ${thisMachine}.` : `Starts this change on ${thisMachine}.`}>
            {/* From the press (or Try it starting it by itself) until its first step shows: a spinner, never a
                second start. */}
            <Button variant="outline" size="sm" loading={busy != null || selfStart} onClick={() => void act(startAction)} data-testid="start-app">
              <Play strokeWidth={1.75} />{kind === 'review' ? 'Run this PR' : 'Start it'}
            </Button>
          </Empty>
        </Centered>
      )
  }
}

function LogDrawer({ task, lines, onClose }: { task: string; lines?: string[]; onClose: () => void }) {
  const [text, setText] = useState<string | null>(lines?.length ? lines.join('\n') : null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (lines?.length) return setText(lines.join('\n'))
    let alive = true
    void flow().app.log(task).then((t) => alive && setText(t || 'Nothing logged yet.'))
    return () => {
      alive = false
    }
  }, [task, lines])
  const pre = useRef<HTMLPreElement>(null)
  useEffect(() => {
    pre.current?.scrollTo(0, pre.current.scrollHeight)
  }, [text])
  return (
    <div className="absolute inset-x-0 bottom-0 z-20 flex h-[40%] flex-col border-t border-border-strong bg-surface shadow-lg" data-testid="app-log">
      <div className="flex h-8 flex-none items-center gap-1 border-b border-border pr-1 pl-3">
        <span className="flex-1 text-xs font-medium text-text">Log</span>
        <Button variant="ghost" size="sm" onClick={() => {
          void flow().copy(text ?? '')
          setCopied(true)
          setTimeout(() => setCopied(false), 1200)
        }}>{copied ? <Check /> : <Copy />}{copied ? 'Copied' : 'Copy'}</Button>
        <IconButton label="Close log" onClick={onClose}><X /></IconButton>
      </div>
      <pre ref={pre} className="m-0 min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap text-muted">{text ?? ''}</pre>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ Claude's browser

const modifiers = (e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) =>
  (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0)

const BUTTONS = ['left', 'middle', 'right'] as const

/** Claude's browser, streamed; input reaches it only after Take over. */
export function LiveView({ task, taken, onTaken, onPath, base, driving = true, page, kept = false }: {
  task: string
  taken: boolean
  onTaken: (on: boolean) => void
  onPath: (p: string) => void
  base: string | null
  /** Flow is the one driving it now: a ring round the page says so. */
  driving?: boolean
  /** One tab of the browser only (a replay's, design.md section 41), never following Flow to another. */
  page?: string
  /** Taken over for good (a replay the person took over): taken over again whenever the page connects, and no way
   * back (no Shift+Esc). */
  kept?: boolean
}) {
  const [status, setStatus] = useState<LiveStatus>({ state: 'connecting', takenOver: false })
  const [frame, setFrame] = useState<LiveFrame | null>(null)
  const img = useRef<HTMLImageElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const lastMove = useRef(0)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const live = flow().live
    const offFrame = live.onFrame(setFrame)
    const offStatus = live.onStatus(setStatus)
    setFrame(null)
    void live.start(task, page).then(setStatus)
    return () => {
      offFrame()
      offStatus()
      void live.stop()
    }
  }, [attempt, task, page])
  // Kept: once the page is live (again: the tab shown anew, the view reconnected), it is the person's.
  useEffect(() => {
    if (kept && status.state === 'live' && !status.takenOver) void flow().live.takeOver(true)
  }, [kept, status.state, status.takenOver])
  useEffect(() => {
    if (status.url) onPath(displayAddress(status.url, base).path)
  }, [status.url, base, onPath])
  useEffect(() => {
    if (status.takenOver !== taken) onTaken(status.takenOver)
    if (status.takenOver) surface.current?.focus()
  }, [status.takenOver]) // eslint-disable-line react-hooks/exhaustive-deps

  const at = (e: { clientX: number; clientY: number }) => {
    const r = img.current!.getBoundingClientRect()
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }
  }
  const send = (input: Parameters<ReturnType<typeof flow>['live']['input']>[0]) => void flow().live.input(input)
  const blank = !taken && liveBlank(status)
  const handlers = taken
    ? {
        onMouseDown: (e: React.MouseEvent) => {
          e.preventDefault()
          surface.current?.focus()
          send({ kind: 'mouse', type: 'down', ...at(e), button: BUTTONS[e.button] ?? 'left', clickCount: e.detail || 1, modifiers: modifiers(e) })
        },
        onMouseUp: (e: React.MouseEvent) =>
          send({ kind: 'mouse', type: 'up', ...at(e), button: BUTTONS[e.button] ?? 'left', clickCount: e.detail || 1, modifiers: modifiers(e) }),
        onMouseMove: (e: React.MouseEvent) => {
          const now = performance.now()
          if (now - lastMove.current < 30) return
          lastMove.current = now
          send({ kind: 'mouse', type: 'move', ...at(e), modifiers: modifiers(e) })
        },
        onWheel: (e: React.WheelEvent) => send({ kind: 'wheel', ...at(e), deltaX: e.deltaX, deltaY: e.deltaY, modifiers: modifiers(e) }),
        onKeyDown: (e: React.KeyboardEvent) => {
          // A way out that never reaches the page; none once it is the person's for good.
          if (e.key === 'Escape' && e.shiftKey && !kept) return void flow().live.takeOver(false).then(onTaken)
          if (mod(e) && e.key.toLowerCase() === 'b') return
          e.preventDefault()
          send({ kind: 'key', type: 'down', key: e.key, code: e.code, keyCode: e.keyCode, modifiers: modifiers(e) })
        },
        onKeyUp: (e: React.KeyboardEvent) => {
          e.preventDefault()
          send({ kind: 'key', type: 'up', key: e.key, code: e.code, keyCode: e.keyCode, modifiers: modifiers(e) })
        },
        onContextMenu: (e: React.MouseEvent) => e.preventDefault()
      }
    : {}
  return (
    <>
    <div ref={surface} tabIndex={taken ? 0 : -1} {...handlers} data-testid="live-surface" data-taken={taken}
      className="absolute inset-0 flex items-center justify-center overflow-hidden bg-surface-2 p-2 outline-none">
      {/* Claude's page is its own size (1280 wide, as the test pass sees it), shown whole: scaled to fit the pane both
          ways, on a neutral ground, so a pane taller than the page doesn't read as a blank page under it. */}
      {blank ? (
        // No page is open in it: said, never a blank frame that reads as a broken page.
        <Centered>
          <Empty testid={driving ? 'live-blank' : 'live-nothing'} title={driving ? 'Flow hasn’t opened a page yet' : 'Nothing is using Flow’s browser'}
            line={driving ? 'The page shows here once it does.' : 'It has no page open. Take over to open one yourself.'} />
        </Centered>
      ) : frame ? (
        <img ref={img} src={`data:image/jpeg;base64,${frame.data}`} alt="Flow’s browser" draggable={false} data-testid="live-frame"
          className={cn('block h-auto max-h-full w-auto max-w-full select-none rounded-sm shadow-sm ring-1 ring-border', !taken && 'pointer-events-none')} />
      ) : (
        <Centered>
          <Empty title={status.state === 'connecting' ? 'Connecting to Flow’s browser' : 'Flow’s browser isn’t showing'}
            line={status.state === 'connecting' ? undefined : status.message}>
            {status.state !== 'connecting' && <Button variant="outline" size="sm" onClick={() => setAttempt(attempt + 1)}>Try again</Button>}
          </Empty>
        </Centered>
      )}
    </div>
    {/* Claude is driving: a ring over the frame, never under it. */}
    {!taken && driving && <div className="pointer-events-none absolute inset-0 z-10 shadow-[inset_0_0_0_2px_var(--running)]" aria-hidden data-testid="live-ring" />}
    </>
  )
}

// ------------------------------------------------------------------------------------------------ review comments

/**
 * A review card's "Raise a finding": the screenshot and the path, and what the person says about it. It becomes
 * a finding of their own on the review, with the screenshot (POST …/comment-drafts, own). GitHub takes no images through its API,
 * so once posted, the Comments tab offers the screenshot to add to the comment by hand.
 */
export function ScreenNote({ shot, path, onSend, onClose }: { shot: File; path: string; onSend: (text: string) => Promise<boolean>; onClose: () => void }) {
  const [text, setText] = useState(`On ${path}: `)
  const [sending, setSending] = useState(false)
  // A data URL: the page's policy allows data: images, not blob: ones.
  const [preview, setPreview] = useState<string | null>(null)
  useEffect(() => {
    const r = new FileReader()
    r.onload = () => setPreview(typeof r.result === 'string' ? r.result : null)
    r.readAsDataURL(shot)
    return () => r.abort()
  }, [shot])
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = box.current
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [])
  const send = async () => {
    if (!text.trim() || sending) return
    setSending(true)
    if (await onSend(text.trim())) onClose()
    setSending(false)
  }
  return (
    <div className="absolute inset-x-3 bottom-3 z-20 flex gap-3 rounded-xl border border-border-strong bg-surface p-3 shadow-lg" data-testid="screen-note">
      {preview
        ? <img src={preview} alt="The screen" className="h-20 w-32 flex-none rounded-md border border-border object-cover object-top" />
        : <div className="h-20 w-32 flex-none rounded-md border border-border bg-bg" />}
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <textarea ref={box} value={text} onChange={(e) => setText(e.target.value)} rows={2} aria-label="What is wrong"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send()
            if (e.key === 'Escape') (e.preventDefault(), onClose())
          }}
          className="min-h-0 flex-1 resize-none rounded-md border border-border bg-bg px-2.5 py-1.5 text-[13px] text-text outline-none focus-visible:ring-2 focus-visible:ring-ring/60" data-testid="screen-note-text" />
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-xs text-muted">It joins your findings; Flow drafts the comment.</span>
          <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button variant="outline" size="sm" loading={sending} disabled={!text.trim()} onClick={() => void send()} data-testid="screen-note-send">Add finding</Button>
        </div>
      </div>
    </div>
  )
}
