import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { changedLine, earlierAfter, earlierWords, planFindingKey, planReviewSection, planReviewWalk, toLookAt } from '@shared/planreview'
import { nextView } from '@shared/stages'
import { changingView } from '@shared/replan'
import { primaryAction } from '@shared/logic'
import type { PlanReviewFinding, PlanView, TaskStatus } from '@shared/types'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))

const FINDINGS: PlanReviewFinding[] = [
  { id: 'PLAN-1', severity: 'high', status: 'open', title: 'Retries can charge an order twice', problem: 'Each retry posts /orders/42 again.', consequence: 'A shopper pays twice.', suggestion: 'Send an idempotency key with each retry.' },
  { id: 'PLAN-2', severity: 'medium', status: 'open', title: 'No limit on how long retries go on' },
  { id: 'PLAN-3', severity: 'low', status: 'open', title: 'The waits are not written down' },
  { id: 'PLAN-4', severity: 'low', status: 'resolved', title: 'An older finding, already resolved' }
]

type Review = NonNullable<PlanView['review']>
/** The plan of the plan-ready demo, its review asking for changes (`asked`), or the plan changed since (`after`). */
function plan(over: Partial<PlanView> = {}, review: Partial<Review> = {}): PlanView {
  const p = status('2-plan-ready').plan!
  return { ...p, ready: false, ...over, review: { verdict: 'revise', last_verdict: 'revise', round: 2, current: true, findings: FINDINGS, ...review } }
}
const after = (responses: PlanView['responses'] = []) => plan({ responses }, { verdict: null, current: false })
/** The card while the review asks for changes, with the engine's stop unless the review is answered or the plan revised. */
const revise = (p: PlanView): TaskStatus => ({ ...status('2-plan-ready'), plan: p,
  needs_you: p.review?.verdict === 'revise' && !p.review.answered && p.review.revise?.status !== 'running' ? [{ code: 'plan_revise', title: 'Fable asked for changes to the plan', action: 'plan' }] : [] })
const all = (v: object) => JSON.stringify(v)

