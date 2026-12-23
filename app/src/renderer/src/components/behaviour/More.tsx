// Folding: a part reads as its answer and its top few items until the reader asks for more, and
// diagrams, contracts and media sit behind one row each.
import { ChevronRight } from 'lucide-react'
import { useEffect, useState, type HTMLAttributes, type ReactNode } from 'react'
import { cn } from '../../ui/cn'

/** One row standing for something long, "An export, from the click to the file · Show diagram"; it opens in place
 * and mounts its content only then (so a diagram draws when asked for). */
export function ShowRow({ label, detail, verb = 'Show', right, below, closed, children, testid, attrs, className, startOpen = false, fold, unfold, onToggle }: {
  label: ReactNode
  detail?: ReactNode
  /** What the row's end says it shows ("Show diagram"); null for a row whose chevron is enough (a test). */
  verb?: string | null
  right?: ReactNode
  /** Under the row's line, open or not (what changed since it was read). */
  below?: ReactNode
  /** Under the row's line while it is closed: what its content says for itself once open (a change asked of it). */
  closed?: ReactNode
  children: ReactNode
  testid?: string
  /** The row's own attributes; a read row's (record/ReadMark.tsx) carry its handlers too. */
  attrs?: HTMLAttributes<HTMLElement> & Record<`data-${string}`, string | undefined>
  className?: string
  /** Open at first: a part short and telling enough to read without asking. */
  startOpen?: boolean
  /** Closes the row when it turns true (marked read: it folds to its line). */
  fold?: boolean
  /** Opens the row when it turns true (read, and opened again: a click on it, a link or a search landing on it). */
  unfold?: boolean
  onToggle?: (open: boolean) => void
}) {
  const [open, setOpen] = useState(startOpen || Boolean(unfold))
  useEffect(() => {
    if (fold) setOpen(false)
  }, [fold])
  useEffect(() => {
    if (unfold) setOpen(true)
  }, [unfold])
  const toggle = () => {
    setOpen(!open)
    onToggle?.(!open)
  }
  return (
    <div className={cn('border-b border-border last:border-b-0', className)} data-testid={testid} data-open={open ? '' : undefined} {...attrs}>
      <div className="flex min-h-8 items-center gap-2">
        <button type="button" aria-expanded={open} onClick={toggle} data-testid="show-row"
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-1.5 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60 [&:hover_.verb]:text-text">
          <ChevronRight className={cn('size-3 flex-none text-muted transition-transform duration-150', open && 'rotate-90')} aria-hidden />
          <span className="min-w-0 flex-1 truncate">
            {label}
            {detail != null && detail !== '' && <span className="text-muted"> · {detail}</span>}
          </span>
          {verb !== null && <span className="verb flex-none text-[12px] text-muted transition-colors duration-150">{open ? 'Hide' : verb}</span>}
        </button>
        {right}
      </div>
      {below}
      {!open && closed}
      {open && <div className="pb-4 pt-1">{children}</div>}
    </div>
  )
}

/** Rows of ShowRow under one another, a hairline between them. */
export function ShowRows({ children, testid }: { children: ReactNode; testid?: string }) {
  return <div className="show-rows border-t border-border" data-testid={testid}>{children}</div>
}
