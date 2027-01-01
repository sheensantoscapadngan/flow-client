// Terminals inside the app (design.md, "Terminals"): a real shell per tab, drawn by xterm.js. The shells live in the
// main process (main/terminals.ts, one lib/flowpty.py each), so this only shows them: a view attaches to its terminal
// for the output kept so far, then follows it. Closing a card, switching tabs or reloading the window never ends one.
// Every terminal is in a panel (TerminalPanel) at the foot of the page: a card's in its own, below the card and its
// browser pane, shown by the terminal button beside Try it (CardTerminalButton) or Ctrl+` on the card; the others in one
// panel on every other page, shown by the same button at the end of the top bar (TopTerminalButton) or Ctrl+` there,
// opened in the open chat's repository, the home folder, a repository Flow knows, or on another of the person's
// machines: the one whose page is open, or any of them from the panel's "+▾" (shared/terminal.ts TermHere).
import '@xterm/xterm/css/xterm.css'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal as XTerm, type ITheme } from '@xterm/xterm'
import { ChevronDown, FolderGit2, House, Loader2, Plus, RotateCw, Server, SquareTerminal } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  anotherLabel, cardLabel, cardOfPane, closeQuestion, endedLine, HOME_PANE, keepOpened, onCard, outsideLabel, tabName, termTheme, termTitle, termToShow, toTermInfos,
  type TermHere, type TermInfo, type TermMachine, type TermWhere
} from '../../../shared/terminal'
import { encodeKey, isAnswer } from '../../../shared/termkeys'
import { TERMINALS_HEIGHT } from '../../../shared/columns'
import { flow } from '../api'
import { useRepos } from '../picks'
import { OS } from '../os'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { SizeHandle, useRoom, useSizing } from '../ui/column'
import { Confirm } from '../ui/confirm'
import { useMenu } from '../ui/menu'
import { TabStrip, type StripTab } from './PaneTabs'
import { useTermFiles } from './TermFiles'
import { useTermLinks } from './TermLinks'
import { flowWords } from '../../../shared/display'

// ------------------------------------------------------------------------------------------------ what the main process has

const infos = new Map<string, TermInfo>()
/** The panes whose terminals the main process has listed since the window loaded. */
const listed = new Set<string>()
const subs = new Set<() => void>()
let version = 0
let listening = false
const bump = () => {
  version++
  subs.forEach((l) => l())
}

function listen() {
  if (listening) return
  listening = true
  flow().terminal.onState((s) => {
    if ('closed' in s) {
      infos.delete(s.id)
      drawnTo.delete(s.id)
    } else infos.set(s.id, s)
    bump()
  })
}

function subscribe(l: () => void) {
  listen()
  subs.add(l)
  return () => void subs.delete(l)
}

/** A pane's terminals, in the order of their numbers, kept up to date, and whether the main process has listed them
 * yet. Asked when the pane shows, so a reloaded window gets its terminals back. */
export function useTerminals(pane: string): { list: TermInfo[]; loaded: boolean } {
  useSyncExternalStore(subscribe, () => version)
  useEffect(() => {
    let alive = true
    void flow().terminal.list(pane).then((list) => {
      if (!alive) return
      for (const i of [...infos.values()]) if (i.pane === pane && !list.some((x) => x.id === i.id)) infos.delete(i.id)
      for (const i of toTermInfos(list)) infos.set(i.id, i)
      listed.add(pane)
      bump()
    })
    return () => void (alive = false)
  }, [pane])
  return { list: [...infos.values()].filter((i) => i.pane === pane).sort((a, b) => a.n - b.n), loaded: listed.has(pane) }
}

/** One terminal, kept up to date; null once it is closed. */
export function useTerminal(id: string): TermInfo | null {
  useSyncExternalStore(subscribe, () => version)
  return infos.get(id) ?? null
}

// ------------------------------------------------------------------------------------------------ which panels show

/** The terminals' key, on a Mac too: Control and the backtick (App.tsx). */
export const TERMINALS_KEY = OS === 'mac' ? '⌃`' : 'Ctrl+`'

