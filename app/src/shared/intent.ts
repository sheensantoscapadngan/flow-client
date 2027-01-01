// Every click on a card is an intent (design.md "Clicks answer at once", section 43): {id, kind, args}, sent to the
// card's owner (POST /api/tasks/<card>/intents, lib/flowintent.py), which does it at once, starts it, or saves it until
// what it needs is free. The app shows the click's result in the same frame, before any answer: a pending entry on the
// card for work it starts, the row's own result for a record (renderer/src/intent.ts lays it over the card's status in
// the shared store, shared/resource.ts `overlay`). This file is the pure part: the kinds (the engine's own list,
// lib/flowintent_kinds.json), their words, the overlay each lays on the card's status, the answer's shape, and when
// the engine's status shows a click's request (`shownRequests`, `caughtUp`).
import KIND_FILE from '../../../lib/flowintent_kinds.json'
import { active, commandWords, toWorking, type Working } from './progress'
import { entryLine, waitLine, type Reason } from './reasons'
import { isReply, waitOf } from './running'
import type { TaskStatus } from './types'

/** Every kind of request, as the engine knows them. */
export type IntentKind = keyof typeof KIND_FILE
export const INTENT_KINDS = Object.keys(KIND_FILE) as IntentKind[]

/** Whether a kind is a card's (sent to that card's owner), or the machine's own (the inbox, a new card). */
export const onCard = (kind: IntentKind): boolean => Boolean((KIND_FILE as Record<string, { card: boolean }>)[kind]?.card)

/** Where a click is: shown and not answered yet, then as the engine answered. `late`: a start that has not shown on
 * the card within GAVE_UP_MS (shared/starting.ts), said with Try again. `running`: its work shows on the card, which
 * says how it goes; the request is still followed, quietly, so a failure with its own reason is said once. */
export type IntentPhase = 'pending' | 'saved' | 'started' | 'running' | 'done' | 'failed' | 'not_needed' | 'late'

/** What a saved request waits for: the resource, the entry it waits behind, what that is, and roughly how long. */
export interface Waits {
  res?: string
  /** How many (a post waiting for its fixes to be made), or its place in the machine's line (`res` turn). */
  n?: number | null
  /** How many changes its machine works on at a time (`res` turn; design.md section 55). */
  of?: number | null
  behind?: string | null
  what?: { code?: string } | string | null
  eta_s?: number | null
}

/** One thing running on the card, from its owner's registry (lib/flowres.py claims, lib/flowowner.py public_entry). */
export interface RegistryEntry {
  id: string
  /** What it is, as a running reason code (`running.review.writeup`). */
  what?: { code?: string } | null
  /** Its process, the one the card's `running` and its progress name. */
  pid?: number
  holds?: Record<string, string>
  wants?: Record<string, string>
  waits?: Waits | null
  /** Who started it: `you`, or `flow` for Flow's own work. */
  by?: string
  flow_why?: string | null
  started?: string
  /** Where it runs: the service, or a terminal (its name and app when it says). */
  where?: { kind?: 'service' | 'terminal' | 'unknown'; name?: string | null; app?: string | null } | null
  /** How Stop stops it, and whether it confirms first (an interactive session in a terminal). */
  stop?: { how?: string; confirm?: boolean } | null
  yields?: boolean
  /** The request it carries out, when it came from one, and its kind: on the place the card's owner keeps for it
   * (lib/flowowner.py), and on the app's own pending entry. */
  intent?: string | null
  kind?: string | null
  label?: string | null
  command?: string | null
  /** A place the owner keeps for a request that is starting: no process of its own yet. */
  reserve?: boolean
  /** How far along it is (its own progress file, shared/progress.ts). */
  working?: unknown
  /** The app's own: a click that starts this, shown before the engine lists it. */
  pending?: boolean
  /** The app's own: Stop was clicked on it. */
  stopping?: boolean
}

/** One of the person's requests as the card's owner keeps it (lib/flowintent.py public). */
export interface CardIntent {
  id: string
  kind: string
  args?: Record<string, unknown>
  by?: string
  from?: string
  created?: string
  state: 'saved' | 'starting' | 'running' | 'done' | 'failed' | 'cancelled' | 'not_needed'
  waits?: Waits | null
  reason?: Reason | null
  entry?: string | null
  result?: unknown
  merged?: boolean
  /** The app's own: a click shown before the owner lists it. */
  pending?: boolean
}

