import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { planReviewWalk, WALK_MESSAGE } from '@shared/planreview'
import { nextView } from '@shared/stages'
import { changingView } from '@shared/replan'
import type { PlanReviewFinding, PlanView, TaskStatus } from '@shared/types'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))

const FINDINGS: PlanReviewFinding[] = [
  { id: 'PLAN-1', severity: 'high', status: 'open', title: 'Retries can charge an order twice', problem: 'Each retry posts /orders/42 again.', consequence: 'A shopper pays twice.', suggestion: 'Send an idempotency key with each retry.' },
  { id: 'PLAN-2', severity: 'medium', status: 'open', title: 'No limit on how long retries go on' },
  { id: 'PLAN-3', severity: 'low', status: 'resolved', title: 'An older finding, already resolved' }
]

/** The plan of the plan-ready demo, its review asking for changes (`asked`), or the plan changed since (`after`). */
function plan(over: Partial<PlanView> = {}, review: Partial<NonNullable<PlanView['review']>> = {}): PlanView {
  const p = status('2-plan-ready').plan!
  return { ...p, ready: false, ...over, review: { verdict: 'revise', last_verdict: 'revise', round: 2, current: true, findings: FINDINGS, ...review } }
}
const after = (responses: PlanView['responses'] = []) => plan({ responses }, { verdict: null, current: false })
const revise = (p: PlanView): TaskStatus => ({ ...status('2-plan-ready'), plan: p,
  needs_you: p.review?.verdict === 'revise' ? [{ code: 'plan_revise', title: 'Fable asked for changes to the plan', action: 'plan' }] : [] })

describe('the plan review walk', () => {
  it('is nothing without a review that asked for changes, with the review off, or once the plan is approved', () => {
    expect(planReviewWalk(null)).toBeNull()
    expect(planReviewWalk(status('2-plan-ready').plan)).toBeNull()
    expect(planReviewWalk(plan({ plan_review_enabled: false }))).toBeNull()
    expect(planReviewWalk(plan({ approved: true }))).toBeNull()
    expect(planReviewWalk(plan({}, { verdict: null, last_verdict: 'approve' }))).toBeNull()
  })

  it('lists the findings the review left open, and nothing is answered while the plan is the one it reviewed', () => {
    // An answer from an earlier round is what the review already read: it does not settle a finding still open.
    const w = planReviewWalk(plan({ responses: [{ id: 'PLAN-1', outcome: 'kept', text: 'round 1', round: 1 }] }))!
    expect(w.state).toBe('asked')
    expect(w.findings.map((f) => f.id)).toEqual(['PLAN-1', 'PLAN-2'])
    expect(w.settled).toBe(0)
  })

  it('counts a finding settled once the changed plan records an answer for this round', () => {
    const w = planReviewWalk(after([{ id: 'PLAN-1', outcome: 'kept', text: 'round 1', round: 1 }, { id: 'PLAN-2', outcome: 'changed', text: 'Retries stop after an hour', round: 2 }]))!
    expect(w).toMatchObject({ state: 'going', settled: 1, answers: { 'PLAN-2': { outcome: 'changed' } } })
    expect(w.answers['PLAN-1']).toBeUndefined()
    // An answer without a round (an older plan) counts once the plan changed.
    expect(planReviewWalk(after([{ id: 'PLAN-1', outcome: 'changed', text: 'a key per retry' }, { id: 'PLAN-2', outcome: 'kept', text: 'the queue caps it', round: 2 }]))!.state).toBe('settled')
  })
})

describe('the Next panel when the plan review asks for changes', () => {
  it('shows the open findings under its sentence, and Go through them sends the message at once', () => {
    const v = nextView(revise(plan()))
    expect(v.says).toBe('The plan review asked for changes to the plan.')
    expect(v.planReview?.findings.map((f) => f.id)).toEqual(['PLAN-1', 'PLAN-2'])
    expect(v.primary).toEqual({ kind: 'tab', label: 'Go through them', tab: 'conversation', message: WALK_MESSAGE, send: true })
    // The message is plain: the walk-through's instructions are the engine's (bin/flow plan_review_prompt).
    expect(WALK_MESSAGE).not.toMatch(/Fable|PLAN-|one at a time/)
  })

  it('while the findings are gone through: how many are settled, the chat, and Send plan for review anyway', () => {
    const v = nextView(revise(after([{ id: 'PLAN-1', outcome: 'changed', text: 'a key per retry', round: 2 }])))
    expect(v).toMatchObject({ state: 'needs_you', says: '1 of 2 findings from the plan review settled. Go on in the chat.',
      primary: { kind: 'tab', tab: 'conversation' }, secondary: { kind: 'action', label: 'Send plan for review', action: 'approve' } })
    expect(v.planReview?.state).toBe('going')
  })

  it('once every finding is settled, offers to send the plan for review again, not still "asked for changes"', () => {
    const v = nextView(revise(after([{ id: 'PLAN-1', outcome: 'changed', text: 'a key per retry', round: 2 }, { id: 'PLAN-2', outcome: 'kept', text: 'the queue caps it', round: 2 }])))
    expect(v.says).toBe('Every finding from the plan review is settled. Send the plan for review again.')
    expect(v.primary).toEqual({ kind: 'action', label: 'Send plan for review', action: 'approve' })
    expect(v.planReview?.state).toBe('settled')
  })

  it('an open question the walk raised is answered first', () => {
    const p = after([{ id: 'PLAN-1', outcome: 'changed', text: 'a key per retry', round: 2 }])
    const q = { ...p, unanswered: ['Q2'], open_decisions: [...(p.open_decisions ?? []), { id: 'Q2', question: 'How long should retries go on?', recommended: 'An hour', answer: null }] }
    const v = nextView({ ...revise(q), needs_you: [{ code: 'open_decisions', title: 'The plan has open decisions', action: 'plan' }] })
    expect(v.says).toMatch(/your answer to 1 question/)
    expect(v.planReview).toBeFalsy()
  })
})

describe('the plan review on a new plan (changing the plan)', () => {
  const changing = (p: PlanView): TaskStatus => ({ ...revise(p), replan: { open: true, at: '2026-12-17T10:00:00Z', why: null, changed: true } })

  it('Go through them stands where Done changing does, and the findings show under the banner', () => {
    const v = changingView(changing(plan()))
    expect(v.says).toBe('The plan review asked for changes to the new plan.')
    expect(v.primary).toMatchObject({ kind: 'tab', label: 'Go through them', message: WALK_MESSAGE, send: true })
    expect(v.planReview?.findings).toHaveLength(2)
  })

  it('once every finding is settled, Done changing sends the new plan for review again', () => {
    const v = changingView(changing(after([{ id: 'PLAN-1', outcome: 'changed', text: 'x', round: 2 }, { id: 'PLAN-2', outcome: 'kept', text: 'y', round: 2 }])))
    expect(v.primary).toEqual({ kind: 'action', label: 'Done changing', action: 'approve' })
    expect(v.says).toMatch(/^Every finding from the plan review is settled\. Click Done changing/)
    const going = changingView(changing(after([{ id: 'PLAN-1', outcome: 'changed', text: 'x', round: 2 }])))
    expect(going).toMatchObject({ says: '1 of 2 findings from the plan review settled. Go on in the chat.', primary: { label: 'Done changing' } })
  })
})
