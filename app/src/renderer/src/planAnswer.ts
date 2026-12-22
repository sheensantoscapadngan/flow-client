// A plan question's answer goes to the plan's conversation one way, wherever it was given (design.md "Plan questions"):
// clicked on its row (views/Card.tsx) or chosen in its own thread (the turn's `recorded` line, onTurnLine). Either way
// it is already the person's decision on the record; the plan chat's turn for it is what its row reads (running,
// waiting in the queue with Cancel, failed with Try again: shared/planquestions.ts takingInLine).
import { PLAN_CHAT } from '../../shared/chats'
import { answerTurn, planKey, threadAnswer, withPlanAnswerTakenBack } from '../../shared/planquestions'
import type { DecisionRequest } from '../../shared/record'
import { flow } from './api'
import { onTurnLine, sendTurn } from './components/Chat'
import { runIntent, type Toast } from './intent'

// Each answer being saved from a click, by card and question: a take-back waits for it, so the two never cross.
const recording = new Map<string, Promise<void>>()

/** A click's answer being saved: Cancel waits for it before asking the engine to take it back. */
export function savingAnswer(task: string, id: string, saved: Promise<void>) {
  recording.set(`${task}\u0000${id}`, saved)
}

/** Sends a recorded answer to the plan's conversation (queued behind a turn that runs), with Cancel while it waits: taken
 * back at once on the row, and on the engine once its answer is saved. */
export function sendPlanAnswer(task: string, id: string, said: string, question: string | null, toast: Toast | null = null) {
  return sendTurn(task, PLAN_CHAT, answerTurn(id, said, question), [], {
    answers: planKey(id),
    onUnqueue: () => runIntent(task, 'record.decision', { task, take_back: planKey(id) }, {
      target: planKey(id), line: true, status: (v) => withPlanAnswerTakenBack(v, id),
      via: async () => (await recording.get(`${task}\u0000${id}`), flow().recordDecision({ task, take_back: planKey(id) } as DecisionRequest))
    }, toast)
  })
}

// Chosen in its own thread: the plan takes it in as it does a click's.
onTurnLine((task, _session, line) => {
  const a = threadAnswer(line as Record<string, unknown>)
  if (a) void sendPlanAnswer(task, a.id, a.said, a.question)
})
