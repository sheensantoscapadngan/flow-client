// Before the build (design.md sections 17 and 18): the plan's intended behaviour, as one list of its acceptance
// criteria, then the test scenarios that will show them. Its decisions about code are the How it's built tab's.
import { behaviourRef, type Intended, type PlannedScenario } from '../../../../shared/behaviour'
import { displayText } from '../../../../shared/display'
import { Badge } from '../../ui/badge'
import { EmptyState } from '../../ui/feedback'
import { Askable } from './context'
import { Trailing } from './slots'
import { Inline } from './Md'
import { Criteria, Part, Question } from './Parts'

// What a test showed, in the words a behaviour's status uses everywhere else (QA fresh P6: "Passed" here, "Proven" on
// the old Evidence tab).
const RESULT: Record<string, { label: string; tone: 'ready' | 'failed' | 'needs' | 'neutral' }> = {
  pass: { label: 'Proven', tone: 'ready' },
  fail: { label: 'Fails', tone: 'failed' },
  'needs-you': { label: 'Not proven', tone: 'neutral' },
  untestable: { label: 'Not proven', tone: 'neutral' }
}

/** The plan's test scenarios; on a finished card, what each test showed, with its result as the one chip. */
function Scenarios({ items, done = false }: { items: PlannedScenario[]; done?: boolean }) {
  return (
    <div className="divide-y divide-border rounded-[10px] border border-border bg-surface" data-testid="planned-scenarios">
      {items.map((t, i) => (
        <Askable key={t.id} about={behaviourRef('scenario', t.question ?? 'behaves', t.name, t.id)} quote={() => ({ text: `${t.name}${t.expected ? `. Expected: ${t.expected}` : ''}`, where: 'Test scenarios' })} className="px-4 py-2.5">
          <div className="flex items-start gap-2 pr-[var(--ask-gutter,4rem)] text-[13px]">
            <span className="w-5 flex-none text-right text-[12px] leading-5 text-faint tabular-nums">{i + 1}.</span>
            <span className="min-w-0 flex-1 font-medium">{displayText(done ? t.expected ?? t.name : t.name)}</span>
            {!done && <Trailing b={behaviourRef('scenario', t.question ?? 'behaves', t.name, t.id)} />}
            {t.result && RESULT[t.result] && <Badge tone={RESULT[t.result].tone} className="flex-none">{RESULT[t.result].label}</Badge>}
          </div>
          {t.expected && !done && <div className="mt-0.5 pl-7 text-[12px] text-muted">Expected: <Inline text={t.expected} /></div>}
        </Askable>
      ))}
    </div>
  )
}

/**
 * The plan's intended behaviour, before there is anything built to show it; `done`, a finished card's, read back from
 * its plan and test pass when Flow wrote no walkthrough for it. One list: the questions the plan
 * sorts its criteria by are not headings to show, and its decisions are the Decisions tab's (QA 2026-12-13), or How
 * it's built's when they are about code.
 */
export function IntendedView({ plan, done = false }: { plan: Intended; done?: boolean }) {
  const { criteria } = plan
  if (!criteria.length && !plan.scenarios.length && !plan.decisions.length)
    return <EmptyState testid="intended-empty" title="No plan yet" line="Flow writes the plan in Chat. What the change will do shows here, and once it is built, the proof." />
  return (
    // Before anything is tested, each row saying "Not proven" repeats the lead: only the decision chips show.
    <div data-testid="intended" className={!done && !plan.proven ? '[&_[data-testid=evidence-chip]]:hidden' : undefined}>
      {!done && (
        <p className="m-0 mt-1 text-[13px] text-muted" data-testid="intended-lead">
          What the plan says the change will do. {plan.proven ? 'The tests have ticked off what they showed.' : 'Once it is built and tested, the proof ticks these off.'}
        </p>
      )}
      <Question id="behaves" title={done ? 'What it does' : 'What will be true'} testid="q-plan">
        {criteria.length > 0 && <Criteria items={criteria} />}
        {plan.scenarios.length > 0 && <Part label={done ? 'What the tests showed' : 'How the tests will show it'}><Scenarios items={plan.scenarios} done={done} /></Part>}
      </Question>
    </div>
  )
}