/** One word per pane, kept for the window's session so a reload has it too; a new start of the app has none. */
function perPane(what: string) {
  const held = new Map<string, string | null>()
  const key = (pane: string) => `flow.terminals.${what}.${pane}`
  return {
    get(pane: string): string | null {
      if (!held.has(pane)) {
        let v: string | null = null
        try {
          v = sessionStorage.getItem(key(pane))
        } catch {
          // storage off: none until set
        }
        held.set(pane, v)
      }
      return held.get(pane)!
    },
    set(pane: string, v: string | null) {
      held.set(pane, v)
      try {
        if (v === null) sessionStorage.removeItem(key(pane))
        else sessionStorage.setItem(key(pane), v)
      } catch {
        // storage off: a reload forgets it
      }
    }
  }
}

// Each pane's panel (a card's, or HOME_PANE's): whether it shows, the terminal that is up in it, and the page it was
// last hidden on. A reload, or a page left and come back to, finds it as it was (its terminals are the main process's).
const shownIn = perPane('shown')
const upIn = perPane('up')
const hiddenOn = perPane('hidden')
/** What the person asked of a panel they just showed: a terminal here (termToShow), or a new one. */
const asks = new Map<string, 'here' | 'new'>()
/** What had the keyboard when the person showed a panel: it gets it back when they hide it. */
const before = new Map<string, Element | null>()

function showPanel(pane: string, ask: 'here' | 'new') {
  shownIn.set(pane, '1')
  asks.set(pane, ask)
  bump()
}

function hidePanel(pane: string, page: string) {
  const had = document.activeElement?.closest('[data-terminals]') != null
  const was = before.get(pane)
  shownIn.set(pane, null)
  hiddenOn.set(pane, page)
  asks.delete(pane)
  before.delete(pane)
  bump()
  if (!had && was === undefined) return
  requestAnimationFrame(() => {
    // Somewhere else by now (the button just clicked, a field picked meanwhile): it stays there.
    if (document.activeElement && document.activeElement !== document.body) return
    // Nothing had it: nothing gets it, so the page's own keys work as they did.
    if (was === document.body) return
    const to = was?.isConnected ? was : document.querySelector('[data-terminal-button]')
    if (to instanceof HTMLElement) to.focus({ preventScroll: true })
  })
}

/** Shows or hides a pane's panel (the terminal button, Ctrl+`, ⌘K), on the page `here` is. */
export function togglePanel(pane: string, here: TermHere) {
  if (shownIn.get(pane)) hidePanel(pane, here.page)
  else showPanel(pane, 'here')
}

/** Shows a pane's panel with a new terminal in it ("+"'s New terminal in the browser pane). */
export function newTerminalIn(pane: string) {
  showPanel(pane, 'new')
}

/** Shows a pane's panel with this terminal in front, whichever was (a command typed for the person to run). */
export function showTerminal(pane: string, id: string) {
  upIn.set(pane, id)
  showPanel(pane, 'here')
}

/** Whether a pane's panel shows, kept up to date. */
export function usePanelShown(pane: string): boolean {
  useSyncExternalStore(subscribe, () => version)
  return Boolean(shownIn.get(pane))
}

/** What showing a pane's panel brings up here, from its terminals and how it was left. */
const nextIn = (pane: string, list: TermInfo[], here: TermHere) =>
  termToShow(list, here, { up: upIn.get(pane), page: hiddenOn.get(pane) })

/** The panel outside cards, for the top bar's button and ⌘K: whether it shows, and what a click does now, in words. */
export function useOutsidePanel(here: TermHere): { shown: boolean; label: string } {
  const { list } = useTerminals(HOME_PANE)
  const shown = usePanelShown(HOME_PANE)
  return { shown, label: outsideLabel(shown, nextIn(HOME_PANE, list, here), here) }
}

/** How far each terminal's output has been drawn in this window, over every time it was shown: what a program asked in
 * it has been answered. Drawn again when its page comes back, it is not answered again: that would type into the shell. */
const drawnTo = new Map<string, number>()

// The size of the last terminal shown, so a new one starts at about its size before it is fitted.
let lastSize = { cols: 100, rows: 30 }

