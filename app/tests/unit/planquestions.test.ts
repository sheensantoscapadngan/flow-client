// A plan question answered on the card (shared/planquestions.ts): recorded at the click, folded on Decisions, saying
// while the plan takes it in from the chat's own state, and never showing the question's id in the queue.
import { describe, expect, it } from 'vitest'
import { answerMessage } from '../../src/shared/display'
import { tabCount, type OpenView } from '../../src/shared/open'
import { answerTurn, answerTurnOf, planAnswerRequest, planAnswers, queuedText, takingInLine, threadAnswer, withPlanAnswer, withPlanAnswerTakenBack } from '../../src/shared/planquestions'
import { toRecord } from '../../src/shared/record'
import type { OpenDecision, TaskStatus } from '../../src/shared/types'
import { ANSWER_QUEUED } from '../../src/shared/waiting'

const ROUND: OpenDecision = { id: 'Q1', question: 'How are order totals rounded?', recommended: 'Round half up', options: ['Round half up', 'Round down'], answer: null }
const BUTTON: OpenDecision = { id: 'Q2', question: 'Which button does the empty page show?', recommended: 'Create an order', options: [], answer: null }

const item = (q: OpenDecision): OpenView['items'][number] => ({ kind: 'question', key: `plan:${q.id}`, id: q.id, title: q.question, tab: 'decisions', source: 'plan', needs: true, blocks: ['approve'] })
const openEntry = (q: OpenDecision) => ({ id: `plan:${q.id}`, subject: `plan:${q.id}`, question: q.question, chosen: null, options: q.options, recommended: q.recommended,
  who: null, at: null, source: 'plan', about: [], conflicts: [], status: 'open', kind: 'behaviour' })

/** A card planning with two open questions, its open list, its stop and its record as the engine sends them. */
function planning(qs: OpenDecision[] = [ROUND, BUTTON]): TaskStatus {
  const open = qs.filter((q) => !q.answer)
  return {
    phase: 'planning',
    plan: { exists: true, valid: true, approved: false, ready: false, open_decisions: qs, unanswered: open.map((q) => q.id) },
    needs_you: [{ code: 'open_decisions', title: 'The plan has open decisions', action: 'plan' }],
    open: { items: open.map(item), counts: { tabs: { decisions: open.length }, needs: open.length, look: 0, kinds: { question: { needs: open.length, look: 0 } }, blocks: { approve: open.length } } },
    record: { decisions: open.map(openEntry), evidence: [], behaviours: [] }
  } as unknown as TaskStatus
}

const ids = (s: TaskStatus) => toRecord((s as { record?: unknown }).record)!.decisions

