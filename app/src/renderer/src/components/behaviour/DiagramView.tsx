// A diagram up close (design.md section 17, "A diagram up close"): the drawing full size over the page, to zoom (a
// pinch, ⌘ or ctrl with the wheel, + and −, 0 to fit) and move (drag, scroll, the arrow keys); the part under the
// pointer lights up (a message, an arrow, a box), and a click on it asks about exactly that part (on a review, the
// highlight's bar at the part: Ask, or Raise as finding; on the person's own change, Ask or Change). It covers the page, never the top bar above it, so the
// top bar's buttons stay in reach. Esc closes it; an Ask panel opened from it sits over it, and Esc minimizes that first.
import { Minus, Plus, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { barAt, fitView, HIT, nearestBox, partAt, STEP, viewBoxSize, wheelFactor, zoomAt, type Part, type Size, type View } from '../../../../shared/diagram'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { passEscape, useEscape } from '../../ui/escape'
import { useSplitLayout } from '../splitLayout'
import { AskToolbar } from '../InlineAsk'
import { keys } from '../../os'

/** How far one arrow key moves the drawing. */
const NUDGE = 48
/** The view's header (its title, zoom and close), which the bar at a part never covers. */
const HEAD = 44

/**
 * The part of the window the view covers: the page's column (beside the browser pane, when that is open), else the
 * whole page under the top bar; the window only where there is no page around `from`. Follows the window's size.
 */
function usePageArea(from: RefObject<HTMLElement | null>): DOMRect {
  const [, bump] = useState(0)
  // The browser pane opened, closed or changed its layout: the page's column is another, watched from then on.
  const layout = useSplitLayout()
  const el = () => {
    const f = from.current
    const column = f?.closest<HTMLElement>('.browser-left')
    return column && column.clientWidth > 0 ? column : f?.closest<HTMLElement>('.content') ?? null
  }
  useEffect(() => {
    const again = () => bump((n) => n + 1)
    const area = el()
    const watch = area ? new ResizeObserver(again) : null
    if (area) watch!.observe(area)
    window.addEventListener('resize', again)
    return () => (window.removeEventListener('resize', again), watch?.disconnect())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, layout])
  return el()?.getBoundingClientRect() ?? new DOMRect(0, 0, window.innerWidth, window.innerHeight)
}

export function DiagramView({ svg, title, where, from, onAsk, onChange, onRaise, onClose }: {
  /** The drawing, as the page drew it (in the app's theme). */
  svg: string
  /** What kind of diagram it is ("Sequence diagram"). */
  title: string
  /** The part of the page it is in. */
  where?: string
  /** The diagram on the page: the view covers the page around it. */
  from: RefObject<HTMLElement | null>
  /** A part was asked about: the panel beside `at`. Without it the drawing is only looked at, and the view sits over the
   * panel its diagram is in. */
  onAsk?: (part: Part<Element>, at: Element) => void
  /** On the person's own change: a part is to be changed. With it, a click on a part offers both, as a highlight does. */
  onChange?: (part: Part<Element>, at: Element) => void
  /** On a review: a part was raised as a finding, offered the same way. */
  onRaise?: (part: Part<Element>) => void
  onClose: () => void
}) {
  const area = usePageArea(from)
  const dialog = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 })
  const [ready, setReady] = useState(false)
  const [hot, setHot] = useState<Part<Element> | null>(null)
  // On a review, the part clicked and where its bar sits (Ask, Raise as finding), until one is chosen or it moves.
  const [picked, setPicked] = useState<{ part: Part<Element>; at: Element; bar: { x: number; y: number; below: boolean } } | null>(null)
  const unpick = useCallback(() => {
    setPicked(null)
    stage.current?.querySelectorAll('[data-picked]').forEach((el) => el.removeAttribute('data-picked'))
  }, [])
  useEscape(unpick, Boolean(picked))
  const size = useRef<Size>({ w: 0, h: 0 })
  const scale = useRef(1)
  scale.current = view.scale
  useEscape(onClose)

  const drawing = () => stage.current?.querySelector('svg') ?? null
  // Its laid-out size, not its box on screen, which is smaller while the view scales in as it opens.
  const box = (): Size => ({ w: canvas.current?.clientWidth ?? 0, h: canvas.current?.clientHeight ?? 0 })
  const fit = useCallback(() => setView(fitView(size.current, box())), [])
  const zoomBy = useCallback((f: number) => {
    const b = box()
    setView((v) => zoomAt(v, f, { x: b.w / 2, y: b.h / 2 }))
  }, [])

  // Each time it is drawn (the theme changing draws it again): its own size rather than the page's width, and a wide
  // invisible copy of each thin line (a message, an arrow, a life line), so pointing at one is easy.
  const first = useRef(true)
  useLayoutEffect(() => {
    const s = drawing()
    if (!s) return
    const vb = viewBoxSize(s.getAttribute('viewBox'))
    const bb = vb ? null : s.getBBox()
    size.current = vb ?? { w: bb!.width, h: bb!.height }
    s.style.maxWidth = 'none'
    s.setAttribute('width', String(size.current.w))
    s.setAttribute('height', String(size.current.h))
    s.querySelectorAll(`.${HIT}`).forEach((n) => n.remove())
    for (const line of s.querySelectorAll('[data-et="message"], [data-et="edge"], [data-et="life-line"]')) {
      const hit = line.cloneNode(false) as Element
      for (const a of ['id', 'style', 'marker-end', 'marker-start']) hit.removeAttribute(a)
      hit.setAttribute('class', HIT)
      line.after(hit)
    }
    if (first.current) (fit(), (first.current = false), setReady(true))
  }, [svg, fit])

  // The bar stays with its part only while the drawing stays still.
  const still = useRef(view)
  useEffect(() => {
    if (still.current === view) return
    still.current = view
    if (picked) unpick()
  }, [view, picked, unpick])

  // Back to where the person was when it closes.
  useEffect(() => {
    const was = document.activeElement as HTMLElement | null
    dialog.current?.focus({ preventScroll: true })
    return () => void (was?.isConnected && was.focus({ preventScroll: true }))
  }, [])

  // A pinch (a wheel with ctrl held) or ⌘/ctrl with the wheel zooms at the pointer; scrolling moves the drawing.
  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = c.getBoundingClientRect()
      if (e.ctrlKey || e.metaKey) return setView((v) => zoomAt(v, wheelFactor(e.deltaY, e.deltaMode), { x: e.clientX - r.left, y: e.clientY - r.top }))
      const k = e.deltaMode === 1 ? 16 : 1
      setView((v) => ({ ...v, x: v.x - e.deltaX * k, y: v.y - e.deltaY * k }))
    }
    c.addEventListener('wheel', wheel, { passive: false })
    return () => c.removeEventListener('wheel', wheel)
  }, [])

  // + and − zoom, 0 fits, the arrows move it; nothing else reaches the page under it (its own shortcuts). A field (the
  // Ask panel's) keeps its keys, and Esc and Tab pass.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t?.closest?.('input, textarea, select, [contenteditable=true], [data-inline-ask]')) return
      if (e.key === 'Escape' || e.key === 'Tab' || e.metaKey || e.ctrlKey || e.altKey) return
      const moves: Record<string, [number, number]> = { ArrowLeft: [NUDGE, 0], ArrowRight: [-NUDGE, 0], ArrowUp: [0, NUDGE], ArrowDown: [0, -NUDGE] }
      if (e.key === 'a' && chosen.current) chosen.current()
      else if (e.key === '+' || e.key === '=') zoomBy(STEP)
      else if (e.key === '-' || e.key === '_') zoomBy(1 / STEP)
      else if (e.key === '0') fit()
      else if (moves[e.key]) setView((v) => ({ ...v, x: v.x + moves[e.key][0], y: v.y + moves[e.key][1] }))
      else return void e.stopImmediatePropagation()
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [zoomBy, fit])

  // The boxes at an arrow's two ends: the boxes nearest where its line starts and where it stops.
  const ends = useCallback((edge: Element): [Element | null, Element | null] => {
    const s = drawing()
    const m = edge instanceof SVGGeometryElement ? edge.getScreenCTM() : null
    if (!s || !m) return [null, null]
    const g = edge as SVGGeometryElement
    const at = (l: number) => {
      const p = g.getPointAtLength(l).matrixTransform(m)
      return { x: p.x, y: p.y }
    }
    const nodes = [...s.querySelectorAll('g.node')]
    const boxes = nodes.map((n) => n.getBoundingClientRect())
    const most = 24 * scale.current + 4
    return [nodes[nearestBox(at(0), boxes, most)] ?? null, nodes[nearestBox(at(g.getTotalLength()), boxes, most)] ?? null]
  }, [])
  const partOf = (target: EventTarget | null): Part<Element> | null => {
    const s = drawing()
    return onAsk && s && target instanceof Element && s.contains(target) && target !== s ? partAt<Element>(target, s, ends) : null
  }
  const mark = (p: Part<Element> | null, attr: 'data-hot' | 'data-picked') => {
    stage.current?.querySelectorAll(`[${attr}]`).forEach((el) => el.removeAttribute(attr))
    p?.els.forEach((el) => el.setAttribute(attr, ''))
  }
  const light = (p: Part<Element> | null) => {
    if ((p?.key ?? null) === (hot?.key ?? null)) return
    mark(p, 'data-hot')
    setHot(p)
  }

  // A drag moves the drawing; a click without one asks about the part it was on.
  const drag = useRef<{ id: number; x: number; y: number; from: View; moved: boolean; part: Part<Element> | null } | null>(null)
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: view, moved: false, part: partOf(e.target) }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) < 4) return
    if (!d.moved) light(null)
    d.moved = true
    setView({ ...d.from, x: d.from.x + dx, y: d.from.y + dy })
  }
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    drag.current = null
    if (!d || d.id !== e.pointerId || d.moved) return
    // A click off any part puts a bar away (a part asked about stays marked while its panel is open).
    if (!d.part) return void (picked && unpick())
    mark(d.part, 'data-picked')
    // The panel sits beside the part's topmost piece (a message's words, a participant's top box).
    const at = [...d.part.els].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0]
    if (!onRaise && !onChange) return onAsk?.(d.part, at)
    // The highlight's bar at the part: over it, or under it when the view's header is in the way.
    const box = dialog.current!.getBoundingClientRect()
    setPicked({ part: d.part, at, bar: barAt(d.part.els.map((el) => el.getBoundingClientRect()), box, HEAD) })
  }
  const ask = () => picked && (setPicked(null), onAsk?.(picked.part, picked.at))
  const change = () => picked && onChange && (setPicked(null), onChange(picked.part, picked.at))
  const raise = () => picked && onRaise && (setPicked(null), onRaise(picked.part))
  // `a` asks about the part whose bar is showing, as it asks about a highlight.
  const chosen = useRef<(() => void) | null>(null)
  chosen.current = picked ? ask : null

  const percent = `${Math.round(view.scale * 100)}%`
  const verb = onRaise ? 'ask about or raise' : onChange ? 'ask about or change' : 'ask about'
  return createPortal(
    // Over the page, under the Ask panel and the sheets (z-30); the top bar above the page stays in reach.
    <div className={cn('fixed flex bg-[var(--overlay)] p-6 [animation:fade-in_140ms_ease-out]', onAsk ? 'z-[29]' : 'z-[31]')} data-testid="diagram-backdrop"
      style={{ left: area.left, top: area.top, width: area.width, height: area.height }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()} onClick={(e) => e.stopPropagation()}
      // Its keys never reach the page under it, Esc included, so Esc goes to the layers from here (the bar, the view).
      onKeyDown={(e) => (e.stopPropagation(), passEscape(e.nativeEvent))}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-label={where ? `${title}: ${where}` : title} tabIndex={-1} data-testid="diagram-full"
        className="diagram-full relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[12px] border border-border-strong bg-surface shadow-[var(--shadow-raised)] outline-none [animation:dialog-in_140ms_ease-out]">
        <div className="flex flex-none items-center gap-1 border-b border-border pr-2 pl-4" style={{ height: HEAD }}>
          <div className="min-w-0 flex-1 truncate text-[13px]" data-testid="diagram-title">
            <span className="font-medium">{title}</span>
            {where && <span className="text-muted"> · {where}</span>}
          </div>
          <Button variant="ghost" size="icon" aria-label="Zoom out (−)" title="Zoom out (−)" onClick={() => zoomBy(1 / STEP)} data-testid="diagram-zoom-out"><Minus /></Button>
          <span className="w-11 text-center text-[12px] tabular-nums text-muted" data-testid="diagram-scale" aria-live="polite">{percent}</span>
          <Button variant="ghost" size="icon" aria-label="Zoom in (+)" title="Zoom in (+)" onClick={() => zoomBy(STEP)} data-testid="diagram-zoom-in"><Plus /></Button>
          <Button variant="ghost" size="sm" title="Fit the whole diagram (0)" onClick={fit} data-testid="diagram-fit">Fit</Button>
          <span className="mx-1 h-4 w-px bg-border" aria-hidden />
          <Button variant="ghost" size="icon" aria-label="Close (Esc)" title="Close (Esc)" onClick={onClose} data-testid="diagram-close"><X /></Button>
        </div>
        <div ref={canvas} className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden bg-bg select-none active:cursor-grabbing"
          data-testid="diagram-canvas" data-scale={view.scale.toFixed(3)}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => (drag.current = null)}
          onPointerOver={(e) => !drag.current?.moved && light(partOf(e.target))} onPointerLeave={() => !drag.current && light(null)}>
          <div ref={stage} className="absolute top-0 left-0 origin-top-left" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`, visibility: ready ? undefined : 'hidden' }}
            // The page's own drawing of Mermaid's output (securityLevel strict, its labels sanitised).
            dangerouslySetInnerHTML={{ __html: svg }} />
          <div className="pointer-events-none absolute bottom-3 left-1/2 max-w-[calc(100%-32px)] -translate-x-1/2 truncate rounded-full border border-border bg-surface-raised px-3 py-1 text-[12px] text-muted shadow-[var(--shadow-raised)]"
            data-testid="diagram-hint">
            {hot ? <>Click to {verb} <span className="text-text">{hot.label}</span></> : `Drag to move · pinch or ${keys('⌘ ')}scroll to zoom${onAsk ? ` · click any part to ${verb} it` : ''}`}
          </div>
        </div>
        {/* Outside the canvas, which takes the pointer for a drag, so its buttons get their clicks. */}
        {picked && <AskToolbar at={picked.bar} below={picked.bar.below} onAsk={ask} onChange={onChange && change} onRaise={onRaise && raise} />}
      </div>
    </div>,
    document.body
  )
}
