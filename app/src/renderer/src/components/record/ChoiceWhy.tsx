// A choice where it applies (design.md section 19, 0.5.1): on a Behaviour row's pane and beside the code it shaped,
// who chose it, what and why, with whether it is followed, and Ask and Change. A decision the running app breaks leads a broken
// row's list, worded "Goes against: …": the one place that failure is said. Everything comes from the record already
// in hand, so it shows at once.
import type { ReactNode } from 'react'
import { useDisplay } from '../../names'
import { FLOW_REASON, followedOf, whoLabel, type CardRecord, type RecDecision } from '../../../../shared/record'
import { outcomeOf, rowReason } from '../../../../shared/decided'
import { cn } from '../../ui/cn'
import { FollowedChip } from './Followed'

/** One choice: "Goes against: <chosen>" on a broken row, else what was asked and chosen; then who chose it and why. */
export function ChoiceWhy({ d, record, against = false, onAsk, onChange, changes, className }: {
  d: RecDecision
  record: Pick<CardRecord, 'evidence'>
  /** What the row saw goes against it. */
  against?: boolean
  onAsk?: () => void
  /** On the person's own change, wherever Ask is (design.md section 49), and what becomes of one asked here. */
  onChange?: () => void
  changes?: ReactNode
  className?: string
}) {
  const { displayText } = useDisplay()
  const f = followedOf(record, d)
  const chosen = displayText(outcomeOf(d)?.label ?? d.chosen ?? '')
  const why = rowReason(d)
  return (
    <div className={cn('flex flex-col gap-0.5 text-[13px]', className)} data-testid="choice-why" data-entity={d.id} data-against={against || undefined}>
      <div className="flex min-w-0 items-start gap-2">
        <div className="min-w-0 flex-1">
          {against ? (
            <span className="text-failed" data-testid="choice-against"><span className="font-medium">Goes against: </span>{chosen}</span>
          ) : (
            <>
              <span className="text-muted">{displayText(d.title)}</span>
              {chosen && <div className="font-medium text-text" data-testid="choice-chosen">{chosen}</div>}
            </>
          )}
        </div>
        {f && !against && <FollowedChip f={f} className="mt-px" />}
      </div>
      <div className="text-[12px] text-muted" data-testid="choice-who">
        {whoLabel(d)} chose this{why ? <>{d.whyBy ? `. ${FLOW_REASON}` : ': '}{displayText(why)}</> : '.'}
        {onAsk && (
          <>
            {' '}
            <button type="button" onClick={onAsk} data-testid="choice-ask"
              className="cursor-pointer rounded-sm font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">Ask</button>
          </>
        )}
        {onChange && (
          <>
            {' · '}
            <button type="button" onClick={onChange} data-testid="choice-change"
              className="cursor-pointer rounded-sm font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">Change</button>
          </>
        )}
      </div>
      {changes}
    </div>
  )
}
