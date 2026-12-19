// A page heading that can be renamed in place (design.md section 24).
import { Pencil } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { cn } from './cn'

/**
 * A page's heading in full, wrapping onto more lines, with a visible pencil (design.md section 24: the page never
 * cuts the change's name, and renaming is never a tooltip-only hint). A click on the heading or the pencil, or
 * `editing` set from ⋯ › Rename, opens the field; Enter or leaving it saves, Esc puts it back. Saving closes it at
 * once (the new name shows); a refusal (`error`, from the page) opens it again with what was typed and why under it.
 */
export function EditableHeading({ value, onSave, error, editing, onEditing, label = 'Rename', className }: {
  value: string
  onSave: (title: string) => void
  error?: string | null
  editing: boolean
  onEditing: (on: boolean) => void
  label?: string
  className?: string
}) {
  const [draft, setDraft] = useState(value)
  const field = useRef<HTMLTextAreaElement>(null)
  const cancelled = useRef(false)
  const tried = useRef<string | null>(null)
  useEffect(() => {
    if (!editing) setDraft(value)
  }, [value, editing])
  useEffect(() => {
    if (!editing) return
    cancelled.current = false
    // Opened again by a refusal: what was typed, to correct or try again.
    if (error && tried.current) setDraft(tried.current)
    requestAnimationFrame(() => field.current?.select())
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once each time it opens
  }, [editing])
  const save = () => {
    if (cancelled.current) return
    const next = draft.replace(/\s+/g, ' ').trim()
    cancelled.current = true
    if (next && next !== value) onSave((tried.current = next))
    onEditing(false)
  }
  const text = 'm-0 text-[20px] leading-[1.3] font-semibold tracking-[-0.01em] text-text [overflow-wrap:anywhere]'
  if (!editing)
    return (
      <h1 className={cn(text, 'group/h', className)} data-testid="change-title">
        <span className="cursor-text" onClick={() => onEditing(true)}>{value}</span>
        <button type="button" onClick={() => onEditing(true)} aria-label={label} title={label} data-testid="title-edit"
          className="ml-1.5 inline-flex size-6 translate-y-[-2px] cursor-pointer items-center justify-center rounded-md align-middle text-faint outline-none transition-colors duration-150 hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5">
          <Pencil />
        </button>
      </h1>
    )
  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      <textarea ref={field} value={draft} aria-label={label} data-testid="title-input" maxLength={120} rows={2}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.preventDefault(), void save())
          else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), (cancelled.current = true), setDraft(value), onEditing(false))
        }}
        className={cn(text, '-mx-1.5 w-full resize-none rounded-md border border-border-strong bg-surface px-1.5 py-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/60')} />
      {error && <span role="alert" className="text-[12px] text-failed" data-testid="title-error">{error}</span>}
    </div>
  )
}
