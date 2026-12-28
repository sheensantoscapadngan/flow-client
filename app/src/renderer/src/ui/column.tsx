// Columns a person can size, with one handle for all of them: on the edge between a column and what is beside it, dragged
// or moved with the arrow keys, and double-clicked to go back to where it started. `Column` is a column in a row (the
// sidebar, the list of chats, a change's files, a replay's steps), at the width the person left it (shared/columns.ts);
// `ColumnHandle` alone is for what sizes itself (the browser pane, a slide-over sheet, the pinned Ask panel).
// A bordered column anywhere in the app is one of these: tests/unit/columns.test.ts and tests/e2e/columns.spec.mts fail on
// one left at a fixed width.
import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode, type RefObject } from 'react'
import { COLUMNS, columnMax, columnWidth, draggedWidth, readWidth, steppedWidth, type ColumnId } from '../../../shared/columns'
import { cn } from './cn'
import { useStored } from './stored'

export interface Sizing {
  width: number
  min: number
  max: number
  /** The width asked for, as it is dragged and once more when it is let go (`done`). `was`: before it was touched. */
  onSize: (px: number, done: boolean, was: number) => void
  onReset: () => void
}

/**
 * The handle on a column's `edge`: the column beside it is made wider or narrower. `grip`: a strip of its own with a
 * grip on it, for a column that lies over another (the browser pane as a sheet), where a line alone would not be seen.
 */
export function ColumnHandle({ edge, width, min, max, onSize, onReset, label, testid, grip = false, className }: Sizing & {
  edge: 'left' | 'right'
  label: string
  testid: string
  grip?: boolean
  className?: string
}) {
  const [dragging, setDragging] = useState(false)
  const latest = useRef(onSize)
  latest.current = onSize
  // A drag whose handle goes away (its column closed, the page left) ends as it was.
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])
  const start = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    stop.current?.()
    setDragging(true)
    // A click without a move is no drag: it changes nothing.
    let moved = false
    const at = (ev: PointerEvent) => draggedWidth(width, ev.clientX - e.clientX, edge)
    const move = (ev: PointerEvent) => {
      // Let go where the window didn't hear of it (another app came up over it): the drag ended there.
      if (!(ev.buttons & 1)) return cancel()
      if (!moved && ev.clientX === e.clientX) return
      moved = true
      latest.current(at(ev), false, width)
    }
    const end = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      stop.current = null
      setDragging(false)
    }
    const up = (ev: PointerEvent) => (end(), moved && latest.current(at(ev), true, width))
    const cancel = () => (end(), moved && latest.current(width, true, width))
    stop.current = cancel
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
  }
  return (
    <div role="separator" aria-orientation="vertical" aria-label={label} tabIndex={0} title="Drag to resize, double-click to reset"
      aria-valuenow={width} aria-valuemin={min} aria-valuemax={max} data-testid={testid}
      onPointerDown={start} onDoubleClick={onReset}
      onKeyDown={(e) => {
        const next = steppedWidth(width, e.key, edge)
        if (next !== null) (e.preventDefault(), onSize(next, true, width))
      }}
      className={cn('group cursor-col-resize outline-none [-webkit-app-region:no-drag]',
        grip ? 'flex w-3 flex-none items-center justify-center border-l border-border bg-surface-2 transition-colors duration-150 ease-out hover:bg-hover focus-visible:bg-hover'
          : cn('absolute inset-y-0 w-2', dragging ? 'z-50' : 'z-10', edge === 'right' ? '-right-1' : '-left-1'), className)}>
      <span className={cn('pointer-events-none transition-colors duration-150 group-hover:bg-ring group-focus-visible:bg-ring',
        grip ? 'h-10 w-1 rounded-full bg-border-strong' : 'absolute inset-y-0 left-1/2 w-px -translate-x-1/2', dragging && 'bg-ring')} />
      {/* Over the window from the press on: a page under the pointer (a webview in the browser pane) would swallow the
          drag from its first move. In the handle, so a click, and the double-click that resets, are still the handle's. */}
      {dragging && <div className="fixed inset-0 z-50 cursor-col-resize" />}
    </div>
  )
}

/** The width of an element (or of what it sits in) as it changes, or null until it is on the page. */
export function useRoom(of: RefObject<HTMLElement | null>, { parent = false, on = true }: { parent?: boolean; on?: boolean } = {}): number | null {
  const [room, setRoom] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = parent ? of.current?.parentElement : of.current
    if (!on || !el) return
    const read = () => setRoom(el.clientWidth)
    read()
    const watch = new ResizeObserver(read)
    watch.observe(el)
    return () => watch.disconnect()
  }, [of, parent, on])
  return room
}

/** A column's width in the room it has, and what its handle needs. */
export function useColumn(id: ColumnId, room: number): Sizing {
  const rule = COLUMNS[id]
  const [kept, keep] = useStored(`flow.column.${id}`)
  return {
    width: columnWidth(readWidth(kept), room, rule),
    min: rule.min,
    max: columnMax(room, rule),
    onSize: (px, done) => keep(String(columnWidth(px, room, rule)), done),
    onReset: () => keep(null)
  }
}

/** A column in a row, sized by the person: its own width state, so a drag draws only this column again. */
export function Column({ id, label, edge = 'right', className, children, ...rest }: {
  id: ColumnId
  /** What the handle resizes, for a screen reader: "Resize the sidebar". */
  label: string
  /** The side its handle is on: the one that faces what is beside it. */
  edge?: 'left' | 'right'
  children: ReactNode
} & HTMLAttributes<HTMLElement> & { 'data-testid'?: string }) {
  const self = useRef<HTMLElement>(null)
  const room = useRoom(self, { parent: true })
  const size = useColumn(id, room ?? window.innerWidth)
  return (
    <aside ref={self} className={cn('relative flex-none', className)} style={{ width: size.width }} {...rest}>
      {children}
      <ColumnHandle {...size} edge={edge} label={label} testid={`${id}-resize`} />
    </aside>
  )
}