/** Opens a terminal; null with a toast-worthy line when the main process refused. */
export async function openTerminal(where: TermWhere): Promise<{ info: TermInfo | null; error: string | null }> {
  listen()
  const r = await flow().terminal.open(where, lastSize)
  if (!r.ok || !r.value) return { info: null, error: r.error ?? 'Flow couldn’t open a terminal.' }
  // Its `term-state` can come before this answer (it started, or failed, at once): that newer state stays.
  const { info, changed } = keepOpened(infos, r.value)
  if (changed) bump()
  return { info, error: null }
}

/**
 * Closing a terminal: at once when only its shell is there; when a program is running in it (vim, a build), it asks
 * first. `ask` is what the caller renders while the question is open.
 */
export function useCloseTerminal(onClosed?: (id: string) => void) {
  const [asking, setAsking] = useState<{ id: string; title: string; program: string | null } | null>(null)
  const really = useCallback((id: string) => {
    infos.delete(id)
    bump()
    onClosed?.(id)
    void flow().terminal.close(id)
  }, [onClosed])
  const close = useCallback(async (id: string) => {
    const info = infos.get(id)
    if (!info) return really(id)
    const b = info.state === 'running' ? await flow().terminal.busy(id) : { busy: false, name: null }
    if (!b.busy) return really(id)
    setAsking({ id, title: termTitle(info.n), program: b.name })
  }, [really])
  const ask: ReactNode = asking && (
    <Confirm title={`Close ${asking.title}?`} action="Close" testid="terminal-close-ask"
      onCancel={() => setAsking(null)} onConfirm={() => (really(asking.id), setAsking(null))}>
      {closeQuestion(asking.title, asking.program)}
    </Confirm>
  )
  return { close, ask }
}

// ------------------------------------------------------------------------------------------------ the look

/** The app's tokens as xterm's theme: the page's background and text, in light or dark as the window is now. */
export function themeNow(): ITheme {
  const css = getComputedStyle(document.documentElement)
  const v = (name: string, dflt: string) => css.getPropertyValue(name).trim() || dflt
  const dark = matchMedia('(prefers-color-scheme: dark)').matches
  return termTheme({
    bg: v('--bg', dark ? '#0a0a0a' : '#ffffff'),
    text: v('--text', dark ? '#f0f0f0' : '#0a0a0a'),
    muted: dark ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.18)',
    selection: dark ? 'rgba(59,130,246,0.38)' : 'rgba(37,99,235,0.22)',
    dark
  })
}

export const monoFont = () => getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'ui-monospace, Menlo, monospace'

// ------------------------------------------------------------------------------------------------ one terminal

/**
 * One terminal, drawn. Stays mounted while its tab is hidden (the shell keeps running either way); fitted to its box
 * whenever that changes size, and the shell told the new size. The keyboard is the terminal's while it has focus: only
 * Ctrl+` (the terminals' own key), ⌘ shortcuts on a Mac, and Ctrl with a digit or a comma on Linux reach the app. A
 * picture or file pasted or dropped onto it is sent where its shell runs and its path typed (TermFiles.tsx).
 * `replay`: a test's replay runs in it (Replay.tsx), which says itself how it went: `locked` until the person takes it
 * over, nothing they type reaches it, and from then the keyboard is its.
 */
