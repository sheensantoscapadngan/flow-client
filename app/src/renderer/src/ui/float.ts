// Anything that opens at a button or a field (a menu, a list, a small panel) opens over everything else, through here.
// It stays where it is in the page (so a click in it is a click in its dialog, and Tab goes on from it) but is drawn in
// the browser's top layer: no box around it, a card with its corners cut, a dialog or a column that scrolls, can cut it
// off, and no z-index is above it. The browser keeps it at its field (CSS anchors), also while the page scrolls, and
// hides it while its field is scrolled out of sight. tests/unit/float.test.ts fails on one that opens any other way.
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'

/** Between the field and its list, and between the list and the window's edge. */
const GAP = 4
const EDGE = 12

export interface Side {
  up: boolean
  /** The most the list may be, to stay in the window; longer, it scrolls. */
  height: number
}

/** Under the field (or above it: `prefer`), unless `want` doesn't fit there and there is more room on the other side.
 * `most`: the tallest it may ever be, when that is more than it is now. */
export function sideOf(field: { top: number; bottom: number }, windowHeight: number, want: number, { prefer = 'down', most = want }: { prefer?: 'up' | 'down'; most?: number } = {}): Side {
  const below = windowHeight - field.bottom - GAP - EDGE
  const above = field.top - GAP - EDGE
  const up = prefer === 'up' ? !(above < want && below > above) : below < want && above > below
  return { up, height: Math.max(0, Math.min(most, up ? above : below)) }
}

export interface Across {
  /** From which edge of the field it runs: its start (its left), or its end. */
  from: 'start' | 'end'
  /** The widest it may be, to stay in the window. */
  width: number
}

/** From the edge asked for, unless `want` runs out of the window from there and there is more room from the other. */
export function acrossOf(field: { left: number; right: number }, windowWidth: number, want: number, from: 'start' | 'end'): Across {
  const room = { start: windowWidth - field.left - EDGE, end: field.right - EDGE }
  const other = from === 'start' ? 'end' : 'start'
  const to = room[from] < want && room[other] > room[from] ? other : from
  return { from: to, width: Math.max(0, room[to]) }
}

export interface FloatOptions {
  /** How tall it may be; longer, it scrolls. Its side is then chosen for this height, so rows that arrive later never
   * make it jump. Without it: as tall as it is when it opens, and as it grows, the room there is. */
  want?: number
  /** Its width: the field's own (`field`), a number of pixels, or as wide as what it holds and never narrower than the
   * field (`content`). Never wider than the window. */
  width?: 'field' | 'content' | number
  /** The narrowest a list as wide as what it holds may be. */
  least?: number
  /** Which edges line up: the starts, the ends (a menu at the right of a bar), or the middles (ui/pill.tsx). */
  from?: 'start' | 'end' | 'center'
  /** The side it opens on when it fits there. */
  prefer?: 'up' | 'down'
}

/**
 * Spread `field` on the element the list opens at, and `list` on the list, which is in the page only while `open` (or
 * hidden until then). The side is chosen as it opens, and again when the window changes size. `open`: which of them is
 * open, for a field with more than one. `at`: the field's own ref, when it has one already.
 */
export function useFloat(open: boolean | string, { want, width = 'field', least = 0, from = 'start', prefer = 'down' }: FloatOptions = {}, at?: RefObject<HTMLDivElement | null>) {
  const name = `--float-${useId().replace(/\W/g, '')}`
  const own = useRef<HTMLDivElement>(null)
  const field = at ?? own
  const list = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ side: Side; across: Across }>({ side: { up: prefer === 'up', height: want ?? 400 }, across: { from: from === 'end' ? 'end' : 'start', width: 4000 } })
  useLayoutEffect(() => {
    const el = list.current
    if (!open || !field.current || !el) return
    el.showPopover()
    const choose = () => {
      const box = field.current?.getBoundingClientRect()
      if (!box) return
      // What it holds, whole: not what the last side chosen left of it.
      const tall = want ?? el.scrollHeight + el.offsetHeight - el.clientHeight
      setPlace({
        side: sideOf(box, window.innerHeight, tall, { prefer, most: want ?? Infinity }),
        across: acrossOf(box, window.innerWidth, typeof width === 'number' ? width : width === 'field' ? box.width : el.offsetWidth, from === 'end' ? 'end' : 'start')
      })
    }
    choose()
    window.addEventListener('resize', choose)
    return () => {
      window.removeEventListener('resize', choose)
      if (el.isConnected) el.hidePopover()
    }
  }, [open, want, width, from, prefer, field])
  const { side, across } = place
  // All four sides, each always said: the browser's own style for a popover puts it at every edge it isn't told of. Its
  // color too, which is the browser's and not the page's.
  const style: CSSProperties = {
    position: 'fixed', positionAnchor: name, positionVisibility: 'anchors-visible', margin: 0, color: 'var(--text)', overflowY: 'auto', maxHeight: side.height,
    top: side.up ? 'auto' : `calc(anchor(bottom) + ${GAP}px)`, bottom: side.up ? `calc(anchor(top) + ${GAP}px)` : 'auto',
    // In the middle, the browser moves it along where it would run out of the window.
    ...(from === 'center' ? { left: EDGE, right: EDGE, justifySelf: 'anchor-center' }
      : { left: across.from === 'start' ? 'anchor(left)' : 'auto', right: across.from === 'end' ? 'anchor(right)' : 'auto' }),
    ...(width === 'field' ? { width: 'anchor-size(width)' }
      : { width: width === 'content' ? 'max-content' : width, minWidth: width === 'content' ? `max(anchor-size(width), ${least}px)` : undefined, maxWidth: from === 'center' ? undefined : across.width })
  } as CSSProperties
  return {
    field: { ref: field as RefObject<HTMLDivElement>, style: { anchorName: name } as CSSProperties },
    list: { ref: list as RefObject<HTMLDivElement>, popover: 'manual' as const, style }
  }
}