describe('the Plan review section', () => {
  it('is nothing without a review that asked for changes, with the review off, or once the plan is approved', () => {
    expect(planReviewSection(null)).toBeNull()
    expect(planReviewSection(status('2-plan-ready').plan)).toBeNull()
    expect(planReviewSection(plan({ plan_review_enabled: false }))).toBeNull()
    expect(planReviewSection(plan({ approved: true }))).toBeNull()
    expect(planReviewSection(plan({}, { verdict: null, last_verdict: 'approve' }))).toBeNull()
    expect(planReviewSection(plan({}, { verdict: 'approve', last_verdict: 'approve' }))).toBeNull()
  })

  it('is a row per finding the review left open, the serious ones needing an answer', () => {
    const p = planReviewSection(plan())!
    expect(p.rows.map((r) => [r.f.id, r.key, r.serious, r.state])).toEqual([
      ['PLAN-1', 'plan-review:PLAN-1', true, 'open'], ['PLAN-2', 'plan-review:PLAN-2', true, 'open'], ['PLAN-3', 'plan-review:PLAN-3', false, 'open']])
    expect(p).toMatchObject({ phase: 'answering', needed: 2, answered: 0, editable: true, error: null })
    expect(planFindingKey('PLAN-9')).toBe('plan-review:PLAN-9')
  })

  it('asks nothing of a serious finding the check of its claim about the code left unsure', () => {
    const unsure = { ...FINDINGS[1], verified: 'unchecked' as const, confirmation_verdict: 'unsure', counts: false }
    const p = planReviewSection(plan({}, { findings: [FINDINGS[0], unsure, FINDINGS[2]] }))!
    expect(p.rows.map((r) => [r.f.id, r.serious])).toEqual([['PLAN-1', true], ['PLAN-2', false], ['PLAN-3', false]])
    expect(p.needed).toBe(1)
  })

  it('says how a finding read in an earlier round only when it read differently', () => {
    const e = { id: 'PLAN-1', round: 1, answer: 'keep' as const, text: 'The queue caps it', title: 'Retries can charge an order twice.' }
    expect(earlierAfter(e, 'Retries can charge an order twice')).toBe('')
    expect(earlierAfter({ ...e, why: 'reworded' }, 'Retries can charge an order twice')).toBe(' It read then: Retries can charge an order twice.')
    expect(earlierAfter(e, 'A retry posts the order again')).toBe(' It read then: Retries can charge an order twice.')
    expect(earlierAfter({ ...e, title: '' }, 'A retry posts the order again')).toBe('')
    expect(earlierAfter({ ...e, unchanged: false }, 'Retries can charge an order twice')).toBe(' The plan reads differently there now, so Flow asks again.')
  })

  it('asks nothing of a serious finding nothing checked: it is to look at, and the Next panel waits on none of it', () => {
    const unchecked = { ...FINDINGS[0], verified: 'unchecked' as const }
    const p = planReviewSection(plan({}, { findings: [unchecked, FINDINGS[2]], needed: [] }))!
    expect(p.rows.map((r) => [r.f.id, r.serious, toLookAt(r.f)])).toEqual([['PLAN-1', false, true], ['PLAN-3', false, false]])
    expect(p.needed).toBe(0)
    expect(planReviewWalk(plan({}, { findings: [unchecked, FINDINGS[2]] }))!.needed).toEqual([])
    // Checked, about the plan's own text, or from an engine that does not say: it asks as before.
    for (const verified of ['confirmed', 'plan', undefined] as const)
      expect(planReviewSection(plan({}, { findings: [{ ...FINDINGS[0], verified }] }))!.rows[0].serious).toBe(true)
  })

  it('shows the answers given on the rows, and is due once every serious one has one', () => {
    const p = planReviewSection(plan({}, { answers: { 'PLAN-1': { answer: 'change', text: '' }, 'PLAN-2': { answer: 'keep', text: 'The queue caps it at an hour' } }, needed: [], due: true }))!
    expect(p.rows.slice(0, 2).map((r) => [r.state, r.text, r.from])).toEqual([['change', '', 'row'], ['keep', 'The queue caps it at an hour', 'row']])
    expect(p).toMatchObject({ phase: 'due', needed: 0, answered: 2, editable: true })
  })

  it('takes no answers while Flow revises the plan, and says why a revise stopped', () => {
    expect(planReviewSection(plan({}, { revise: { round: 2, status: 'running' } }))).toMatchObject({ phase: 'revising', editable: false })
    // The card's running command says so too, for an engine that has no revise state.
    expect(planReviewSection(plan(), true)).toMatchObject({ phase: 'revising', editable: false })
    expect(planReviewSection(plan({}, { revise: { round: 2, status: 'failed', error: 'the plan was not revised: Claude stopped' } })))
      .toMatchObject({ phase: 'failed', editable: true, error: 'the plan was not revised: Claude stopped' })
    expect(planReviewSection(plan({}, { revise: { round: 2, status: 'stopped' } }))!.error).toBe('it stopped before it finished')
    expect(planReviewSection(plan({}, { verdict: null, current: false, revise: { round: 2, status: 'done', review_error: 'the plan review failed' } })))
      .toMatchObject({ phase: 'revised', editable: false, error: 'the plan review failed' })
  })

  it('counts an earlier round\'s Keep the plan as answered, with its reason', () => {
    const responses = [{ id: 'PLAN-2', outcome: 'kept', text: 'The queue caps it', round: 1 }]
    const p = planReviewSection(plan({ responses }, { kept: ['PLAN-2'] }))!
    expect(p.rows[1]).toMatchObject({ state: 'keep', from: 'earlier', text: 'The queue caps it' })
    expect(p.needed).toBe(1)
    // An older engine does not say which are kept: the plan's own lines do.
    expect(planReviewSection(plan({ responses }))!.rows[1].state).toBe('keep')
    // A later answer that changes the plan for it is the one that stands.
    expect(planReviewSection(plan({ responses: [...responses, { id: 'PLAN-2', outcome: 'changed', text: 'an hour', round: 1 }] }))!.rows[1].state).toBe('open')
  })

  it('is answered when the review stands only on findings the person kept', () => {
    const p = planReviewSection(plan({ responses: [{ id: 'PLAN-1', outcome: 'kept', text: 'a', round: 1 }, { id: 'PLAN-2', outcome: 'kept', text: 'b', round: 1 }] },
      { kept: ['PLAN-1', 'PLAN-2'], needed: [], answered: true }))!
    expect(p).toMatchObject({ phase: 'answered', needed: 0, editable: true })
  })

  it('counts an answer the plan records for this round once the plan changed (the chat recorded it)', () => {
    const p = planReviewSection(after([{ id: 'PLAN-1', outcome: 'kept', text: 'round 1', round: 1 }, { id: 'PLAN-2', outcome: 'changed', text: 'Retries stop after an hour', round: 2 }]))!
    expect(p.rows.map((r) => [r.state, r.from])).toEqual([['keep', 'earlier'], ['change', 'plan'], ['open', null]])
    // An answer without a round (an older plan) counts once the plan changed, never while it is the one reviewed.
    expect(planReviewSection(after([{ id: 'PLAN-1', outcome: 'changed', text: 'a key per retry' }]))!.rows[0].state).toBe('change')
    expect(planReviewSection(plan({ responses: [{ id: 'PLAN-1', outcome: 'changed', text: 'a key per retry' }] }))!.rows[0].state).toBe('open')
  })

  it('walks as before: asked while the review is current, then going and settled once the plan changed', () => {
    expect(planReviewWalk(plan())).toMatchObject({ state: 'asked', settled: 0, needed: ['PLAN-1', 'PLAN-2'] })
    expect(planReviewWalk(after([{ id: 'PLAN-1', outcome: 'changed', text: 'x', round: 2 }]))).toMatchObject({ state: 'going', settled: 1, needed: ['PLAN-2'] })
    expect(planReviewWalk(after([{ id: 'PLAN-1', outcome: 'changed', text: 'x', round: 2 }, { id: 'PLAN-2', outcome: 'kept', text: 'y', round: 2 },
      { id: 'PLAN-3', outcome: 'kept', text: 'z', round: 2 }]))!.state).toBe('settled')
  })
})