export function TerminalView({ id, visible, keyboard, replay }: {
  id: string
  visible: boolean
  /** Whether it takes the keyboard as it comes up: the person asked for it, not only for the page it is on. */
  keyboard: { current: boolean }
  replay?: { locked: boolean }
}) {
  const box = useRef<HTMLDivElement>(null)
  const xterm = useRef<{ term: XTerm; fit: () => void } | null>(null)
  const info = useTerminal(id)
  // Its links go by the card it belongs to (the terminals outside any card have none), known from its first state.
  const pane = info?.pane ?? null
  const { attach: linkUp, note: linkNote } = useTermLinks(pane === null ? null : cardOfPane(pane))
  const locked = replay?.locked ?? false
  const lock = useRef(locked)
  lock.current = locked
  // Pictures and other files pasted or dropped onto it go where its shell runs (TermFiles.tsx).
  const { attach: filesUp, paste: pasteKeys, remote: onAnotherMachine, note: filesNote } = useTermFiles(id, info?.machine ?? null, info?.state === 'running' && !locked)
  const shown = useRef(visible)
  shown.current = visible
  // What its program asked its keys to be, so Shift+Enter is not Enter in one that tells them apart (termkeys.ts).
  const keys = useRef(0)
  keys.current = info?.keys ?? 0
  // Attached: its size is the shell's to know from then on.
  const ready = useRef(false)

  useEffect(() => {
    const el = box.current
    if (!el) return
    let alive = true
    ready.current = false
    const term = new XTerm({
      fontFamily: monoFont(), fontSize: 12.5, lineHeight: 1.25, cursorBlink: true, scrollback: 10_000, theme: themeNow(),
      allowTransparency: false, macOptionIsMeta: false, rightClickSelectsWord: OS === 'mac', drawBoldTextInBrightColors: false
    })
    const fitter = new FitAddon()
    term.loadAddon(fitter)
    linkUp(term)
    const filesOff = filesUp(term, el)
    const fit = () => {
      if (!alive || !shown.current || !el.clientWidth || !el.clientHeight) return
      try {
        fitter.fit()
      } catch {
        // not laid out yet
      }
    }
    xterm.current = { term, fit }
    term.attachCustomKeyEventHandler((e) => {
      if (e.ctrlKey && !e.metaKey && e.code === 'Backquote') return false
      if (OS === 'mac' && e.metaKey) return false
      if (e.type !== 'keydown') return true
      if (OS !== 'mac' && e.ctrlKey && e.shiftKey && (e.code === 'KeyC' || e.code === 'KeyV')) {
        e.preventDefault()
        if (e.code === 'KeyC') {
          if (term.hasSelection()) void flow().copy(term.getSelection())
        } else void pasteKeys(term, false).catch(() => {})
        return false
      }
      // Ctrl+V sends the clipboard's picture (on Linux; on a Mac only for a shell on another machine, whose own Ctrl+V
      // could never reach this Mac's clipboard); with none it is the shell's Ctrl+V, as before.
      if ((OS !== 'mac' || onAnotherMachine()) && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.code === 'KeyV') {
        e.preventDefault()
        if (lock.current) return false
        void pasteKeys(term, true).catch(() => {})
        return false
      }
      if (OS !== 'mac' && e.ctrlKey && !e.shiftKey && !e.altKey && /^(Digit\d|Comma)$/.test(e.code)) return false
      // Everything else is the shell's: the app's own keys (J, K, A, Esc, Ctrl+K on Linux) must not act on it too.
      e.stopPropagation()
      const asked = encodeKey(e, keys.current, OS === 'mac')
      if (asked === null) return true
      e.preventDefault()
      term.input(asked)
      return false
    })
    let again = false
    term.onData((d) => {
      // Locked, only what the terminal itself answers a program goes through, never the person's keys.
      if (isAnswer(d) ? !again : !lock.current) flow().terminal.input(id, d)
    })
    term.onBinary((d) => !lock.current && flow().terminal.input(id, Uint8Array.from(d, (c) => c.charCodeAt(0) & 0xff)))
    term.onResize(({ cols, rows }) => {
      lastSize = { cols, rows }
      flow().terminal.resize(id, cols, rows)
    })
    // Output before the attach answer waits; output the attach already had is dropped (`at` counts every byte).
    let end = 0
    let attached = false
    const queued: { at: number; data: Uint8Array }[] = []
    const write = (d: { at: number; data: Uint8Array }) => {
      const skip = end - d.at
      if (skip >= d.data.length) return
      term.write(skip > 0 ? d.data.subarray(skip) : d.data)
      end = d.at + d.data.length
      drawnTo.set(id, end)
    }
    const off = flow().terminal.onData((d) => {
      if (d.id !== id) return
      if (attached) write(d)
      else queued.push(d)
    })
    const font = monoFont().split(',')[0].trim()
    void Promise.race([document.fonts.load(`12.5px ${font}`), new Promise((r) => setTimeout(r, 1500))]).catch(() => {}).then(async () => {
      if (!alive) return
      term.open(el)
      el.dataset.ready = 'true'
      fit()
      const a = await flow().terminal.attach(id)
      if (!alive) return
      if (a) {
        const seen = Math.max(0, Math.min(a.data.length, (drawnTo.get(id) ?? 0) - (a.end - a.data.length)))
        if (seen) {
          again = true
          term.write(a.data.subarray(0, seen), () => (again = false))
        }
        if (seen < a.data.length) term.write(a.data.subarray(seen))
        end = a.end
        drawnTo.set(id, end)
      }
      attached = true
      ready.current = true
      for (const d of queued.splice(0)) write(d)
      // A hidden one is not fitted (its size is xterm's 80×24, not the box's): the shell keeps the size it started at
      // until it is shown and fitted.
      if (shown.current) {
        flow().terminal.resize(id, term.cols, term.rows)
        if (keyboard.current) term.focus()
      }
    })
    const ro = new ResizeObserver(() => fit())
    ro.observe(el)
    // Light and dark follow the window.
    const scheme = matchMedia('(prefers-color-scheme: dark)')
    const recolor = () => (term.options.theme = themeNow())
    scheme.addEventListener('change', recolor)
    return () => {
      alive = false
      off()
      filesOff()
      ro.disconnect()
      scheme.removeEventListener('change', recolor)
      xterm.current = null
      term.dispose()
    }
  }, [id, linkUp, filesUp, pasteKeys, onAnotherMachine, keyboard])

  // Shown again: fitted to the box as it is now, and the keyboard.
  useEffect(() => {
    if (!visible) return
    const r = requestAnimationFrame(() => {
      const x = xterm.current
      x?.fit()
      // Attached while hidden, it never told the shell a size: it does now (the same size twice is sent once).
      if (x && ready.current) flow().terminal.resize(id, x.term.cols, x.term.rows)
      if (keyboard.current) x?.term.focus()
    })
    return () => cancelAnimationFrame(r)
  }, [visible, id, keyboard])

  // Taken over: the keyboard is its from here.
  const wasLocked = useRef(locked)
  useEffect(() => {
    if (wasLocked.current && !locked && shown.current) xterm.current?.term.focus()
    wasLocked.current = locked
  }, [locked])

  const over = !replay && info && (info.state === 'ended' || info.state === 'failed')
  return (
    <div className={cn('absolute inset-0 flex flex-col bg-bg', !visible && 'invisible')} data-testid="terminal" data-id={id}
      data-state={info?.state ?? 'starting'} data-visible={visible || undefined} data-locked={locked || undefined}>
      {/* The space around it is a box of its own: xterm fits its columns to the whole width of the one it is in, padding
          too, and the last ones would sit under its scrollbar. */}
      <div className="min-h-0 flex-1 py-1.5 pl-2.5">
        <div ref={box} className="size-full overflow-hidden [&_.xterm-viewport]:!bg-transparent" data-testid="terminal-screen" />
      </div>
      {!replay && info?.state === 'starting' && (
        <div className="pointer-events-none absolute top-2 right-3 flex items-center gap-1.5 text-xs text-muted" data-testid="terminal-starting">
          <Loader2 className="size-3.5 animate-spin" />{info.machine ? `Connecting to ${info.machine}…` : 'Starting…'}
        </div>
      )}
      {over && (
        <div className={cn('flex min-h-9 flex-none flex-wrap items-center gap-x-3 gap-y-1 border-t border-border bg-surface-2 px-3 py-1.5 text-xs',
          info.state === 'failed' ? 'text-failed' : 'text-muted')} role="status" data-testid="terminal-ended">
          <span className="min-w-0 flex-1">{endedLine(info)}</span>
          {flowWords(info.details) && <span className="min-w-0 max-w-[50%] truncate font-mono text-[11px] text-faint" title={flowWords(info.details)}>{flowWords(info.details)}</span>}
          <Button variant="outline" size="sm" onClick={() => void flow().terminal.restart(id)} data-testid="terminal-again">
            <RotateCw />{info.state === 'failed' || (info.machine && info.code === 255) ? 'Try again' : 'Start again'}
          </Button>
        </div>
      )}
      {filesNote}
      {linkNote}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ the panel

/** Tabs for terminals, as the pane's strip draws them. */
export function termStrip(list: TermInfo[]): StripTab[] {
  return list.map((t) => ({
    id: t.n, name: tabName(t), icon: 'web', terminal: true, closable: true,
    ...(t.state === 'starting' ? { state: { tone: 'running' as const, word: 'Starting', pulse: true } }
      : t.state === 'failed' ? { state: { tone: 'failed' as const, word: 'Didn’t start', pulse: false } }
        : t.state === 'ended' ? { state: { tone: 'neutral' as const, word: 'Ended', pulse: false } } : {})
  }))
}

/**
 * A pane's terminals in a panel at the foot of the page: a card's below its page and its browser pane, so a page and a
 * terminal show together; the others on every other page. Tabs, "+" for another here (outside a card, "+▾" for one
 * anywhere else Flow knows: a folder on this computer, or another of the person's machines, `machines`), where the
 * shown one runs, and the height sized by its top edge as every column's width is
 * (ui/column.tsx) and remembered. The terminal button, Ctrl+` and ⌘K show and hide it (togglePanel): it shows at once,
 * and a terminal opens after if it needs one (termToShow). Hiding it, or closing its last terminal, ends nothing else. It
 * takes the keyboard when the person shows it or picks in it; coming back with a page it is already on, it leaves the
 * keyboard where it is.
 */
export function TerminalPanel({ pane, here, machines, toast }: {
  pane: string
  here: TermHere
  /** The person's other machines, for the panel outside cards (shared/terminal.ts otherMachines). */
  machines?: TermMachine[]
  toast?: (text: string, tone?: 'error' | 'info') => void
}) {
  const home = pane === HOME_PANE
  const { list, loaded } = useTerminals(pane)
  const want = asks.get(pane) ?? null
  const keyboard = useRef(want !== null)
  useEffect(() => {
    if (keyboard.current) before.set(pane, document.activeElement)
  }, [pane])
  const up = useCallback((id: string | null) => {
    keyboard.current = true
    upIn.set(pane, id)
    bump()
  }, [pane])
  // Its own height, but never so much that a smaller window has no page left above it.
  const self = useRef<HTMLElement>(null)
  const room = useRoom(self, { parent: true, tall: true })
  const height = useSizing('flow.terminals.height', TERMINALS_HEIGHT, room ?? window.innerHeight)
  // Terminals asked for and not answered yet: the panel waits for them instead of hiding as empty.
  const opening = useRef(0)
  // The page as it is now, for what runs later (a chat's list is read again every few seconds).
  const at = useRef(here)
  at.current = here
  const hide = useCallback(() => hidePanel(pane, at.current.page), [pane])
  const open = useCallback(async (where: TermWhere) => {
    opening.current++
    let r: Awaited<ReturnType<typeof openTerminal>>
    try {
      r = await openTerminal(where)
    } catch {
      r = { info: null, error: null }
    } finally {
      opening.current--
    }
    if (r.info) return up(r.info.id)
    toast?.(r.error ?? 'Flow couldn’t open a terminal.', 'error')
    if (![...infos.values()].some((i) => i.pane === pane)) hide()
  }, [toast, pane, hide, up])
  // What the person asked for when they showed it; shown with nothing to show (a reload after its last one closed),
  // it hides again.
  useEffect(() => {
    if (!loaded) return
    const a = asks.get(pane)
    if (a) {
      asks.delete(pane)
      const next = a === 'new' ? { open: at.current.start } : nextIn(pane, list, at.current)
      if ('open' in next) void open(next.open)
      else up(next.show)
      return
    }
    if (!list.length && !opening.current) hide()
  }, [loaded, want, list, open, up, hide, pane])
  const shown = list.find((t) => t.id === upIn.get(pane)) ?? list[list.length - 1] ?? null
  const { close, ask } = useCloseTerminal(useCallback((id: string) => {
    const left = list.filter((t) => t.id !== id)
    if (left.length && id === shown?.id) up(left[Math.max(0, list.findIndex((t) => t.id === id) - 1)].id)
  }, [list, shown, up]))

  const byN = (n: number) => list.find((t) => t.n === n)
  return (
    <section ref={self} className="relative flex flex-none flex-col border-t border-border bg-surface" style={{ height: height.size }} aria-label="Terminals"
      data-terminals data-testid={home ? 'terminal-panel' : 'card-terminal-panel'}>
      <SizeHandle {...height} edge="top" label="Resize the terminals" testid="terminal-panel-resize" />
      <div className="flex flex-none items-center bg-surface-2 pr-1.5 [&>[data-testid=pane-tabs]]:min-w-0 [&>[data-testid=pane-tabs]]:flex-1 [&>[data-testid=pane-tabs]]:border-b-0">
        <TabStrip tabs={termStrip(list)} active={shown?.n ?? null} onPick={(n) => up(byN(n)?.id ?? null)}
          onClose={(n) => { const t = byN(n); if (t) void close(t.id) }} onNew={() => void open(here.start)} newLabel={anotherLabel(here)} />
        <TerminalPlace info={shown} />
        {home && <PlaceMenu here={here} machines={machines ?? []} onPick={(w) => void open(w)} />}
        <button type="button" onClick={hide} aria-label="Hide the terminals" title={`Hide the terminals (${TERMINALS_KEY})`}
          className="inline-flex size-6 flex-none items-center justify-center rounded-md text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5"
          data-testid="terminal-panel-hide">
          <ChevronDown strokeWidth={1.75} />
        </button>
      </div>
      <div className="relative min-h-0 flex-1 border-t border-border">
        {list.map((t) => <TerminalView key={t.id} id={t.id} visible={t.id === shown?.id} keyboard={keyboard} />)}
        {!list.length && (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-muted"><Loader2 className="size-4 animate-spin" aria-label="Opening" /></div>
        )}
      </div>
      {ask}
    </section>
  )
}

/** The terminal button, the same everywhere: Try it's size and look, pressed while the panel it stands for shows. ⌘K
 * offers the same from App.tsx, so it carries no `data-palette` of its own (listed once). */
function TerminalButton({ shown, label, onClick, testid }: { shown: boolean; label: string; onClick: () => void; testid: string }) {
  return (
    <Button variant="outline" size="sm" onClick={onClick} aria-pressed={shown} aria-label={label}
      title={`${label} (${TERMINALS_KEY})`} data-testid={testid} data-terminal-button
      className={cn('w-7 px-0', shown && 'border-border-strong bg-surface-2 hover:bg-surface-2')}>
      <SquareTerminal strokeWidth={1.75} />
    </Button>
  )
}

/** Beside Try it in a card's header: the card's terminals, opening a first one in the card's folder if it has none. */
export function CardTerminalButton({ card, kind }: { card: string; kind: 'build' | 'review' }) {
  const shown = usePanelShown(card)
  return <TerminalButton shown={shown} label={cardLabel(shown, kind)} onClick={() => togglePanel(card, onCard(card))} testid="card-terminal-button" />
}

/** At the end of the top bar on every page that isn't a card (App.tsx): the terminals outside cards. */
export function TopTerminalButton({ here }: { here: TermHere }) {
  const { shown, label } = useOutsidePanel(here)
  return <TerminalButton shown={shown} label={label} onClick={() => togglePanel(HOME_PANE, here)} testid="terminal-button" />
}

/** The panel's "in…" menu: a terminal in one of the open chat's repositories, in the home folder, in another
 * repository Flow knows on this computer, or on another of the person's machines (its home folder there). A machine
 * that didn't answer when last asked is offered all the same and says so: the terminal tries it, and says why if it
 * still can't be reached. */
function PlaceMenu({ here, machines, onPick }: { here: TermHere; machines: TermMachine[]; onPick: (w: TermWhere) => void }) {
  // As tall as it may get, from the start: its repositories arrive after it opened, and it stays on its side.
  const { open, setOpen, toggle, menu, list } = useMenu({ want: 480, width: 256, from: 'end', prefer: 'up' })
  const { search, reading } = useRepos('', open)
  const repos = useMemo(() => {
    if (!search) return reading ? null : []
    const seen = new Set<string>()
    return [...search.recent, ...search.local].filter((x) => x.path && !seen.has(x.path) && (seen.add(x.path), true)).slice(0, 12)
  }, [search, reading])
  const others = repos?.filter((r) => !here.repos.some((h) => h.path === r.path))
  const item = 'flex h-8 w-full min-w-0 flex-none cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[13px] text-text outline-none hover:bg-hover focus-visible:bg-hover [&_svg]:size-3.5 [&_svg]:flex-none [&_svg]:text-muted'
  const repo = (path: string, name: string) => (
    <button key={path} role="menuitem" type="button" className={item} title={path} onClick={() => (setOpen(false), onPick({ kind: 'repo', repo: path }))}>
      <FolderGit2 /><span className="min-w-0 flex-1 truncate">{name}</span>
    </button>
  )
  const chat = here.repos.length + here.away.length > 0
  const heading = 'flex-none px-2 pt-1.5 pb-1 text-[11px] font-medium text-muted'
  return (
    <div {...menu} className="flex-none">
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label="New terminal in…" title="New terminal in…" onClick={toggle}
        className="inline-flex h-6 flex-none items-center gap-1 rounded-md px-1.5 text-xs text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5"
        data-testid="terminal-place">
        <Plus strokeWidth={1.75} /><ChevronDown strokeWidth={1.75} className="-ml-1 !size-3" />
      </button>
      {open && (
        <div {...list} role="menu" data-testid="terminal-place-menu"
          className="flex flex-col rounded-lg border border-border-strong bg-surface-raised p-1 shadow-[var(--shadow-raised)]">
          {chat && (
            <>
              <div className={heading}>This chat</div>
              {here.repos.map((r) => repo(r.path, r.name))}
              {here.away.map((name) => (
                <div key={name} className="flex min-h-8 flex-none items-center gap-2 px-2 py-1 text-[12px] text-muted" data-testid="terminal-place-away">
                  <span className="min-w-0 [overflow-wrap:anywhere]">{name} isn’t on this computer</span>
                </div>
              ))}
              <div className={heading}>Elsewhere</div>
            </>
          )}
          <button role="menuitem" type="button" className={item} onClick={() => (setOpen(false), onPick({ kind: 'home' }))}><House />Home folder</button>
          {!others ? (
            <div className="flex h-8 flex-none items-center gap-2 px-2 text-xs text-muted"><Loader2 className="size-3.5 animate-spin" />Repositories…</div>
          ) : others.map((r) => repo(r.path!, r.name))}
          {machines.length > 0 && (
            <>
              <div className={heading} data-testid="terminal-place-machines">Another machine</div>
              {machines.map((m) => (
                <button key={m.id} role="menuitem" type="button" className={item} title={m.reachable ? undefined : `${m.name} didn’t answer when Flow last asked`}
                  data-testid="terminal-place-machine" data-machine={m.id}
                  onClick={() => (setOpen(false), onPick({ kind: 'machine', machine: m.id }))}>
                  <Server /><span className="min-w-0 flex-1 truncate">{m.name}</span>
                  {!m.reachable && <span className="flex-none text-[11px] text-muted">not reachable</span>}
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** The panel's line for the terminal it shows: where it runs (the machine, for a card on another one), and why, when the
 * repository it was asked for is not on this computer. */
function TerminalPlace({ info }: { info: TermInfo | null }) {
  if (!info) return null
  const missing = info.missing && `${info.missing} isn’t on this computer`
  return (
    <span className="flex min-w-0 max-w-[45%] flex-none items-center gap-1.5 px-2 text-xs text-muted" data-testid="terminal-place-line" title={missing ? `${missing}, so this is your home folder` : info.folder}>
      <SquareTerminal className="size-3.5 flex-none" strokeWidth={1.75} />
      {info.machine && <span className="flex-none text-text">{info.machine}</span>}
      {info.missing && <span className="min-w-0 truncate" data-testid="terminal-missing">{missing}</span>}
      <span className={cn('truncate font-mono text-[11px]', info.missing ? 'flex-none' : 'min-w-0')}>{info.folder || '…'}</span>
    </span>
  )
}
