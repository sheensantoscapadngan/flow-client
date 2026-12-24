// Answering a change proposed on something a card shows (shared/changethis.ts, design.md section 49): Make this change,
// Not now, and Cancel while nothing was made of it. The click shows at once (intent.ts) and never waits for Flow's work.
// The engine says which way it is made: a decision Flow makes once the change is built, or part of the plan before. For
// the plan it goes to the plan's own conversation, once the plan is open to change, as an answer to a plan question does
// (planAnswer.ts): its turn there is what the item's line reads.
import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react'
import { DRAFT_SESSION, PLAN_CHAT } from '../../shared/chats'
import { cardLines, changeAnswerRequest, changeSession, changeTurnKey, changesOf, keptLines, offerOf, planChangeMessage, proposedIn, withChangeAnswered, type CardLines, type ChangeAnswer, type ItemChange, type PlanTurn, type ProposedChange } from '../../shared/changethis'
import { answerTurnOf } from '../../shared/planquestions'
import type { CardRecord } from '../../shared/record'
import type { TaskStatus } from '../../shared/types'
import { ask, type Asked } from './ask'
import { sendTurn, unqueueAnswer, useChatSession } from './components/Chat'
import { reopenPlan } from './components/ChatPlan'
import { cardEnded } from './components/Done'
import { usePublished } from './components/record/store'

type One = Pick<ItemChange, 'id' | 'key' | 'summary'>

type Answered = Asked<{ decision?: { change?: ItemChange; plan?: 'open' | 'approved' } }>

// The changes whose plan is being opened to take them in, by card; the last answer sent for each change, which the next
// waits for, so Cancel never crosses the Make it takes back; and each Make on its way, which a second press joins.
// Module-level: closing the conversation or leaving the page ends none of them.
const opening = new Map<string, ReadonlySet<string>>()
const watchers = new Set<() => void>()
const last = new Map<string, Promise<Answered>>()
const making = new Map<string, Promise<string | null>>()
const NONE: ReadonlySet<string> = new Set()

function setOpening(task: string, id: string, on: boolean) {
  const next = new Set(opening.get(task))
  if (on) next.add(id)
  else next.delete(id)
  opening.set(task, next)
  watchers.forEach((w) => w())
}

/** Sends an answer after the one before it on the same change, shown from the click. */
function answer(task: string, c: One, how: ChangeAnswer, s: TaskStatus | null | undefined, about: string[] = []): Promise<Answered> {
  const sent: Promise<Answered> = ask(task, 'record.decision', { ...changeAnswerRequest(task, c, how, s, about) },
    { target: changeTurnKey(c.id), after: last.get(c.id), status: (v) => withChangeAnswered(v, { ...c, state: 'open' }, how) })
  last.set(c.id, sent)
  if (how !== 'make') making.delete(c.id)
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
export function makeChange(task: string, c: One, s: TaskStatus | null | undefined, about: string[] = []): Promise<string | null> {
  const going = making.get(c.id)
  if (going) return going
  const sent = answer(task, c, 'make', s, about)
  const made = sent.then((r) => {
    if (!r.ok) return r.error
    const plan = r.value?.decision?.plan
    // Taken back while Flow answered: the plan is never told of it.
    return plan && last.get(c.id) === sent ? toPlan(task, c, plan) : null
  }).finally(() => making.get(c.id) === made && making.delete(c.id))
  making.set(c.id, made)
  return made
}

export async function dismissChange(task: string, c: One): Promise<string | null> {
  const r = await answer(task, c, 'dismiss', null)
  return r.ok ? null : r.error
}

/** Cancel on one that waits (for the first build, or for the plan's conversation): it is an offer again. Its message
 * leaves the plan's queue first, which takes the change back with it (toPlan), so the plan is never told of it. */
export async function undoChange(task: string, c: One): Promise<string | null> {
  const queued = unqueueAnswer(task, PLAN_CHAT, changeTurnKey(c.id))
  const r = await (queued ? last.get(c.id)! : answer(task, c, 'undo', null))
  return r.ok ? null : r.error
}

/** The change an item's conversation worked out last, whole, and where it stands; null when it has none. `adjusting`: the
 * person said more since, and the reply is on its way. A null `thread` (a conversation of its own, such as a repair) reads
 * nothing. */
export function useOffer(task: string, thread: string | null): { p: ProposedChange; change: ItemChange; adjusting: boolean } | null {
  const s = usePublished(task)?.s
  const { lines, running } = useChatSession(task, thread === null ? DRAFT_SESSION : changeSession(thread))
  const p = useMemo(() => (thread === null ? null : proposedIn(lines)), [thread, lines])
  const c = thread === null ? null : offerOf(p, changesOf(s)[thread] ?? [])
  return thread !== null && p && c ? { p: p.change, change: { ...c, key: thread }, adjusting: c.state === 'open' && running && !p.last } : null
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

/** What each item of the card says of the changes asked of it, by its conversation: the same value while the lines stay
 * the same. `record`: the one the page shows, when it has its own. */
export function useCardChanges(task: string, record?: CardRecord | null, on = true): CardLines | null {
  const pub = usePublished(task)
  const s = pub?.s
  const rec = record ?? pub?.record
  const turnOf = useChangeTurns(task, on ? s : null)
  const kept = useRef<CardLines | null>(null)
  return useMemo(() => {
    // A card with no change pays one look, whatever its size.
    const any = on && s && Object.keys(changesOf(s)).length > 0
    return (kept.current = any ? keptLines(kept.current, cardLines(s, rec, turnOf, cardEnded(s))) : null)
  }, [on, s, rec, turnOf])
}
