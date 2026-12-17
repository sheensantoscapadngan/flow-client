// The plan review's findings on the card (design.md section 24): when the plan review (Fable's review of plan.md before
// the build) asks for changes, the findings it left open show under the Next panel's sentence, and Go through them
// starts the walk-through in the plan's chat at once. A finding is settled once the plan records the person's answer
// to it (plan.md's "Plan review responses", `plan.responses`); once every one is, the card offers to send the plan for
// review again. No I/O: unit tested.
import type { PlanReviewFinding, PlanView } from './types'

/** What Go through them sends for the person. The plan's conversation is told how to walk the findings by the engine
 * (bin/flow plan_review_prompt), so the message stays a plain sentence. */
export const WALK_MESSAGE = "Let's go through the plan review's findings."

export interface PlanReviewWalk {
  /** asked: the review of this plan asked for changes and nothing is answered yet; going: the plan changed since and
   * some findings still wait for an answer; settled: every one has one. */
  state: 'asked' | 'going' | 'settled'
  /** The findings the review left open, in its order. */
  findings: PlanReviewFinding[]
  /** The answers the plan records to them since the review, by finding id. */
  answers: Record<string, { outcome: string; text: string }>
  /** How many of the findings have an answer. */
  settled: number
}

/**
 * Where the walk through the plan review's findings is, or null when there is none to walk: no review, one that
 * approved, the plan review turned off, or the plan approved. The review is of the current plan (`verdict` revise)
 * until plan.md changes; then its verdict is null and `last_verdict` keeps what it said. An answer counts for this
 * round when it names the round (`round`) and it is at least the review's; an answer without one (an older plan)
 * counts once the plan changed.
 */
export function planReviewWalk(plan: PlanView | null | undefined): PlanReviewWalk | null {
  const review = plan?.review
  if (!plan?.exists || !plan.valid || plan.approved || plan.plan_review_enabled === false || !review) return null
  const findings = review.findings.filter((f) => f.status === 'open')
  if (review.verdict === 'revise') return { state: 'asked', findings, answers: {}, settled: 0 }
  if (review.verdict != null || review.last_verdict !== 'revise') return null
  const answers: PlanReviewWalk['answers'] = {}
  for (const r of plan.responses ?? []) {
    if (!findings.some((f) => f.id === r.id)) continue
    if (r.round != null && review.round != null && r.round < review.round) continue
    answers[r.id] = { outcome: r.outcome, text: r.text }
  }
  const settled = findings.filter((f) => answers[f.id]).length
  return { state: settled === findings.length ? 'settled' : 'going', findings, answers, settled }
}

/** A finding's answer as the plan's rows say it. */
export const OUTCOME_WORDS: Record<string, string> = {
  changed: 'Changed the plan', revised: 'Changed the plan', accepted: 'Changed the plan', kept: 'Kept', rejected: 'Kept'
}
