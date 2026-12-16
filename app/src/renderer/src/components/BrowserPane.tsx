// The browser pane (design.md section 16): one browser per card, beside the conversation (⌘B). It
// shows the card's app in the person's own signed-in webview, or Claude's browser live while Claude tests, with
// Take over. It starts the app on demand and says every state in plain words. Ports, hosts and slot numbers never
// show: the main process hands over the URL, and the address bar shows the path.
import {
  Camera, Check, ChevronLeft, ChevronRight, Copy, ExternalLink, Loader2, Maximize2, Minimize2, MoreHorizontal, PanelRight,
  Play, RotateCw, SquareTerminal, X
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  claudeDriving, displayAddress, dragTo, elapsed, fitPath, readMemory, stopNote, SHEET_BELOW, stepRows, toggleDot, toggleLayout,
  type AppLine, type AppState, type PaneLayout, type PaneMemory
} from '../../../shared/browser'
import type { LiveFrame, LiveStatus, TaskStatus } from '../../../shared/types'
import { faviconUrl, flow } from '../api'
import { startPoll, windowShown } from '../../../shared/poll'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { AppTabs, useAppTabs } from './AppTabs'
import { NoStack, StackSetup, useStackSetupOpen } from './StackSetup'
import { useEscape } from '../ui/escape'
import { ProgressBar } from './Progress'
import { TestLogins, useTestAccess } from './TestLogins'
import { fillScript } from '../../../shared/test-logins'
import { ownPane, startsOnTry, TryPane } from './TryIt'
import { active, whenWords, type Working } from '../../../shared/progress'
import { keys, mod, thisMachine } from '../os'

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

// ------------------------------------------------------------------------------------------------ open a path from elsewhere

const OPEN_EVENT = 'flow:open-in-pane'
type OpenDetail = { task: string; path: string }
const requests = new Map<string, { path: string; n: number }>()
let requestCount = 0
// Registered at load, so it runs before any pane's listener: the panes read what this wrote.
window.addEventListener(OPEN_EVENT, (e) => {
  const { task, path } = (e as CustomEvent<OpenDetail>).detail
  requests.set(task, { path, n: ++requestCount })
})

function onRequest(l: (task: string) => void) {
  const h = (e: Event) => l((e as CustomEvent<OpenDetail>).detail.task)
  window.addEventListener(OPEN_EVENT, h)
  return () => window.removeEventListener(OPEN_EVENT, h)
}

/**
 * Opens `path` (a path in the card's app, like "/settings/members") in the card's browser pane, for anything else on
 * the card, such as the walkthrough's "Open in the app". The pane opens beside the card (full width when both do not
 * fit), the app starts if it is not running (a review runs its PR), and the page loads once the app is up. While
 * Claude is using the app, the path waits until Claude finishes.
 */
export function openInPane(task: string, path: string) {
  window.dispatchEvent(new CustomEvent<OpenDetail>(OPEN_EVENT, { detail: { task, path } }))
}

/** The path waiting to open in this card's pane, and a way to say it opened. */
function useOpenRequest(task: string): [{ path: string; n: number } | null, () => void] {
  const [path, setPath] = useState<{ path: string; n: number } | null>(() => requests.get(task) ?? null)
  useEffect(() => {
    setPath(requests.get(task) ?? null)
    return onRequest((t) => t === task && setPath(requests.get(task) ?? null))
  }, [task])
  const done = useCallback(() => {
    requests.delete(task)
    setPath(null)
  }, [task])
  return [path, done]
}

/** Remembers the layout; closing the pane drops a page still waiting to open in it, so it does not open again. */
function keep(task: string, m: PaneMemory) {
  remember(task, m)
  if (m.layout === 'closed') requests.delete(task)
}

