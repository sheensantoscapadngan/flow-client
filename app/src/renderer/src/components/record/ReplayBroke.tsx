// A test whose replay couldn't do a step, called out (design.md section 41, "A replay that broke"): "Replay broke at
// step 2", the step and why in plain words, and Test again beside it, the only way on besides replaying it again. It
// sits on the test's line in All N tests and under the test on each behaviour row it proves. Never a failure, and
// nothing is retried by itself: only the person's Test again starts a run.
import { MonitorX } from 'lucide-react'
import { brokeWords, type ReplayBroke } from '../../../../shared/replay'
import { cn } from '../../ui/cn'
import { Replay } from '../Replay'
import { RetestLink, type Retest } from './Retest'

export function ReplayBrokeNote({ task, scenario, c, retest, className }: {
  task: string
  scenario: string
  c: ReplayBroke
  /** Test again on the card, or null where the card can't run its code now (the call-out still says what happened). */
  retest: Retest | null
  className?: string
}) {
  const w = brokeWords(c)
  return (
    <div className={cn('flex min-w-0 items-start gap-2 rounded-md border border-needs/30 bg-needs-soft px-3 py-2 text-[12px]', className)}
      role="note" data-testid="replay-broke" data-step={c.step}>
      <MonitorX className="mt-0.5 size-3.5 flex-none text-needs" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="m-0 font-medium text-text" data-testid="replay-broke-title">{w.title}</p>
        <p className="m-0 text-text" data-testid="replay-broke-reason">{w.reason}</p>
        <p className="m-0 text-muted">{w.hint}</p>
        {/* Under the words, so they keep the row's width in a narrow column (the browser pane open beside the card). */}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {retest && <RetestLink retest={retest} ids={[scenario]} strong />}
          <Replay task={task} scenario={scenario} />
        </div>
      </div>
    </div>
  )
}
