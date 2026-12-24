// What a chat on the demo's build cards reaches of Flow's own (design.md section 53), as its agent's tools give it
// (lib/flowdecidemcp.py): asked to push, open the pull request, update from the base, test or approve the plan, it offers
// that step's button; told what to decide on a finding, it is recorded; "From now on, …" is a change to what it does,
// proposed; and an edit asked for while Flow works on the code is kept (fixtures-busy.ts). All of it invented demo data.
import { editsWaiting, type FlowStep } from '../shared/chatsteps'
import type { DecisionChoice, StreamLine, TaskStatus } from '../shared/types'

export interface ChatAsk {
  say: string
  offer?: { step: FlowStep; then?: FlowStep }
  /** What the change should do from now on, in one line. */
  change?: string
  decide?: { key: string; decision: DecisionChoice; note: string }
  /** The edit kept for when the code is free. */
  edit?: string
}

const OFFERS: [RegExp, FlowStep, string][] = [
  [/^push (it|this)\b/i, 'push', 'You can push it from the button below.'],
  [/^open (the|a|its) (pr|pull request)\b/i, 'open_pr', 'You can open it from the button below.'],
  [/^(rebase on|bring in|update from) (the )?(main|base)\b/i, 'update_base', 'Flow brings in the latest main from the button below.'],
  [/^(run|rerun) the tests\b/i, 'run_tests', 'You can start the tests from the button below.'],
  [/^approve the plan\b/i, 'approve_plan', 'The plan covers what we settled. You can approve it below.']
]

/** What a message to a card's chat asks for beside an answer; null when it is one the demo answers as usual. `edited`:
 * the chat's edits wait for their check. `held`: Flow is working on the code. */
export function chatAsk(message: string, s: TaskStatus, session: string, edited: boolean, held: boolean): ChatAsk | null {
  const said = message.trim()
  for (const [asks, step, say] of OFFERS)
    if (asks.test(said) && (session === 'plan') === (step === 'approve_plan'))
      return step === 'push' && edited ? { say: 'The edits made here are checked first; then you can push.', offer: { step: 'done_discussing', then: 'push' } } : { say, offer: { step } }
  const change = /^from now on,? (.+)/i.exec(said)?.[1]
  if (change && session !== 'plan') return { say: 'I worked out that change; it is below, as it is now and as it would be.', change }
  const finding = /^(drop|fix) the finding\b[,:]?\s*(.*)/i.exec(said)
  const open = finding && s.findings?.open.find((f) => !f.pending_fix)
  if (finding && open) return { say: 'Done: it is recorded on the finding.', decide: { key: open.key, decision: finding[1].toLowerCase() as 'drop' | 'fix', note: finding[2].trim() } }
  if (held && session !== 'plan' && /^(rename|also) /i.test(said)) return { say: `Flow is testing this code right now, so I keep that edit and make it here as soon as it is free.${editsWaiting(s, session) ? ' It goes with the one waiting already.' : ''}`, edit: said }
  return null
}

/** Whether a transcript's last turn gave something through its tools: a step, a decision, a change. */
export function gaveSomething(lines: readonly StreamLine[]): boolean {
  const from = lines.findLastIndex((l) => l.type === 'flow' && l.event === 'turn_start')
  return lines.slice(from + 1).some((l) => l.type === 'flow' && ['step_offered', 'recorded', 'change_proposed'].includes(String(l.event)))
}
