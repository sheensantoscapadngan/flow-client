// A tab whose content a run is still writing (shared/rungate.ts): one calm waiting state that says what Flow is doing,
// the same step and time left as the Next panel's line (its bar stays the panel's alone), instead of a half-made
// list. A later round keeps the last round's content under one slim line. What needs the person (Do the step, the
// chat) stays outside it.
import type { ReactNode } from 'react'
import { progressLine, whenWords } from '../../../shared/progress'
import { runGate, type GateTab } from '../../../shared/rungate'
import type { TaskStatus } from '../../../shared/types'
import { LiveLine, useNow } from './Progress'
import { cn } from '../ui/cn'

const SAYS = {
  review: { title: 'Flow is reviewing the change', line: 'This fills in when the review is done. Nothing needed from you.' },
  build: { title: 'Flow is checking what the reviews found', line: 'The findings show here once they are checked against the code. Nothing needed from you.' }
}

export function RunGate({ s, kind, tab, below, className, children }: {
  s: TaskStatus
  kind: 'build' | 'review'
  tab: GateTab
  /** Shown under the waiting state: something worth reading meanwhile (a review's PR in its author's words). */
  below?: ReactNode
  className?: string
  children: ReactNode
}) {
  const gate = runGate(s, kind, tab)
  const w = gate.state === 'open' ? null : gate.working
  const now = useNow(Boolean(w))
  if (gate.state === 'open') return <>{children}</>
  if (gate.state === 'updating') {
    const when = w ? whenWords(w, now) : ''
    return (
      <>
        <div className={cn('mb-3 flex min-h-7 items-center gap-2 text-[12px] text-muted', className)} role="status" data-testid="run-gate-updating" data-tab={tab}>
          <span className="size-1.5 flex-none animate-pulse rounded-full bg-running" aria-hidden />
          <span className="min-w-0">
            {gate.again === 'followup' ? 'Reviewing the new commits.' : 'Reviewing again.'} This updates when it’s done.
            {when && <span className="tabular-nums"><span aria-hidden className="text-faint"> · </span>{when}</span>}
          </span>
        </div>
        {children}
      </>
    )
  }
  const says = SAYS[kind]
  return (
    <>
      <div className={cn('rounded-[10px] border border-border bg-surface px-4 py-3', className)} role="status" data-testid="run-gate" data-tab={tab}>
        <div className="flex items-center gap-2 text-[13px] font-medium text-text">
          <span className="size-1.5 flex-none animate-pulse rounded-full bg-running" aria-hidden />
          {says.title}
        </div>
        {w && <div className="mt-0.5 truncate text-[12px] text-muted tabular-nums" data-testid="run-gate-progress">{progressLine(w, now, false)}</div>}
        {/* What it is doing right now, so the wait never reads as hung. */}
        {w && <LiveLine w={w} now={now} testid="run-gate-now" className="mt-0.5" />}
        <p className="m-0 mt-2 text-[12px] text-muted">{says.line}</p>
      </div>
      {below}
    </>
  )
}
