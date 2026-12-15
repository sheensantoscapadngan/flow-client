// A page heading that can be renamed in place (design.md section 24).
import { Pencil } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { cn } from './cn'

/**
 * A page's heading in full, wrapping onto more lines, with a visible pencil (design.md section 24: the page never
 * cuts the change's name, and renaming is never a tooltip-only hint). A click on the heading or the pencil, or
 * `editing` set from ⋯ › Rename, opens the field; Enter or leaving it saves, Esc puts it back.
 */
export function EditableHeading({ value, onSave, error, editing, onEditing, label = 'Rename', className }: {
  value: string
  onSave: (title: string) => Promise<void>
  error?: string | null
  editing: boolean
  onEditing: (on: boolean) => void
  label?: string
  className?: string
}) {
  const [draft, setDraft] = useState(value)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const cancelled = useRef(false)
  useEffect(() => {
    if (!editing) setDraft(value)
  }, [value, editing])
  useEffect(() => {
    if (editing) (cancelled.current = false), setFailed(false), field.current?.select()
  }, [editing])
  const save = async () => {
    if (cancelled.current) return
    const next = draft.replace(/\s+/g, ' ').trim()
    if (!next || next === value) return onEditing(false)
    cancelled.current = true
    setBusy(true)
    try {
      await onSave(next)
      onEditing(false)
    } catch {
      cancelled.current = false
      setFailed(true)
      requestAnimationFrame(() => field.current?.focus())
    }
    setBusy(false)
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
      <textarea ref={field} value={draft} disabled={busy} aria-label={label} data-testid="title-input" maxLength={120} rows={2}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.preventDefault(), void save())
          else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), (cancelled.current = true), setDraft(value), onEditing(false))
        }}
        className={cn(text, '-mx-1.5 w-full resize-none rounded-md border border-border-strong bg-surface px-1.5 py-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/60')} />
      {failed && error && <span role="alert" className="text-[12px] text-failed" data-testid="title-error">{error}</span>}
    </div>
  )
}
