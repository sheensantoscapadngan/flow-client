// The top bar's `⋯` menu: what a page offers that is rare or can't be undone (Re-plan from scratch, Delete card…); the
// everyday actions sit on the page itself.
import { Ellipsis } from 'lucide-react'
import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { Button } from './button'
import { cn } from './cn'
import { useEscape } from './escape'
import { useFloat, type FloatOptions } from './float'

export interface MenuItem {
  label: string
  onSelect: () => void
  kbd?: string
  testid?: string
  /** One quiet line under the label: what choosing it means (Re-plan from scratch: the update that brings Change what’s
   * built). */
  hint?: string
}

/**
 * A dropdown's open state, with the keys a menu has: Enter, Space or ↓ on its button opens it at the first item; ↓ ↑
 * Home End move between the items; Esc closes it and puts focus back on the button; a click outside, or Tab out of
 * it, closes it. Spread `menu` on the element holding the button and the menu; the button carries `aria-expanded`.
 * Spread `list` on the menu itself, and it opens at the button over everything around it (ui/float.ts, `at` says how);
 * a menu that opens in the page's own flow (RunsOn) leaves it out.
 */
export function useMenu(at?: FloatOptions) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const { field, list } = useFloat(open, at, root)
  const atFirst = useRef(false)
  const items = () => [...(root.current?.querySelectorAll<HTMLElement>('[role^=menuitem]:not(:disabled)') ?? [])]
  useEffect(() => {
    if (!open) return
    if (atFirst.current) items()[0]?.focus()
    atFirst.current = false
    const away = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  /** Closes the menu with focus back on its button: Esc, and an item whose result should return focus there. */
  const closeToButton = () => {
    setOpen(false)
    root.current?.querySelector<HTMLElement>('[aria-expanded]')?.focus()
  }
  useEscape(closeToButton, open)
  /** The button's click: from the keyboard (Enter or Space), the menu opens at its first item. */
  const toggle = (e: ReactMouseEvent) => {
    atFirst.current = e.detail === 0
    setOpen((v) => !v)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (!open) {
      if (e.key === 'ArrowDown' && (e.target as HTMLElement).hasAttribute('aria-expanded')) (e.preventDefault(), (atFirst.current = true), setOpen(true))
      return
    }
    const all = items()
    const i = all.indexOf(document.activeElement as HTMLElement)
    const n = all.length
    const to = e.key === 'ArrowDown' ? (i < 0 ? 0 : (i + 1) % n) : e.key === 'ArrowUp' ? (i <= 0 ? n - 1 : i - 1)
      : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1
    if (to < 0 || !n) return
    e.preventDefault()
    all[to].focus()
  }
  const onBlur = (e: FocusEvent<HTMLElement>) => {
    if (open && e.relatedTarget && !root.current?.contains(e.relatedTarget as Node)) setOpen(false)
  }
  return { open, setOpen, toggle, closeToButton, menu: { ref: root, onKeyDown, onBlur, style: field.style }, list }
}

export function MoreMenu({ items, label = 'More', testid = 'more' }: { items: MenuItem[]; label?: string; testid?: string }) {
  const { open, setOpen, toggle, menu, list } = useMenu({ width: 'content', least: 176, from: 'end' })
  if (!items.length) return null
  return (
    <div {...menu}>
      <Button variant="ghost" size="icon" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={toggle} data-testid={testid}>
        <Ellipsis />
      </Button>
      {open && (
        <div {...list} role="menu" className="rounded-lg border border-border-strong bg-surface-raised p-1 shadow-[var(--shadow-raised)]">
          {items.map((it) => (
            <button key={it.label} role="menuitem" type="button" data-testid={it.testid}
              onClick={() => (setOpen(false), it.onSelect())}
              className={cn('flex w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[13px] text-text outline-none hover:bg-hover focus-visible:bg-hover',
                it.hint ? 'min-h-8 py-1.5' : 'h-8')}>
              {it.hint ? (
                <span className="flex max-w-72 flex-1 flex-col gap-0.5">
                  <span>{it.label}</span>
                  <span className="text-[11px] leading-snug text-muted" data-testid={it.testid ? `${it.testid}-hint` : undefined}>{it.hint}</span>
                </span>
              ) : <span className="flex-1">{it.label}</span>}
              {it.kbd && <kbd className="font-sans text-[11px] text-muted">{it.kbd}</kbd>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
