// A searchable picker in the command-menu manner: a field that shows what is chosen, and on click (or typing) becomes
// a search box with a grouped list under it. Arrow keys move, Enter picks, Esc closes the list (not the dialog).
// The parent owns the query and the sections, so a list can come from the engine, filtered as the person types.
import { ChevronsUpDown, LoaderCircle, Search } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { cn } from '../ui/cn'
import { mod } from '../os'

export interface PickerItem {
  key: string
  label: ReactNode
  /** A second, quieter part of the row (where a repository is, a ticket's state). */
  detail?: ReactNode
  icon?: ReactNode
  /** Right-aligned (a ticket's key, "default"). */
  trail?: ReactNode
}

export interface PickerSection {
  title: string
  items: PickerItem[]
  /** A line under the section's rows: why a list is short, an action to take. */
  note?: ReactNode
}

export function Picker({ label, value, placeholder, query, onQuery, sections, onPick, loading, empty, footer, disabled, testid, className, listClassName }: {
  label: string
  /** What is chosen, as the closed field shows it; nothing shows the placeholder. */
  value: ReactNode
  placeholder: string
  query: string
  onQuery: (q: string) => void
  sections: PickerSection[]
  onPick: (key: string) => void
  loading?: boolean
  empty?: string
  /** Under the list, always (an error, organisations to authorize). */
  footer?: ReactNode
  disabled?: boolean
  testid: string
  className?: string
  /** The open list's box, for a field narrower than its rows (a branch beside a repository): its width, its side. */
  listClassName?: string
}) {
  const [open, setOpen] = useState(false)
  const [chosenIndex, setActive] = useState(0)
  // A list that shrank under a resting mouse can leave the highlight past its end.
  const input = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const items = sections.flatMap((s) => s.items)
  const active = Math.max(0, Math.min(chosenIndex, items.length - 1))

  useEffect(() => setActive(0), [query, sections.length])
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const show = () => {
    if (disabled) return
    setOpen(true)
    requestAnimationFrame(() => input.current?.focus())
  }
  const pick = (key: string) => {
    onPick(key)
    setOpen(false)
    onQuery('')
  }
  const keyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((a) => Math.min(items.length - 1, a + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(0, a - 1))
    } else if (e.key === 'Enter' && !mod(e) && items[active]) {
      e.preventDefault()
      pick(items[active].key)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    } else if (e.key === 'Tab') {
      setOpen(false)
    }
  }

  let index = -1
  return (
    <div ref={root} className={cn('relative min-w-0', className)} data-testid={testid} data-open={open}>
      {open ? (
        <div className="flex h-9 items-center gap-2 rounded-md border border-ring/70 bg-surface px-2.5 shadow-[0_0_0_3px_color-mix(in_srgb,var(--ring)_18%,transparent)]">
          <Search className="size-3.5 flex-none text-faint" aria-hidden />
          <input ref={input} role="combobox" aria-expanded aria-controls={id} aria-label={label} value={query} placeholder={placeholder}
            onChange={(e) => onQuery(e.target.value)} onKeyDown={keyDown} spellCheck={false} autoComplete="off"
            className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] text-text shadow-none outline-none placeholder:text-faint focus:border-0 focus:shadow-none"
            data-testid={`${testid}-search`} />
          {loading && <LoaderCircle className="size-3.5 flex-none animate-spin text-faint" aria-label="Loading" />}
        </div>
      ) : (
        <button type="button" disabled={disabled} onClick={show} aria-label={label}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || (e.key.length === 1 && !e.metaKey && !e.ctrlKey)) {
              show()
              if (e.key.length === 1) onQuery(e.key)
              e.preventDefault()
            }
          }}
          className="flex h-9 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md border border-border-strong bg-surface px-2.5 text-left text-[13px] outline-none transition-colors duration-150 ease-out hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-default disabled:opacity-60"
          data-testid={`${testid}-button`}>
          <span className="flex min-w-0 flex-1 items-center gap-2">{value ?? <span className="truncate text-muted">{placeholder}</span>}</span>
          <ChevronsUpDown className="size-3.5 flex-none text-faint" aria-hidden />
        </button>
      )}
      {open && (
        <div id={id} ref={list} role="listbox" aria-label={label}
          className={cn('absolute top-[calc(100%+4px)] right-0 left-0 z-30 max-h-[300px] overflow-y-auto rounded-lg border border-border-strong bg-surface p-1 shadow-xl', listClassName)}
          data-testid={`${testid}-list`}>
          {sections.map((s) => (s.items.length || s.note ? (
            <div key={s.title} className="py-0.5" data-testid={`${testid}-section`} data-title={s.title}>
              <div className="px-2 pt-1.5 pb-1 text-[11px] font-medium text-muted">{s.title}</div>
              {s.items.map((it) => {
                const i = ++index
                return (
                  <div key={it.key} role="option" aria-selected={i === active} data-index={i} data-key={it.key}
                    onMouseEnter={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(it.key)}
                    className={cn('flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-[13px]', i === active && 'bg-hover')}
                    data-testid={`${testid}-option`}>
                    {it.icon && <span className="flex flex-none text-muted [&_svg]:size-3.5">{it.icon}</span>}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{it.label}</span>
                      {it.detail && <span className="truncate text-[12px] text-muted">{it.detail}</span>}
                    </span>
                    {it.trail && <span className="flex-none text-[11px] text-muted">{it.trail}</span>}
                  </div>
                )
              })}
              {s.note && <div className="px-2 py-1.5 text-[12px] text-muted">{s.note}</div>}
            </div>
          ) : null))}
          {!items.length && !sections.some((s) => s.note) && (
            loading ? (
              <div className="flex flex-col gap-1 p-1" aria-label="Loading">
                {[0, 1, 2].map((n) => <div key={n} className="h-8 animate-pulse rounded-md bg-surface-2" />)}
              </div>
            ) : (
              <div className="px-2 py-3 text-center text-[12px] text-muted" data-testid={`${testid}-empty`}>{empty ?? 'Nothing matches'}</div>
            )
          )}
          {footer && <div className="border-t border-border px-2 pt-2 pb-1.5 text-[12px] text-muted">{footer}</div>}
        </div>
      )}
    </div>
  )
}
