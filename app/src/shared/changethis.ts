// Change on anything a card shows of the person's own change (design.md section 49): a behavior, a choice, an API's
// request and response, a table, a diagram, a sentence, all the same way. Change opens the item's own conversation at
// "What should be different?"; its agent works the change out and hands it to Flow (lib/flowdecidemcp.py
// propose_change), which shows the same item back, changed, with Make this change and Not now. While the person only
// asks, nothing is offered; once they settle on a change there, the same offer shows. This decides what the offer
// holds, where a change stands on the item it is about (one line, wherever the item shows), and the card as a click
// shows it at once. Which way it is made (a decision Flow makes once the change is built, part of the plan before) is
// the engine's (bin/flow thread_change). No I/O: unit tested.
import { changeStatus, CHANGE_QUESTION, isBuilt } from './change'
import type { BehaviourRef } from './behaviour'
import { isChatSession, PLAN_CHAT } from './chats'
import { asked } from './intent'
import { conversationName, followedOf, passageKey, type CardRecord, type DecisionRequest } from './record'
import type { StreamLine, TaskStatus } from './types'
import type { AnswerTurn } from './planquestions'

/** What Change asks, in the box it opens. */
export const CHANGE_THIS = 'What should be different?'
/** What the box asks while an offer waits: adjusting it is saying how. */
export const CHANGE_ADJUST = 'Say how to adjust it'
/** The first message of a Change, as the conversation's agent reads it (bin/flow CHANGE_RULE). */
export const changeMessage = (said: string): string => `Change this: ${said}`

/** Where a change proposed on an item stands (lib/flowchange.py): waiting for the person, a decision Flow makes, waiting
 * for the first build to be written, to go into the plan, in the plan, or put aside. */
export type ChangeState = 'open' | 'decision' | 'waits' | 'plan' | 'planned' | 'dismissed'

export interface ItemChange {
  id: string
  /** The conversation it was worked out in, which is the item's own. */
  key: string
  state: ChangeState
  /** What will be true once it is made. */
  summary: string
  /** The decision it became, whose fix and check say how it goes. */
  decision?: string
  /** The plan's conversation was told of it. */
  told?: boolean
  at?: string
  /** Laid by the click, before Flow answered it. */
  clicked?: boolean
}

/** The whole offer, as the conversation's line gives it. */
export interface ProposedChange {
  id: string
  summary: string
  form: 'text' | 'code' | 'diagram'
  language: string
  before: string
  after: string
  also: string[]
  stays: string[]
  breaks: string
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '')
const lines = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())) : [])

/** The card's changes by conversation, oldest first; empty on a Flow that has none. */
export function changesOf(s: Pick<TaskStatus, 'changes'> | null | undefined): Record<string, ItemChange[]> {
  return s?.changes ?? {}
}

/** The newest change a conversation proposed, whole, with whether anything was said after its turn; null when it
 * proposed none. Read from the end, so a long conversation costs what its last turns do. */
export function proposedIn(said: readonly StreamLine[]): { change: ProposedChange; last: boolean } | null {
  let last = true
  for (let i = said.length - 1; i >= 0; i--) {
    const l = said[i] as Record<string, unknown>
    if (l.type === 'user_message') last = false
    if (l.type !== 'flow' || l.event !== 'change_proposed') continue
    const c = (l.change ?? {}) as Record<string, unknown>
    if (!text(c.id) || !text(c.summary)) return null
    return { last, change: {
      id: text(c.id), summary: text(c.summary), form: c.form === 'code' || c.form === 'diagram' ? c.form : 'text', language: text(c.language),
      before: text(c.before), after: text(c.after), also: lines(c.also), stays: lines(c.stays), breaks: text(c.breaks)
    } }
  }
  return null
}

/** Where the offer stands: as the card says, and as waiting for the person while the card has not listed it yet (its
 * reply just ended). Null when it was answered before the card kept it, or is too old to be on the card. */
export function offerOf(p: { change: ProposedChange; last: boolean } | null, all: readonly ItemChange[]): ItemChange | null {
  if (!p) return null
  const mine = all.find((c) => c.id === p.change.id)
  if (mine) return mine
  return p.last ? { id: p.change.id, key: '', state: 'open', summary: p.change.summary } : null
}

/** The conversation of a part of the page: its own when it names one, its behavior's when it is a row, else by where it
 * is and its words. Ask and Change share it. */
export const threadKey = (q: { text: string; where: string; about?: BehaviourRef | null; thread?: string | null }): string =>
  q.thread ?? (q.about ? passageKey(`behaviour ${q.about.id}`, '') : passageKey(q.where, q.text))

/** The session a change's conversation is (`key`): an item's own thread, or a chat on the change (design.md section 53),
 * whose key is the session itself. */
export const changeSession = (key: string): string => (key === 'discuss' || key === PLAN_CHAT || isChatSession(key) ? key : `thread:${key}`)

// ------------------------------------------------------------------------------------------------ where it stands

