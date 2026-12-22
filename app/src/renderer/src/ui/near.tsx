// Heavy things on a long page (a terminal recording, a picture, a request and its answer, a video) mount only near the
// part of the page in view, one at a time (design.md section 47, "A page of many is light"). Until its turn a thing is
// its box, at the size its caller gives it, so a page of dozens of them paints its structure at once and takes a click
// at any moment. A thing mounts once it is in view or within half a screen of it, what is in view first, each in a
// slice of the main thread of its own, after input and rendering, so no one task holds the page however many there are;
// one that scrolls away before its turn waits until it comes near again. Once mounted it stays: scrolled past and back,
// or hidden and shown again, it is as it was. A box of a fixed size holds its thing in a contained box (`contain:
// strict`), so what the thing lays out or measures (a terminal measures its letters, one layout each) lays out that box
// alone, never the page around it.
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { cn } from './cn'

/** How far an element is from the part in view: away, near (within half a screen of it), or in view. */
export type Nearness = 0 | 1 | 2

/** Says when how far each element watched is from the part in view changes. */
export type Watcher = (on: (el: Element, at: Nearness) => void) => { watch(el: Element): void; unwatch(el: Element): void }

/** The things waiting to mount and the order they mount in: what is in view first, then what is near, each in the
 * order it came there. Pure, for the tests. */
export function createNear(o: { watcher: Watcher; later: (fn: () => void) => void }) {
  // Waiting to mount: what mounts each, and how far each near one is (a Map keeps the order each came there).
  const waiting = new Map<Element, () => void>()
  const where = new Map<Element, Nearness>()
  let slice = false
  const w = o.watcher((el, at) => {
    if (!waiting.has(el)) return
    where.delete(el)
    if (at) where.set(el, at)
    next()
  })
  const first = (): Element | undefined => {
    let near: Element | undefined
    for (const [el, at] of where) {
      if (at === 2) return el
      near ??= el
    }
    return near
  }
  // One thing per slice: the next one waits for the slice after this one's mount has run.
  function next() {
    if (slice || !where.size) return
    slice = true
    o.later(() => {
      slice = false
      const el = first()
      const mount = el && waiting.get(el)
      if (el && mount) {
        release(el)
        mount()
      }
      next()
    })
  }
  function release(el: Element) {
    if (!waiting.delete(el)) return
    where.delete(el)
    w.unwatch(el)
  }
  return {
    /** Mounts what `el` holds (`mount`) once it is near and its turn comes. Returns the release. */
    add(el: Element, mount: () => void): () => void {
      waiting.set(el, mount)
      w.watch(el)
      return () => release(el)
    }
  }
}

// Through every scrolling box the element is in (the card's column, a row of frames), not only the window:
// `scrollMargin` (Chromium 120) grows each of them as `rootMargin` grows the window.
const observer = (margin: string, on: (el: Element, hit: boolean) => void) =>
  new IntersectionObserver((es) => es.forEach((e) => on(e.target, e.isIntersecting)), { rootMargin: margin, scrollMargin: margin } as IntersectionObserverInit)

const ioWatcher: Watcher = (on) => {
  const at = new Map<Element, { near: boolean; seen: boolean }>()
  const say = (el: Element, k: 'near' | 'seen', hit: boolean) => {
    const s = at.get(el)
    if (!s) return
    s[k] = hit
    on(el, s.seen ? 2 : s.near ? 1 : 0)
  }
  const seen = observer('0px', (el, hit) => say(el, 'seen', hit))
  const near = observer('50%', (el, hit) => say(el, 'near', hit))
  return {
    watch: (el) => {
      at.set(el, { near: false, seen: false })
      seen.observe(el)
      near.observe(el)
    },
    unwatch: (el) => {
      at.delete(el)
      seen.unobserve(el)
      near.unobserve(el)
    }
  }
}

/** After input and rendering: a background task where the browser has them (Chromium's scheduler), else a timeout. */
const later = (fn: () => void) => {
  const s = (globalThis as { scheduler?: { postTask?: (f: () => void, o: { priority: string }) => Promise<unknown> } }).scheduler
  if (s?.postTask) void s.postTask(fn, { priority: 'background' })
  else setTimeout(fn, 0)
}

let shared: ReturnType<typeof createNear> | null = null
const slots = () => (shared ??= createNear({ watcher: typeof IntersectionObserver === 'undefined' ? (on) => ({ watch: (el) => on(el, 2), unwatch: () => {} }) : ioWatcher, later }))

/** Whether the thing in `ref`'s box may show: false until it is near and its turn comes, then true for good. `now`: it
 * shows at once (a recording the person asked to watch). */
export function useNear(ref: RefObject<Element | null>, now = false): boolean {
  const [near, setNear] = useState(now)
  useEffect(() => {
    const el = ref.current
    if (near || !el) return
    return slots().add(el, () => setNear(true))
  }, [near, ref])
  return near
}

/** A heavy thing's box (`className` sizes it), holding the thing once it is near (useNear), and until then shaded as a
 * frame's own background (`data-near` says which). `fixed`: the caller gives the box its size whatever it holds (a
 * tile), so the thing is held in a contained box filling it: inside, never as the flex or grid item the caller's box
 * may be, which the browser never lays out alone. */
export function Near({ className, fixed = false, children }: { className?: string; fixed?: boolean; children: ReactNode }) {
  const box = useRef<HTMLSpanElement>(null)
  const near = useNear(box)
  return (
    <span ref={box} className={cn('block', !near && 'bg-surface-2', className)} data-near={near ? 'drawn' : 'waiting'}>
      {near && (fixed ? <span className="block size-full [contain:strict]">{children}</span> : children)}
    </span>
  )
}
