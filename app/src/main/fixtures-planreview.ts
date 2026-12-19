// The plan review asking for changes (design.md section 24), on demo data: FLOW_APP_DEMO_PLAN_REVIEW names the build
// cards (comma-separated) whose plan, while it waits to be sent for review, the plan review asked to change, with three
// open findings: two serious, one low. Each is a row on Decisions, answered there (Change the plan, Keep the plan);
// the answers are kept as the engine keeps them (bin/flow plan_review_answers), and once both serious ones have one,
// Flow revises the plan with them (`flow revise-plan`, running for a few seconds), then the plan review checks it
// again and approves it, with the answers recorded in the plan. Approve plan ends it. All of it invented demo data.
import { SYNC_WORDS } from '../shared/planreview'
import type { PlanAnswerResult, PlanEarlierAnswer, PlanFindingAnswer, PlanReviewFinding, PlanSynced, TaskStatus } from '../shared/types'

const FINDINGS: PlanReviewFinding[] = [
  { id: 'PLAN-1', severity: 'high', status: 'open', title: 'A retried delivery can reach the shop twice',
    problem: 'A timeout does not mean the receiver missed the delivery: it may have handled it and answered late.',
    consequence: 'A shop that books orders from webhooks books order 42 twice.',
    suggestion: 'Send the same delivery id with every attempt, and say in the docs that a receiver should skip one it has seen.',
    verified: 'confirmed', confirmation_verdict: 'valid' },
  { id: 'PLAN-2', severity: 'medium', status: 'open', title: 'Nothing says what happens when the last attempt fails',
    problem: 'After the eighth attempt the plan stops retrying, but the delivery is not marked anywhere.',
    consequence: "The shop owner can't tell a delivery that gave up from one still waiting.",
    suggestion: 'Mark it failed in the webhook log, with when it gave up.', about: 'plan', verified: 'plan' },
  { id: 'PLAN-3', severity: 'low', status: 'open', title: 'The wait between attempts is not written down',
    problem: 'The plan says the waits grow, not how long each one is.',
    consequence: 'The test for the backoff has nothing to check against.',
    suggestion: 'List the waits: 1 minute, then 5, 30, and hourly after that.', about: 'plan', verified: 'plan' }
]

// A built change whose plan was opened to change after it was built and discussed (FLOW_APP_DEMO_PLAN_REVIEW_BUILT
// names the cards): the plan review of the new plan raised three findings, two of which the change had already
// settled, one decided in discussion and one recorded when it was built. Flow brought the plan in line with those by
// itself, so they are one quiet line with their source; only the new one is a row to answer.
const BUILT_FINDINGS: PlanReviewFinding[] = [
  { id: 'PLAN-4', severity: 'medium', status: 'open', title: 'Nothing limits how many rows one export holds',
    problem: 'An organization with a very large member list gets one file of any size.',
    consequence: 'An export of a huge list runs for minutes and may never finish.',
    suggestion: 'Stop at a set number of rows and say so in the file.' },
  { id: 'PLAN-5', severity: 'medium', status: 'open', title: 'The plan does not say which time zone the dates are in',
    problem: 'The joined dates come from the database without a zone.',
    consequence: 'Two admins in different zones read different dates for the same member.',
    suggestion: 'Write every date in UTC, with its offset.' },
  { id: 'PLAN-6', severity: 'high', status: 'open', title: 'Members who left the organization are in the export',
    problem: 'The export reads every member row, including those marked as removed.',
    consequence: 'An admin sends the list to a mailing tool and writes to people who left.',
    suggestion: 'Leave removed members out of the export, or add a column that says they left.',
    verified: 'confirmed', confirmation_verdict: 'valid' }
]

const BUILT_SYNCED: PlanSynced[] = [
  { id: 'PLAN-4', title: BUILT_FINDINGS[0].title, severity: 'medium', source: 'discussion', ref: 'D2', by: 'review', applied: true,
    quote: 'An export stops at 50,000 rows and its last line says the list was cut short' },
  { id: 'PLAN-5', title: BUILT_FINDINGS[1].title, severity: 'medium', source: 'deviation', ref: 'DEV-1', by: 'review', applied: true,
    quote: 'Dates are written in UTC with their offset, as the import already reads them' }
]

