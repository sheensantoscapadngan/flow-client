// A searchable picker in the command-menu manner: a field that shows what is chosen, and on click (or typing) becomes
// a search box with a grouped list under it. Arrow keys move, Enter picks, Esc closes the list (not the dialog).
// The parent owns the query and the sections, so a list can come from the engine, filtered as the person types.
// A list that changes while it is open (GitHub answered) holds still under the person: rows keep their place, new ones
// go to the end, one that left says so where it was, and the highlight stays on its row (shared/picks.ts steadyRows).
import { ChevronsUpDown, LoaderCircle, Search } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { steadyRows } from '../../../shared/picks'
import { cn } from '../ui/cn'
import { useFloat } from '../ui/float'
import { mod } from '../os'

export interface PickerItem {
  key: string
  label: ReactNode
  /** A second, quieter part of the row (where a repository is, a ticket's state). */
  detail?: ReactNode
  icon?: ReactNode
  /** Right-aligned (a ticket's key, "default"). */
  trail?: ReactNode
  /** It left the list while the list was open (steadyRows): in its place, not to pick. */
  gone?: boolean
}

/** The open list's height at most. */
const LIST = 300

/** The most rows a section shows; typing finds the rest, however many there are. */
const ROWS = 200

export interface PickerSection {
  /** Its heading; '' for none. */
  title: string
  items: PickerItem[]
  /** A line under the section's rows: why a list is short, an action to take. */
  note?: ReactNode
  /** Rows shown, when fewer than ROWS, and what follows them when there are more (`all`: how many in all). */
  max?: number
  more?: (all: number) => ReactNode
  /** What a row that leaves the list while it is open says, in its place; `keep`: such a row stays as it was; with
   * neither, it goes. */
  gone?: string
  keep?: boolean
}

