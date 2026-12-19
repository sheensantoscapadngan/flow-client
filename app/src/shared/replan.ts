// Changing an approved plan (design.md section 25), as the page shows it: an adjustment, not starting over. While the
// plan is open again the stepper keeps what was built ticked, with "Changing" on Planning; the Next panel is the banner
// "You're changing the plan" with Done changing and Cancel, and the old build's stops wait until it ends; Claude opens
// the conversation with what the plan does now and asks what should change, and the change's open findings and points
// are offered as places to start. No I/O: unit tested.
import type { NextAct, NextView, StepView } from './stages'
import type { TaskStatus } from './types'
import { planFindingKey, planReviewSection, planReviewWalk } from './planreview'

/** What Change the plan sends for the person: Claude answers with what the plan does now and asks what should change
 * (lib/flowreplan.py's prompt). */
export const REPLAN_OPENING = 'I want to change the plan.'
export const REPLAN_PLACEHOLDER = 'What should change in the plan?'
export const REPLAN_TITLE = "You're changing the plan"
export const REPLAN_START = "Say what should be different. Flow keeps what's built and redoes only the parts your change touches."

/** Finishing and opening the PR while the plan has changes not approved ask once (bin/flow ask_while_replanning,
 * status `replan.changed`): open it with what's built (`--anyway`), or approve the plan first. */
export const PLAN_ASKS = ['finish', 'pr', 'pr-now'] as const
export type PlanAsk = (typeof PLAN_ASKS)[number]
export const asksFirst = (s: Pick<TaskStatus, 'replan'>, action: string): action is PlanAsk =>
  Boolean(s.replan?.open && s.replan.changed) && (PLAN_ASKS as readonly string[]).includes(action)
export const PLAN_ASK_TITLE = "The plan has changes you haven't approved"
export const PLAN_ASK_BODY = "Open the PR with what's built?"

const built = (s: Pick<TaskStatus, 'stages'>, name: string) => ['done', 'stale'].includes(s.stages?.find((x) => x.name === name)?.status ?? '')

/**
 * The stepper while the plan is open again: Planning is where the person is, marked Changing; a later stage keeps its
 * tick, quieter, when it was done before (the code built, Flow's tests run): only what the change touches is redone.
 */
export function changingSteps(list: readonly { id: string; label: string }[], s: Pick<TaskStatus, 'stages'>): StepView[] {
  const kept: Record<string, boolean> = { building: built(s, 'implement'), discussion: built(s, 'test') }
  return list.map((x): StepView => x.id === 'planning' ? { id: x.id, label: x.label, status: 'needs', note: 'Changing' }
    : kept[x.id] ? { id: x.id, label: x.label, status: 'done', kept: true }
    : { id: x.id, label: x.label, status: 'later' })
}

/**
 * The banner's line and its two buttons while the plan is open again: Done changing (approve the new plan: the plan
 * review checks it, then Flow redoes what it changes) once there is a new plan to approve, and Cancel (the old plan back,
 * as it was) always. `stopped`: why Done changing's last try stopped, said instead of the line.
 */
export function changingView(s: TaskStatus, stopped: string | null = null): Pick<NextView, 'state' | 'says' | 'primary' | 'secondary'> {
  const cancel: NextAct = { kind: 'keep', label: 'Cancel' }
  const done: NextAct = { kind: 'action', label: 'Done changing', action: 'approve' }
  const plan = s.plan
  // An older engine does not say whether plan.md changed: its next step is still `plan` until there is one to approve.
  const changed = s.replan?.changed ?? (s.next?.action ?? 'plan') !== 'plan'
  const unanswered = plan?.unanswered ?? (plan?.open_decisions ?? []).filter((d) => !d.answer).map((d) => d.id)
  const wait = (says: string) => ({ state: 'needs_you' as const, says: stopped ?? says, primary: null, secondary: cancel })
  if (!changed || !plan?.exists) return wait(REPLAN_START)
  // The plan review's findings, as on a plan not approved yet (shared/planreview.ts): each answered on its row on
  // Decisions; once every serious one is, Flow revises the new plan and the plan review checks it again.
  const walk = planReviewWalk(plan)
  const section = planReviewSection(plan)
  const answer = (label: string): NextAct => walk?.needed[0] ? { kind: 'tab', label, tab: 'decisions', focus: planFindingKey(walk.needed[0]) } : { kind: 'tab', label, tab: 'decisions' }
  if (walk?.state === 'asked' && section?.phase !== 'answered') {
    if (section?.phase === 'due' || section?.phase === 'failed')
      return { state: 'needs_you', secondary: cancel, primary: { kind: 'action', label: section.phase === 'failed' ? 'Try again' : 'Revise the plan', action: 'revise-plan' },
        says: stopped ?? (section.phase === 'failed' ? "Flow couldn't revise the new plan with your answers." : 'Every finding from the plan review has your answer. Revise the new plan with them, and the plan review checks it again.') }
    return { state: 'needs_you', says: stopped ?? 'The plan review asked for changes to the new plan.', secondary: cancel,
      primary: answer(walk.needed.length === 1 ? 'Answer it' : 'Answer them') }
  }
  if (unanswered.length)
    return wait(`Flow needs your answer to ${unanswered.length === 1 ? 'a question' : `${unanswered.length} questions`} before the new plan is ready.`)
  if (!plan.valid) return wait('Flow is still updating the plan. Answer in the chat.')
  if (walk?.state === 'going')
    return { state: 'needs_you', primary: answer('Answer the rest'), secondary: cancel,
      says: stopped ?? `${walk.settled} of ${walk.findings.length} ${walk.findings.length === 1 ? 'finding' : 'findings'} from the plan review answered.` }
  if (walk?.state === 'settled')
    return { state: 'needs_you', primary: done, secondary: cancel,
      says: stopped ?? 'Every finding from the plan review is answered. Click Done changing: the plan review checks the new plan again, then Flow redoes only the parts it changes.' }
  const reviewed = plan.review?.verdict === 'approve' || plan.plan_review_enabled === false || (plan.review?.verdict === 'revise' && Boolean(plan.review.answered))
  return { state: 'needs_you', primary: done, secondary: cancel,
    says: stopped ?? (reviewed ? 'The new plan is ready. Read it, then click Done changing: Flow redoes only the parts it changes.'
      : 'The new plan is ready. Click Done changing: the plan review checks it, then Flow redoes only the parts it changes.') }
}

const RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 }
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t)

/**
 * Places to start changing the plan, from what is still open on the change: fixes agreed in the discussion and not
 * made, then open findings, most serious first. At most three; each puts its words in the box for the person to finish.
 */
export function replanStarts(s: Pick<TaskStatus, 'findings' | 'discuss'>): { label: string; message: string }[] {
  const points = (s.discuss?.points ?? []).filter((p) => p.decision === 'change' && p.status !== 'applied').map((p) => p.summary || p.note || '')
  // A review's candidates not checked against the code yet are no finding to start from (shared/rungate.ts).
  const findings = (s.findings?.open ?? []).filter((f) => f.confirmation_verdict !== 'unconfirmed').sort((a, b) => (RANK[a.severity] ?? 4) - (RANK[b.severity] ?? 4)).map((f) => f.title)
  const seen = new Set<string>()
  return [...points, ...findings].map((t) => t.trim().replace(/[.\s]+$/, '')).filter((t) => t && !seen.has(t) && seen.add(t)).slice(0, 3)
    .map((t) => ({ label: clip(t, 56), message: `Change the plan for this: ${t}. ` }))
}
