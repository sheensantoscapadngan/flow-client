// A command-line test as it really ran (a frame of kind `cast`, shared/page.ts; recorded by `flow rec`,
// lib/flowcast.py): its terminal drawn by the app's own xterm (as Terminal.tsx draws a shell), read-only. It shows the
// last screen at once; in the pane it plays from the start, with long pauses shortened, and pauses and replays. A
// recording with its base branch's twin shows the two side by side, Before and After, played together.
import '@xterm/xterm/css/xterm.css'
import { Terminal as XTerm } from '@xterm/xterm'
import { Pause, Play, RotateCcw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { castOutput, castSize, castTime, CUT_WORDS, parseCast, shortenPauses, type Cast } from '../../../../../shared/cast'
import { beforeLabel, type PageCastFile, type PageFrame } from '../../../../../shared/page'
import { fileUrl } from '../../../api'
import { Button } from '../../../ui/button'
import { cn } from '../../../ui/cn'
import { monoFont, themeNow } from '../../Terminal'
import { useTermLinks } from '../../TermLinks'

// Each recording is fetched and read once, however many frames show it (a tile and the pane), until a retest writes it
// again (`seen`, when its check was seen). One that could not be read is not kept: the next frame to show it, or the
// same frame shown again, tries again.
const loaded = new Map<string, Promise<Cast | null>>()
function loadCast(task: string, file: PageCastFile): Promise<Cast | null> {
  const url = fileUrl(task, file.src, file.seen)
  const key = `${url}#${file.seen ?? ''}#${file.duration}#${file.exit}`
  const had = loaded.get(key)
  if (had) return had
  if (loaded.size > 200) loaded.clear()
  const p = fetch(url).then((r) => (r.ok ? r.text() : '')).then((t) => (t ? parseCast(t) : null)).catch(() => null)
  loaded.set(key, p)
  void p.then((c) => c === null && loaded.get(key) === p && loaded.delete(key))
  return p
}

function useCast(task: string, file: PageCastFile): Cast | null | undefined {
  const [cast, setCast] = useState<Cast | null | undefined>(undefined)
  useEffect(() => {
    let alive = true
    setCast(undefined)
    void loadCast(task, file).then((c) => alive && setCast(c))
    return () => void (alive = false)
  }, [task, file.src, file.seen, file.duration, file.exit]) // eslint-disable-line react-hooks/exhaustive-deps
  return cast
}

/** The look of the page's own frames: their background, light or dark as the window is now. */
// The terminal's background is its column's, and it has no scrollbar: a recording has nothing to scroll, and the
// slider's faint lines would draw a box around the text.
function theme() {
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--surface-2').trim()
  return { ...themeNow(), ...(bg ? { background: bg, cursorAccent: bg } : {}), scrollbarSliderBackground: 'transparent',
    scrollbarSliderHoverBackground: 'transparent', scrollbarSliderActiveBackground: 'transparent' }
}

const fontsReady = () => {
  const font = monoFont().split(',')[0].trim()
  return Promise.race([document.fonts.load(`12px ${font}`), new Promise((r) => setTimeout(r, 1500))]).catch(() => {})
}

/** Playing, shared by the screens of one frame: `run` counts each start from the beginning (0: never started, so the
 * last screen shows), `playing` whether time moves. */
interface Run { run: number; playing: boolean }

/** One terminal: the last screen at once, then, once played, the recording from the start. It never takes the
 * keyboard: a recording is read-only, and the keys stay with the page (the arrows between items, Esc). */
function Screen({ task, cast, size, run, onEnd }: { task: string; cast: Cast; size: 'cell' | 'full'; run: Run; onEnd: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  // A link in what the command printed goes where one in the card's terminal does.
  const { attach: linkUp, note: linkNote } = useTermLinks(task)
  const outer = useRef<HTMLDivElement>(null)
  const term = useRef<XTerm | null>(null)
  // The terminal is open on the page (after the fonts load): until then there is nothing to play into.
  const [open, setOpen] = useState(false)
  const [fit, setFit] = useState<{ w: number; h: number; scale: number } | null>(null)
  const { cols, rows } = useMemo(() => castSize(cast), [cast])
  const timeline = useMemo(() => shortenPauses(cast.events, cast.idle), [cast])
  const end = useRef(onEnd)
  end.current = onEnd
  const started = useRef(run.run)
  started.current = run.run
  useEffect(() => {
    const el = box.current
    if (!el) return
    let alive = true
    const t = new XTerm({
      cols, rows, fontFamily: monoFont(), fontSize: 12, lineHeight: 1.2, disableStdin: true, cursorBlink: false,
      cursorInactiveStyle: 'none', scrollback: 0, theme: theme(), allowTransparency: false, drawBoldTextInBrightColors: false
    })
    // Never the keyboard's: it is a recording, nothing types into it.
    t.attachCustomKeyEventHandler(() => false)
    linkUp(t)
    const measure = () => {
      const screen = el.querySelector<HTMLElement>('.xterm-screen')
      const room = outer.current?.clientWidth ?? 0
      // The scaled box holds the screen and its padding (border-box: its width includes the padding), so both are
      // fitted together and the end of the longest line is never cut at the column's edge.
      const padded = el.parentElement
      const pad = padded ? parseFloat(getComputedStyle(padded).paddingLeft) + parseFloat(getComputedStyle(padded).paddingRight) : 0
      if (!alive || !screen || !screen.offsetWidth || !room) return
      const scale = Math.min(1, room / (screen.offsetWidth + pad))
      // A tile keeps its words legible and shows the start of each line; the pane shows the whole width.
      setFit({ w: screen.offsetWidth + pad, h: screen.offsetHeight, scale: size === 'cell' ? Math.max(0.6, scale) : scale })
    }
    const ro = new ResizeObserver(measure)
    void fontsReady().then(() => {
      if (!alive) return
      t.open(el)
      // xterm focuses its hidden input on every click; read-only, it is not where the person types (ui/escape.ts
      // typingIn), so the page's keys still work after a recording is clicked.
      if (t.textarea) {
        t.textarea.readOnly = true
        t.textarea.tabIndex = -1
      }
      term.current = t
      // The last screen, unless playing has already started (Play pressed while it loaded): it plays from the start.
      if (started.current) el.dataset.ready = 'true'
      else t.write(castOutput(cast), () => alive && (el.dataset.ready = 'true'))
      requestAnimationFrame(measure)
      // The screen's own size too: one opened while its column was hidden is measured once xterm lays it out.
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
      scheme.removeEventListener('change', recolor)
      t.dispose()
      term.current = null
      setOpen(false)
    }
  }, [cast, cols, rows, size, linkUp])
  // Where the playing has got to: the next event, and the seconds played.
  const at = useRef({ i: 0, s: 0 })
  useEffect(() => {
    if (!run.run || !open) return
    term.current?.reset()
    box.current?.removeAttribute('data-ended')
    at.current = { i: 0, s: 0 }
  }, [run.run, open])
  useEffect(() => {
    const t = term.current
    if (!run.run || !run.playing || !open || !t) return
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
        end.current()
        return
      }
      timer = setTimeout(tick, Math.max(0, (timeline[at.current.i].t - now) * 1000))
    }
    tick()
    return () => {
      clearTimeout(timer)
      at.current.s = Math.min((performance.now() - from) / 1000, timeline[at.current.i]?.t ?? Infinity)
    }
  }, [run.run, run.playing, timeline, open])
  return (
    <div ref={outer} className={cn('min-w-0 overflow-hidden', size === 'cell' && 'pointer-events-none min-h-0 flex-1')} style={size === 'full' && fit ? { height: Math.ceil(fit.h * fit.scale) + 12 } : undefined}>
      {/* Hidden until it is fitted to its column, so an unscaled screen never flashes past its edge. */}
      <div className="px-2 py-1.5" style={fit ? { width: fit.w, transform: `scale(${fit.scale})`, transformOrigin: 'top left' } : { visibility: 'hidden' }}>
        <div ref={box} className="cast-screen" data-testid="cast-screen" data-fitted={fit ? 'true' : undefined} />
      </div>
      {linkNote}
    </div>
  )
}

/** One side of a frame: its words over its terminal (Before or After, how it ended, the command), then the terminal. */
function Side({ task, file, command, label, size, run, onEnd }: {
  task: string; file: PageCastFile; command: string; label: string | null; size: 'cell' | 'full'; run: Run; onEnd: () => void
}) {
  const cast = useCast(task, file)
  const failed = file.exit !== null && file.exit !== 0
  // An empty recording has nothing to play: it has ended as soon as it starts.
  useEffect(() => {
    if (run.run && run.playing && cast === null) onEnd()
  }, [run.run, run.playing, cast]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="flex min-w-0 flex-col bg-surface-2" data-testid="cast-side" data-side={label && label !== 'After' ? 'before' : 'after'} data-exit={file.exit ?? undefined}>
      {/* One line for which run it is, how it ended and how long it took; the command under it, on its own line, in
          the pane (a tile has room for the label and the mark alone). The background is the terminal's own, solid, so
          no box shows around the text. */}
      <div className="flex min-w-0 flex-col border-b border-border px-2 py-1 text-[11px] leading-[16px]">
        <div className="flex min-w-0 items-center gap-1.5">
          {label && <span className="flex-none font-medium text-muted" data-testid="cast-label">{label}</span>}
          {/* How the command ended, in words (the exit code only in the tooltip): a tile has room for its mark alone. */}
          {file.exit !== null && (size === 'full'
            ? <span className={cn('flex-none', failed ? 'text-failed' : 'text-ready')} title={`Exit code ${file.exit}`} data-testid="cast-exit">{failed ? 'ended with an error' : 'ended normally'}</span>
            : <span className={cn('size-1.5 flex-none rounded-full', failed ? 'bg-failed' : 'bg-ready')} role="img" aria-label={failed ? 'Ended with an error' : 'Ended normally'} title={`${failed ? 'Ended with an error' : 'Ended normally'} (exit code ${file.exit})`} data-testid="cast-exit" />)}
          {!label && size === 'cell' && <span className="min-w-0 flex-1 truncate font-mono" data-testid="cast-command">$ {command || cast?.command}</span>}
          {size === 'full' && file.duration !== null && <span className="ml-auto flex-none text-muted">{castTime(file.duration)}</span>}
        </div>
        {size === 'full' && <span className="min-w-0 whitespace-pre-wrap font-mono [overflow-wrap:anywhere]" data-testid="cast-command">$ {command || cast?.command}</span>}
      </div>
      {cast ? <Screen task={task} cast={cast} size={size} run={run} onEnd={onEnd} />
        : <div className={cn('px-2 py-1.5 font-sans text-[12px] text-muted', size === 'cell' ? 'min-h-0 flex-1' : 'min-h-16')}>{cast === null ? 'Flow couldn’t read this recording.' : ''}</div>}
      {size === 'full' && file.cut && <div className="border-t border-border px-2 py-1 text-[12px] text-muted" data-testid="cast-cut">{CUT_WORDS[file.cut]}.</div>}
    </div>
  )
}

/** A recorded command (frame kind `cast`): one terminal, or Before and After side by side; in the pane with Play,
 * Pause and Replay under them. */
export function CastFrame({ task, f, size, className }: { task: string; f: PageFrame; size: 'cell' | 'full'; className?: string }) {
  const c = f.cast!
  const [run, setRun] = useState<Run & { ended: boolean }>({ run: 0, playing: false, ended: false })
  const before = f.base ? beforeLabel(f.base) : 'Before'
  const sides = useMemo(() => (c.base ? [{ label: before, file: c.base }, { label: 'After', file: c as PageCastFile }] : [{ label: null, file: c as PageCastFile }]), [c, before])
  const ended = useRef(new Set<number>())
  const onEnd = (i: number) => {
    ended.current.add(i)
    if (ended.current.size >= sides.length) setRun((r) => ({ ...r, playing: false, ended: true }))
  }
  const start = () => {
    ended.current = new Set()
    setRun((r) => ({ run: r.run + 1, playing: true, ended: false }))
  }
  const toggle = () => (run.run === 0 || run.ended ? start() : setRun((r) => ({ ...r, playing: !r.playing })))
  return (
    <div className={cn('flex min-w-0 flex-col overflow-hidden', size === 'cell' && 'size-full', className)} data-testid="frame" data-kind="cast" data-pair={c.base ? 'true' : undefined}>
      <div className={cn('grid min-h-0 flex-1', c.base ? 'grid-cols-2 gap-px bg-border' : 'grid-cols-1')}>
        {sides.map((s, i) => <Side key={s.file.src} task={task} file={s.file} command={c.command} label={s.label} size={size} run={run} onEnd={() => onEnd(i)} />)}
      </div>
      {size === 'full' && (
        <div className="flex items-center gap-1 border-t border-border bg-surface px-1.5 py-1" data-testid="cast-controls">
          <Button variant="ghost" size="sm" onClick={toggle} data-testid="cast-play" data-playing={run.playing || undefined}>
            {run.playing ? <><Pause aria-hidden />Pause</> : <><Play aria-hidden />{run.run && !run.ended ? 'Resume' : 'Play'}</>}
          </Button>
          {run.run > 0 && <Button variant="ghost" size="sm" onClick={start} data-testid="cast-replay"><RotateCcw aria-hidden />Replay</Button>}
          <span className="ml-auto px-1.5 text-[12px] text-muted">{run.run === 0 ? 'How it ended' : run.ended ? 'Played to the end' : run.playing ? 'Playing, long pauses shortened' : 'Paused'}</span>
        </div>
      )}
    </div>
  )
}