export function Picker({ label, value, placeholder, query, onQuery, sections, onPick, loading, empty, footer, disabled, testid, className, listWidth, onClose }: {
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
  /** The open list's width, for a field narrower than its rows (a branch beside a repository). */
  listWidth?: number
  /** It is there only while it is open, in the place of the button that opened it (a chip, a title): called once its
   * list closes, picked from or not. */
  onClose?: () => void
}) {
  const [open, setOpened] = useState(Boolean(onClose))
  const closed = useRef(onClose)
  closed.current = onClose
  const setOpen = (on: boolean) => {
    setOpened(on)
    if (!on) closed.current?.()
  }
  // The highlighted row, by its key: rows that come in around it leave it where it is. Null: the first one.
  const [chosen, setChosen] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const float = useFloat(open, { want: LIST, width: listWidth ?? 'field', from: listWidth ? 'end' : 'start' })
  const root = float.field.ref
  const list = float.list.ref
  const id = useId()
  // What each section showed since the list opened, or since what is typed changed.
  const held = useRef<{ of: string | null; rows: Map<string, PickerItem[]> }>({ of: null, rows: new Map() })
  const of = open ? query : null
  if (held.current.of !== of) held.current = { of, rows: new Map() }
  const listed = open ? new Set(sections.flatMap((s) => s.items.map((r) => r.key))) : null
  const shown = sections.map((s) => {
    if (!listed) return { ...s, rows: [] }
    const here = new Set(s.items.map((r) => r.key))
    const rows = steadyRows(held.current.rows.get(s.title) ?? null, s.items, s.max ?? ROWS, s.gone ? 'mark' : s.keep ? 'keep' : 'go')
      // One that moved to another section (cloned meanwhile) shows there.
      .filter((r) => here.has(r.key) || !listed.has(r.key))
    if (rows.length) held.current.rows.set(s.title, rows)
    return { ...s, rows }
  })
  const items = shown.flatMap((s) => s.rows.filter((r) => !r.gone))
  const active = Math.max(0, items.findIndex((r) => r.key === chosen))
  const move = (by: number) => setChosen(items[Math.max(0, Math.min(items.length - 1, active + by))]?.key ?? null)

  useEffect(() => setChosen(null), [query, open])
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  // Rows that came in above the highlighted one: the list scrolls by as much, so it stays under the pointer.
  const place = useRef<{ key: string; of: string | null; top: number } | null>(null)
  useLayoutEffect(() => {
    const box = list.current
    const row = box?.querySelector<HTMLElement>(`[data-index="${active}"]`)
    const was = place.current
    if (!box || !row) return void (place.current = null)
    const key = items[active].key
    if (chosen !== null && was?.key === key && was.of === of && was.top !== row.offsetTop) box.scrollTop += row.offsetTop - was.top
    place.current = { key, of, top: row.offsetTop }
  })
  useEffect(() => {
    if (chosen !== null) list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [chosen])

  // The search box has the keys from the frame it shows in, so the first letter or Esc is never lost.
  useLayoutEffect(() => {
    if (open) input.current?.focus()
  }, [open])
  const show = () => {
    if (disabled) return
    setOpen(true)
  }
  const pick = (key: string) => {
    onPick(key)
    onQuery('')
    setOpen(false)
  }
  const keyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      move(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      move(-1)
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
    <div {...float.field} className={cn('min-w-0', className)} data-testid={testid} data-open={open}>
      {open ? (
        <div className="flex h-9 items-center gap-2 rounded-md border border-ring/70 bg-surface px-2.5 shadow-[0_0_0_3px_color-mix(in_srgb,var(--ring)_18%,transparent)]">
          <Search className="size-3.5 flex-none text-faint" aria-hidden />
          <input ref={input} role="combobox" aria-expanded aria-controls={id} aria-label={label} value={query} placeholder={placeholder}
            onChange={(e) => onQuery(e.target.value)} onKeyDown={keyDown} spellCheck={false} autoComplete="off"
            className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] text-text shadow-none outline-none placeholder:text-faint focus:border-0 focus:shadow-none"
            data-testid={`${testid}-search`} />
          {loading && <LoaderCircle className="size-3.5 flex-none animate-spin text-faint" aria-label="Checking for more" data-testid={`${testid}-reading`} />}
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
        <div id={id} {...float.list} role="listbox" aria-label={label}
          className="overflow-y-auto overscroll-contain rounded-lg border border-border-strong bg-surface p-1 text-text shadow-xl"
          data-testid={`${testid}-list`}>
          {shown.map((s) => (s.rows.length || s.note ? (
            <div key={s.title} className="py-0.5" data-testid={`${testid}-section`} data-title={s.title}>
              {s.title && <div className="px-2 pt-1.5 pb-1 text-[11px] font-medium text-muted">{s.title}</div>}
              {s.rows.map((it) => {
                if (it.gone) return (
                  <div key={it.key} role="option" aria-disabled aria-selected={false} onMouseDown={(e) => e.preventDefault()}
                    className="flex min-h-8 items-center gap-2 rounded-md px-2 py-1 text-[13px] text-faint" data-testid={`${testid}-gone`}>
                    {it.icon && <span className="flex flex-none [&_svg]:size-3.5">{it.icon}</span>}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate line-through">{it.label}</span>
                      {it.detail && <span className="truncate text-[12px]">{it.detail}</span>}
                    </span>
                    <span className="flex-none text-[11px]">{s.gone}</span>
                  </div>
                )
                const i = ++index
                return (
                  <div key={it.key} role="option" aria-selected={i === active} data-index={i} data-key={it.key}
                    onMouseEnter={() => setChosen(it.key)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(it.key)}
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
              {s.items.length > s.rows.length && <div className="px-2 py-1.5 text-[12px] text-muted" data-testid={`${testid}-more`}>{s.more ? s.more(s.items.length) : `${s.items.length - s.rows.length} more. Type to find one.`}</div>}
              {s.note && <div className="px-2 py-1.5 text-[12px] text-muted" data-testid={`${testid}-note`}>{s.note}</div>}
            </div>
          ) : null))}
          {!shown.some((s) => s.rows.length || s.note) && (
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