/** What the app sends. */
export interface IntentBody {
  id: string
  kind: IntentKind
  args: Record<string, unknown>
}

/** What the owner answers (and what the main process makes of an older engine's or the demo data's answer). */
export interface IntentAnswer {
  id: string
  state: 'done' | 'started' | 'saved' | 'not_needed' | 'failed' | 'cancelled'
  rev?: number
  waits?: Waits | null
  reason?: Reason | null
  /** The route's own answer, for a records-only kind (an address view, a decision's outcome). */
  result?: unknown
  entry?: string | null
  /** A request of the same kind and target was already saved: this one merged into it (its id here). */
  merged?: boolean
  /** The engine's own words when it sent no reason code (an older engine), made plain by the main process. */
  error?: string
  /** A cancel of a request already running: the owner is stopping what it started (it ends cancelled). */
  stopping?: boolean
}

/** The running code each kind starts, for its pending entry; null for a record (written at once, nothing runs). */
const START: Record<string, string> = {
  approve: 'running.approve', run: 'running.run', test: 'running.test', finish: 'running.finish', pr: 'running.pr',
  'pr-now': 'running.pr', review: 'running.review', 'run-code': 'running.review', followup: 'running.followup',
  doc: 'running.doc', 'merge-check': 'running.merge_check', 'update-base': 'running.update_base',
  'update-base-push': 'running.update_base', 'update-base-undo': 'running.update_base', 'update-base-accept': 'running.update_base',
  'revise-plan': 'running.revise_plan',
  'reopen-plan': 'running.plan', 'keep-plan': 'running.plan', 'draft-comments': 'running.comments',
  'post-comments': 'running.post'
}
const WORK: Partial<Record<IntentKind, string>> = {
  'test.again': 'running.test', 'test.show': 'running.test', 'step.unblock': 'running.test', go_ahead: 'running.setup',
  'fix.make': 'running.chat', 'chat.edit': 'running.chat', 'post.replies': 'running.post', 'post.comments': 'running.post',
  'address.redraft': 'running.address_prepare', 'address.push_back': 'running.address_prepare', 'check.edits': 'running.fixes.check', 'chat.card_done': 'running.fixes.check',
  'replay.start': 'running.replay', 'repair.send': 'running.repair', 'done.mark': 'running.other', 'done.merge': 'running.other'
}

/** The running code a kind starts, or null for one that starts nothing on the card. */
/** The kind a Next panel action starts under: the review's Draft and Post are named for what they make. */
const START_KIND: Record<string, string> = { draft: 'draft-comments', post: 'post-comments' }
export const startKind = (action: string): IntentKind => `start.${START_KIND[action] ?? action}` as IntentKind
/** The Next panel action a `start.*` kind (or Stop) is. */
export const actionOfKind = (kind: string): string => {
  if (kind === 'stop') return 'stop'
  const k = kind.startsWith('start.') ? kind.slice('start.'.length) : kind
  return Object.entries(START_KIND).find(([, v]) => v === k)?.[0] ?? k
}

export function startsWork(kind: IntentKind): string | null {
  if (kind.startsWith('start.')) return START[kind.slice('start.'.length)] ?? 'running.other'
  return WORK[kind] ?? null
}