/** The card's pane layout, remembered per card. ⌘T and ⌘B are the top bar's (TryIt.tsx TryItButton): open or close. */
export function usePaneLayout(task: string) {
  const [mem, setMem] = useState<PaneMemory>(() => recall(task))
  const set = useCallback(
    (patch: Partial<PaneMemory>) =>
      setMem((m) => {
        const next = { ...m, ...patch }
        keep(task, next)
        return next
      }),
    [task]
  )
  const cycle = useCallback(() => setMem((m) => {
    const next = { ...m, layout: toggleLayout(m.layout, window.innerWidth) }
    keep(task, next)
    return next
  }), [task])
  // openInPane: open the pane if it is closed.
  useEffect(() => {
    const l = (t: string) => {
      if (t !== task) return
      setMem((m) => {
        if (m.layout !== 'closed') return m
        const next = { ...m, layout: toggleLayout('closed', window.innerWidth) }
        remember(task, next)
        return next
      })
    }
    if (requests.has(task)) l(task)
    return onRequest(l)
  }, [task])
  // Esc: the sheet closes; the full pane goes back beside the card. The bottom layer: anything opened over the card
  // (a slide-over, a menu, a dialog) closes first. A field or the page in the pane keeps its own Esc.
  useEscape(() => {
    const a = document.activeElement
    if (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || a?.tagName === 'WEBVIEW') return false
    if (!(mem.layout === 'full' || (mem.layout === 'split' && sheet()))) return false
    set({ layout: sheet() ? 'closed' : 'split' })
  }, mem.layout !== 'closed')
  // The card is out of sight: the pane alone, or the sheet over it. `showCard` brings it back (the title in the top bar).
  const covered = mem.layout === 'full' || (mem.layout !== 'closed' && sheet())
  const showCard = useCallback(() => set({ layout: sheet() ? 'closed' : 'split' }), [set])
  // The top bar's button opens and closes, nothing more: the pane alone is its own Fill the window's (2026-12-14:
  // a click that took the pane over the whole card left them stuck).
  // From the layout as it is when pressed, not as it was when this was made: a press right after another acts on it.
  const toggle = useCallback(() => setMem((m) => {
    const next = { ...m, layout: m.layout === 'closed' ? toggleLayout('closed', window.innerWidth) : 'closed' as PaneLayout }
    keep(task, next)
    return next
  }), [task])
  return { layout: mem.layout, ratio: mem.ratio, set, cycle, toggle, covered, showCard }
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

const sheet = () => window.innerWidth < SHEET_BELOW
function useSheet() {
  return useSyncExternalStore((l) => (window.addEventListener('resize', l), () => window.removeEventListener('resize', l)), sheet)
}

/**
 * The card's body beside the pane: split (resizable), the pane alone (full), or the body alone (closed). Below
 * SHEET_BELOW an open pane is a sheet over the right 70% of the card, which it dims, with a handle that closes it.
 * The window's width now decides, whatever layout the card remembers. The tree keeps its shape across all of these,
 * so the pane's pages stay loaded when the window is resized.
 */
export function BrowserSplit({ layout, ratio, onLayout, pane, children }: {
  layout: PaneLayout
  ratio: number
  onLayout: (patch: Partial<PaneMemory>) => void
  pane: ReactNode
  children: ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)
  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault()
    const el = box.current
    if (!el) return
    setDragging(true)
    const move = (ev: PointerEvent) => {
      const r = el.getBoundingClientRect()
      const next = dragTo(r.right - ev.clientX, r.width)
      if (next.layout === 'closed') return
      onLayout({ ratio: next.ratio })
    }
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setDragging(false)
      const r = el.getBoundingClientRect()
      const next = dragTo(r.right - ev.clientX, r.width)
      onLayout(next.layout === 'closed' ? { layout: 'closed' } : { ratio: next.ratio })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const asSheet = useSheet()
  if (layout === 'closed') return <>{children}</>
  return (
    <div ref={box} className={cn('h-full min-h-0 w-full', asSheet ? 'relative' : 'flex')} data-testid="browser-split" data-layout={asSheet ? 'sheet' : layout}>
      <div className={cn('browser-left overflow-y-auto', asSheet ? 'h-full' : 'min-w-[440px] flex-1', !asSheet && layout === 'full' && 'hidden')}>{children}</div>
      {/* The card under the sheet is dimmed, so its cut-off left part reads as behind the sheet, not as a column
          beside it. A click there closes the sheet, as the handle and Esc do. */}
      {asSheet && (
        <div className="absolute inset-0 z-20 animate-[fade-in_140ms_ease-out] bg-overlay" onClick={() => onLayout({ layout: 'closed' })}
          aria-hidden data-testid="sheet-scrim" />
      )}
      {layout === 'split' && !asSheet && (
        <div role="separator" aria-orientation="vertical" aria-label="Resize the browser" tabIndex={0}
          onPointerDown={startDrag} onDoubleClick={() => onLayout({ ratio: 0.5 })}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') onLayout({ ratio: Math.min(0.8, ratio + 0.03) })
            if (e.key === 'ArrowRight') onLayout({ ratio: Math.max(0.25, ratio - 0.03) })
          }}
          className="group relative z-10 -mx-1 w-2 flex-none cursor-col-resize outline-none" data-testid="browser-handle">
          <span className={cn('absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border transition-colors duration-150 group-hover:bg-ring group-focus-visible:bg-ring', dragging && 'bg-ring')} />
        </div>
      )}
      <div className={cn('flex', asSheet ? 'absolute inset-y-0 right-0 z-30 w-[70%] min-w-[440px] shadow-[-12px_0_32px_-16px_rgb(0_0_0/0.35)]'
        : cn('min-w-[480px] flex-col', layout === 'full' ? 'flex-1' : 'flex-none'))}
        style={layout === 'split' && !asSheet ? { width: `${ratio * 100}%` } : undefined} data-testid={asSheet ? 'browser-sheet' : undefined}>
        {asSheet && (
          <button type="button" onClick={() => onLayout({ layout: 'closed' })} title="Close the browser (Esc)" aria-label="Close the browser"
            className="group flex w-8 flex-none cursor-pointer items-center justify-center border-l border-border bg-surface-2 outline-none transition-colors duration-150 ease-out hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
            data-testid="sheet-handle">
            <span className="h-10 w-1 rounded-full bg-border-strong transition-colors duration-150 group-hover:bg-muted" />
          </button>
        )}
        {pane}
        {/* While dragging, the webview would swallow the pointer. */}
        {dragging && <div className="fixed inset-0 z-50 cursor-col-resize" />}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ the app's state

/** The card's app as the engine has it, polled while the pane or the toggle shows it, plus its live start. */
export function useAppState(task: string, every = 2500) {
  const [app, setApp] = useState<AppState | null>(null)
  const [busy, setBusy] = useState<{ started: number; built: boolean; log: string[]; working?: Working } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const streaming = useRef(false)
  useEffect(() => {
    let alive = true
    const load = async () => {
      if (streaming.current) return
      await flow().app.state(task).then(
        (s) => alive && !streaming.current && (setApp(s), setError(null)),
        (e) => {
          if (alive) setError(String(e?.message ?? e))
          throw e
        }
      )
    }
    // Never two at once, and slower while Flow is slow or away (shared/poll.ts).
    const poll = startPoll(load, { every, active: windowShown })
    return () => {
      alive = false
      poll.stop()
    }
  }, [task, every])

  const act = useCallback(async (action: 'start' | 'stop' | 'restart' | 'run-pr', slot?: number) => {
    streaming.current = action !== 'stop' || slot != null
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
    streaming.current = false
    setBusy(null)
    if (!r.ok) setError(r.error ?? 'Flow did not answer.')
    return { end: end as Extract<AppLine, { kind: 'exit' }> | null, failed: r.ok ? null : (r.error ?? 'Flow did not answer.') }
  }, [task])

  return { app, busy, error, act }
}

// ------------------------------------------------------------------------------------------------ the pane

type WebviewEl = HTMLElement & {
  reload(): void
  goBack(): void
  goForward(): void
  canGoBack(): boolean
  canGoForward(): boolean
  loadURL(url: string): Promise<void>
  getURL(): string
  getTitle(): string
  getWebContentsId(): number
  executeJavaScript(code: string): Promise<unknown>
}

interface Tab {
  id: number
  src: string
  url: string
  title: string
  favicon: string | null
  back: boolean
  forward: boolean
  wc: number | null
  failed: string | null
  /** A URL to load. The tab loads it once its webview is ready; loadURL before dom-ready throws and is lost. */
  next?: { url: string; n: number }
}

let tabIds = 1
let loads = 0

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
  /** The card's pane layout, and a way to change it: the pane's own Fill the window / Back beside the card. */
  layout?: PaneLayout
  onLayout?: (layout: PaneLayout) => void
}

