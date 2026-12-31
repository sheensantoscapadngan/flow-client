// A conversation keeps its room (shared/room.ts has the rule and its numbers; design.md section 24, "Over a
// conversation"). Two pieces, used by every page that puts a conversation under a block of its own (a change's card and
// a review's):
//   AboveConversation  wraps what sits above the conversation, so its size can be measured against the page;
//   useRoom            a box inside it (the Next panel) that gives way: its sentence and buttons always show, its
//                      other lines fold behind "Show N more" when the block would take more than its share.
// Nothing is dropped: the folded lines are one click away, and the fold line says when one of them needs the person.
// A line the person opens inside the box (a log, the steps of a run) opens the box, so it never opens out of sight.
import { ChevronRight } from 'lucide-react'
import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { foldAt, foldWords, openRoom, SAYS_LINES, type RoomRow } from '../../../shared/room'
import { cn } from './cn'

const ABOVE = 'data-above-conversation'
const ROW = 'data-room-row'
const NEEDS = 'data-room-needs'
/** How long after a click inside the box a line that grows counts as opened by that click. */
const CLICK_MS = 800

/** What sits above a conversation on its page (`on`: the page shows the conversation now). Its place in the page's
 * column never shrinks; what is inside gives way instead (useRoom). */
export function AboveConversation({ on, children }: { on: boolean; children: ReactNode }) {
  return <div {...(on ? { [ABOVE]: '' } : {})} className={on ? 'mx-auto w-full max-w-[880px] shrink-0 px-6' : undefined}>{children}</div>
}

/** How much of the page's conversation shows, in pixels: the transcript without the message box under it; null when
 * the page shows no conversation. */
export function conversationRoom(page: Element): number | null {
  const log = page.querySelector('[role="log"]')
  if (!log) return null
  return [...log.querySelectorAll<HTMLElement>('[data-conversation-footer]')].reduce((left, foot) => left - foot.offsetHeight, log.clientHeight)
}

/** Marks an element as one line of a box that folds: it shows whole or not at all. `needs`: it needs the person. */
export const roomRow = (needs?: boolean): Record<string, string> => ({ [ROW]: '', ...(needs ? { [NEEDS]: '' } : {}) })

interface Measured {
  /** Something is behind the fold line, or would be if the box were folded. */
  foldable: boolean
  hidden: number
  needs: number
  /** Folded: the height the lines are cut at. */
  clip: number | null
  /** Opened: the height past which the lines scroll in place. */
  max: number | null
  /** Opened: the same for the sentence. */
  saysMax: number | null
}
const NONE: Measured = { foldable: false, hidden: 0, needs: 0, clip: null, max: null, saysMax: null }

export interface Room {
  /** The box: its ref, and the click that may open it. */
  box: RefObject<HTMLElement | null>
  onClick: () => void
  /** The sentence: cut to SAYS_LINES while the box is folded. */
  says: { ref: RefObject<HTMLParagraphElement | null>; className?: string; style?: CSSProperties }
  /** The box's other lines, each marked with roomRow: wrapped so they fold, with the fold line under them. */
  rest: (rows: ReactNode) => ReactNode
}

/**
 * A box that gives way to the conversation under it. `on`: it sits over a conversation (off, `rest` returns the rows as
 * they are and nothing is measured). `card`: whose box it is; another card's starts folded.
 */