// A second round of the plan review (FLOW_APP_DEMO_PLAN_REVIEW_AGAIN names the cards), its findings known again
// (design.md "Answered once"): one is round 1's finding the person kept, reworded, and the plan text it rested on is
// unchanged, so it is kept before; one restates a finding kept in round 1 where the plan now reads differently, so it is
// asked with that answer offered in one click; one repeats it in other words and goes under it; one asks what the
// plan's open question asks, so it goes under the question. Only one needs the person.
const AGAIN_QUESTION = { id: 'Q1', question: 'Should the empty invoices page offer to create the first invoice?', recommended: 'Yes, with one button', answer: null }
const AGAIN_FINDINGS: PlanReviewFinding[] = [
  { id: 'PLAN-4', severity: 'high', status: 'open', title: 'Nothing says what the page shows while invoices load',
    problem: 'Your reason holds for the list, but the page title also waits on the same request.',
    consequence: 'The page flashes the empty state before the invoices arrive.',
    suggestion: 'Show the loading state until the first page of invoices is in.', verified: 'confirmed', confirmation_verdict: 'valid' },
  { id: 'PLAN-5', severity: 'medium', status: 'open', title: 'An account with only archived invoices sees the empty state',
    problem: 'The plan now counts archived invoices when it decides the page is empty.',
    consequence: 'An owner with years of archived invoices is told they have none.',
    suggestion: 'Say "No open invoices" when archived ones exist.', about: 'plan', verified: 'plan' },
  { id: 'PLAN-6', severity: 'medium', status: 'open', title: 'Accounts whose invoices are all archived see the empty state',
    problem: 'The same check, read from the archive filter.', consequence: 'The owner is told they have no invoices.',
    suggestion: 'Tell archived invoices apart.', about: 'plan', verified: 'plan' },
  { id: 'PLAN-7', severity: 'medium', status: 'open', title: 'A create button on the empty page may not be wanted',
    problem: 'The plan adds a button nobody decided on.', consequence: 'Owners who only read invoices see a button they cannot use.',
    suggestion: 'Decide whether the page offers to create the first invoice.', about: 'plan', verified: 'plan' }
]
const AGAIN: Pick<Answers, 'folded' | 'asks' | 'earlier' | 'kept' | 'keptText' | 'changed'> = {
  folded: { 'PLAN-6': 'PLAN-5' },
  asks: { 'PLAN-7': 'Q1' },
  kept: ['PLAN-4'],
  keptText: { 'PLAN-4': 'The page already shows the shared loading spinner' },
  earlier: { 'PLAN-5': { id: 'PLAN-2', round: 1, answer: 'keep', outcome: 'kept', text: 'Archived invoices count as none, so the empty state is right',
    title: 'Archived invoices are treated as no invoices', tier: 'earlier', why: 'changed', unchanged: false } },
  changed: [1]
}

/** How long revising the plan and reviewing it again takes in the demo: long enough for the card's poll to see it. */
const REVISE_MS = 3500

const names = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean)

export function planReviewCards(): Set<string> {
  return new Set([...names(process.env.FLOW_APP_DEMO_PLAN_REVIEW), ...names(process.env.FLOW_APP_DEMO_PLAN_REVIEW_BUILT),
    ...names(process.env.FLOW_APP_DEMO_PLAN_REVIEW_AGAIN)])
}

interface Answers {
  answers: Record<string, PlanFindingAnswer>
  /** asked: answering; revising: `flow revise-plan` runs; reviewed: the plan review approved the revised plan. */
  phase: 'asked' | 'revising' | 'reviewed'
  /** The review's findings, and those of them the change had already settled (never asked). */
  findings: PlanReviewFinding[]
  synced: PlanSynced[]
  /** A built change whose plan is open to change: the review is of the new plan. */
  built: boolean
  /** A later round whose findings the engine knew again (plan_review_answers): repeats, ones an open question asks,
   * ones kept before, and earlier answers offered. */
  round?: number
  folded?: Record<string, string>
  asks?: Record<string, string>
  kept?: string[]
  keptText?: Record<string, string>
  earlier?: Record<string, PlanEarlierAnswer>
  changed?: number[]
}

const serious = (f: PlanReviewFinding) => f.severity === 'high' || f.severity === 'medium'

export class DemoPlanReview {
  private cards = new Map<string, Answers>([
    ...names(process.env.FLOW_APP_DEMO_PLAN_REVIEW).map((name): [string, Answers] => [name, { answers: {}, phase: 'asked', findings: FINDINGS, synced: [], built: false }]),
    ...names(process.env.FLOW_APP_DEMO_PLAN_REVIEW_BUILT).map((name): [string, Answers] => [name, { answers: {}, phase: 'asked', findings: BUILT_FINDINGS, synced: BUILT_SYNCED, built: true }]),
    ...names(process.env.FLOW_APP_DEMO_PLAN_REVIEW_AGAIN).map((name): [string, Answers] => [name, { answers: {}, phase: 'asked', findings: AGAIN_FINDINGS, synced: [], built: false, round: 2, ...AGAIN }])
  ])

  has(name: string): boolean {
    return this.cards.has(name)
  }

  /** Approve plan: the demo's own approve goes on. */
  done(name: string) {
    this.cards.delete(name)
  }

  /** The findings put to the person: the review's, less those the change had already settled. */
  private asked(a: Answers) {
    return a.findings.filter((f) => !a.synced.some((x) => x.id === f.id) && !a.folded?.[f.id] && !a.asks?.[f.id])
  }

  private needed(a: Answers) {
    return this.asked(a).filter((f) => serious(f) && !a.answers[f.id] && !a.kept?.includes(f.id)).map((f) => f.id)
  }

