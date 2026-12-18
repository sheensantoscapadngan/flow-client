// Terminals inside the app (design.md, "Terminals"): a real shell per tab, drawn by xterm.js. The shells live in the
// main process (main/terminals.ts, one lib/flowpty.py each), so this only shows them: a view attaches to its terminal
// for the output kept so far, then follows it. Closing a card, switching tabs or reloading the window never ends one.
// A card's terminals are tabs of its pane (BrowserPane.tsx, "New terminal"); the others are in the panel at the foot
// of the window (TerminalPanel, Ctrl+`), opened in the home folder or one of the repositories Flow knows.
import '@xterm/xterm/css/xterm.css'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal as XTerm, type ITheme } from '@xterm/xterm'
import { ChevronDown, FolderGit2, House, Loader2, Plus, RotateCw, SquareTerminal } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  closeQuestion, endedLine, HOME_PANE, keepOpened, termTheme, termTitle, toTermInfos, type TermInfo, type TermWhere
} from '../../../shared/terminal'
import type { Repo } from '../../../shared/repos'
import { flow } from '../api'
import { OS } from '../os'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { Confirm } from '../ui/confirm'
import { useMenu } from '../ui/menu'
import { TabStrip, type StripTab } from './PaneTabs'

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
    if ('closed' in s) infos.delete(s.id)
    else infos.set(s.id, s)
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
function themeNow(): ITheme {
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

const monoFont = () => getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'ui-monospace, Menlo, monospace'

// ------------------------------------------------------------------------------------------------ one terminal

/**
 * One terminal, drawn. Stays mounted while its tab is hidden (the shell keeps running either way); fitted to its box
 * whenever that changes size, and the shell told the new size. The keyboard is the terminal's while it has focus: only
 * Ctrl+` (the terminals' own key), ⌘ shortcuts on a Mac, and Ctrl with a digit or a comma on Linux reach the app.
 */
export function TerminalView({ id, visible }: { id: string; visible: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const xterm = useRef<{ term: XTerm; fit: () => void } | null>(null)
  const info = useTerminal(id)
  const shown = useRef(visible)
  shown.current = visible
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
    // Links open in the person's browser, with ⌘ (Ctrl on Linux) held, so a click in the terminal still selects.
    term.loadAddon(new WebLinksAddon((e, uri) => {
      if (OS === 'mac' ? e.metaKey : e.ctrlKey) void flow().app.external(uri)
    }))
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
        } else void navigator.clipboard.readText().then((t) => t && term.paste(t), () => {})
        return false
      }
      if (OS !== 'mac' && e.ctrlKey && !e.shiftKey && !e.altKey && /^(Digit\d|Comma)$/.test(e.code)) return false
      // Everything else is the shell's: the app's own keys (J, K, A, Esc, Ctrl+K on Linux) must not act on it too.
      e.stopPropagation()
      return true
    })
    term.onData((d) => flow().terminal.input(id, d))
    term.onBinary((d) => flow().terminal.input(id, Uint8Array.from(d, (c) => c.charCodeAt(0) & 0xff)))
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
        if (a.data.length) term.write(a.data)
        end = a.end
      }
      attached = true
      ready.current = true
      for (const d of queued.splice(0)) write(d)
      // A hidden one is not fitted (its size is xterm's 80×24, not the box's): the shell keeps the size it started at
      // until it is shown and fitted.
      if (shown.current) {
        flow().terminal.resize(id, term.cols, term.rows)
        term.focus()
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
      ro.disconnect()
      scheme.removeEventListener('change', recolor)
      xterm.current = null
      term.dispose()
    }
  }, [id])

  // Shown again: fitted to the box as it is now, and the keyboard.
  useEffect(() => {
    if (!visible) return
    const r = requestAnimationFrame(() => {
      const x = xterm.current
      x?.fit()
      // Attached while hidden, it never told the shell a size: it does now (the same size twice is sent once).
      if (x && ready.current) flow().terminal.resize(id, x.term.cols, x.term.rows)
      x?.term.focus()
    })
    return () => cancelAnimationFrame(r)
  }, [visible, id])

  const over = info && (info.state === 'ended' || info.state === 'failed')
  return (
    <div className={cn('absolute inset-0 flex flex-col bg-bg', !visible && 'invisible')} data-testid="terminal" data-id={id}
      data-state={info?.state ?? 'starting'} data-visible={visible || undefined}>
      <div ref={box} className="min-h-0 flex-1 overflow-hidden py-1.5 pl-2.5 [&_.xterm-viewport]:!bg-transparent" data-testid="terminal-screen" />
      {info?.state === 'starting' && (
        <div className="pointer-events-none absolute top-2 right-3 flex items-center gap-1.5 text-xs text-muted" data-testid="terminal-starting">
          <Loader2 className="size-3.5 animate-spin" />{info.machine ? `Connecting to ${info.machine}…` : 'Starting…'}
        </div>
      )}
      {over && (
        <div className={cn('flex min-h-9 flex-none flex-wrap items-center gap-x-3 gap-y-1 border-t border-border bg-surface-2 px-3 py-1.5 text-xs',
          info.state === 'failed' ? 'text-failed' : 'text-muted')} role="status" data-testid="terminal-ended">
          <span className="min-w-0 flex-1">{endedLine(info)}</span>
          {info.details && <span className="min-w-0 max-w-[50%] truncate font-mono text-[11px] text-faint" title={info.details}>{info.details}</span>}
          <Button variant="outline" size="sm" onClick={() => void flow().terminal.restart(id)} data-testid="terminal-again">
            <RotateCw />{info.state === 'failed' || (info.machine && info.code === 255) ? 'Try again' : 'Start again'}
          </Button>
        </div>
      )}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ the panel

const PANEL_KEY = 'flow.terminals.height'
const panelHeight = () => {
  try {
    return Math.max(160, Number(localStorage.getItem(PANEL_KEY)) || 300)
  } catch {
    return 300
  }
}

/** Tabs for terminals, as the pane's strip draws them. */
export function termStrip(list: TermInfo[]): StripTab[] {
  return list.map((t) => ({
    id: t.n, name: termTitle(t.n), icon: 'web', terminal: true, closable: true,
    ...(t.state === 'starting' ? { state: { tone: 'running' as const, word: 'Starting', pulse: true } }
      : t.state === 'failed' ? { state: { tone: 'failed' as const, word: 'Didn’t start', pulse: false } }
        : t.state === 'ended' ? { state: { tone: 'neutral' as const, word: 'Ended', pulse: false } } : {})
  }))
}

/**
 * The terminals outside any card, at the foot of the window: tabs, "+" for the home folder or a repository Flow knows,
 * and the panel's height dragged from its top edge. Ctrl+` (App.tsx) shows and hides it; hiding ends nothing.
 */
export function TerminalPanel({ onHide, toast }: { onHide: () => void; toast?: (text: string, tone?: 'error' | 'info') => void }) {
  const { list } = useTerminals(HOME_PANE)
  const [active, setActive] = useState<string | null>(null)
  const [height, setHeight] = useState(panelHeight)
  const opening = useRef(false)
  const open = useCallback(async (where: TermWhere) => {
    const r = await openTerminal(where)
    if (r.info) setActive(r.info.id)
    else if (r.error) toast?.(r.error, 'error')
  }, [toast])
  // Opened with nothing in it: a terminal in the home folder straight away.
  useEffect(() => {
    if (opening.current) return
    opening.current = true
    void flow().terminal.list(HOME_PANE).then((l) => (l.length ? setActive((a) => a ?? l[0].id) : open({ kind: 'home' })))
  }, [open])
  const shown = list.find((t) => t.id === active) ?? list[list.length - 1] ?? null
  const { close, ask } = useCloseTerminal(useCallback((id: string) => {
    const left = list.filter((t) => t.id !== id)
    if (!left.length) onHide()
    else if (id === shown?.id) setActive(left[Math.max(0, list.findIndex((t) => t.id === id) - 1)].id)
  }, [list, shown, onHide]))

  const drag = (e: React.PointerEvent) => {
    const start = e.clientY
    const was = height
    const move = (ev: PointerEvent) => setHeight(Math.max(140, Math.min(window.innerHeight - 160, was + start - ev.clientY)))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setHeight((h) => {
        try {
          localStorage.setItem(PANEL_KEY, String(Math.round(h)))
        } catch {
          // storage off: the height is kept for this window only
        }
        return h
      })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const byN = (n: number) => list.find((t) => t.n === n)
  return (
    <section className="relative flex flex-none flex-col border-t border-border bg-surface" style={{ height }} aria-label="Terminals" data-testid="terminal-panel">
      <div className="absolute -top-1 right-0 left-0 z-10 h-2 cursor-row-resize" onPointerDown={drag} aria-hidden data-testid="terminal-panel-resize" />
      <div className="flex flex-none items-center bg-surface-2 pr-1.5 [&>[data-testid=pane-tabs]]:min-w-0 [&>[data-testid=pane-tabs]]:flex-1 [&>[data-testid=pane-tabs]]:border-b-0">
        <TabStrip tabs={termStrip(list)} active={shown?.n ?? null} onPick={(n) => setActive(byN(n)?.id ?? null)}
          onClose={(n) => { const t = byN(n); if (t) void close(t.id) }} onNew={() => void open({ kind: 'home' })} />
        <PlaceMenu onPick={(w) => void open(w)} />
        <button type="button" onClick={onHide} aria-label="Hide the terminals" title={`Hide the terminals (${OS === 'mac' ? '⌃`' : 'Ctrl+`'})`}
          className="inline-flex size-6 flex-none items-center justify-center rounded-md text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5"
          data-testid="terminal-panel-hide">
          <ChevronDown strokeWidth={1.75} />
        </button>
      </div>
      <div className="relative min-h-0 flex-1 border-t border-border">
        {list.map((t) => <TerminalView key={t.id} id={t.id} visible={t.id === shown?.id} />)}
        {!list.length && (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-muted"><Loader2 className="size-4 animate-spin" aria-label="Opening" /></div>
        )}
      </div>
      {ask}
    </section>
  )
}

/** The panel's "in…" menu: a terminal in the home folder, or in one of the repositories Flow knows on this computer. */
function PlaceMenu({ onPick }: { onPick: (w: TermWhere) => void }) {
  const { open, setOpen, toggle, menu } = useMenu()
  const [repos, setRepos] = useState<Repo[] | null>(null)
  useEffect(() => {
    if (!open || repos) return
    void flow().repos('').then((r) => {
      const all = r.ok && r.value ? [...r.value.recent, ...r.value.local] : []
      const seen = new Set<string>()
      setRepos(all.filter((x) => x.path && !seen.has(x.path) && (seen.add(x.path), true)).slice(0, 12))
    }, () => setRepos([]))
  }, [open, repos])
  const item = 'flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[13px] text-text outline-none hover:bg-hover focus-visible:bg-hover [&_svg]:size-3.5 [&_svg]:flex-none [&_svg]:text-muted'
  return (
    <div {...menu} className="relative flex-none">
      <button type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-label="New terminal in…" title="New terminal in…"
        className="inline-flex h-6 flex-none items-center gap-1 rounded-md px-1.5 text-xs text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5"
        data-testid="terminal-place">
        <Plus strokeWidth={1.75} /><ChevronDown strokeWidth={1.75} className="-ml-1 !size-3" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 bottom-[calc(100%+4px)] z-30 w-64 rounded-lg border border-border-strong bg-surface-raised p-1 shadow-[var(--shadow-raised)]" data-testid="terminal-place-menu">
          <button role="menuitem" type="button" className={item} onClick={() => (setOpen(false), onPick({ kind: 'home' }))}><House />Home folder</button>
          {repos == null ? (
            <div className="flex h-8 items-center gap-2 px-2 text-xs text-muted"><Loader2 className="size-3.5 animate-spin" />Repositories…</div>
          ) : repos.map((r) => (
            <button key={r.path} role="menuitem" type="button" className={item} title={r.path ?? undefined}
              onClick={() => (setOpen(false), onPick({ kind: 'repo', repo: r.path! }))}>
              <FolderGit2 /><span className="min-w-0 flex-1 truncate">{r.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** The pane toolbar's line for a terminal tab: where it runs. */
export function TerminalPlace({ info }: { info: TermInfo | null }) {
  if (!info) return null
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5 px-1.5 text-xs text-muted" data-testid="terminal-place-line" title={info.folder}>
      <SquareTerminal className="size-3.5 flex-none" strokeWidth={1.75} />
      {info.machine && <span className="flex-none text-text">{info.machine}</span>}
      <span className="min-w-0 truncate font-mono text-[11px]">{info.folder || '…'}</span>
    </span>
  )
}
