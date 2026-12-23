// The few buttons that come up over a selected passage, or a picked part of a diagram: centered on it, just above (or
// under: `below`), over everything around it (ui/float.ts), so a passage at the top of its card shows them whole.
import type { ReactNode } from 'react'
import { useFloat } from './float'

/** `at`: where, in the box it is drawn in. A press on it keeps the selection. */
export function Pill({ at, below, testid, children }: { at: { x: number; y: number }; below?: boolean; testid: string; children: ReactNode }) {
  const { field, list } = useFloat(`${at.x},${at.y}`, { width: 'content', from: 'center', prefer: below ? 'down' : 'up' })
  return (
    <>
      <span ref={field.ref} aria-hidden className="pointer-events-none absolute size-px" style={{ ...field.style, left: at.x, top: at.y }} />
      <div {...list} className="flex gap-1 rounded-[10px] border border-border bg-surface-raised p-1 shadow-[var(--shadow-raised)]"
        data-testid={testid} onMouseDown={(e) => e.preventDefault()}>
        {children}
      </div>
    </>
  )
}
