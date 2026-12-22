// A plan question answered on the card, on the demo data (design.md "Plan questions"): the person's answer is on the
// record from the click (recordDecision, under the question's key, `plan:Q1`), and the plan's conversation writes it
// into the plan on its next turn (takeIn). Until then the question is answered and says the plan is taking it in, as
// bin/flow questions_answered says it. FLOW_APP_DEMO_PLAN_QUESTIONS=1 gives a planning card a second question, and
// makes the plan's turn for an answer take a few seconds, so an answer given meanwhile waits in the queue. This stands
// in for the engine here. Invented demo data.
import type { OpenDecision, TaskStatus } from '../shared/types'

export const twoQuestions = (): boolean => process.env.FLOW_APP_DEMO_PLAN_QUESTIONS === '1'

/** How long the plan's turn for an answer takes with FLOW_APP_DEMO_PLAN_QUESTIONS. */
export const ANSWER_TURN_MS = 4000

const SECOND: OpenDecision = { id: 'Q2', question: 'Which button does the empty page show?', recommended: 'Create an invoice',
  options: ['Create an invoice', 'Import invoices from a file'], answer: null }

export interface AnsweredCard {
  recorded?: { decisions: Record<string, unknown>[] }
  /** What the plan says to each question once its conversation wrote an answer in (takeIn). */
  planHas?: Record<string, string>
}

const same = (a: unknown, b: unknown) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase()

/** The person's current answer to a plan question, on the record. */
function answerOf(c: AnsweredCard, id: string): Record<string, unknown> | undefined {
  return [...(c.recorded?.decisions ?? [])].reverse().find((d) => d.subject === `plan:${id}` && !d.superseded_by)
}

/** The plan's questions with the person's answers laid over, as the engine's status has them: each answered from the
 * click, taking in until the plan says it; the open questions' stop goes once none is left. */
export function withPlanAnswers(c: AnsweredCard, s: TaskStatus): TaskStatus {
  const plan = s.plan
  if (!plan?.open_decisions || plan.approved) return s
  const asked = twoQuestions() && !plan.open_decisions.some((q) => q.id === SECOND.id) ? [...plan.open_decisions, SECOND] : plan.open_decisions
  const open_decisions = asked.map((q): OpenDecision => {
    const says = c.planHas?.[q.id] ?? q.answer
    const mine = answerOf(c, q.id)
    if (!mine) return says === q.answer ? q : { ...q, answer: says }
    const chosen = String(mine.chosen)
    const inPlan = same(says, chosen)
    return { ...q, answer: chosen, recorded: String(mine.id), taking_in: !inPlan, plan_says: inPlan ? null : says ?? null,
      answered_by: inPlan ? null : { id: String(mine.id), kind: 'decision', question: q.question, answer: chosen, at: String(mine.at ?? '') } }
  })
  const unanswered = open_decisions.filter((q) => !q.answer).map((q) => q.id)
  return { ...s, plan: { ...plan, open_decisions, unanswered, ready: plan.ready && !unanswered.length },
    needs_you: unanswered.length ? s.needs_you : (s.needs_you ?? []).filter((n) => n.code !== 'open_decisions') }
}

/** The plan's turn on a message answering a question ("Q1: …"): the plan now says the person's answer to it. */
export function takeIn(c: AnsweredCard, message: string) {
  const m = /^(Q\d+):\s+([\s\S]+?)(?:\s+\(for “[\s\S]+”\))?$/.exec(message.trim())
  if (!m) return
  c.planHas = { ...c.planHas, [m[1]]: String(answerOf(c, m[1])?.chosen ?? m[2]) }
}

/** Whether a question the demo added is still to be written into the plan: the plan is not ready to approve yet. */
export const questionsLeft = (c: AnsweredCard): boolean => twoQuestions() && !c.planHas?.[SECOND.id]

/** Cancel on an answer still waiting for the plan's conversation (lib/flowrecord.py take_back): it leaves the record,
 * kept apart, and the answer before it stands again. Refused once the plan says it. */
export function takeBack(c: AnsweredCard & { recorded: { taken?: Record<string, unknown>[] } }, subject: string): Record<string, unknown> {
  const id = subject.replace(/^plan:/, '')
  const mine = answerOf(c, id)
  if (!mine) throw new Error('there is no answer to that question to take back')
  if (same(c.planHas?.[id], mine.chosen)) throw new Error('the plan already has this answer; choose another one to change it')
  c.recorded.decisions = c.recorded.decisions.filter((d) => d !== mine)
  c.recorded.taken = [...(c.recorded.taken ?? []), { ...mine, taken_back: new Date().toISOString() }]
  const before = c.recorded.decisions.find((d) => d.superseded_by === mine.id)
  if (before) Object.assign(before, { superseded_by: null, status: 'current' })
  return { id: mine.id, taken_back: subject }
}