describe('the Next panel when the plan review asks for changes', () => {
  it('Answer them opens Decisions at the first finding still to answer, never the chat', () => {
    const v = nextView(revise(plan()))
    expect(v).toMatchObject({ state: 'needs_you', says: 'The plan review asked for changes to the plan.',
      primary: { kind: 'tab', label: 'Answer them', tab: 'decisions', focus: 'plan-review:PLAN-1' } })
    expect(all(v)).not.toMatch(/conversation|Go through them|flow |--skip/)
  })

  it('counts what is left once some are answered', () => {
    const v = nextView(revise(plan({}, { answers: { 'PLAN-1': { answer: 'change', text: '' } }, needed: ['PLAN-2'] })))
    expect(v).toMatchObject({ says: 'The plan review asked for changes to the plan. 1 finding still needs your answer.',
      primary: { label: 'Answer it', focus: 'plan-review:PLAN-2' } })
  })

  it('offers Revise the plan when every one is answered and the revise did not start, and Try again when it stopped', () => {
    const answers = { 'PLAN-1': { answer: 'change' as const, text: '' }, 'PLAN-2': { answer: 'keep' as const, text: 'capped' } }
    const due = nextView(revise(plan({}, { answers, needed: [], due: true })))
    expect(due.says).toMatch(/^Every finding from the plan review has your answer\./)
    expect(due.primary).toEqual({ kind: 'action', label: 'Revise the plan', action: 'revise-plan' })
    expect(due.secondary).toMatchObject({ kind: 'tab', tab: 'decisions' })
    const failed = nextView(revise(plan({}, { answers, needed: [], due: true, revise: { round: 2, status: 'failed', error: 'Claude stopped.' } })))
    expect(failed).toMatchObject({ says: "Flow couldn't revise the plan with your answers: Claude stopped.", primary: { label: 'Try again', action: 'revise-plan' } })
  })

  it('says Flow is revising the plan while it does', () => {
    const v = nextView({ ...revise(plan({}, { revise: { round: 2, status: 'running' } })), running: [{ lock: 'run', command: 'revise-plan', pid: 7 }] } as TaskStatus)
    expect(v.state).toBe('running')
    expect(v.says).toMatch(/^Revising the plan with your answers/)
  })

  it('a review standing only on findings the person kept is ready to build, with no skipping', () => {
    const s = revise(plan({}, { kept: ['PLAN-1', 'PLAN-2'], needed: [], answered: true }))
    const v = nextView(s)
    expect(v).toMatchObject({ says: 'You kept the plan on what the plan review still raises. It is ready to build.',
      primary: { kind: 'action', label: 'Build', action: 'approve' } })
    expect(primaryAction(s)).toMatchObject({ label: 'Build', action: 'approve' })
  })

  it('once the plan changed: the rest answered on their rows, then Build has it reviewed again', () => {
    const going = nextView(revise(after([{ id: 'PLAN-1', outcome: 'changed', text: 'a key per retry', round: 2 }])))
    expect(going).toMatchObject({ says: '1 of 3 findings from the plan review answered.',
      primary: { kind: 'tab', label: 'Answer the rest', tab: 'decisions', focus: 'plan-review:PLAN-2' }, secondary: { label: 'Build', action: 'approve' } })
    const settled = nextView(revise(after([{ id: 'PLAN-1', outcome: 'changed', text: 'x', round: 2 }, { id: 'PLAN-2', outcome: 'kept', text: 'y', round: 2 }, { id: 'PLAN-3', outcome: 'kept', text: 'z', round: 2 }])))
    expect(settled).toMatchObject({ says: 'Every finding from the plan review is answered. Flow has the plan reviewed again, then builds it.', primary: { label: 'Build', action: 'approve' } })
  })

  it('says so when Flow revised the plan and the plan review after it did not finish', () => {
    const p = { ...after([{ id: 'PLAN-1', outcome: 'changed', text: 'x', round: 2 }, { id: 'PLAN-2', outcome: 'kept', text: 'y', round: 2 }, { id: 'PLAN-3', outcome: 'kept', text: 'z', round: 2 }]) }
    p.review = { ...p.review!, revise: { round: 2, status: 'done', review_error: 'the plan review failed' } }
    expect(nextView(revise(p)).says).toBe("Flow revised the plan with your answers, but the plan review didn't finish. Flow has the plan reviewed again, then builds it.")
  })

  it('an open question the revise raised is answered first', () => {
    const p = after([{ id: 'PLAN-1', outcome: 'changed', text: 'a key per retry', round: 2 }])
    const q = { ...p, unanswered: ['Q2'], open_decisions: [...(p.open_decisions ?? []), { id: 'Q2', question: 'How long should retries go on?', recommended: 'An hour', answer: null }] }
    const v = nextView({ ...revise(q), needs_you: [{ code: 'open_decisions', title: 'The plan has open decisions', action: 'plan' }] })
    expect(v.says).toMatch(/your answer to 1 question/)
  })
})