/** What a click says while it is on its way, on its button or its line. */
const DOING: Partial<Record<IntentKind, string>> = {
  'start.approve': 'Starting the build', 'start.run': 'Starting the build', 'start.test': 'Starting the test pass',
  'start.finish': 'Starting the final checks', 'start.pr': 'Opening the pull request', 'start.pr-now': 'Opening the pull request',
  'start.review': 'Starting the review', 'start.run-code': 'Starting their code', 'start.followup': 'Checking the new commits',
  'start.doc': 'Writing the walkthrough', 'start.merge-check': 'Checking the merge', 'start.update-base': 'Bringing in the base branch',
  'start.update-base-push': 'Pushing the update', 'start.update-base-undo': 'Undoing the update',
  'start.update-base-accept': 'Using what Flow resolved', 'start.revise-plan': 'Revising the plan',
  'start.reopen-plan': 'Opening the plan', 'start.keep-plan': 'Keeping the plan', 'start.change-match': 'Starting the fix',
  'start.change-here': 'Starting the change', 'start.change-undo': 'Undoing your edit', 'start.change-new-card': 'Setting it aside',
  'start.draft-comments': 'Drafting your comments', 'start.post-comments': 'Posting your review', 'start.next': 'Starting',
  stop: 'Stopping', decide: 'Saving', 'test.again': 'Testing it again', 'test.show': 'Starting the test pass',
  'step.mark': 'Saving', 'step.unblock': 'Testing it again', 'step.remember': 'Saving', go_ahead: 'Setting it up',
  'fix.make': 'Fixing', 'post.replies': 'Posting', 'post.comments': 'Posting', 'address.decide': 'Saving',
  'address.undo': 'Undoing', 'address.redraft': 'Writing it again', 'address.push_back': 'Drafting your reply', 'check.edits': 'Checking the edits',
  'chat.card_done': 'Checking the edits', 'chat.edit': 'Making the edit you asked for in the chat', 'replay.start': 'Starting the replay', 'replay.stop': 'Stopping the replay',
  'done.mark': 'Marking it done', 'done.merge': 'Merging', 'done.reopen': 'Reopening', 'intent.cancel': 'Cancelling',
  'card.title': 'Renaming', 'line.first': 'Moving it first', 'stop.dismiss': 'Setting it aside', 'inbox.hide': 'Hiding it', 'inbox.start': 'Starting the review',
  'inbox.cancel': 'Cancelling'
}

/** "Starting the build…": what a click says until the engine answers. */
export const doingWords = (kind: IntentKind | string): string => `${DOING[kind as IntentKind] ?? 'Working'}…`

/** A saved request's line on the card: what it is, and what it waits for ("Testing it again · Saved: starts when the
 * review's test pass finishes (about 6 min).") */
export function savedLine(kind: IntentKind | string, waits: Waits | null | undefined): string {
  // A post waiting on the step its click does first says that step in its own words ("Checking your edits, then
  // posting."); one waiting behind other work says it posts when that finishes.
  const res = String(waits?.res ?? '')
  if (kind.startsWith('post.') && (res === 'check' || res === 'fixes')) return waitLine(waits)
  return `${DOING[kind as IntentKind] ?? 'Your request'} · ${waitLine(waits, kind.startsWith('post.') ? 'posts' : undefined)}`
}

/** The card's status with a click's pending entry: the work it starts shows as running on the card at once. */
export function withPending<S extends Pick<TaskStatus, 'entries'>>(s: S, kind: IntentKind, id: string): S {
  const code = startsWork(kind)
  if (!code) return s
  if ((s.entries ?? []).some((e) => e.intent === id)) return s
  const entry: RegistryEntry = { id: `pending-${id}`, what: { code }, by: 'you', intent: id, kind, pending: true, where: { kind: 'service' } }
  return { ...s, entries: [...(s.entries ?? []), entry] }
}

/** The card's status with a saved request shown waiting, as the owner will list it. */
export function withSaved<S extends Pick<TaskStatus, 'entries' | 'intents'>>(s: S, kind: IntentKind, id: string, waits: Waits | null | undefined,
  args: Record<string, unknown>): S {
  const others = (s.intents ?? []).filter((i) => i.id !== id)
  return { ...s, entries: (s.entries ?? []).filter((e) => e.intent !== id),
    intents: [...others, { id, kind, args, by: 'you', state: 'saved', waits: waits ?? null, pending: true }] }
}

/** The card's status with Stop clicked: everything the person may stop reads Stopping (one entry: `entry`). */
export function withStopping(s: TaskStatus, entry?: string | null): TaskStatus {
  const entries = (s.entries ?? []).map((e) => (!entry || e.id === entry ? { ...e, stopping: true } : e))
  return { ...s, entries }
}

/** The card's status with a saved request taken back. */
export const withoutIntent = (s: TaskStatus, id: string): TaskStatus =>
  ({ ...s, intents: (s.intents ?? []).filter((i) => i.id !== id) })