export function useRoom(on: boolean, card?: string): Room {
  const box = useRef<HTMLElement>(null)
  const says = useRef<HTMLParagraphElement>(null)
  const lines = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [m, setM] = useState<Measured>(NONE)
  const now = useRef({ open, m })
  now.current = { open, m }
  const click = useRef({ at: -Infinity, height: 0 })
  // Each line's height at the last look, to tell which one a click made taller; and that one, until it is in sight.
  const heights = useRef(new WeakMap<Element, number>())
  const reveal = useRef<{ el: HTMLElement; was: number } | null>(null)

  const measure = useCallback((sync?: boolean) => {
    const b = box.current
    const l = lines.current
    const c = inner.current
    const above = b?.closest(`[${ABOVE}]`)
    const page = above?.parentElement
    if (!on || !b || !l || !c || !above || !page) return
    const rows = [...c.querySelectorAll<HTMLElement>(`[${ROW}]`)].filter((el) => el.offsetHeight > 0)
    const top = c.getBoundingClientRect().top
    const at: RoomRow[] = rows.map((el) => {
      const r = el.getBoundingClientRect()
      return { top: r.top - top, bottom: r.bottom - top, needs: el.hasAttribute(NEEDS) }
    })
    const height = at.length ? at[at.length - 1].bottom : 0
    const folded = foldAt(at)
    const s = says.current
    const line = s ? parseFloat(getComputedStyle(s).lineHeight) || 19 : 19
    const saysAll = s?.scrollHeight ?? 0
    const long = saysAll > SAYS_LINES * line + 1
    const foldable = folded.hidden > 0 || long
    // What the person opens inside the box opens the box.
    const grew = height > click.current.height + 1 && performance.now() - click.current.at < CLICK_MS
    const opened = foldable && (now.current.open || grew)
    const taller = grew ? [...rows].reverse().find((el) => el.offsetHeight > (heights.current.get(el) ?? 0) + 1) : null
    if (taller) reveal.current = { el: taller, was: heights.current.get(taller) ?? 0 }
    for (const el of rows) heights.current.set(el, el.offsetHeight)
    // What the click opened is brought into sight where the lines scroll in place: its foot, or its head when it is
    // taller than their room. Opened inside a line that was there (a run's steps), its head is where that line ended.
    if (now.current.open && reveal.current) {
      const [r, view] = [reveal.current.el.getBoundingClientRect(), l.getBoundingClientRect()]
      if (r.bottom > view.bottom) l.scrollTop += Math.min(r.bottom - view.bottom, r.top + reveal.current.was - view.top)
      else if (r.top < view.top) l.scrollTop += r.top - view.top
      reveal.current = null
    }
    const pageRect = page.getBoundingClientRect()
    const opens = openRoom({
      page: pageRect.height, above: above.getBoundingClientRect().bottom - pageRect.top, room: conversationRoom(page),
      says: { now: s?.clientHeight ?? 0, all: saysAll, line }, lines: { now: l.clientHeight, folded: folded.clip ?? height }
    })
    const next: Measured = !foldable ? NONE : { foldable, hidden: folded.hidden, needs: folded.needs, clip: folded.clip, max: opens.lines, saysMax: long ? opens.says : null }
    // Folded, the lines start at their first, wherever they were scrolled to while open.
    if (!opened && l.scrollTop) l.scrollTop = 0
    // A folded line takes no click and no focus: it is not on the screen.
    rows.forEach((el, i) => (el.inert = foldable && !opened && i >= folded.shown))
    const set = () => {
      if (opened !== now.current.open) setOpen(opened)
      if (JSON.stringify(next) !== JSON.stringify(now.current.m)) setM(next)
    }
    if (sync) flushSync(set)
    else set()
  }, [on])

  // After every draw of the box, and whenever its lines, the block above the conversation or the page change size
  // (a log that arrives, a title that wraps, the window): all before the next paint, so a fold never flickers.
  useLayoutEffect(() => measure())
  useLayoutEffect(() => {
    if (!on) return
    const ro = new ResizeObserver(() => measure(true))
    const above = box.current?.closest(`[${ABOVE}]`)
    for (const el of [inner.current, above, above?.parentElement, above?.parentElement?.querySelector('[role="log"]')]) if (el) ro.observe(el)
    return () => ro.disconnect()
  }, [on, measure])
  useLayoutEffect(() => setOpen(false), [card])

  const folds = on && m.foldable
  const words = foldWords({ open, hidden: m.hidden, needs: m.needs })
  return {
    box,
    onClick: () => (click.current = { at: performance.now(), height: inner.current?.scrollHeight ?? 0 }),
    says: {
      ref: says,
      ...(on && !open ? { className: 'line-clamp-3' } : {}),
      ...(folds && open && m.saysMax ? { style: { maxHeight: m.saysMax, overflowY: 'auto' } } : {})
    },
    rest: (rows) => !on ? rows : (
      // Gone when it has no line (a panel of one sentence and its buttons).
      <div className="flex min-w-0 flex-col [&:not(:has([data-room-row],[data-testid=room-more]))]:hidden" data-testid="room-rest" data-folded={folds && !open ? '' : undefined} data-open={folds && open ? '' : undefined}>
        <div ref={lines} id={card ? `room-${card}` : undefined} className="min-w-0"
          style={!folds ? undefined : open ? { maxHeight: m.max ?? undefined, overflowY: 'auto' } : { maxHeight: m.clip ?? undefined, overflow: 'hidden' }}
          data-testid="room-lines">
          <div ref={inner} className="flex min-w-0 flex-col gap-1.5">{rows}</div>
        </div>
        {folds && (
          <button type="button" aria-expanded={open} aria-controls={card ? `room-${card}` : undefined}
            // Its own click never counts as opening a line inside the box.
            onClick={() => (click.current = { at: -Infinity, height: 0 }, setOpen(!open))}
            className={cn('inline-flex w-fit min-w-0 cursor-pointer items-center gap-1 rounded-sm text-left text-[12px] leading-[18px] text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60',
              (open || m.clip !== 0) && 'mt-1')}
            data-testid="room-more" data-hidden={open ? undefined : m.hidden}>
            <ChevronRight className={cn('size-3 flex-none text-faint transition-transform duration-150', open && 'rotate-90')} aria-hidden />
            <span>{words.label}</span>
            {words.needs && (
              <span className="flex items-center gap-1.5 text-text" data-testid="room-more-needs">
                <span aria-hidden className="text-muted">·</span>
                <span aria-hidden className="size-1.5 flex-none rounded-full bg-needs" />
                {words.needs}
              </span>
            )}
          </button>
        )}
      </div>
    )
  }
}