describe('a plan question answered on the card', () => {
  it('is answered at the click: taking in, off the open list and its counts, on the record as the person’s decision', () => {
    const s = withPlanAnswer(planning(), 'Q1', 'Round down', '2026-12-22T10:00:00Z')
    const q = s.plan!.open_decisions![0]
    expect(q).toMatchObject({ answer: 'Round down', taking_in: true, plan_says: null, recorded: 'plan-answer:Q1' })
    expect(s.plan!.unanswered).toEqual(['Q2'])
    expect(s.open!.items.map((i) => i.key)).toEqual(['plan:Q2'])
    expect(tabCount(s.open!, 'decisions')).toBe(1)
    expect(s.open!.counts.blocks.approve).toBe(1)
    // One question still open: its stop stays; the last one answered, it goes.
    expect(s.needs_you!.map((n) => n.code)).toEqual(['open_decisions'])
    expect(withPlanAnswer(s, 'Q2', 'Create an order').needs_you).toEqual([])
    const ds = ids(s)
    expect(ds.filter((d) => d.subject === 'plan:Q1').map((d) => [d.id, d.chosen, d.who])).toEqual([['plan-answer:Q1', 'Round down', 'user']])
    // The row: folded to the answer, while the plan takes it in.
    expect(planAnswers(s)).toEqual([{ key: 'plan:Q1', id: 'Q1', question: ROUND.question, chosen: 'Round down', decision: 'plan-answer:Q1', takingIn: true, planSays: null, thread: false, settledBy: null }])
  })

  it('converges: once the engine shows the answer, the overlay leaves the status as it is', () => {
    const engine = withPlanAnswer(planning(), 'Q1', 'Round down')
    expect(withPlanAnswer(engine, 'Q1', 'Round down')).toBe(engine)
    expect(withPlanAnswerTakenBack(planning(), 'Q1')).toEqual(planning())
  })

  it('answered again: the new answer supersedes the one before, and says what the plan says until it is in', () => {
    const inPlan = planning([{ ...ROUND, answer: 'Round half up', recorded: 'rec:1' }, BUTTON])
    ;(inPlan as unknown as { record: { decisions: unknown[] } }).record.decisions.push({ id: 'rec:1', subject: 'plan:Q1', question: ROUND.question, chosen: 'Round half up', status: 'current', source: 'recorded', who: 'user', about: [], conflicts: [], options: [] })
    const s = withPlanAnswer(inPlan, 'Q1', 'Round down', '2026-12-22T10:00:00Z')
    expect(s.plan!.open_decisions![0]).toMatchObject({ answer: 'Round down', taking_in: true, plan_says: 'Round half up' })
    const mine = ids(s).filter((d) => d.subject === 'plan:Q1')
    expect(mine.map((d) => [d.chosen, d.superseded_by ? 'changed' : 'current'])).toEqual([['Round half up', 'changed'], ['Round down', 'current']])
    // Taken back while it waits: the answer before it stands again, in the plan already.
    const back = withPlanAnswerTakenBack(s, 'Q1')
    expect(back.plan!.open_decisions![0]).toMatchObject({ answer: 'Round half up', recorded: 'rec:1', taking_in: false })
    expect(ids(back).filter((d) => d.subject === 'plan:Q1').map((d) => [d.chosen, d.superseded_by])).toEqual([['Round half up', null]])
    // The plan already saying the same words: nothing to take in.
    expect(withPlanAnswer(inPlan, 'Q1', 'round half up ').plan!.open_decisions![0]).toMatchObject({ taking_in: false, plan_says: null })
  })

  it('taken back with nothing before it: the question is open again, on the list, its count and the record', () => {
    const s = withPlanAnswerTakenBack(withPlanAnswer(planning(), 'Q1', 'Round down'), 'Q1')
    expect(s.plan!.open_decisions![0]).toMatchObject({ answer: null, recorded: null, taking_in: false })
    expect(s.plan!.unanswered!.sort()).toEqual(['Q1', 'Q2'])
    expect(tabCount(s.open!, 'decisions')).toBe(2)
    expect(ids(s).filter((d) => d.id === 'plan:Q1').map((d) => d.chosen)).toEqual([null])
    expect(planAnswers(s)).toEqual([])
  })

  it('records it as the person’s decision under the question’s key, from the plan’s conversation', () => {
    expect(planAnswerRequest('acme', ROUND, 'Round down')).toMatchObject({ task: 'acme', question: ROUND.question, chosen: 'Round down', subject: 'plan:Q1',
      options: ['Round half up', 'Round down'], from: { conversation: 'plan' }, who: 'user' })
  })

  it('once the plan is approved, its answers are the record’s: no folded rows', () => {
    const s = withPlanAnswer(planning(), 'Q1', 'Round down')
    expect(planAnswers({ plan: { ...s.plan!, approved: true } })).toEqual([])
  })
})

