// Answering a change proposed on something a card shows (shared/changethis.ts, design.md section 49): Make this change,
// Not now, and Cancel while nothing was made of it. The click shows at once (intent.ts) and never waits for Flow's work.
// The engine says which way it is made: a decision Flow makes once the change is built, or part of the plan before. For
// the plan it goes to the plan's own conversation, once the plan is open to change, as an answer to a plan question does
// (planAnswer.ts): its turn there is what the item's line reads.
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { DRAFT_SESSION, PLAN_CHAT } from '../../shared/chats'
import { changeAnswerRequest, changeTurnKey, changesOf, offerOf, planChangeMessage, proposedIn, withChangeAnswered, type ChangeAnswer, type ItemChange, type PlanTurn, type ProposedChange } from '../../shared/changethis'
import { answerTurnOf } from '../../shared/planquestions'
import type { TaskStatus } from '../../shared/types'
import { ask, type Asked } from './ask'
import { sendTurn, useChatSession } from './components/Chat'
import { reopenPlan } from './components/ChatPlan'
import { usePublished } from './components/record/store'

type One = Pick<ItemChange, 'id' | 'key' | 'summary'>

// The changes whose plan is being opened to take them in, by card; and each answer on its way, so Cancel never crosses
// the Make it takes back. Module-level: closing the conversation or leaving the page ends neither.
const opening = new Map<string, ReadonlySet<string>>()
const watchers = new Set<() => void>()
const sending = new Map<string, Promise<unknown>>()
const NONE: ReadonlySet<string> = new Set()

function setOpening(task: string, id: string, on: boolean) {
  const next = new Set(opening.get(task))
  if (on) next.add(id)
  else next.delete(id)
  opening.set(task, next)
  watchers.forEach((w) => w())
}

function answer(task: string, c: One, how: ChangeAnswer, s: TaskStatus | null | undefined, about: string[] = []): Promise<Asked<{ decision?: { change?: ItemChange; plan?: 'open' | 'approved' } }>> {
  const sent = ask<{ decision?: { change?: ItemChange; plan?: 'open' | 'approved' } }>(task, 'record.decision', { ...changeAnswerRequest(task, c, how, s, about) },
    { target: changeTurnKey(c.id), status: (v) => withChangeAnswered(v, { ...c, state: 'open' }, how) })
  sending.set(c.id, sent)
  void sent.finally(() => sending.get(c.id) === sent && sending.delete(c.id))
  return sent
}

/** Sends a change to the plan's conversation, the plan opened to change first when it is approved (`plan`). It waits in
 * the queue behind a reply under way, where Cancel takes it back. Answers an error in plain words, or null. */
async function toPlan(task: string, c: One, plan: 'open' | 'approved'): Promise<string | null> {
  if (plan === 'approved') {
    setOpening(task, c.id, true)
    const e = await reopenPlan(task, null, { send: false })
    if (e) return setOpening(task, c.id, false), e
  }
  void sendTurn(task, PLAN_CHAT, planChangeMessage(c.summary), [], { answers: changeTurnKey(c.id), onUnqueue: () => void answer(task, c, 'undo', null) })
  if (plan === 'approved') setOpening(task, c.id, false)
  return null
}

/** Make this change, and sending it to the plan again (Try again, Update the plan): the engine answers one already
 * said yes to as it stands. `about`: the behaviors it is about. Answers an error in plain words, or null. */
export async function makeChange(task: string, c: One, s: TaskStatus | null | undefined, about: string[] = []): Promise<string | null> {
  const r = await answer(task, c, 'make', s, about)
  if (!r.ok) return r.error
  const plan = r.value?.decision?.plan
  return plan ? toPlan(task, c, plan) : null
}

export async function dismissChange(task: string, c: One): Promise<string | null> {
  const r = await answer(task, c, 'dismiss', null)
  return r.ok ? null : r.error
}

/** Cancel on one that waits (for the first build, or for the plan's conversation): it is an offer again. */
export async function undoChange(task: string, c: One): Promise<string | null> {
  await sending.get(c.id)
  const r = await answer(task, c, 'undo', null)
  return r.ok ? null : r.error
}

/** The change an item's conversation worked out last, whole, and where it stands; null when it has none. `adjusting`: the
 * person said more since, and the reply is on its way. */
export function useOffer(task: string, thread: string): { p: ProposedChange; change: ItemChange; adjusting: boolean } | null {
  const s = usePublished(task)?.s
  const { lines, running } = useChatSession(task, `thread:${thread}`)
  const p = useMemo(() => proposedIn(lines), [lines])
  const c = offerOf(p, changesOf(s)[thread] ?? [])
  return p && c ? { p: p.change, change: { ...c, key: thread }, adjusting: c.state === 'open' && running && !p.last } : null
}

/** Where each change's turn in the plan's conversation is, for its line. That conversation is read only while a change
 * goes into the plan: every other page of the card pays nothing for it. */
export function useChangeTurns(task: string, s: TaskStatus | null | undefined): (id: string) => PlanTurn {
  const wants = Object.values(changesOf(s)).some((list) => list.some((c) => c.state === 'plan'))
  const chat = useChatSession(task, wants ? PLAN_CHAT : DRAFT_SESSION)
  const open = useSyncExternalStore(useCallback((l: () => void) => (watchers.add(l), () => void watchers.delete(l)), []), () => opening.get(task) ?? NONE)
  const { current, queue, failed } = chat
  return useCallback((id: string) => answerTurnOf({ current, queue, failed }, changeTurnKey(id)) ?? (open.has(id) ? 'opening' : null), [current, queue, failed, open])
}