/** What a change's line offers beside its words: reading the offer, taking it back, sending it to the plan again, or
 * the decision it became. */
export type ChangeAct = 'read' | 'cancel' | 'retry' | 'resend' | 'decision' | null

export interface ChangeLine {
  id: string
  key: string
  state: 'offer' | 'making' | 'waiting' | 'stuck' | 'held' | 'unseen' | 'made'
  /** What it is: "Proposed", "Changing to", "Changed to". */
  lead: string
  summary: string
  /** What happens to it now, when the lead does not say it. */
  note: string | null
  act: ChangeAct
  decision?: string
}

/** The plan's conversation as it takes a change in: its turn (answerTurnOf), or the plan being opened to change first. */
export type PlanTurn = AnswerTurn | 'opening'

/** The card a change is on: its status, and its record made once for all of them. */
export interface ChangeCard {
  s: Partial<TaskStatus> | null | undefined
  record: Pick<CardRecord, 'decisions' | 'evidence'> | null | undefined
}

/** One change's line. `turn`: where its turn in the plan's conversation is, for one that goes into the plan. */
export function changeLine(c: ItemChange, { s, record }: ChangeCard, turn: PlanTurn = null): ChangeLine | null {
  const line = (state: ChangeLine['state'], lead: string, note: string | null = null, act: ChangeAct = null): ChangeLine =>
    ({ id: c.id, key: c.key, state, lead, summary: c.summary, note, act, ...(c.decision ? { decision: c.decision } : {}) })
  switch (c.state) {
    case 'open':
      return line('offer', 'Proposed', null, 'read')
    case 'waits':
      if (!s || firstBuild(s)) return line('waiting', 'Changing to', 'Flow makes it once the build it is writing is done.', 'cancel')
      // Written: Flow makes it now, beside what else it does; with nothing at work any more, it could not.
      if (isBuilt(s)) return c.clicked || atWork(s) ? line('making', 'Changing to', 'Flow is making it.') : line('stuck', 'Changing to', 'Flow couldn’t make it.', 'retry')
      return line('stuck', 'Changing to', 'The build it waited for isn’t running.', 'resend')
    case 'plan':
      if (turn === 'queued') return line('waiting', 'Changing to', 'Flow updates the plan with it after the reply it is on.', 'cancel')
      if (turn === 'opening') return line('making', 'Changing to', 'Flow is opening the plan to change it.')
      if (turn === 'running' || c.clicked) return line('making', 'Changing to', 'Flow is updating the plan with it.')
      if (turn === 'failed') return line('stuck', 'Changing to', 'Flow couldn’t update the plan with it.', 'retry')
      return line('stuck', 'Changing to', 'The plan doesn’t say it yet.', 'resend')
    case 'planned':
      return line('made', 'In the plan now')
    case 'decision': {
      const d = c.decision ? record?.decisions.find((x) => x.id === c.decision) : undefined
      const st = d ? changeStatus(d, s) : null
      if (st === 'held') return line('held', 'Changing to', 'It changes what the change is for, so it waits for you on Decisions.', 'decision')
      if (st === 'already') return line('made', 'The code already does this')
      if (st === 'done') {
        const seen = record && d ? followedOf(record, d) : null
        if (seen?.state === 'not_followed') return line('unseen', 'Changed to', seen.instead ? `A test saw something else: ${seen.instead}` : 'A test saw something else.', 'decision')
        return line('made', 'Changed to')
      }
      // Replaced since by another decision: that one's row says what holds.
      if (d && !st) return null
      return line('making', 'Changing to', 'Flow is making it.')
    }
    default:
      return null
  }
}

/** What an item says of its changes: every one still under way or waiting for the person, and, when there is none, the
 * newest one made. Its conversation offers one change, the newest it worked out: an earlier one never answered was
 * replaced by it, also while the card's list has not said so yet. */
export function itemLines(all: readonly ItemChange[] | undefined, card: ChangeCard, turnOf: (id: string) => PlanTurn = () => null): ChangeLine[] {
  const said = (all ?? []).filter((c, i, list) => c.state !== 'open' || i === list.length - 1).map((c) => changeLine(c, card, c.state === 'plan' ? turnOf(c.id) : null)).filter((l): l is ChangeLine => Boolean(l))
  const going = said.filter((l) => l.state !== 'made')
  return going.length ? going : said.slice(-1)
}

/** Whether a line still says something on a finished card (`ended`): what was changed, never what is no longer going
 * to happen or could be answered. */
export const stillSaid = (l: ChangeLine | null, ended: boolean): l is ChangeLine => Boolean(l) && (!ended || l!.state === 'made' || l!.state === 'unseen')

/** Every item's lines, by conversation: worked out once per status for every row that shows one. Null when the card has
 * no change to say, which is what a row asks first. */
