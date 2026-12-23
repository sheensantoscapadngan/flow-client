// A list that opens at its field and over everything else. It stays where it is in the page (so a click in it is a click
// in its dialog, and Tab goes on from it) but is drawn in the browser's top layer: a dialog that scrolls can't cut it
// off, and no z-index is above it. The browser keeps it at its field (CSS anchors), also while the dialog scrolls.
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'

/** Between the field and its list, and between the list and the window's edge. */
const GAP = 4
const EDGE = 12

export interface Side {
  up: boolean
  /** The most the list may be, to stay in the window; longer, it scrolls. */
  height: number
}

/** Under the field, unless `want` doesn't fit there and there is more room above. */
export function sideOf(field: { top: number; bottom: number }, windowHeight: number, want: number): Side {
  const below = windowHeight - field.bottom - GAP - EDGE
  const above = field.top - GAP - EDGE
  const up = below < want && above > below
  return { up, height: Math.max(0, Math.min(want, up ? above : below)) }
}

/**
 * Spread `field` on the element the list opens at, and `list` on the list, which is in the page only while `open`. The
 * side is chosen as it opens, for its full height (`want`), and kept: rows that arrive later never make it jump.
 * `width`: a list wider than its field, ending where the field does; else it is as wide as the field.
 */
export function useFloat(open: boolean, { want, width }: { want: number; width?: number }) {
  const name = `--float-${useId().replace(/\W/g, '')}`
  const field = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [side, setSide] = useState<Side>({ up: false, height: want })
  useLayoutEffect(() => {
    if (!open || !field.current || !list.current) return
    const choose = () => field.current && setSide(sideOf(field.current.getBoundingClientRect(), window.innerHeight, want))
    choose()
    list.current.showPopover()
    window.addEventListener('resize', choose)
    return () => window.removeEventListener('resize', choose)
  }, [open, want])
  // All four sides, each always said: the browser's own style for a popover puts it at every edge it isn't told of.
  const style: CSSProperties = {
    position: 'fixed', positionAnchor: name, margin: 0, maxHeight: side.height,
    top: side.up ? 'auto' : `calc(anchor(bottom) + ${GAP}px)`, bottom: side.up ? `calc(anchor(top) + ${GAP}px)` : 'auto',
    left: width ? 'auto' : 'anchor(left)', right: width ? 'anchor(right)' : 'auto',
    ...(width ? { width, maxWidth: 'calc(100vw - 48px)' } : { width: 'anchor-size(width)' })
  }
  return {
    field: { ref: field as RefObject<HTMLDivElement>, style: { anchorName: name } as CSSProperties },
    list: { ref: list as RefObject<HTMLDivElement>, popover: 'manual' as const, style }
  }
}
