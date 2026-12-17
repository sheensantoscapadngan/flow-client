// The plan review asking for changes (design.md section 24), on demo data: FLOW_APP_DEMO_PLAN_REVIEW names the build
// cards (comma-separated) whose plan, while it waits to be sent for review, the plan review asked to change, with three
// open findings. Go through them's message has the stand-in present the first finding and what it proposes; each
// answer after that settles the one presented (kept when the answer says keep, else the plan changes), records it in
// the plan as the plan's conversation does (skills/plan-task "Plan review"), and presents the next. Send plan for
// review ends it.
import type { PlanReviewFinding, StreamLine, TaskStatus } from '../shared/types'
import { WALK_MESSAGE } from '../shared/planreview'

const FINDINGS: PlanReviewFinding[] = [
  { id: 'PLAN-1', severity: 'high', status: 'open', title: 'A retried delivery can reach the shop twice',
    problem: 'A timeout does not mean the receiver missed the delivery: it may have handled it and answered late.',
    consequence: 'A shop that books orders from webhooks books order 42 twice.',
    suggestion: 'Send the same delivery id with every attempt, and say in the docs that a receiver should skip one it has seen.' },
  { id: 'PLAN-2', severity: 'medium', status: 'open', title: 'Nothing says what happens when the last attempt fails',
    problem: 'After the eighth attempt the plan stops retrying, but the delivery is not marked anywhere.',
    consequence: "The shop owner can't tell a delivery that gave up from one still waiting.",
    suggestion: 'Mark it failed in the webhook log, with when it gave up.' },
  { id: 'PLAN-3', severity: 'low', status: 'open', title: 'The wait between attempts is not written down',
    problem: 'The plan says the waits grow, not how long each one is.',
    consequence: 'The test for the backoff has nothing to check against.',
    suggestion: 'List the waits: 1 minute, then 5, 30, and hourly after that.' }
]

export function planReviewCards(): Set<string> {
  return new Set((process.env.FLOW_APP_DEMO_PLAN_REVIEW ?? '').split(',').map((s) => s.trim()).filter(Boolean))
}

interface Walk {
  /** The finding presented and waiting for the person's answer. */
  at: number | null
  answers: { id: string; outcome: string; text: string; round: number }[]
}

export class DemoPlanReview {
  private cards = new Map<string, Walk>([...planReviewCards()].map((name) => [name, { at: null, answers: [] }]))
  private n = 0

  /** Send plan for review: the plan review checks the plan again and approves it, so the demo's own approve goes on. */
  done(name: string) {
    this.cards.delete(name)
  }

  /** The card as `flow status` gives it while the plan review asks for changes: the review of this plan.md until the
   * first answer changes it, then the plan's answers so far. */
  over(name: string, s: TaskStatus): TaskStatus {
    const walk = this.cards.get(name)
    if (!walk || s.phase !== 'planning' || !s.plan?.exists) return s
    const changed = walk.answers.length > 0
    const open = FINDINGS.filter((f) => !walk.answers.some((a) => a.id === f.id))
    return {
      ...s,
      plan: { ...s.plan, ready: false, approved: false, responses: walk.answers,
        review: { verdict: changed ? null : 'revise', last_verdict: 'revise', round: 1, current: !changed, findings: FINDINGS } },
      needs_you: [...(changed ? [] : [{ code: 'plan_revise', title: 'Fable asked for changes to the plan', action: 'plan',
        detail: open.map((f) => f.id).join(', '), findings: open.map((f) => f.id), items: open.map((f) => ({ key: f.id, label: f.title ?? f.id })) }]),
      ...(s.needs_you ?? []).filter((x) => x.code !== 'plan_revise')],
      next: changed ? { action: 'approve', why: 'plan.md needs your approval (`flow approve`), or more work in `flow plan`' }
        : { action: 'plan', why: 'Fable asked for changes to the plan (plan-review.md): go through them in `flow plan`' }
    } as TaskStatus
  }

  /** The plan's conversation going through the findings: the first one on Go through them's message, then, for each
   * answer, the finding settled and the next one (or that every one is settled). Null for any other turn. */
  reply(name: string, session: string, message: string): StreamLine[] | null {
    const walk = this.cards.get(name)
    if (!walk || session !== 'plan') return null
    const out: string[] = []
    const lines: StreamLine[] = []
    if (message.trim() === WALK_MESSAGE) {
      walk.at = walk.answers.length < FINDINGS.length ? walk.answers.length : null
    } else if (walk.at != null) {
      const f = FINDINGS[walk.at]
      const kept = /\bkeep\b|\bkept\b|as it is/i.test(message)
      walk.answers = [...walk.answers, { id: f.id, round: 1, outcome: kept ? 'kept' : 'changed', text: kept ? 'The plan stays as it is.' : f.suggestion! }]
      out.push(kept ? 'Kept the plan as it is for that one, and noted why for the plan review.' : 'Done: the plan now says so.')
      lines.push({ type: 'flow', event: 'plan_updated' })
      walk.at = walk.at + 1 < FINDINGS.length ? walk.at + 1 : null
      if (walk.at == null) out.push('That settles every finding. Click Send plan for review, at the top of the page, and the plan review checks the plan again.')
    } else return null
    if (walk.at != null) {
      const f = FINDINGS[walk.at]
      out.push(`${walk.at === 0 ? 'The first' : 'Next'} of ${FINDINGS.length}: ${f.title}. ${f.problem} ${f.consequence}`,
        `I propose we change the plan: ${f.suggestion} Change it, or keep the plan as it is?`)
    }
    const id = `msg_planreview_${++this.n}`
    return [
      { type: 'stream_event', event: { type: 'message_start', message: { id } } },
      { type: 'assistant', message: { id, content: [{ type: 'text', text: out.join('\n\n') }] } },
      ...lines,
      { type: 'result', subtype: 'success', duration_ms: 1400 }
    ]
  }
}