/** The requests a status shows the result of, as its owner lists them (`applied`, lib/flowowner.py status). One the
 * engine is building again (`stale`) shows none for sure: an older Flow lists there every request applied to date,
 * over a status from before them. */
export const shownRequests = (s: Pick<TaskStatus, 'applied' | 'stale'> | undefined): string[] =>
  (s && !s.stale && Array.isArray(s.applied) ? s.applied : [])

/**
 * Whether the engine's status already shows a click's request: it shows its result (`shownRequests`), or lists it (a
 * saved request, or the entry carrying it out; what runs and what waits are the owner's live word, on every status).
 * A record's own result on the card is not judged here: its overlay goes when a status is known to include it
 * (shared/resource.ts `answered`).
 */
export function caughtUp(s: TaskStatus | undefined, id: string, phase: 'saved' | 'started'): boolean {
  if (!s) return false
  if (shownRequests(s).includes(id)) return true
  if (phase === 'saved') return (s.intents ?? []).some((i) => i.id === id && !i.pending)
  // The work itself, not the place the owner keeps while it starts (a reservation has no process of its own yet).
  return (s.entries ?? []).some((e) => e.intent === id && !e.pending && !e.reserve)
}

/** The engine's saved requests, as the card lists them (Next panel): oldest first, the app's pending ones included. */
export const savedIntents = (s: Pick<TaskStatus, 'intents'> | undefined): CardIntent[] =>
  (s?.intents ?? []).filter((i) => i.state === 'saved')

/** The saved request of one kind, when the card has one waiting: what offers that action says so with Cancel in place
 * of offering it again (Run their code saved behind a running round). */
export const savedOf = (s: Pick<TaskStatus, 'intents'> | undefined, kind: IntentKind): CardIntent | null =>
  savedIntents(s).find((i) => i.kind === kind) ?? null

/**
 * The rows under the Next panel (components/Next.tsx WorkList): what runs and what waits its turn, one row per request,
 * the work under way before what waits. While the panel's sentence says what runs (`lead`: that entry's id, or true
 * for the first at work), the entry it names is not listed again: the panel's Stop is its own. One that only waits its
 * turn keeps its row, which says what for, with Cancel. So does Flow's reply in a chat while other work waits behind
 * it: what holds the card up is always in sight, in the chat's words and stopped there. Nor is the request whose
 * starting line shows its Cancel (`starting`) listed. A request not picked up yet (the click's
 * own entry, or the place the owner keeps while it starts) is listed otherwise, its row with Cancel, as a saved
 * request's row has: one waiting to start always shows a way to take it back.
 */
export function workRows(s: Pick<TaskStatus, 'entries' | 'intents'>, lead: boolean | string, starting?: string): { entries: RegistryEntry[]; saved: CardIntent[] } {
  const all = [...runningEntries(s), ...repliesInTheWay(s)]
  const starts = (e: RegistryEntry) => Boolean(e.pending || e.reserve)
  const named = typeof lead === 'string' ? all.find((e) => e.id === lead) : lead ? all.find((e) => !waitOf(e)) : undefined
  const entries = all.filter((e) => !(e === named && !starts(e) && !waitOf(e)) && !(starting && e.intent === starting && starts(e)))
  return { entries: [...entries.filter((e) => !waitOf(e)), ...entries.filter((e) => waitOf(e))], saved: savedIntents(s) }
}

/** Flow's replies in the card's chats that the card's own work waits behind: work of the card's while it does. */
function repliesInTheWay(s: Pick<TaskStatus, 'entries'>): RegistryEntry[] {
  const all = s.entries ?? []
  const behind = new Set(all.filter((e) => !e.reserve && !isReply(e)).map((e) => waitOf(e)?.behind).filter(Boolean))
  return all.filter((e) => isReply(e) && !e.pending && !e.reserve && !waitOf(e) && behind.has(e.id))
}

/** One entry in the card's words: a reply in a chat that holds the code to change it is making edits, everything else
 * is what its code says (shared/reasons.ts). */