describe('the plan review on a new plan (changing the plan)', () => {
  const changing = (p: PlanView): TaskStatus => ({ ...revise(p), replan: { open: true, at: '2026-12-17T10:00:00Z', why: null, changed: true } })

  it('Answer them stands where Done changing does, opening Decisions at the first finding', () => {
    const v = changingView(changing(plan()))
    expect(v.says).toBe('The plan review asked for changes to the new plan.')
    expect(v.primary).toEqual({ kind: 'tab', label: 'Answer them', tab: 'decisions', focus: 'plan-review:PLAN-1' })
    const due = changingView(changing(plan({}, { answers: { 'PLAN-1': { answer: 'change', text: '' }, 'PLAN-2': { answer: 'keep', text: 'b' } }, needed: [], due: true })))
    expect(due.primary).toEqual({ kind: 'action', label: 'Revise the plan', action: 'revise-plan' })
  })

  it('once every finding is answered, Done changing sends the new plan for review again', () => {
    const v = changingView(changing(after([{ id: 'PLAN-1', outcome: 'changed', text: 'x', round: 2 }, { id: 'PLAN-2', outcome: 'kept', text: 'y', round: 2 }, { id: 'PLAN-3', outcome: 'kept', text: 'z', round: 2 }])))
    expect(v.primary).toEqual({ kind: 'action', label: 'Done changing', action: 'approve' })
    expect(v.says).toMatch(/^Every finding from the plan review is answered\. Click Done changing/)
    const going = changingView(changing(after([{ id: 'PLAN-1', outcome: 'changed', text: 'x', round: 2 }])))
    expect(going).toMatchObject({ says: '1 of 3 findings from the plan review answered.', primary: { label: 'Answer the rest', tab: 'decisions' } })
  })
})