export function BrowserPane({ task, kind, status, onCapture, onOpenCard, app: appState, overlay, layout, onLayout }: PaneProps) {
  const { app, busy, act } = appState
  const asSheet = useSheet()
  // A card across repositories: a tab per app, and the pages are the chosen one's (`repo`; undefined for one app).
  const { apps: appTabs, current: appTab, repo, pick } = useAppTabs(task, app)
  const [agent, setAgent] = useState(false)
  const [taken, setTaken] = useState(false)
  const [open, setOpen] = useState<{ url: string; partition: string } | null>(null)
  const [tabs, setTabs] = useState<Tab[]>([])
  const [active, setActive] = useState<number | null>(null)
  const views = useRef(new Map<number, WebviewEl>())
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
  const testing = claudeDriving(status, true)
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
    if (livePath && open) void flow().app.go(task, livePath, repo).then((u) => u && load(active, u))
    const t = setTimeout(() => setNote(null), 6000)
    return () => clearTimeout(t)
  }, [driving]) // eslint-disable-line react-hooks/exhaustive-deps

  // The page to show, from the main process, whenever the app becomes ready.
  const ready = appTab ? appTab.ready : (app?.ready ?? false)
  const shownRepo = useRef(repo)
  useEffect(() => {
    if (shownRepo.current === repo) return
    shownRepo.current = repo
    views.current.clear()
    setOpen(null)
    setTabs([])
    setActive(null)
  }, [repo])
  useEffect(() => {
    if (!ready) {
      setOpen(null)
      setTabs([])
      setActive(null)
      return
    }
    let alive = true
    void flow().app.open(task, repo).then((o) => {
      if (!alive || !o) return
      setOpen((cur) => (cur && cur.url === o.url && cur.partition === o.partition ? cur : o))
    })
    return () => {
      alive = false
    }
  }, [ready, task, repo])
  useEffect(() => {
    if (!open) return
    setTabs((ts) => {
      if (ts.length) return ts
      const id = tabIds++
      setActive(id)
      return [{ id, src: open.url, url: open.url, title: '', favicon: null, back: false, forward: false, wc: null, failed: null }]
    })
  }, [open])

  // A page whose server is not answering yet: the main process asks again and reloads it once it answers
  // (main/unanswered.ts); meanwhile the pane says so, instead of leaving the page's own spinner to explain it.
  const [unanswered, setUnanswered] = useState<{ wc: number; gaveUp: boolean } | null>(null)
  useEffect(
    () =>
      flow().app.onUnanswered(({ from, waiting, answered }) =>
        setUnanswered((u) => (waiting ? { wc: from, gaveUp: false } : !answered ? { wc: from, gaveUp: true } : u?.wc === from ? null : u))),
    []
  )

  // New-window links from one of this pane's pages open as a tab here.
  useEffect(
    () =>
      flow().app.onNewTab(({ from, url }) => {
        setTabs((ts) => {
          if (!ts.some((t) => t.wc === from)) return ts
          const id = tabIds++
          setActive(id)
          return [...ts, { id, src: url, url, title: '', favicon: null, back: false, forward: false, wc: null, failed: null }]
        })
      }),
    []
  )

  const patchTab = useCallback((id: number, patch: Partial<Tab>) => setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t))), [])
  const closeTab = (id: number) => {
    views.current.delete(id)
    setTabs((ts) => {
      const left = ts.filter((t) => t.id !== id)
      if (active === id) setActive(left[left.length - 1]?.id ?? null)
      return left
    })
  }
  const tab = tabs.find((t) => t.id === active) ?? null
  const view = () => (active != null ? views.current.get(active) ?? null : null)
  const load = (id: number | null, url: string) => id != null && patchTab(id, { next: { url, n: ++loads } })

  const shotLabel = kind === 'review' ? 'Raise a finding' : 'Screenshot to chat'
  const capture = async () => {
    let bytes: Uint8Array | null = null
    let path = ''
    if (driving) {
      bytes = await flow().live.capture()
      path = livePath
    } else if (tab?.wc != null) {
      bytes = await flow().app.capture(tab.wc)
      path = displayAddress(tab.url, open?.url ?? null).path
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
    if (driving && taken) {
      const u = await flow().app.go(task, input, repo)
      if (u) void flow().live.navigate(u)
      return
    }
    const u = await flow().app.go(task, input, repo)
    if (u) load(active, u)
  }

  // openInPane: start the app if it is not running (once per request), then load the path when the page is up.
  const [wanted, opened] = useOpenRequest(task)
  const startedFor = useRef<number | null>(null)
  useEffect(() => {
    if (!wanted || !app || busy || driving) return
    // Try it starts the software; a CLI's terminal runs it itself (design.md section 26).
    if (['none', 'stopped', 'failed'].includes(app.state) && startedFor.current !== wanted.n && startsOnTry(app.kind)) {
      startedFor.current = wanted.n
      void act(kind === 'review' ? 'run-pr' : 'start')
    }
  }, [wanted, app, busy, driving, act, kind])
  const pageUp = ready && tab?.wc != null
  useEffect(() => {
    if (!wanted || !pageUp || driving) return
    opened()
    startedFor.current = null
    // No path (Try it): the pane's first page is the app's own start, already loading; a second load would undo a
    // page the person went to meanwhile.
    if (wanted.path) void flow().app.go(task, wanted.path, repo).then((u) => u && load(active, u))
  }, [wanted, pageUp, driving]) // eslint-disable-line react-hooks/exhaustive-deps

  const address = driving ? livePath : tab ? displayAddress(tab.url, open?.url ?? null) : null
  const shown = typeof address === 'string' ? { path: address, outside: null } : address
  const wide = width >= 640
  const showPage = ready && !driving
  const changed = Boolean(app?.changed) && !changedHidden && showPage
  // Anything but a web UI opens Try it's own pane: a terminal, a run log, a job's output (TryIt.tsx).
  if (ownPane(app) && !driving) return <TryPane task={task} status={status} app={appState} />

  return (
    <div ref={root} className="relative flex min-h-0 flex-1 flex-col border-l border-border bg-surface" data-testid="browser-pane" data-state={app?.state ?? 'loading'}>
      {!driving && <AppTabs apps={appTabs} current={appTab} onPick={pick} />}
      {tabs.length > 1 && showPage && (
        <div className="flex h-[30px] flex-none items-end gap-0.5 overflow-x-auto border-b border-border bg-surface-2 px-1.5" role="tablist" data-testid="browser-tabs">
          {tabs.map((t) => (
            <div key={t.id} role="tab" aria-selected={t.id === active} tabIndex={0} onClick={() => setActive(t.id)}
              onKeyDown={(e) => e.key === 'Enter' && setActive(t.id)}
              className={cn('group flex h-[26px] max-w-[160px] min-w-0 cursor-default items-center gap-1.5 rounded-t-md px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                t.id === active ? 'bg-surface text-text' : 'text-muted hover:bg-hover')} data-testid="browser-tab">
              {/* A page without an icon (its /favicon.ico missing) gets the plain square, not a broken image. */}
              {t.favicon ? <img src={t.favicon} alt="" className="size-3.5 flex-none" onError={() => setTabs((ts) => ts.map((x) => (x.id === t.id ? { ...x, favicon: null } : x)))} />
                : <span className="size-3.5 flex-none rounded-sm bg-border" />}
              <span className="min-w-0 truncate">{t.title || displayAddress(t.url, open?.url ?? null).path || 'New tab'}</span>
              <button type="button" aria-label="Close tab" onClick={(e) => (e.stopPropagation(), closeTab(t.id))}
                className="ml-auto inline-flex size-4 flex-none items-center justify-center rounded text-faint hover:bg-hover hover:text-text [&_svg]:size-3">
                <X />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex h-9 flex-none items-center gap-1 border-b border-border px-2" data-testid="browser-toolbar">
        {driving && !taken ? (
          <span className="flex flex-none items-center gap-1.5 px-1.5 text-xs text-text" data-testid="claude-driving">
            <span className="size-1.5 rounded-full bg-running animate-[pulse_2s_ease-in-out_infinite]" />
            Flow is trying it
          </span>
        ) : (
          <>
            {driving && <span className="flex-none px-1.5 text-xs text-text" data-testid="you-driving">You're in control</span>}
            <IconButton label="Back" disabled={driving ? false : !showPage || !tab?.back} onClick={() => (driving ? void flow().live.history('back') : view()?.goBack())}><ChevronLeft /></IconButton>
            <IconButton label="Forward" disabled={driving ? false : !showPage || !tab?.forward} onClick={() => (driving ? void flow().live.history('forward') : view()?.goForward())}><ChevronRight /></IconButton>
            <IconButton label="Reload" disabled={!driving && !showPage} onClick={() => (driving ? void flow().live.history('reload') : view()?.reload())}><RotateCw /></IconButton>
          </>
        )}
        {/* Before the page is up, the row keeps its shape: the path that will load, read-only. */}
        <AddressField path={driving || showPage ? (shown?.path ?? '') : (wanted?.path || '/')} outside={driving || showPage ? (shown?.outside ?? null) : null}
          readOnly={driving ? !taken : !showPage} onGo={(v) => void go(v)} />
        {/* Shown whatever the app's state: the person may want the account before starting it. The
            credentials Flow used under the hood can be copied from here. */}
        <TestLogins task={task} access={testAccess} scenarios={status?.test?.scenarios} wide={width >= 520}
          onFill={showPage && !driving ? async (l) => {
            const v = view()
            return v ? String(await v.executeJavaScript(fillScript(l.user, l.password))) : 'none'
          } : undefined} />
        {(showPage || driving) && (
          // Named for what it does: a screenshot of this page into the chat (into a review comment on a review), where
          // the person says what is wrong with it ("Comment on this screen" did not say so).
          <Button variant="ghost" size="sm" onClick={() => void capture()} data-testid="comment-screen"
            title={kind === 'review' ? 'Takes a screenshot of this page and raises a finding of your own with it' : 'Takes a screenshot of this page and adds it to your message'}
            aria-label={shotLabel} className={cn(!wide && 'w-7 px-0')}>
            <Camera strokeWidth={1.75} />{wide && shotLabel}
          </Button>
        )}
        {driving && (
          <Button variant="outline" size="sm" onClick={async () => setTaken(await flow().live.takeOver(!taken))} data-testid="takeover"
            title={taken ? undefined : 'Your clicks and keys go to Flow’s browser until you hand back (Shift+Esc).'}>
            {taken ? 'Hand back' : 'Take over'}
          </Button>
        )}
        {/* No Mocks button: what the app's own stand-ins catch (its mail catcher, say) is a page like any other, and
            Claude reads them behind the scenes, so the pane needs no section for them. */}
        {showPage && <Overflow url={tab?.url ?? null} wc={tab?.wc ?? null} />}
        {/* The pane over the whole card and back, in sight, so filling the window is never hidden. */}
        {layout && onLayout && !asSheet && (
          <IconButton label={layout === 'full' ? 'Back beside the page' : 'Fill the window'} testid="pane-expand"
            onClick={() => onLayout(layout === 'full' ? 'split' : 'full')}>
            {layout === 'full' ? <Minimize2 /> : <Maximize2 />}
          </IconButton>
        )}
        {!driving && app?.state === 'starting' && <Button variant="ghost" size="sm" onClick={() => void stop()} data-testid="stop-app">Stop</Button>}
      </div>

      {changed && (
        <div className="flex h-7 flex-none items-center gap-2 border-b border-border bg-surface-2 px-3 text-xs text-muted" data-testid="code-changed">
          <span>Code changed</span>
          <span aria-hidden>·</span>
          <Button variant="link" size="sm" className="text-xs" onClick={() => void act('restart').then(() => setChangedHidden(false))} data-testid="restart">Restart</Button>
          <span className="flex-1" />
          <IconButton label="Dismiss" small onClick={() => setChangedHidden(true)}><X /></IconButton>
        </div>
      )}
      {note && (
        <div className={cn('flex min-h-7 flex-none items-center gap-2 border-b border-border bg-surface-2 px-3 py-1 text-xs', note.ok ? 'text-muted' : 'text-failed')}
          role="status" data-testid={note.testid}>
          {note.ok && <Check className="size-3.5 flex-none text-ready" />}<span className="min-w-0 flex-1">{note.text}</span>
          {!note.ok && <IconButton label="Dismiss" small onClick={() => setNote(null)}><X /></IconButton>}
        </div>
      )}

      {!driving && showPage && unanswered && tab?.wc === unanswered.wc && (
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
        {driving ? (
          <LiveView task={task} taken={taken} onTaken={setTaken} onPath={setLivePath} base={open?.url ?? null} />
        ) : showPage ? (
          tabs.map((t) => (
            <WebTab key={t.id} tab={t} partition={open!.partition} visible={t.id === active}
              onRef={(el) => (el ? views.current.set(t.id, el) : views.current.delete(t.id))} onPatch={(p) => patchTab(t.id, p)} />
          ))
        ) : (
          <AppEmpty task={task} app={app} kind={kind} busy={busy} act={act} onStop={stop} onLog={() => setLogOpen(true)} onOpenCard={onOpenCard} />
        )}
        {showPage && tab?.failed && (
          <Centered>
            <Empty title="This page didn't load" line={tab.failed}>
              <Button variant="outline" size="sm" onClick={() => view()?.reload()}>Try again</Button>
            </Empty>
          </Centered>
        )}
        {flash && <div className="pointer-events-none absolute inset-0 bg-white/20" data-testid="capture-flash" />}
        {overlay}
        {logOpen && <LogDrawer task={task} lines={busy?.log} onClose={() => setLogOpen(false)} />}
      </div>
    </div>
  )
}

function IconButton({ label, onClick, disabled, children, small, testid }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode; small?: boolean; testid?: string }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} data-testid={testid}
      className={cn('inline-flex flex-none items-center justify-center rounded-md text-muted outline-none transition-colors duration-150 ease-out hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-3.5',
        small ? 'size-5' : 'size-7')}>
      {children}
    </button>
  )
}

/** The path only, in mono; click selects it, Enter goes there. A page outside the app shows its host first. */
function AddressField({ path, outside, readOnly, onGo }: { path: string; outside: string | null; readOnly: boolean; onGo: (v: string) => void }) {
  // What the person typed, until Enter, Escape or leaving the field; otherwise the field shows the page's path. Focus
  // only widens the text: a focus event can arrive late in a window without focus, so it must not reset anything.
  const [draft, setDraft] = useState<string | null>(null)
  const [focused, setFocused] = useState(false)
  // Unfocused, the path is fitted to the field's width, keeping the end that names the page (a real app's paths carry
  // ids and queries: /organizations/<uuid>/projects?type=…).
  const field = useRef<HTMLInputElement>(null)
  const [fits, setFits] = useState(80)
  useEffect(() => {
    const el = field.current
    if (!el) return
    const ro = new ResizeObserver(() => setFits(Math.max(12, Math.floor(el.clientWidth / charWidth(el)))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const shown = draft ?? (focused ? path : fitPath(path, fits))
  return (
    <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-surface-2 px-2.5 focus-within:ring-2 focus-within:ring-ring/60">
      {outside && !focused && draft == null && <span className="flex-none truncate text-xs text-muted" data-testid="address-outside">{outside}</span>}
      <input ref={field} value={shown} readOnly={readOnly} spellCheck={false} aria-label="Address" title={shown === path ? undefined : path}
        onFocus={(e) => {
          if (readOnly) return
          setFocused(true)
          requestAnimationFrame(() => e.target.select())
        }}
        onBlur={() => (setFocused(false), setDraft(null))}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            onGo(draft ?? path)
            setDraft(null)
            ;(e.target as HTMLInputElement).blur()
          } else if (e.key === 'Escape') {
            // The address's own Esc: the draft goes, and nothing else closes.
            e.preventDefault()
            setDraft(null)
            ;(e.target as HTMLInputElement).blur()
          }
        }}
        className="min-w-0 flex-1 bg-transparent font-mono text-xs text-text outline-none read-only:text-muted" data-testid="address" />
    </div>
  )
}

let mono: number | null = null
/** One character's width in the address field's monospace font. */
function charWidth(el: HTMLElement): number {
  if (mono) return mono
  // Measured in the page (a canvas doesn't know the system's ui-monospace).
  const probe = document.createElement('span')
  const css = getComputedStyle(el)
  Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre', fontFamily: css.fontFamily, fontSize: css.fontSize, fontWeight: css.fontWeight, letterSpacing: css.letterSpacing })
  probe.textContent = '0'.repeat(20)
  document.body.appendChild(probe)
  const w = probe.getBoundingClientRect().width / 20
  probe.remove()
  if (w > 0) mono = w
  return w || 7.2
}

function Overflow({ url, wc }: { url: string | null; wc: number | null }) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [open])
  useEscape(() => setOpen(false), open)
  const item = 'flex h-8 w-full cursor-default items-center gap-2 rounded-md px-2 text-left text-[13px] text-text outline-none hover:bg-hover focus-visible:bg-hover [&_svg]:size-3.5 [&_svg]:text-muted'
  return (
    <div ref={box} className="relative flex-none">
      <IconButton label="More" onClick={() => setOpen(!open)}><MoreHorizontal /></IconButton>
      {open && (
        <div role="menu" className="absolute top-8 right-0 z-30 w-48 rounded-xl border border-border-strong bg-surface p-1 shadow-lg" data-testid="browser-menu">
          <button role="menuitem" className={item} onClick={() => {
            if (url) void flow().app.copy(url)
            setCopied(true)
            setTimeout(() => (setCopied(false), setOpen(false)), 700)
          }}>{copied ? <Check /> : <Copy />}{copied ? 'Copied' : 'Copy link'}</button>
          <button role="menuitem" className={item} onClick={() => (url && void flow().app.external(url), setOpen(false))}><ExternalLink />Open in browser</button>
          <button role="menuitem" className={item} onClick={() => (wc != null && void flow().app.devtools(wc), setOpen(false))}><SquareTerminal />Developer tools</button>
        </div>
      )}
    </div>
  )
}

/** One tab: the person's own webview in the slot's persistent session. Hidden tabs stay loaded. */
function WebTab({ tab, partition, visible, onRef, onPatch }: { tab: Tab; partition: string; visible: boolean; onRef: (el: WebviewEl | null) => void; onPatch: (p: Partial<Tab>) => void }) {
  const ref = useRef<WebviewEl | null>(null)
  const patch = useRef(onPatch)
  patch.current = onPatch
  const attached = useRef(false)
  const loaded = useRef(0)
  const next = useRef(tab.next)
  next.current = tab.next
  const loadNext = () => {
    const el = ref.current
    const n = next.current
    if (!el || !attached.current || !n || loaded.current === n.n) return
    loaded.current = n.n
    el.loadURL(n.url).catch(() => {}) // superseded by a newer load (ERR_ABORTED); did-fail-load reports real failures
  }
  useEffect(loadNext, [tab.next]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = ref.current
    if (!el) return
    onRef(el)
    const nav = () => patch.current({ url: el.getURL(), back: el.canGoBack(), forward: el.canGoForward(), failed: null })
    const ready = () => {
      attached.current = true
      patch.current({ wc: el.getWebContentsId(), title: el.getTitle() })
      nav()
      loadNext()
    }
    const title = (e: Event) => patch.current({ title: (e as Event & { title: string }).title })
    const favicon = (e: Event) => {
      const u = (e as Event & { favicons: string[] }).favicons?.[0]
      patch.current({ favicon: u ? faviconUrl(el.getWebContentsId(), u) : null })
    }
    const fail = (e: Event) => {
      const ev = e as Event & { errorCode: number; isMainFrame: boolean }
      // -3 is an aborted load (a redirect, a new navigation), not a failure.
      if (ev.isMainFrame && ev.errorCode !== -3) patch.current({ failed: 'It did not answer. It may be restarting.' })
    }
    el.addEventListener('dom-ready', ready)
    el.addEventListener('did-navigate', nav)
    el.addEventListener('did-navigate-in-page', nav)
    el.addEventListener('page-title-updated', title)
    el.addEventListener('page-favicon-updated', favicon)
    el.addEventListener('did-fail-load', fail)
    return () => {
      el.removeEventListener('dom-ready', ready)
      el.removeEventListener('did-navigate', nav)
      el.removeEventListener('did-navigate-in-page', nav)
      el.removeEventListener('page-title-updated', title)
      el.removeEventListener('page-favicon-updated', favicon)
      el.removeEventListener('did-fail-load', fail)
      onRef(null)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // A webview must not be display:none (it stops painting and loses its size); a hidden tab moves out of sight.
  return (
    <webview ref={ref as never} src={tab.src} partition={partition} allowpopups={'true' as never} data-testid="browser-view"
      className={cn('absolute inset-0 h-full w-full', !visible && 'invisible')} />
  )
}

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

function AppEmpty({ task, app, kind, busy, act, onStop, onLog, onOpenCard }: {
  task: string
  app: AppState | null
  kind: 'build' | 'review'
  busy: ReturnType<typeof useAppState>['busy']
  act: ReturnType<typeof useAppState>['act']
  onStop: (slot?: number) => Promise<void>
  onLog: () => void
  onOpenCard?: (task: string, kind: 'build' | 'review') => void
}) {
  const [tick, setTick] = useState(0)
  // Setting up how the repo runs stays on screen until the app starts, whatever the app's state does meanwhile.
  const settingUp = useStackSetupOpen(task)
  const starting = app?.state === 'starting'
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
  const startAction = kind === 'review' ? 'run-pr' : 'start'
  if (settingUp && app.state !== 'starting' && app.state !== 'running') return <StackSetup task={task} onReady={() => void act(startAction)} />
  switch (app.state) {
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
          <Empty title="Not running" line={kind === 'review' ? `Starts this pull request on ${thisMachine}.` : `Starts this change on ${thisMachine}.`} testid="app-none">
            <Button variant="outline" size="sm" onClick={() => void act(startAction)} data-testid="start-app">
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
export function LiveView({ task, taken, onTaken, onPath, base }: { task: string; taken: boolean; onTaken: (on: boolean) => void; onPath: (p: string) => void; base: string | null }) {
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
    void live.start(task).then(setStatus)
    return () => {
      offFrame()
      offStatus()
      void live.stop()
    }
  }, [attempt, task])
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
          if (e.key === 'Escape' && e.shiftKey) return void flow().live.takeOver(false).then(onTaken) // a way out that never reaches the page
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
      {frame ? (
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
    {!taken && <div className="pointer-events-none absolute inset-0 z-10 shadow-[inset_0_0_0_2px_var(--running)]" aria-hidden />}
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
          <Button variant="outline" size="sm" disabled={!text.trim() || sending} onClick={() => void send()} data-testid="screen-note-send">
            {sending && <Loader2 className="animate-spin" />}Add finding
          </Button>
        </div>
      </div>
    </div>
  )
}