export const workLine = (e: Pick<RegistryEntry, 'what' | 'holds'>): string =>
  (isReply(e) && e.holds?.code === 'write' ? 'Making edits in the chat' : entryLine(e))

/**
 * What goes on on the card while its own command only waits its turn, for the panel to name in its place: a piece of
 * work beside it (the check of the edits), the fixes being made (Fix it's own progress), or the reply it waits behind.
 * `entry`: its row, named by the sentence instead. Null when nothing else is at work.
 */
export function goesOnBeside(s: Pick<TaskStatus, 'entries' | 'working' | 'drafting'>): { says: string; working: Working | null; entry: string | null } | null {
  const at = runningEntries(s).find((e) => !e.pending && !e.reserve && !waitOf(e))
  if (at) return { says: workLine(at), working: toWorking(at.working), entry: at.id }
  const reply = repliesInTheWay(s)[0]
  const fix = [s.working, s.drafting].map(toWorking).find((w) => w?.command === 'fix' && active(w)) ?? null
  if (!fix && !reply) return null
  return { says: fix ? commandWords('fix') : workLine(reply), working: fix, entry: reply?.id ?? null }
}

/** A request on its way for the card's work, as the command it starts ("approve", "review", "post"). */
export interface Asked { command: string; intent: string | null }

/**
 * The requests on their way for the card's work: the click's own before Flow answers, the place the owner keeps while
 * one starts (before its command holds the card), and one saved behind other work. Work under way from the moment it
 * is asked for, as the engine says once it holds it (bin/flow task_asked), never Flow's reply in a conversation
 * (shared/running.ts isReply).
 */
export function asked(s: Pick<TaskStatus, 'entries' | 'intents'> | undefined): Asked[] {
  const starting = runningEntries(s).filter((e) => e.pending || e.reserve).map((e) => ({ code: e.what?.code, kind: e.kind, intent: e.intent ?? null }))
  const saved = savedIntents(s).map((i) => ({ code: startsWork(i.kind as IntentKind), kind: i.kind, intent: i.id }))
  return [...starting, ...saved].flatMap(({ code, kind, intent }) =>
    (code && !isReply({ what: { code } }) ? [{ command: commandOf(code, kind), intent }] : []))
}

/** The command a request starts, as its running code names it ("running.update_base" is "update-base"), so it is
 * said in that command's words (shared/progress.ts commandWords); one whose code names none of its own (Mark done, a
 * change's way on: running.other) by its kind ("done.mark" is "done-mark"). */
const commandOf = (code: string, kind?: string | null) => {
  const command = code.replace(/^running\./, '').split('.')[0].replace(/_/g, '-')
  return command === 'other' && kind ? actionOfKind(kind).replace(/[._]/g, '-') : command
}

/** What runs on the card now (the registry), the person's work before Flow's own: Flow's work on the change (a review,
 * a follow-up, a test pass), never its reply in a conversation, which that conversation shows and stops itself
 * (shared/running.ts isReply). A reservation the owner keeps while a request starts is its pending entry, not a second
 * one; the place a saved request keeps in line (a reservation that waits) is not running at all: the saved request's
 * own row says it. One row per request. */
export function runningEntries(s: Pick<TaskStatus, 'entries'> | undefined): RegistryEntry[] {
  const all = (s?.entries ?? []).filter((e) => !(e.reserve && e.waits) && !isReply(e))
  const real = new Set(all.filter((e) => !e.pending && !e.reserve).map((e) => e.intent).filter(Boolean))
  return all.filter((e) => !(e.pending && real.has(e.intent)) && !(e.reserve && all.some((x) => x !== e && x.intent && x.intent === e.intent && !x.reserve)))
    .sort((a, b) => (a.by === 'flow' ? 1 : 0) - (b.by === 'flow' ? 1 : 0))
}

/** What the card's owner says of one request now: its own state and reason while it lists it (`done` once applied),
 * `gone` when an owner at or past the revision it answered with (`rev`) no longer lists it (it ended: taken back, or
 * done long ago), or null when the status says nothing of it (an engine without an owner, or one not caught up yet).
 * The one source of truth for a request the app shows: the app's own phase follows it, whatever the kind. */
export type OwnerWord = { state: CardIntent['state'] | 'gone'; reason: Reason | null }

