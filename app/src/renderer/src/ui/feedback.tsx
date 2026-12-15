// Page-level feedback: a Banner for a problem with the page, an EmptyState for a list with nothing in it
// yet, and Skeleton blocks the same height as what they stand in for.
import { CircleAlert, LoaderCircle, TriangleExclamationPoint } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from './cn'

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
