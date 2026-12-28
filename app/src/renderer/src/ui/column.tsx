// What a person can size, with one handle for all of it: on the edge between a column and what is beside it, or between a
// panel and what is above it, dragged or moved with the arrow keys, and double-clicked to go back to where it started.
// `Column` is a column in a row (the sidebar, the list of chats, a change's files, a replay's steps), at the width the
// person left it (shared/columns.ts); `SizeHandle` alone is for what sizes itself (the browser pane, a slide-over sheet,
// the pinned Ask panel, the terminals panel's height).
// A bordered column anywhere in the app is one of these: tests/unit/columns.test.ts and tests/e2e/columns.spec.mts fail on
// one left at a fixed width, and on a second handle.
import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode, type RefObject } from 'react'
import { COLUMNS, columnMax, columnWidth, draggedSize, readWidth, steppedSize, type ColumnId, type ColumnRule, type Edge } from '../../../shared/columns'
import { cn } from './cn'
import { useStored } from './stored'

export interface Sizing {
  /** How wide it is; a panel, how tall. */
  size: number
  min: number
  max: number
  /** The size asked for, as it is dragged and once more when it is let go (`done`). `was`: before it was touched. */
  onSize: (px: number, done: boolean, was: number) => void
  onReset: () => void
}

/**
 * The handle on a column's `edge`, which makes it wider or narrower; on a panel's top edge, taller or shorter. `grip`: a
 * strip of its own with a grip on it, for a column that lies over another (the browser pane as a sheet), where a line
 * alone would not be seen.
 */
export function SizeHandle({ edge, size, min, max, onSize, onReset, label, testid, grip = false, className }: Sizing & {
  edge: Edge
  label: string
  testid: string
  grip?: boolean
  className?: string
}) {
  const flat = edge === 'top'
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
    const by = (ev: PointerEvent) => (flat ? ev.clientY - e.clientY : ev.clientX - e.clientX)
    const at = (ev: PointerEvent) => draggedSize(size, by(ev), edge)
    const move = (ev: PointerEvent) => {
      // Let go where the window didn't hear of it (another app came up over it): the drag ended there.
      if (!(ev.buttons & 1)) return cancel()
      if (!moved && !by(ev)) return
      moved = true
      latest.current(at(ev), false, size)
    }
    const end = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      stop.current = null
      setDragging(false)
    }
    const up = (ev: PointerEvent) => (end(), moved && latest.current(at(ev), true, size))
    const cancel = () => (end(), moved && latest.current(size, true, size))
    stop.current = cancel
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
  }
  const cursor = flat ? 'cursor-row-resize' : 'cursor-col-resize'
  return (
    <div role="separator" aria-orientation={flat ? 'horizontal' : 'vertical'} aria-label={label} tabIndex={0} title="Drag to resize, double-click to reset"
      aria-valuenow={size} aria-valuemin={min} aria-valuemax={max} data-testid={testid}
      onPointerDown={start} onDoubleClick={onReset}
      onKeyDown={(e) => {
        const next = steppedSize(size, e.key, edge)
        if (next !== null) (e.preventDefault(), onSize(next, true, size))
      }}
      className={cn('group outline-none [-webkit-app-region:no-drag]', cursor,
        grip ? 'flex w-3 flex-none items-center justify-center border-l border-border bg-surface-2 transition-colors duration-150 ease-out hover:bg-hover focus-visible:bg-hover'
          : cn('absolute', flat ? 'inset-x-0 -top-1 h-2' : cn('inset-y-0 w-2', edge === 'right' ? '-right-1' : '-left-1'), dragging ? 'z-50' : 'z-10'), className)}>
      <span className={cn('pointer-events-none transition-colors duration-150 group-hover:bg-ring group-focus-visible:bg-ring',
        grip ? 'h-10 w-1 rounded-full bg-border-strong' : cn('absolute', flat ? 'inset-x-0 top-1/2 h-px -translate-y-1/2' : 'inset-y-0 left-1/2 w-px -translate-x-1/2'), dragging && 'bg-ring')} />
      {/* Over the window from the press on: a page under the pointer (a webview in the browser pane) would swallow the
          drag from its first move. In the handle, so a click, and the double-click that resets, are still the handle's. */}
      {dragging && <div className={cn('fixed inset-0 z-50', cursor)} />}
    </div>
  )
}

/** The width (`tall`: the height) of an element, or of what it sits in, as it changes, or null until it is on the page. */
export function useRoom(of: RefObject<HTMLElement | null>, { parent = false, on = true, tall = false }: { parent?: boolean; on?: boolean; tall?: boolean } = {}): number | null {
  const [room, setRoom] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = parent ? of.current?.parentElement : of.current
    if (!on || !el) return
    const read = () => setRoom(tall ? el.clientHeight : el.clientWidth)
    read()
    const watch = new ResizeObserver(read)
    watch.observe(el)
    return () => watch.disconnect()
  }, [of, parent, on, tall])
  return room
}

/** A column's width in the room it has, and what its handle needs. */
export const useColumn = (id: ColumnId, room: number): Sizing => useSizing(`flow.column.${id}`, COLUMNS[id], room)

/** A size kept under `key`, by its rule, in the room it has. */
export function useSizing(key: string, rule: ColumnRule, room: number): Sizing {
  const [kept, keep] = useStored(key)
  return {
    size: columnWidth(readWidth(kept), room, rule),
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
  const sizing = useColumn(id, room ?? window.innerWidth)
  return (
    <aside ref={self} className={cn('relative flex-none', className)} style={{ width: sizing.size }} {...rest}>
      {children}
      <SizeHandle {...sizing} edge={edge} label={label} testid={`${id}-resize`} />
    </aside>
  )
}
