// A command-line test as the terminal session it was (shared/session.ts; recorded by `flow rec`, lib/flowcast.py): a
// dark terminal window with each command after its prompt, in the order run. At rest it is plain text, the prompt
// lines and nothing else: no terminal is made, no recording fetched and no font waited on, so a page of them costs what
// a page of text does. Watch makes the app's own xterm (as Terminal.tsx draws a shell), read-only, in its turn as every
// heavy thing on a page is made (ui/near.tsx), and plays the session: each command typed out, then its output with its
// real timing, long pauses shortened; at the end the whole session stays, with Replay. Before and After are a toggle
// over the same terminal. How each command ended and how long it took are a quiet line under the window, never printed
// into it. A tile shows the window at rest, nothing to press.
import '@xterm/xterm/css/xterm.css'
import { Terminal as XTerm } from '@xterm/xterm'
import { Pause, Play, RotateCcw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { parseCast, type Cast } from '../../../../../shared/cast'
import type { PageCastFile } from '../../../../../shared/page'
import { commandLines, failedExit, playedOf, runFacts, sessionSize, sessionTimeline, type Played, type RunCommand, type TerminalRun } from '../../../../../shared/session'
import { termTheme } from '../../../../../shared/terminal'
import { fileUrl } from '../../../api'
import { cn } from '../../../ui/cn'
import { useNear } from '../../../ui/near'
import { monoFont } from '../../Terminal'
import { useTermLinks } from '../../TermLinks'

// Each recording is fetched and read once, however many terminals show it, until a retest writes it again (`seen`,
// when its check was seen). One that could not be read is not kept: the next Watch tries again.
const loaded = new Map<string, Promise<Cast | null>>()
const castKey = (task: string, file: PageCastFile) => `${fileUrl(task, file.src, file.seen)}#${file.seen ?? ''}#${file.duration}#${file.exit}`
function loadCast(task: string, file: PageCastFile): Promise<Cast | null> {
  const url = fileUrl(task, file.src, file.seen)
  const key = castKey(task, file)
  const had = loaded.get(key)
  if (had) return had
  if (loaded.size > 200) loaded.clear()
  const p = fetch(url).then((r) => (r.ok ? r.text() : '')).then((t) => (t ? parseCast(t) : null)).catch(() => null)
  loaded.set(key, p)
  void p.then((c) => c === null && loaded.get(key) === p && loaded.delete(key))
  return p
}

/** The recordings of some commands, once `on` (played): each parsed, or null for a command written down or a recording
 * that could not be read; undefined until they are all in. Nothing is fetched before. */
function useCasts(task: string, cmds: RunCommand[], on: boolean): (Cast | null)[] | undefined {
  const key = cmds.map((c) => (c.cast ? castKey(task, c.cast) : '-')).join('|')
  const [got, setGot] = useState<{ key: string; casts: (Cast | null)[] } | null>(null)
  useEffect(() => {
    if (!on) return
    let alive = true
    void Promise.all(cmds.map((c) => (c.cast ? loadCast(task, c.cast) : Promise.resolve(null)))).then((casts) => alive && setGot({ key, casts }))
    return () => void (alive = false)
  }, [on, key]) // eslint-disable-line react-hooks/exhaustive-deps
  return got?.key === key ? got.casts : undefined
}

/** The terminal's colours: its own dark surface in both themes, the dark ANSI palette, and no scrollbar (its faint lines
 * would draw a box around the text). */
function theme() {
  const css = getComputedStyle(document.documentElement)
  const v = (name: string, dflt: string) => css.getPropertyValue(name).trim() || dflt
  const bg = v('--term-bg', '#18181b')
  return { ...termTheme({ bg, text: v('--term-text', '#e4e4e7'), muted: 'transparent', selection: 'rgba(96,165,250,0.35)', dark: true }),
    scrollbarSliderHoverBackground: 'transparent', scrollbarSliderActiveBackground: 'transparent' }
}

const fontsReady = () => {
  const font = monoFont().split(',')[0].trim()
  return Promise.race([document.fonts.load(`12px ${font}`), new Promise((r) => setTimeout(r, 1500))]).catch(() => {})
}

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

type Mode = 'rest' | 'playing' | 'paused' | 'ended'

/** The xterm a played session draws into: made once its recordings are in, fitted to its column (scaled down, never
 * cut, when the session is wider), and playing the session from the start each time `n` counts up; `whole` writes it
 * all at once. It never takes the keyboard: the keys stay with the page (the arrows between items, Esc). */
function Screen({ task, parts, n, whole, playing, onEnd }: { task: string; parts: Played[]; n: number; whole: boolean; playing: boolean; onEnd: (n: number) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const outer = useRef<HTMLDivElement>(null)
  // A link in what the command printed goes where one in the card's terminal does.
  const { attach: linkUp, note: linkNote } = useTermLinks(task)
  const term = useRef<XTerm | null>(null)
  const [open, setOpen] = useState(false)
  const [fit, setFit] = useState<{ w: number; h: number; scale: number } | null>(null)
  // The lines written so far: the window shows those, and grows as the session goes on, as a terminal fills.
  const [used, setUsed] = useState(1)
  const dims = useMemo(() => sessionSize(parts), [parts])
  const timeline = useMemo(() => sessionTimeline(parts, !whole), [parts, whole])
  const end = useRef(onEnd)
  end.current = onEnd
  useEffect(() => {
    const el = box.current
    if (!el) return
    let alive = true
    const t = new XTerm({
      cols: dims.cols, rows: dims.rows, fontFamily: monoFont(), fontSize: 12, lineHeight: 1.25, disableStdin: true, cursorBlink: false,
      cursorStyle: 'block', cursorInactiveStyle: 'block', scrollback: 1000, theme: theme(), allowTransparency: false, drawBoldTextInBrightColors: false
    })
    // Never the keyboard's: it is a recording, nothing types into it.
    t.attachCustomKeyEventHandler(() => false)
    linkUp(t)
    const wrote = t.onWriteParsed(() => alive && setUsed(Math.min(dims.rows, t.buffer.active.baseY + t.buffer.active.cursorY + 1)))
    const measure = () => {
      const screen = el.querySelector<HTMLElement>('.xterm-screen')
      const room = outer.current?.clientWidth ?? 0
      if (!alive || !screen || !screen.offsetWidth || !room) return
      setFit({ w: screen.offsetWidth, h: screen.offsetHeight, scale: Math.min(1, room / screen.offsetWidth) })
    }
    const ro = new ResizeObserver(measure)
    void fontsReady().then(() => {
      if (!alive) return
      t.open(el)
      // xterm focuses its hidden input on every click; read-only, it is not where the person types (ui/escape.ts
      // typingIn), so the page's keys still work after a terminal is clicked.
      if (t.textarea) {
        t.textarea.readOnly = true
        t.textarea.tabIndex = -1
      }
      term.current = t
      requestAnimationFrame(measure)
      if (outer.current) ro.observe(outer.current)
      const screen = el.querySelector('.xterm-screen')
      if (screen) ro.observe(screen)
      setOpen(true)
    })
    const scheme = matchMedia('(prefers-color-scheme: dark)')
    const recolor = () => (t.options.theme = theme())
    scheme.addEventListener('change', recolor)
    return () => {
      alive = false
      ro.disconnect()
      wrote.dispose()
      scheme.removeEventListener('change', recolor)
      t.dispose()
      term.current = null
      setOpen(false)
    }
  }, [dims, linkUp])
  // Where the playing has got to: the next event, and the seconds played.
  const at = useRef({ i: 0, s: 0 })
  useEffect(() => {
    const t = term.current
    if (!open || !t) return
    t.reset()
    setUsed(1)
    box.current?.removeAttribute('data-ended')
    at.current = { i: 0, s: 0 }
    if (!whole) return
    t.write(timeline.map((e) => e.data).join(''), () => {
      at.current.i = timeline.length
      box.current?.setAttribute('data-ended', 'true')
      end.current(n)
    })
  }, [n, open, whole, timeline])
  useEffect(() => {
    const t = term.current
    if (whole || !playing || !open || !t) return
    const from = performance.now() - at.current.s * 1000
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = () => {
      const now = (performance.now() - from) / 1000
      let chunk = ''
      while (at.current.i < timeline.length && timeline[at.current.i].t <= now) chunk += timeline[at.current.i++].data
      if (chunk) t.write(chunk)
      at.current.s = now
      if (at.current.i >= timeline.length) {
        box.current?.setAttribute('data-ended', 'true')
        end.current(n)
        return
      }
      timer = setTimeout(tick, Math.max(0, (timeline[at.current.i].t - now) * 1000))
    }
    tick()
    return () => {
      clearTimeout(timer)
      at.current.s = Math.min((performance.now() - from) / 1000, timeline[at.current.i]?.t ?? Infinity)
    }
  }, [n, playing, open, whole, timeline])
  return (
    <div ref={outer} className="min-w-0 overflow-hidden" style={fit ? { height: Math.ceil((fit.h / dims.rows) * used * fit.scale) } : undefined}>
      {/* Hidden until it is fitted to its column, so an unscaled screen never flashes past its edge. */}
      <div style={fit ? { width: fit.w, transform: `scale(${fit.scale})`, transformOrigin: 'top left' } : { visibility: 'hidden', height: 0 }}>
        <div ref={box} className="cast-screen" data-testid="terminal-screen" data-ready={open || undefined} data-fitted={fit ? 'true' : undefined} />
      </div>
      {linkNote}
    </div>
  )
}

/** The prompt lines of some commands, as plain text: what the terminal shows at rest, and in a tile. */
function Commands({ cmds, className }: { cmds: RunCommand[]; className?: string }) {
  return (
    <div className={cn('min-w-0 font-mono text-term-text', className)} data-testid="terminal-commands">
      {cmds.map((c, i) => (
        <div key={i} data-testid="terminal-command">
          {commandLines(c.command).map((l, j) => (
            <div key={j} className="whitespace-pre-wrap [overflow-wrap:anywhere]"><span className="select-none text-term-muted">{l.prompt} </span>{l.text}</div>
          ))}
        </div>
      ))}
    </div>
  )
}

/** A session played: the prompt lines while its recordings load and until its screen's turn comes, then the screen.
 * The screen is the heavy part (an xterm, its font, its letters measured), so it is made as every heavy thing on a page
 * is (ui/near.tsx): near the part in view, one at a time, each in a slice of its own, after the click's frame has shown
 * Pause; a terminal at rest is text and never waits for a turn. */
function NearScreen({ cmds, parts, children }: { cmds: RunCommand[]; parts: Played[] | null; children: (parts: Played[]) => ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const near = useNear(box)
  return (
    <div ref={box} className="px-3 py-2" data-near={near ? 'drawn' : 'waiting'}>
      {near && parts ? children(parts) : <Commands cmds={cmds} />}
    </div>
  )
}

export const BAR_BUTTON = 'inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 font-sans text-[12px] text-term-muted outline-none transition-colors duration-150 hover:bg-white/10 hover:text-term-text focus-visible:ring-2 focus-visible:ring-white/40 [&_svg]:size-3.5'

/** The terminal's title bar: three quiet dots, then its controls. */
function Bar({ children }: { children?: ReactNode }) {
  return (
    <div className="flex h-7 flex-none items-center gap-1 border-b border-white/[0.06] bg-term-bar px-2.5" data-testid="terminal-bar">
      <span className="flex flex-none gap-1.5 pr-1" aria-hidden>{[0, 1, 2].map((i) => <span key={i} className="size-2 rounded-full bg-white/15" />)}</span>
      <span className="flex-1" />
      {children}
    </div>
  )
}

/** A press for the bar, and what came of it, under the terminal. */
export interface Again {
  press: ReactNode
  said: ReactNode
}

/**
 * The commands one test ran, as one terminal (shared/session.ts TerminalRun). `cell`: the window at rest filling its
 * box, nothing to press (a tile is a button of its own). `full`: Watch, Pause and Watch again, Before and After, and the quiet
 * line of facts under it; Space or Enter on the focused terminal plays and pauses. `autoPlay`: playing from the start,
 * for a session opened to be watched (a checklist's line, Checklist.tsx). `again`: running the test itself again, live,
 * from the bar, beside playing its recording (RunReplay.tsx).
 */
export function TerminalRunView(props: { task: string; run: TerminalRun; size: 'cell' | 'full'; className?: string; autoPlay?: boolean; again?: Again }) {
  // The same session however often the page around it is drawn again (a poll gives new objects for the same frames),
  // so playing goes on; another session (a retest wrote other commands) starts at rest.
  const run = useMemo(() => props.run, [props.run.key]) // eslint-disable-line react-hooks/exhaustive-deps
  return <RunView key={run.key} {...props} run={run} />
}

function RunView({ task, run, size, className, autoPlay = false, again }: { task: string; run: TerminalRun; size: 'cell' | 'full'; className?: string; autoPlay?: boolean; again?: Again }) {
  const [side, setSide] = useState<'after' | 'before'>('after')
  const [p, setP] = useState<{ mode: Mode; n: number; whole: boolean }>(() => (autoPlay && size === 'full' ? { mode: 'playing', n: 1, whole: reducedMotion() } : { mode: 'rest', n: 0, whole: false }))
  const cmds = useMemo(() => (side === 'before' && run.before ? run.before : run.after), [run, side])
  const casts = useCasts(task, cmds, p.mode !== 'rest')
  const parts = useMemo(() => (casts ? cmds.map((c, i) => playedOf(c, casts[i])) : null), [cmds, casts])
  const unread = Boolean(casts && cmds.some((c, i) => c.cast && !casts[i]))
  if (size === 'cell') {
    return (
      <div className={cn('flex size-full min-w-0 flex-col overflow-hidden bg-term text-[11px] leading-[16px]', className)} data-testid="terminal" data-size="cell">
        <Bar />
        <Commands cmds={run.after} className="px-2.5 py-1.5" />
      </div>
    )
  }
  // Watch: shown at once (the button is Pause from this frame); the recordings load and the terminal opens behind it.
  const start = (whole = reducedMotion()) => setP((x) => ({ mode: 'playing', n: x.n + 1, whole }))
  const toggle = () => (p.mode === 'rest' || p.mode === 'ended' ? start() : setP((x) => ({ ...x, mode: x.mode === 'playing' ? 'paused' : 'playing' })))
  // The other side over the same terminal: once it has been played, shown whole at once, to compare; Watch again plays it.
  const choose = (s: 'after' | 'before') => {
    if (s === side) return
    setSide(s)
    if (p.mode !== 'rest') start(true)
  }
  const onEnd = (n: number) => setP((x) => (x.n === n && x.mode !== 'rest' ? { ...x, mode: 'ended' } : x))
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const own = e.target === e.currentTarget || (e.target instanceof HTMLElement && e.target.classList.contains('xterm-helper-textarea'))
    if (!own || (e.key !== ' ' && e.key !== 'Enter') || e.metaKey || e.ctrlKey || e.altKey) return
    e.preventDefault()
    toggle()
  }
  const facts = runFacts(cmds)
  const label = p.mode === 'playing' ? 'Pause' : p.mode === 'paused' ? 'Resume' : p.mode === 'ended' ? 'Watch again' : 'Watch'
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <div role="group" aria-label={`Terminal: ${cmds.map((c) => c.command).join(', ')}`} tabIndex={0} onKeyDown={keys}
        className="flex min-w-0 flex-col overflow-hidden rounded-[10px] border border-term-border bg-term text-[12px] leading-[15px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        data-testid="terminal" data-size="full" data-state={p.mode} data-side={side} data-pair={run.before ? 'true' : undefined}>
        <Bar>
          {run.before && (
            <span className="mr-1 flex rounded-md bg-white/[0.06] p-0.5" role="group" aria-label="Before or after the change">
              {(['before', 'after'] as const).map((s) => (
                <button key={s} type="button" aria-pressed={side === s} onClick={() => choose(s)} data-testid="terminal-side" data-side={s}
                  className={cn(BAR_BUTTON, 'h-5 px-1.5 text-[11px]', side === s && 'bg-white/[0.12] text-term-text')}>{s === 'before' ? run.beforeLabel : 'After'}</button>
              ))}
            </span>
          )}
          {again?.press}
          <button type="button" onClick={toggle} className={BAR_BUTTON} data-testid="terminal-play" data-playing={p.mode === 'playing' || undefined}
            aria-label={`${p.mode === 'ended' ? 'Watch' : label} the recording of ${cmds.length > 1 ? 'the commands' : 'the command'}${p.mode === 'ended' ? ' again' : ''}`}>
            {p.mode === 'playing' ? <Pause aria-hidden /> : p.mode === 'ended' ? <RotateCcw aria-hidden /> : <Play aria-hidden />}{label}
          </button>
        </Bar>
        {/* At rest: the prompt lines, as text; a click on them plays. */}
        {p.mode === 'rest'
          ? <div className="cursor-pointer px-3 py-2" onClick={() => start()}><Commands cmds={cmds} /></div>
          : <NearScreen cmds={cmds} parts={parts}>{(ps) => <Screen task={task} parts={ps} n={p.n} whole={p.whole} playing={p.mode === 'playing'} onEnd={onEnd} />}</NearScreen>}
      </div>
      <span className="sr-only" aria-live="polite">{p.mode === 'ended' ? 'Played to the end' : p.mode === 'playing' ? 'Playing' : p.mode === 'paused' ? 'Paused' : ''}</span>
      {again?.said}
      {(facts || unread) && (
        <div className={cn('px-0.5 text-[12px]', cmds.some(failedExit) ? 'text-text' : 'text-muted')} data-testid="terminal-facts">
          {[run.before && side === 'before' ? run.beforeLabel : '', facts, unread ? 'Flow couldn’t read this recording.' : ''].filter(Boolean).join(' · ')}
        </div>
      )}
    </div>
  )
}
