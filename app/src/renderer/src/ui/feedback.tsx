// Page-level feedback: a Banner for a problem with the page, an EmptyState for a list with nothing in it
// yet, Skeleton blocks the same height as what they stand in for, and Freshness, the quiet line beside a list that
// refreshes in the background.
import { CircleAlert, LoaderCircle, TriangleExclamationPoint } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { cn } from './cn'
import { timeAgo } from '../api'

export function Banner({ tone = 'failed', busy, children, action, className, testid }: {
  tone?: 'failed' | 'needs'
  /** A spinner instead of the icon: something is being done about it. */
  busy?: boolean
  children: ReactNode
  action?: ReactNode
  className?: string
  testid?: string
}) {
  const Icon = tone === 'failed' ? CircleAlert : TriangleExclamationPoint
  return (
    <div role="status" data-testid={testid}
      className={cn('flex min-h-10 items-center gap-2.5 rounded-[10px] px-3 py-2 text-[13px]', tone === 'failed' ? 'bg-failed-soft' : 'bg-needs-soft', className)}>
      {busy ? <LoaderCircle className="size-3.5 flex-none animate-spin text-muted" aria-hidden />
        : <Icon className={cn('size-3.5 flex-none', tone === 'failed' ? 'text-failed' : 'text-needs')} aria-hidden />}
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  )
}

export function EmptyState({ title, line, action, children, className, testid }: {
  title: string
  line?: ReactNode
  action?: ReactNode
  children?: ReactNode
  className?: string
  testid?: string
}) {
  return (
    <div className={cn('mx-auto mt-12 flex max-w-[320px] flex-col items-center gap-1.5 text-center', className)} data-testid={testid}>
      <div className="text-[13px] font-medium text-text">{title}</div>
      {line && <p className="m-0 text-xs text-muted">{line}</p>}
      {action && <div className="mt-2.5">{action}</div>}
      {children}
    </div>
  )
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn('animate-pulse rounded-[10px] bg-surface-2', className)} />
}

/** How long "Updated just now" shows after a background read changed the list. */
const UPDATED_MS = 5000

/**
 * A list's freshness, quietly, in a section's header (design.md "Never blank"): "Updated just now" for a few seconds
 * after a background read changed it, and while reads keep failing, what could not be done and how old what shows is
 * ("Couldn't check GitHub just now · as of 2m ago"). Never red, never the error's own words: the list stays.
 */
export function Freshness({ failing, couldnt, at, changed, className }: {
  /** Reads have failed long enough to say so (useResource's `note`). */
  failing: boolean
  /** What could not be done, as the line says it: "Couldn't check GitHub just now". */
  couldnt: string
  /** When what shows was read (ms). */
  at: number | null
  /** When a read last changed what shows (ms). */
  changed: number | null
  className?: string
}) {
  const fresh = !failing && changed != null && Date.now() - changed < UPDATED_MS
  const [, tick] = useState(0)
  // Re-rendered once the "Updated just now" moment has passed, so it goes by itself.
  useEffect(() => {
    if (!fresh || changed == null) return
    const t = setTimeout(() => tick((n) => n + 1), Math.max(0, changed + UPDATED_MS - Date.now()) + 50)
    return () => clearTimeout(t)
  }, [fresh, changed])
  if (!failing && !fresh) return null
  const ago = at != null ? timeAgo(new Date(at).toISOString()) : ''
  return (
    <span className={cn('text-[11px] font-normal text-muted', className)} data-testid="freshness" role="status">
      {failing ? `${couldnt}${ago ? ` · as of ${ago}` : ''}` : 'Updated just now'}
    </span>
  )
}
