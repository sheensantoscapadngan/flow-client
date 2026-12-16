// Show details on a review that did not finish (design.md section 24): each failed review's log, why in a line above
// it, with Copy. Several failed: one at a time, picked by name. On a review card and a build card alike.
import { useState } from 'react'
import { failedWhy } from '../../../shared/failed'
import type { FailedReview } from '../../../shared/types'
import { cn } from '../ui/cn'
import { LogView } from './LogView'

const named = (r: FailedReview) => (r.name ? r.name.charAt(0).toUpperCase() + r.name.slice(1) : r.lane)

export function FailedReviews({ task, reviews }: { task: string; reviews: FailedReview[] }) {
  const [pick, setPick] = useState(0)
  if (!reviews.length) return null
  const r = reviews[Math.min(pick, reviews.length - 1)]
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="failed-reviews">
      {reviews.length > 1 && (
        <div className="flex min-w-0 flex-wrap gap-1" role="tablist" aria-label="Reviews that didn't finish">
          {reviews.map((x, i) => (
            <button key={x.lane} type="button" role="tab" aria-selected={x === r} onClick={() => setPick(i)} data-testid="failed-review"
              className={cn('cursor-pointer rounded-full border px-2.5 py-0.5 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                x === r ? 'border-border-strong bg-surface-2 text-text' : 'border-border text-muted hover:text-text')}>
              {named(x)}
            </button>
          ))}
        </div>
      )}
      <LogView key={r.lane} task={task} log={r.log} testid="failed-review-log"
        reason={`${named(r)}: ${failedWhy(r) || "it stopped before writing its report."}`} />
    </div>
  )
}