describe('findings the change had already settled (a plan review after the build)', () => {
  const SYNCED = [
    { id: 'PLAN-2', title: 'No limit on how long retries go on', severity: 'medium', source: 'discussion', ref: 'D2', quote: 'Retries stop after an hour', applied: true },
    { id: 'PLAN-3', title: 'The waits are not written down', severity: 'low', source: 'deviation', ref: 'DEV-1', quote: 'Waits of 1, 5 and 30 minutes', applied: false }
  ]
  const changing = (p: PlanView): TaskStatus => ({ ...revise(p), replan: { open: true, at: '2026-12-17T10:00:00Z', why: null, changed: true } })

  it('are one quiet list with their source, never rows to answer, and never needed', () => {
    const p = planReviewSection(plan({}, { synced: SYNCED, live: true }))!
    expect(p.rows.map((r) => r.f.id)).toEqual(['PLAN-1'])
    expect(p.needed).toBe(1)
    expect(p.synced.map((x) => [x.s.id, x.said])).toEqual([['PLAN-2', 'As you decided in discussion'], ['PLAN-3', 'As built, recorded when it was built']])
    expect(planReviewWalk(plan({}, { synced: SYNCED }))!.needed).toEqual(['PLAN-1'])
  })

  it('leave the section with nothing to answer when they are all the review raised, and the plan approvable', () => {
    const only = plan({ ready: true }, { verdict: 'approve', last_verdict: 'approve', synced: SYNCED, live: true })
    const p = planReviewSection(only)!
    expect(p).toMatchObject({ rows: [], phase: 'settled', needed: 0, editable: false })
    expect(p.synced).toHaveLength(2)
    expect(planReviewWalk(only)).toBeNull()
    // The new plan of a built change is then ready to approve: nothing waits on the person.
    expect(changingView(changing(only)).primary).toEqual({ kind: 'action', label: 'Done changing', action: 'approve' })
  })

  it('with every serious finding left among them, Answer them opens the one that is not', () => {
    const v = changingView(changing(plan({}, { synced: SYNCED, live: true })))
    expect(v.primary).toEqual({ kind: 'tab', label: 'Answer it', tab: 'decisions', focus: 'plan-review:PLAN-1' })
  })

  it('show on a plan changed after its approval only when the engine says the review is of it', () => {
    expect(planReviewSection(plan({ approved: true }, { synced: SYNCED }))).toBeNull()
    expect(planReviewSection(plan({ approved: true }, { synced: SYNCED, live: false }))).toBeNull()
    expect(planReviewSection(plan({ approved: true }, { synced: SYNCED, live: true }))!.rows.map((r) => r.f.id)).toEqual(['PLAN-1'])
    expect(planReviewSection(plan({}, { live: false }))).toBeNull()
  })
})