  /** The card as `flow status` gives it: the review asking for changes with the answers so far, Flow revising the plan
   * with them, or the revised plan approved by the review with the answers recorded in it. A built card's plan is
   * open to change (`flow plan --reopen`), as the engine shows it, and what the change had already settled is recorded
   * in the plan from the start. */
  over(name: string, s: TaskStatus): TaskStatus {
    const a = this.cards.get(name)
    if (!a || (s.phase !== 'planning' && !a.built) || !s.plan?.exists) return s
    if (a.built) s = { ...s, phase: 'planning', replan: { open: true, at: new Date(Date.now() - 20 * 60_000).toISOString(), why: 'Add the members’ roles to the export', changed: true } } as TaskStatus
    const rest = (s.needs_you ?? []).filter((x) => x.code !== 'plan_revise')
    const settled = a.synced.map((x) => ({ id: x.id, round: 1, outcome: 'synced', text: `${SYNC_WORDS[x.source]} (${x.ref}): ${x.quote}` }))
    if (a.phase === 'reviewed') {
      const responses = [...settled, ...Object.entries(a.answers).map(([id, x]) => ({ id, round: 1, outcome: x.answer === 'change' ? 'changed' : 'kept',
        text: x.text || a.findings.find((f) => f.id === id)?.suggestion || '' }))]
      return { ...s, needs_you: rest, plan: { ...s.plan, ready: true, approved: false, responses,
        // The next round finds the plan in line with what was settled: nothing of it is open any more.
        review: { verdict: 'approve', last_verdict: 'approve', round: 2, current: true, live: true, synced: [],
          findings: a.findings.map((f) => ({ ...f, status: a.answers[f.id] || serious(f) ? 'resolved' : 'open' })) } },
        next: { action: 'approve', why: 'plan.md needs your approval (`flow approve`), or more work in `flow plan`' } } as TaskStatus
    }
    const needed = this.needed(a)
    const revising = a.phase === 'revising'
    const open = this.asked(a).filter((f) => !a.answers[f.id] && !a.kept?.includes(f.id))
    const round = a.round ?? 1
    return {
      ...s,
      plan: { ...s.plan, ready: false, approved: false, responses: settled,
        ...(a.round ? { open_decisions: [AGAIN_QUESTION], unanswered: [AGAIN_QUESTION.id] } : {}),
        // Each finding as the check of its claim about the code left it (bin/flow plan_finding_checked): a confirmed
        // one, or one about the plan's own text, shows no mark.
        review: { verdict: 'revise', last_verdict: 'revise', round, current: true, live: true,
          findings: a.findings, answers: a.answers, kept: a.kept ?? [], needed,
          due: !needed.length && !revising, revise: revising ? { round, status: 'running' } : null, answered: false, agreed: {}, synced: a.synced,
          folded: a.folded ?? {}, asks: a.asks ?? {}, kept_text: a.keptText ?? {}, changed: a.changed ?? [],
          earlier: Object.fromEntries(Object.entries(a.earlier ?? {}).filter(([id]) => !a.answers[id])) } },
      needs_you: [...(revising ? [] : [{ code: 'plan_revise', title: 'Fable asked for changes to the plan', action: 'plan',
        detail: open.map((f) => f.id).join(', '), findings: open.map((f) => f.id), items: open.map((f) => ({ key: f.id, label: f.title ?? f.id })) }]),
      ...rest],
      ...(revising ? { running: [{ lock: 'run', command: 'revise-plan', pid: 1 }], next: { action: 'wait', why: 'revise-plan is running' } }
        : { next: { action: 'plan', why: 'Fable asked for changes to the plan (plan-review.md)' } })
    } as TaskStatus
  }

  /** One answer, as `flow plan-answer` takes it: refused while the plan is being revised, and Keep the plan without a
   * reason; once both serious findings have one, the plan is revised (`flow revise-plan`) and reviewed again. */
  answer(name: string, id: string, answer: 'change' | 'keep' | 'undo', text: string): PlanAnswerResult {
    const a = this.cards.get(name)
    if (!a || a.phase === 'reviewed') throw new Error('the plan review is not asking for changes to the plan')
    if (!this.asked(a).some((f) => f.id === id)) throw new Error(`the plan review has no open finding ${id}`)
    if (a.phase === 'revising') throw new Error('Flow is revising the plan with your answers now; the plan review checks it next')
    if (answer === 'keep' && !text.trim()) throw new Error('keeping the plan needs a short reason: the next plan review reads it')
    if (answer === 'undo') delete a.answers[id]
    else a.answers[id] = { answer, text: text.trim(), at: new Date().toISOString() }
    const needed = this.needed(a)
    const due = !needed.length
    if (due) this.revise(name)
    return { id, answer: answer === 'undo' ? null : answer, text: text.trim(), round: 1, answered: Object.keys(a.answers).length, needed, due,
      ...(due ? { revise: { started: true } } : {}) }
  }

  /** `flow revise-plan`: the plan revised with the answers, then approved by the plan review. Asked again while it runs,
   * it is already doing what was asked (no refusal). */
  revise(name: string) {
    const a = this.cards.get(name)
    if (!a) return false
    if (a.phase === 'revising') return true
    a.phase = 'revising'
    setTimeout(() => {
      if (a.phase === 'revising') a.phase = 'reviewed'
    }, REVISE_MS)
    return true
  }
}