export function ownerSays(s: Pick<TaskStatus, 'intents' | 'applied' | 'entries' | 'rev' | 'stale'> | undefined, id: string, rev?: number): OwnerWord | null {
  if (!s || !Array.isArray(s.intents)) return null
  if (shownRequests(s).includes(id)) return { state: 'done', reason: null }
  const listed = s.intents.find((i) => i.id === id && !i.pending)
  if (listed) return { state: listed.state, reason: listed.reason ?? null }
  const running = (s.entries ?? []).some((e) => e.intent === id && !e.pending)
  if (rev !== undefined && typeof s.rev === 'number' && s.rev >= rev && !running) return { state: 'gone', reason: null }
  return null
}

// ------------------------------------------------------------------------------------------------ a failure's card
//
// A request that failed or was refused says so about the card as it was then ("The plan review asks you 2 things
// first", "Couldn't open the pull request: …"). That is true for as long as the card is still that card. Once the card
// has moved since, by any route (this window or another, a terminal, Flow's own due work), it is about a card that is
// no longer there, and it goes for good: never hidden while the work runs and shown again on what the work left.

/** A card as a request that failed found it: the step it was at (`step`), the stops that held it (`stops`), and what
 * was on it of the work the request asks for (`work`). `does`: the names that work goes by (sameWork). */
export interface CardMark { does: readonly string[]; step: string; stops: string; work: string[] }

type Marked = Pick<TaskStatus, 'phase' | 'next' | 'reached' | 'needs_you' | 'running' | 'entries' | 'intents' | 'working' | 'drafting' | 'stale'>

const BUILD = ['approve', 'run']
const PR = ['pr', 'pr-now']
const BASE = ['update-base', 'update-base-push', 'update-base-undo', 'update-base-accept']
// Never the bare `plan`: a turn in the plan's conversation goes by that name too.
const PLAN = ['reopen-plan', 'keep-plan']
const CHANGE = ['change', 'change-match', 'change-here', 'change-undo', 'change-new-card']

/**
 * The work each `start.*` kind asks for, as the names that work goes by on a card's status: the command that holds
 * the card, an entry's command or running code, a held request's kind, a command's progress. Actions that do the same
 * work are one: Build is `approve` (the plan review, then the build) or `run`; Open the pull request and Open the PR
 * now are both `pr`; Run their code is a review that also tests, so it is outlived by a review or a test pass, and a
 * test pass by it. Every `start.*` kind has a line here (tests/unit/intent-moved.test.ts).
 */
export const SAME_WORK: Record<string, readonly string[]> = {
  approve: BUILD, run: BUILD,
  test: ['test', 'run-code'], 'run-code': ['run-code', 'review', 'test'], review: ['review', 'run-code'], followup: ['followup'],
  finish: ['finish'], pr: PR, 'pr-now': PR, doc: ['doc'], 'merge-check': ['merge-check'],
  'update-base': BASE, 'update-base-push': BASE, 'update-base-undo': BASE, 'update-base-accept': BASE,
  'revise-plan': ['revise-plan'], 'reopen-plan': PLAN, 'keep-plan': PLAN,
  'change-match': CHANGE, 'change-here': CHANGE, 'change-undo': CHANGE, 'change-new-card': CHANGE,
  // Drafting and posting are both `flow comments`: a draft is outlived by either, a post only by a post.
  'draft-comments': ['draft-comments', 'comments'], 'post-comments': ['post-comments', 'post'],
  next: ['next']
}

/** The name a request's work goes by: a start's own action, or the command its running code names. */
const workName = (kind: string): string | null => {
  if (kind.startsWith('start.')) return kind.slice('start.'.length)
  const code = startsWork(kind as IntentKind)
  return code ? commandOf(code, kind) : null
}

/** The names the work a request asks for goes by (SAME_WORK); none for a record, which asks for no work. */
export function sameWork(kind: string): readonly string[] {
  const name = workName(kind)
  return name ? SAME_WORK[name] ?? [name] : []
}