describe('the same finding asked again (Answered once)', () => {
  const Q = { id: 'Q2', question: 'How long do retries go on?', recommended: null, answer: null }
  it('folds a repeat under the finding it repeats, and one an open question asks under that question', () => {
    const p = plan({ open_decisions: [Q] }, { folded: { 'PLAN-3': 'PLAN-1' }, asks: { 'PLAN-2': 'Q2' }, needed: ['PLAN-1'] })
    const s = planReviewSection(p)!
    expect(s.rows.map((r) => r.f.id)).toEqual(['PLAN-1'])
    expect(s.rows[0].repeats?.map((f) => f.id)).toEqual(['PLAN-3'])
    expect(s.questions).toEqual([{ id: 'Q2', question: Q.question, findings: [FINDINGS[1]] }])
    expect(s.needed).toBe(1)
  })
  it('with only findings an open question asks, there is nothing to answer here', () => {
    const p = plan({ open_decisions: [Q] }, { findings: [FINDINGS[1]], asks: { 'PLAN-2': 'Q2' }, needed: [] })
    const s = planReviewSection(p)!
    expect(s.rows).toEqual([])
    expect(s.phase).toBe('settled')
    expect(s.questions?.[0].findings.map((f) => f.id)).toEqual(['PLAN-2'])
  })
  it('a reworded finding an earlier Keep carried is kept before, with that reason', () => {
    const s = planReviewSection(plan({}, { kept: ['PLAN-2'], kept_text: { 'PLAN-2': 'Retries stop after three tries' } }))!
    const r = s.rows.find((x) => x.f.id === 'PLAN-2')!
    expect([r.state, r.from, r.text]).toEqual(['keep', 'earlier', 'Retries stop after three tries'])
  })
  it('offers an earlier answer that does not carry by itself, and says once when the plan text it rested on changed', () => {
    const earlier = { id: 'PLAN-1', round: 1, answer: 'keep' as const, text: 'One charge per order id', title: 'Retries may charge twice', tier: 'earlier' as const, why: 'changed' as const, unchanged: false }
    const s = planReviewSection(plan({}, { earlier: { 'PLAN-1': earlier }, changed: [1], needed: ['PLAN-1', 'PLAN-2'] }))!
    const r = s.rows.find((x) => x.f.id === 'PLAN-1')!
    expect(r.state).toBe('open')
    expect(r.earlier?.text).toBe('One charge per order id')
    expect(earlierWords(r.earlier!)).toBe('You answered this in round 1 as: Keep the plan (One charge per order id).')
    expect(changedLine(s)).toBe('Changed since round 1: the plan now reads differently where a finding you answered points, so it is asked again.')
    // Reworded only: offered, and no line about the plan.
    const quiet = planReviewSection(plan({}, { earlier: { 'PLAN-1': { ...earlier, why: 'reworded', unchanged: true } }, changed: [] }))!
    expect(changedLine(quiet)).toBeNull()
  })
})

describe('what Flow settles itself', () => {
  const finding = { id: 'PLAN-1', severity: 'medium' as const, status: 'open' as const, title: 'A caller is not updated', problem: 'p', consequence: 'c', suggestion: 's', behavior: false }
  const plan = (review: Record<string, unknown>) => ({ exists: true, valid: true, approved: false, plan_review_enabled: true, open_decisions: [], unanswered: [], responses: [],
    review: { verdict: 'revise' as const, round: 1, current: true, findings: [finding], kept: [], needed: [], ...review } })
  it('shows an answer of Flow’s as Flow’s on its row, never as the person’s', () => {
    const section = planReviewSection(plan({ answers: { 'PLAN-1': { answer: 'change', text: '', by: 'flow' } }, due: true, flow_due: true }) as never)
    expect(section?.rows.map((r) => [r.f.id, r.state, r.from, r.by])).toEqual([['PLAN-1', 'change', 'row', 'flow']])
    const mine = planReviewSection(plan({ answers: { 'PLAN-1': { answer: 'change', text: 'my way' } }, due: true }) as never)
    expect(mine?.rows[0].by).toBeUndefined()
  })
})
