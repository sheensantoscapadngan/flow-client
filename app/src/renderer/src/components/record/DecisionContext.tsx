// What lets the person answer an open item from its card alone (design.md section 19, "Decisions"): when its answer
// starts to matter and to whom, and what each answer means, written once by the agent that raised it (the plan-task
// skill's `when` and `outcomes`, the walkthrough-doc skill's `when`, `if_fix`/`if_accept`, `if_raise`/`if_drop`). An
// item written before those has none of them, and this shows nothing.
import { useDisplay } from '../../names'
import type { DecisionOutcome } from '../../../../shared/types'

/** "If you fix it first": an answer that is a verb ("Fix it first", "Drop it") is said as what the person does. */
const VERB = /^(fix|accept|raise|drop|comment)\b/i

export function DecisionContext({ when, outcomes, asks, testid }: {
  when?: string | null
  outcomes?: DecisionOutcome[]
  /** The question a point worth raising puts, on a line of its own. */
  asks?: string | null
  /** The testids' start: `choice` for a walkthrough choice, `decision` for an open decision. */
  testid: 'choice' | 'decision'
}) {
  const { displayText } = useDisplay()
  const said = (outcomes ?? []).filter((o) => o.then.trim())
  if (!when && !asks && said.length === 0) return null
  return (
    <div className="mt-1.5 flex flex-col gap-0.5 text-[12px] text-muted [overflow-wrap:anywhere]" data-testid={`${testid}-context`}>
      {asks && <p className="m-0" data-testid={`${testid}-asks`}>It asks: {displayText(asks)}</p>}
      {when && <p className="m-0" data-testid={`${testid}-when`}><span className="font-medium text-text">Matters when:</span> {displayText(when)}</p>}
      {said.map((o) => (
        <p key={o.option} className="m-0" data-testid={`${testid}-outcome`}>
          <span className="font-medium text-text">{VERB.test(o.option) ? `If you ${o.option.charAt(0).toLowerCase()}${o.option.slice(1)}:` : `${displayText(o.option)}:`}</span> {displayText(o.then)}
        </p>
      ))}
    </div>
  )
}
