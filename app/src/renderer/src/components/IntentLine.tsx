// A row's own requests, said on the row (renderer/src/intent.ts, `line: true`): the newest one that has something to
// say. Saved: what it waits for, with Cancel. Failed: the reason in plain words, with Try again. Not needed: the reason,
// once. A start that never showed: that it didn't start, with Try again. Pending and started say nothing here: the
// row itself shows the click's result (its overlay).
import type { IntentView } from '../intent'
import { cn } from '../ui/cn'

const SAYS = new Set(['saved', 'failed', 'not_needed', 'late'])

/** The newest of these requests that has a line to show on its row. */
export const sayingOf = (views: IntentView[]): IntentView | null => {
  for (let i = views.length - 1; i >= 0; i--) if (SAYS.has(views[i].phase)) return views[i]
  return null
}

export function IntentLine({ views, className, testid = 'intent-line' }: { views: IntentView[]; className?: string; testid?: string }) {
  const v = sayingOf(views)
  if (!v) return null
  const failed = v.phase === 'failed' || v.phase === 'late'
  const line = v.phase === 'late' ? 'That didn’t start.' : v.line
  if (!line) return null
  return (
    <p className={cn('m-0 flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-[12px]', failed ? 'text-failed' : 'text-muted', className)}
      role={failed ? 'alert' : undefined} data-testid={testid} data-phase={v.phase}>
      <span className="min-w-0">{line}</span>
      {failed && <Link onClick={v.retry} testid={`${testid}-retry`}>Try again</Link>}
      {v.phase === 'saved' && <Link onClick={v.cancel} testid={`${testid}-cancel`} intent="intent.cancel">Cancel</Link>}
    </p>
  )
}

function Link({ onClick, testid, intent, children }: { onClick: () => void; testid: string; intent?: string; children: string }) {
  return (
    <button type="button" onClick={onClick} data-testid={testid} data-intent={intent}
      className="flex-none cursor-pointer rounded-sm font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
      {children}
    </button>
  )
}