describe('a plan question settled in a conversation', () => {
  /** The engine's status once a thread recorded Q1's answer, and its check closed Q2 as moot (bin/flow thread_decided,
   * questions_closed). */
  function settled(): TaskStatus {
    const s = planning()
    const from = { conversation: 'thread-7f3a', turn: 2, quote: 'Let us round down' }
    return { ...s,
      plan: { ...s.plan!, unanswered: [], open_decisions: [
        { ...ROUND, answer: 'Round down', recorded: 'rec:1', taking_in: true, plan_says: null },
        { ...BUTTON, answer: 'Not needed: the page is never empty', recorded: 'rec:2', taking_in: true, plan_says: null }] },
      record: { decisions: [
        { id: 'rec:1', subject: 'plan:Q1', question: ROUND.question, chosen: 'Round down', who: 'user', source: 'recorded', status: 'current', from },
        { id: 'rec:2', subject: 'plan:Q2', question: BUTTON.question, chosen: 'Not needed: the page is never empty', who: 'user', source: 'recorded', status: 'current', from, settled_by: 'rec:1' }],
      evidence: [], behaviours: [] } } as unknown as TaskStatus
  }

  it('folds to the answer, saying it was decided in conversation', () => {
    expect(planAnswers(settled())[0]).toMatchObject({ key: 'plan:Q1', chosen: 'Round down', thread: true, settledBy: null })
  })

  it('a question another choice made moot says which choice settled it, and where that choice’s row is', () => {
    expect(planAnswers(settled())[1]).toMatchObject({ key: 'plan:Q2', chosen: 'Not needed: the page is never empty', settledBy: { key: 'plan:Q1', chosen: 'Round down' } })
  })

  it('goes to the plan’s conversation as a click’s answer does, while the plan is open (guard)', () => {
    const line = { type: 'flow', event: 'recorded', decision: 'rec:1', chosen: 'Round down', why: 'totals never round up', question: ROUND.question, entity: 'plan:Q1', to_plan: true }
    const a = threadAnswer(line)!
    // The same turn a click on the row sends (views/Card.tsx answer), so its row reads the same states.
    expect(answerTurn(a.id, a.said, a.question)).toBe(answerTurn('Q1', 'Round down, totals never round up', ROUND.question))
    expect(threadAnswer({ ...line, why: '' })).toEqual({ id: 'Q1', said: 'Round down', question: ROUND.question })
    // Not a plan question's, or the plan is approved: nothing goes to the plan.
    expect(threadAnswer({ ...line, entity: 'rec:4' })).toBeNull()
    expect(threadAnswer({ ...line, to_plan: false })).toBeNull()
    expect(threadAnswer({ ...line, event: 'result' })).toBeNull()
  })

  it('an answer given on its row is not from a conversation', () => {
    expect(planAnswers(withPlanAnswer(planning(), 'Q1', 'Round down'))[0]).toMatchObject({ thread: false, settledBy: null })
  })
})

describe('while the plan takes it in', () => {
  const a = { takingIn: true, planSays: null }
  it('says where the chat’s turn for it is, from the chat’s own state', () => {
    const chat = { current: { answers: 'plan:Q1' }, queue: [{ answers: 'plan:Q2' }, {}], failed: ['plan:Q3'] }
    expect(['plan:Q1', 'plan:Q2', 'plan:Q3', 'plan:Q4'].map((k) => answerTurnOf(chat, k))).toEqual(['running', 'queued', 'failed', null])
  })

  it('words each state plainly, with what it offers: Cancel while it waits, Try again, Update the plan', () => {
    expect(takingInLine(a, 'running')).toEqual({ text: 'Flow is updating the plan with it…', act: null })
    expect(takingInLine(a, 'queued')).toEqual({ text: ANSWER_QUEUED, act: 'cancel' })
    expect(takingInLine(a, 'failed')).toEqual({ text: 'Flow couldn’t update the plan with it.', act: 'retry' })
    expect(takingInLine(a, null)).toEqual({ text: 'The plan doesn’t say it yet.', act: 'resend' })
    expect(takingInLine({ takingIn: true, planSays: 'Round half up' }, null)).toEqual({ text: 'The plan still says “Round half up”.', act: 'resend' })
    // In the plan: the line goes.
    expect(takingInLine({ takingIn: false, planSays: null }, null)).toBeNull()
    expect(takingInLine({ takingIn: false, planSays: null }, 'running')).toBeNull()
  })
})

describe('the queue', () => {
  it('never shows a question’s id: a queued answer says the question in words', () => {
    const sent = answerTurn('Q5', 'Round down', 'How are order totals rounded?')
    expect(answerMessage(sent)).toEqual({ question: 'How are order totals rounded?', answer: 'Round down' })
    expect(queuedText(sent)).toBe('Your answer to “How are order totals rounded?”: Round down')
    expect(queuedText(answerTurn('Q12', 'Round down', null))).toBe('Your answer: Round down')
    // Guard: whatever the answer or question, no id reaches the person.
    for (const [id, ans, q] of [['Q1', 'Yes', 'Keep it?'], ['Q9', 'Q2 first, then the rest', 'Order?'], ['Q10', 'Round down, as decided before on ‘Orders’', null]] as const)
      expect(queuedText(answerTurn(id, ans, q))).not.toMatch(new RegExp(`\\b${id}\\b`))
    // Anything else the person typed is theirs, as typed.
    expect(queuedText('Make the button blue')).toBe('Make the button blue')
  })
})
