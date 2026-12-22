// A plan question answered on the card (design.md "Plan questions"): the answer is the person's decision from the
// click, recorded under the question's key (`plan:Q1`, lib/flowrecord.py PLAN_SUBJECT), and the plan's conversation is
// told to write it into the plan. Until plan.md says it, the question says the plan is taking it in (bin/flow
// questions_answered `taking_in`): the record never claims the plan follows an answer it does not say yet. On
// Decisions the row folds to the answer at the click (renderer/src/decideFold.ts), saying what becomes of it from the
// plan chat's own state: its turn for the answer running, waiting in the queue (with Cancel), or failed.
import { answerMessage } from './display'
import { decisionRequest, planOptions, type DecisionRequest } from './record'
import { withOpen, withoutOpen, type OpenItem } from './open'
import type { OpenDecision, TaskStatus } from './types'
import { ANSWER_QUEUED } from './waiting'

type O = Record<string, unknown>
const obj = (v: unknown): O => (v && typeof v === 'object' && !Array.isArray(v) ? (v as O) : {})
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === (b ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

/** The key a plan question's answer is recorded under, and its row's on Decisions. */
export const planKey = (id: string): string => `plan:${id}`

/** What the plan's conversation is sent for an answer: the question's id, so the plan writes it under that question,
 * and the question's words. The person never reads it as it is: the chat shows it as an answer (display.ts
 * answerMessage), the queue as queuedText says it. */
export const answerTurn = (id: string, answer: string, question: string | null): string =>
  `${id}: ${answer}${question ? ` (for “${question}”)` : ''}`

/** A message waiting in the composer's queue, or back in the box after Stop, as the person reads it: an answer to a plan
 * question says the question in words, never its id. The one place a queued message is worded. */
export function queuedText(text: string): string {
  const a = answerMessage(text)
  if (!a) return text
  return a.question ? `Your answer to “${a.question}”: ${a.answer}` : `Your answer: ${a.answer}`
}

/** A plan question's answer recorded in its own thread (the turn's `recorded` line, bin/flow thread_decided), as the plan's
 * conversation is sent it: the same answer turn a click sends, while the plan is still open to take it in. Null for
 * any other recorded choice. */
export function threadAnswer(line: Record<string, unknown>): { id: string; said: string; question: string | null } | null {
  const id = /^plan:(Q\d+)$/.exec(String(line.entity ?? ''))?.[1]
  const chosen = typeof line.chosen === 'string' ? line.chosen.trim() : ''
  if (line.type !== 'flow' || line.event !== 'recorded' || !id || !chosen || line.to_plan !== true) return null
  const why = typeof line.why === 'string' ? line.why.trim() : ''
  return { id, said: why ? `${chosen}, ${why}` : chosen, question: typeof line.question === 'string' && line.question.trim() ? line.question.trim() : null }
}

/** What answering a plan question records (POST /api/decisions, intent `record.decision`): the person's decision under
 * the question's key, from the plan's conversation, which it goes to. */
export function planAnswerRequest(task: string, q: Pick<OpenDecision, 'id' | 'question' | 'options' | 'recommended'>, chosen: string, why = ''): DecisionRequest | { error: string } {
  return decisionRequest({ task, question: q.question, chosen, why, options: planOptions(q.options ?? [], q.recommended), conversation: 'plan', subject: planKey(q.id) })
}

/** What plan.md says to the question now, as the status has it: its answer, unless that is the person's own not taken
 * in yet (then `plan_says`), or one carried from elsewhere on the card (`answered_by`, which plan.md does not say). */
function planSays(q: OpenDecision): string | null {
  if (q.recorded) return q.taking_in ? q.plan_says ?? null : q.answer
  return q.answered_by ? null : q.answer
}

/**
 * The card's status with a plan question answered at the click, as the engine will show it: the question answered
 * (taking in, unless plan.md already says the same), out of the open list and its counts, its stop gone once none is
 * left to answer, and on the record as the person's decision, the open question's entry giving way to it (answered
 * again, the new answer supersedes the one before). Unchanged once the engine shows it.
 */
export function withPlanAnswer(s: TaskStatus, id: string, chosen: string, at = new Date().toISOString()): TaskStatus {
  const plan = s.plan
  const q = plan?.open_decisions?.find((d) => d.id === id)
  if (!plan || !q) return s
  const key = planKey(id)
  const rec = obj((s as { record?: unknown }).record)
  const ds = arr(rec.decisions).map(obj)
  const was = ds.find((d) => d.subject === key && d.chosen != null && !d.superseded_by && d.status !== 'open')
  if (q.recorded && q.answer === chosen && (!Object.keys(rec).length || was?.chosen === chosen)) return s
  const says = planSays(q)
  const inPlan = says != null && same(says, chosen)
  const rid = was ? `plan-answer:${id}@${at}` : `plan-answer:${id}`
  const answered: OpenDecision = { ...q, answer: chosen, recorded: rid, taking_in: !inPlan, plan_says: inPlan ? null : says,
    answered_by: inPlan ? null : { id: rid, kind: 'decision', question: q.question, answer: chosen, at } }
  const open_decisions = plan.open_decisions!.map((d) => (d === q ? answered : d))
  let out: TaskStatus = { ...s, plan: { ...plan, open_decisions, ...(plan.unanswered ? { unanswered: plan.unanswered.filter((x) => x !== id) } : {}) } }
  out = withoutOpen(out, (i) => i.kind === 'question' && i.key === key)
  if (!open_decisions.some((d) => !d.answer)) out = { ...out, needs_you: (out.needs_you ?? []).filter((n) => n.code !== 'open_decisions') }
  if (Object.keys(rec).length) {
    const d = { id: rid, subject: key, question: q.question, chosen, options: planOptions(q.options ?? [], q.recommended), recommended: q.recommended, who: 'user', at,
      source: 'recorded', role: 'choice', kind: 'behaviour', about: [], conflicts: [], status: 'current', from: { conversation: 'plan', turn: null, quote: null },
      ...(was ? { supersedes: was.id } : {}) }
    const kept = ds.filter((x) => !(x.id === key && x.status === 'open')).map((x) => (x === was ? { ...x, superseded_by: rid, status: 'superseded' } : x))
    out = { ...out, record: { ...rec, decisions: [...kept, d] } } as TaskStatus
  }
  return out
}

/**
 * The card's status with the person's newest answer to a plan question taken back at the click (Cancel while it still
 * waits to go to the plan's conversation), as the engine will show it (lib/flowrecord.py take_back): the answer before
 * it stands again, else what plan.md says, else the question is open again, on the open list and the record as it was.
 * Unchanged once the engine shows it.
 */
export function withPlanAnswerTakenBack(s: TaskStatus, id: string): TaskStatus {
  const plan = s.plan
  const q = plan?.open_decisions?.find((d) => d.id === id)
  if (!plan || !q?.recorded) return s
  const key = planKey(id)
  const rec = obj((s as { record?: unknown }).record)
  const ds = arr(rec.decisions).map(obj)
  const mine = ds.find((d) => d.id === q.recorded)
  const before = mine ? ds.find((d) => d.superseded_by === mine.id) : undefined
  const says = planSays(q)
  const chosen = typeof before?.chosen === 'string' ? before.chosen : null
  const back: OpenDecision = chosen
    ? { ...q, answer: chosen, recorded: String(before!.id), taking_in: !same(says, chosen), plan_says: same(says, chosen) ? null : says,
      answered_by: same(says, chosen) ? null : { id: String(before!.id), kind: 'decision', question: q.question, answer: chosen, at: String(before!.at ?? '') } }
    : { ...q, answer: says, recorded: null, taking_in: false, plan_says: null, answered_by: null }
  const open_decisions = plan.open_decisions!.map((d) => (d === q ? back : d))
  let out: TaskStatus = { ...s, plan: { ...plan, open_decisions, ...(plan.unanswered && !back.answer ? { unanswered: [...plan.unanswered.filter((x) => x !== id), id] } : {}) } }
  if (!back.answer) {
    const item: OpenItem = { kind: 'question', key, title: q.question, tab: 'decisions', source: 'plan', needs: true, blocks: plan.approved ? [] : ['approve'], id }
    out = withOpen(out, item)
  }
  if (Object.keys(rec).length) {
    const kept = ds.filter((x) => x !== mine).map((x) => (x === before ? { ...x, superseded_by: null, status: 'current' } : x))
    const open = { id: key, subject: key, question: q.question, chosen: null, options: planOptions(q.options ?? [], q.recommended), recommended: q.recommended, who: null,
      at: null, source: 'plan', about: [], conflicts: [], status: 'open', kind: 'behaviour', ...(q.when ? { when: q.when } : {}), ...(q.outcomes ? { outcomes: q.outcomes } : {}) }
    out = { ...out, record: { ...rec, decisions: [...(back.answer ? [] : [open]), ...kept] } } as TaskStatus
  }
  return out
}

/** A plan question the person answered on the card, as its folded row on Decisions shows it. */
export interface PlanAnswer {
  /** Its row's key (`plan:Q1`), the key its answer is recorded under. */
  key: string
  id: string
  question: string
  chosen: string
  /** The record's decision that is its answer: the row shows it, so the record's line does not (attention.ts IN_PLACE). */
  decision: string
  /** Not in plan.md yet. */
  takingIn: boolean
  /** What plan.md says instead, while taking in. */
  planSays: string | null
  /** Chosen in a conversation about it (its own thread, bin/flow thread_decided), not on its row. */
  thread: boolean
  /** Closed by another choice that answered it or made it moot (check_decision `closes`): that choice, and its row's key
   * (a plan question's key, else the decision's id). */
  settledBy: { key: string; chosen: string } | null
}

/** The plan's questions the person answered on the card while it plans: each stays where it was on Decisions, folded
 * to its answer with Change, saying while the plan takes it in. Once the plan is approved they are the record's. */
export function planAnswers(s: Pick<TaskStatus, 'plan'> | null | undefined): PlanAnswer[] {
  const plan = s?.plan
  if (!plan || plan.approved) return []
  const ds = arr(obj((s as { record?: unknown }).record).decisions).map(obj)
  const byId = new Map(ds.map((d) => [String(d.id), d]))
  return (plan.open_decisions ?? []).filter((q) => q.recorded && q.answer).map((q) => {
    const d = byId.get(q.recorded!)
    const by = typeof d?.settled_by === 'string' ? byId.get(d.settled_by) : undefined
    const byKey = by && typeof by.subject === 'string' && /^plan:Q\d+$/.test(by.subject) ? by.subject : by ? String(by.id) : ''
    return {
      key: planKey(q.id), id: q.id, question: q.question, chosen: q.answer!, decision: q.recorded!, takingIn: Boolean(q.taking_in), planSays: q.taking_in ? q.plan_says ?? null : null,
      thread: /^thread-/.test(String(obj(d?.from).conversation ?? '')),
      settledBy: by && typeof by.chosen === 'string' ? { key: byKey, chosen: by.chosen } : null
    }
  })
}

/** Where the plan chat's turn for an answer is (Chat.tsx answerState): running, waiting in the queue, failed, or none
 * (sent and ended, or never sent from here: a reload, another window). */
export type AnswerTurn = 'running' | 'queued' | 'failed' | null

/** Where the plan chat's turn for an answer is, from the chat's own state (renderer Chat.tsx's session: the message whose
 * turn runs, the queue, the answers whose turn failed). */
export function answerTurnOf(chat: { current: { answers?: string } | null; queue: readonly { answers?: string }[]; failed: readonly string[] }, key: string): AnswerTurn {
  if (chat.current?.answers === key) return 'running'
  if (chat.queue.some((q) => q.answers === key)) return 'queued'
  return chat.failed.includes(key) ? 'failed' : null
}

/** The line a folded answer shows while the plan takes it in, from the chat's own state, and what it offers: Cancel
 * while it waits, Try again when its turn failed, Update the plan when it ended and plan.md still does not say it.
 * Null once plan.md says it: the line goes. */
export function takingInLine(a: Pick<PlanAnswer, 'takingIn' | 'planSays'>, turn: AnswerTurn): { text: string; act: 'cancel' | 'retry' | 'resend' | null } | null {
  if (turn === 'queued') return { text: ANSWER_QUEUED, act: 'cancel' }
  if (!a.takingIn) return null
  if (turn === 'running') return { text: 'Flow is updating the plan with it…', act: null }
  if (turn === 'failed') return { text: 'Flow couldn’t update the plan with it.', act: 'retry' }
  return { text: a.planSays ? `The plan still says “${a.planSays}”.` : 'The plan doesn’t say it yet.', act: 'resend' }
}