export function cardLines(s: TaskStatus | null | undefined, record: ChangeCard['record'], turnOf: (id: string) => PlanTurn, ended = false): CardLines | null {
  const all = Object.entries(changesOf(s)).map(([key, list]) => [key, itemLines(list, { s, record }, turnOf).filter((l) => stillSaid(l, ended))] as const).filter(([, l]) => l.length)
  return all.length ? new Map(all) : null
}
export type CardLines = ReadonlyMap<string, ChangeLine[]>

/** The lines as they were while they say the same, so a status that changes something else redraws no row for them. */
export const keptLines = (was: CardLines | null, now: CardLines | null): CardLines | null =>
  was && now && JSON.stringify([...was]) === JSON.stringify([...now]) ? was : now

/** A change's line in the two or three words a tile has room for. */
export const changeMark = (l: ChangeLine): string =>
  l.state === 'offer' ? 'Change proposed' : l.state === 'made' ? 'Changed' : l.state === 'held' ? 'Change held' : l.state === 'unseen' ? 'Changed, not seen yet' : 'Changing'

// ------------------------------------------------------------------------------------------------ the click

export type ChangeAnswer = 'make' | 'dismiss' | 'undo'

/** What answering a change sends (POST /api/decisions `thread_change`). On a built change it names the decision it makes
 * too, so the card shows it at once as every change after the build (shared/change.ts withRecordedChange). */
export function changeAnswerRequest(task: string, c: Pick<ItemChange, 'id' | 'key' | 'summary'>, answer: ChangeAnswer, s: TaskStatus | null | undefined, about: string[] = []): DecisionRequest {
  const made = answer === 'make' && s && isBuilt(s)
  return {
    task, thread_change: { id: c.id, answer, ...(answer === 'make' ? { about } : {}) },
    ...(made ? { question: CHANGE_QUESTION, settles: null, options: [], chosen: c.summary, why: '', who: 'user', about, after_build: 'asked',
      from: { conversation: conversationName(changeSession(c.key)), turn: null, quote: null } } : {})
  } as DecisionRequest
}

/** Whether the card waits on nothing to plan: its plan is approved and not open to change (as ChatPlan.tsx
 * canChangePlan has it). */
const planSettled = (s: Partial<TaskStatus>): boolean => Boolean(s.plan?.exists) && s.plan?.approved !== false && !s.replan?.open && s.phase !== 'planning'
/** Whether the change is being built for the first time, as the engine has it (bin/flow first_build): what a change said
 * yes to now waits for. The approval itself counts, whose checks come before the plan reads as approved, and so does
 * either one asked for and not started yet. */
function firstBuild(s: Partial<TaskStatus>): boolean {
  if (isBuilt(s)) return false
  const going = new Set([...(s.running ?? []).map((r) => r.command), ...asked(s).map((a) => a.command)])
  return going.has('approve') || (planSettled(s) && (going.has('run') || going.has('next')))
}
/** Anything at work on the card, or about to be. */
const atWork = (s: Partial<TaskStatus>): boolean => Boolean(s.running?.length || s.entries?.length)

/** The card's status with a change answered at the click, as the engine will show it. Converges: once the card holds the
 * answer (or a later state of it), the status is returned as it is. One said yes to and not made yet can be said yes to
 * again (Try again, Update the plan): it goes where it goes now, and says so from the click. */
export function withChangeAnswered(s: TaskStatus, c: ItemChange, answer: ChangeAnswer): TaskStatus {
  const all = changesOf(s)
  const mine = all[c.key] ?? []
  const now = mine.find((x) => x.id === c.id)
  // Not listed yet: its reply just ended, and the click is ahead of the card.
  const waiting = now?.state === 'plan' || now?.state === 'waits'
  if (now ? (answer === 'undo' ? !waiting : now.state !== 'open' && !(answer === 'make' && waiting && !now.clicked)) : answer === 'undo') return s
  const state: ChangeState = answer === 'dismiss' ? 'dismissed' : answer === 'undo' ? 'open' : isBuilt(s) ? 'decision' : firstBuild(s) ? 'waits' : 'plan'
  const next: ItemChange = { ...(now ?? c), state, clicked: true }
  return { ...s, changes: { ...all, [c.key]: now ? mine.map((x) => (x === now ? next : x)) : [...mine, next] } }
}

/** What going into the plan takes, said on the offer: an approved plan is opened again, and approved once more. Null
 * while it is being written, and once the change is built (nothing is planned or approved again). */
export function offerNote(s: TaskStatus | null | undefined): string | null {
  if (!s || isBuilt(s)) return null
  if (firstBuild(s)) return 'Flow makes it right after the build it is writing now.'
  return planSettled(s) ? 'Flow opens the plan to take it in, then asks you to approve it again.' : null
}

/** The turn in the plan's conversation a change goes in with (`answers` of the chat's queue). */
export const changeTurnKey = (id: string): string => `change:${id}`
/** Its words there, the person's: the engine gives the agent what they were shown (bin/flow plan_changes_told). */
export const planChangeMessage = (summary: string): string => `Change the plan: ${summary}`