/** What is on a card of the work that goes by the names `does`, each piece named so that the same piece is the same
 * name on every status: a command holding the card, an entry at work, a request the owner holds (saved, starting or
 * running), and the progress a command keeps, which stays once it ends (so work that came and went between two reads
 * still shows). Nothing else on the card is that work: the walkthrough, a merge check, the check of an edit, a replay,
 * comments being drafted, a chat's reply. Never the app's own pending entry, nor the place the owner keeps while a
 * request starts (its request says it). What runs and what is asked for are the owner's live word on every status;
 * the progress is read only from one the engine is not still building again (`stale`: it can be from before). */
function workOn(s: Marked, does: readonly string[]): string[] {
  const is = (...names: (string | null | undefined)[]) => names.some((n) => Boolean(n) && does.includes(n!))
  const held = (i: CardIntent) => !i.pending && (i.state === 'saved' || i.state === 'starting' || i.state === 'running')
  const running = (s.running ?? []).filter((r) => is(r.command)).map((r) => `run ${r.command} ${r.pid}`)
  const entries = (s.entries ?? []).filter((e) => !e.pending && !e.reserve && is(e.command, e.what?.code ? commandOf(e.what.code, e.kind) : null, e.kind ? workName(e.kind) : null))
    .map((e) => `entry ${e.id}`)
  const requests = (s.intents ?? []).filter((i) => held(i) && is(workName(i.kind))).map((i) => `request ${i.id}`)
  const progress = s.stale ? [] : [s.working, s.drafting].map(toWorking)
    // By its process, which is the same on every read of one command (a time can be written again on its way in,
    // main/machinetime.ts); by when it started from an engine that names none.
    .flatMap((w) => (w && is(w.command) ? [`command ${w.command} ${w.pid ?? w.commandStarted ?? ''}`] : []))
  return [...running, ...entries, ...requests, ...progress]
}

/** The card as a request that failed finds it, from a status read at the failure or after. `does`: the names the
 * work it asks for goes by (sameWork). */
export function cardMark(s: Marked, does: readonly string[]): CardMark {
  return {
    does,
    // The step the card is at: its phase, the furthest stage it reached, and the engine's next step.
    step: JSON.stringify([s.phase ?? null, s.reached?.stage ?? null, s.next?.action ?? null]),
    // The stops that hold it, each by its code and what it is about. One that holds nothing (`blocks` false: a note
    // the card shows) is not among them.
    stops: JSON.stringify((s.needs_you ?? []).filter((n) => n.blocks !== false).map((n) => [n.code, ...[...(n.keys ?? [])].sort()].join(' ')).sort()),
    work: workOn(s, does)
  }
}

/**
 * Whether the card has moved since a request failed on it (`was`: cardMark then). Exactly one of these:
 * the work it asked for started since, whoever started it and wherever from (a command of the same work, SAME_WORK,
 * that was not on the card then); or, for a request that is the card's own (`place`: one with no row of its own, a
 * Next panel start), the card's step changed (its phase, its stage, the engine's next step), or the set of stops
 * that hold it did. Nothing else is a move: other work on the card, a stop that holds nothing appearing or going, a
 * decision opening, what is counted as open. The step and the stops are read only from a status the engine is not
 * still building again. Work of its own kind that was already on the card when it failed never counts.
 */
export function movedSince(was: CardMark, s: Marked, place: boolean): boolean {
  const now = cardMark(s, was.does)
  if (now.work.some((w) => !was.work.includes(w))) return true
  if (!place || s.stale) return false
  return now.step !== was.step || now.stops !== was.stops
}

/** The card's status with a request taken back: neither saved nor shown running (its pending entry, or the owner's
 * place kept while it starts). */
export const withoutRequest = (s: TaskStatus, id: string): TaskStatus => ({
  ...withoutIntent(s, id),
  entries: (s.entries ?? []).filter((e) => !(e.intent === id && (e.pending || e.reserve)))
})

/** The same request as one already on its way: same kind, same row, same args. A second press joins it. */
export const sameRequest = (a: { kind: string; args: Record<string, unknown>; target?: string | null },
  b: { kind: string; args: Record<string, unknown>; target?: string | null }): boolean =>
  a.kind === b.kind && (a.target ?? null) === (b.target ?? null) && JSON.stringify(a.args ?? {}) === JSON.stringify(b.args ?? {})
