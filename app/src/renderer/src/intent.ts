// Every click on a card shows its result at once and never waits for Flow (design.md "Clicks answer at once"). One
// mechanism for every button: `run(kind, args)` returns in the same tick, having laid the click's expected result over
// the card's status in the shared store (shared/resource.ts `overlay`: a pending entry for work it starts, plus the
// row's own result the caller gives), so the next frame shows it. Then it sends the request (main/intents.ts: to the
// card's owner, or by its older call, kept while Flow can't be reached), and settles on the answer:
//   done        the result stays, on every store it was laid on, until that store holds a value known to include it
//               (shared/resource.ts `answered`: one that lists the request, or one read after the answer), so
//               nothing older flashes back, then goes
//   started     the pending entry stays until the engine lists the work (or a run shows); past GAVE_UP_MS it says it
//               didn't start, with Try again
//   saved       the request shows waiting, with what it waits for and Cancel (shared/reasons.ts waitLine)
//   not needed  the overlay goes, and the reason is said once
//   failed      the overlay goes (the visible rollback), and the reason is said in plain words with Try again: on the
//               row when the row shows it (`line`), else as a toast. It is said of the card as it was then: once the
//               card has moved since, it goes for good (movedOn)
// Whatever it answered, the card's owner then has the last word: its status lists each request's state (shared/intent.ts
// ownerSays), and every request the app shows follows it, of every kind alike: one that failed shows failed with its
// reason, one taken back or ended goes, however it was answered and whichever phase the app had it in. Pressing the
// same button again while its request is on its way joins that request (one row per request), and every request still
// on its way can be cancelled (`cancel`): taken back before Flow picks it up, or its work stopped once it has.
// A kind the app streams (a chat turn, Go ahead, Fix it, Mark done) gives its own streamed call as `via`: the same
// overlay and the same rollback, its stream showing the rest.
import { useCallback, useSyncExternalStore } from 'react'
import type { AddressView } from '../../shared/address'
import { withRecordedChange } from '../../shared/change'
import type { MarkSet } from '../../shared/readmarks'
import { actionOfKind, asked, cardMark, caughtUp, doingWords, movedSince, ownerSays, sameRequest, sameWork, savedLine, startsWork, withPending, withSaved, withStopping, withoutRequest, type Asked, type CardMark, type IntentAnswer, type IntentKind, type IntentPhase, type Waits } from '../../shared/intent'
import type { LineAct } from '../../shared/stages'
import { withTurnFirst } from '../../shared/turn'
import { reasonLine, type Reason } from '../../shared/reasons'
import type { Overlay } from '../../shared/resource'
import { arrived, runs } from '../../shared/running'
import { GAVE_UP_MS } from '../../shared/starting'
import { actionVerb, couldnt, plainError } from '../../shared/errors'
import type { TaskStatus } from '../../shared/types'
import { flow } from './api'
import { address, readMarks, taskStatus } from './resources'

type Args = Record<string, unknown>

/** Shows one sentence: an error (stays until dismissed) or, with 'info', a note that goes by itself. `action` puts one
 * link beside it (Try again, Open the pull request). */
export type Toast = (text: string, tone?: 'error' | 'info', action?: { label: string; run: () => void }) => void

/** A streamed call that carries the request itself: resolved when it is under way or done. */
export type Via = () => Promise<{ ok: boolean; error?: string }>

export interface RunOptions {
  /** What the click is about (a finding's key, a thread, a scenario): the row that shows its line (`forTarget`). */
  target?: string
  /** The row's own expected result on the card's status, laid with the pending entry. It must converge: on a status
   * that already shows the result it returns that status unchanged (an added item is not added twice), which is how
   * the overlay goes once Flow's own read shows it. */
  status?: Overlay<TaskStatus>
  /** The expected result on the comments on the card's PR (Review comments). */
  address?: Overlay<AddressView | null>
  /** The expected result on the card's read marks. */
  marks?: Overlay<MarkSet>
  /** The caller shows the request's line (its reason, Try again, the saved line): no toast for it. */
  line?: boolean
  /** The request's own streamed call, sent instead of an intent. */
  via?: Via
  /** Sent once this ends, its result shown from the click all the same: an answer that takes back the one before it. */
  after?: Promise<unknown>
  /** Told the engine's answer once it is in (an address view to show, a decision's outcome). */
  onAnswer?: (a: IntentAnswer) => void
}

export interface IntentView {
  id: string
  kind: IntentKind
  args: Args
  target: string | null
  phase: IntentPhase
  /** When it was clicked (ms). */
  at: number
  /** What it says now: "Starting the build…", the saved line, the reason it failed or isn't needed; null once done. */
  line: string | null
  waits: Waits | null
  reason: Reason | null
  retry: () => void
  /** Takes the request back: before Flow picks it up, or by stopping its work once it has. */
  cancel: () => void
  /** Puts the line away (a failure read, a start that never showed). */
  dismiss: () => void
}

interface Rec {
  card: string
  id: string
  kind: IntentKind
  args: Args
  o: RunOptions
  phase: IntentPhase
  at: number
  /** The card as it was at the click, for an older engine's "has it started" (shared/running.ts arrived). */
  where: string
  waits: Waits | null
  reason: Reason | null
  error: string | null
  rev?: number
  toast: Toast | null
  timer?: ReturnType<typeof setTimeout>
  view?: IntentView
  /** Cancelled before Flow answered: its answer, once in, takes it back there too. */
  cancelled?: boolean
  /** The card as it was when the request failed or never started (shared/intent.ts cardMark), which its line is
   * about. `marks`: a status read from now on is from then or after, so the first one the engine is not still
   * building again is that card (asItWas). */
  was?: CardMark
  marks?: boolean
}

// ------------------------------------------------------------------------------------------------ the store

/** Each card's requests still showing something, in the order they were made. Module-level, so a row unmounted and
 * mounted again (a tab switch) still shows its request. */
const recs = new Map<string, Rec[]>()
const listeners = new Map<string, Set<() => void>>()
const snapshots = new Map<string, IntentView[]>()
const watching = new Map<string, () => void>()
/** The board and the sidebar: told of a change on any card (useAskedCards). */
const everywhere = new Set<() => void>()
let askedSnapshot: ReadonlyMap<string, Asked[]> | null = null
let askedShown: ReadonlyMap<string, Asked[]> = new Map()
let askedKey = '[]'

const EMPTY: IntentView[] = []

function changed(card: string) {
  snapshots.delete(card)
  askedSnapshot = null
  listeners.get(card)?.forEach((l) => l())
  everywhere.forEach((l) => l())
}

function viewOf(r: Rec): IntentView {
  if (r.view && r.view.phase === r.phase && r.view.reason === r.reason && r.view.waits === r.waits) return r.view
  r.view = {
    id: r.id, kind: r.kind, args: r.args, target: r.o.target ?? null, phase: r.phase, at: r.at, waits: r.waits, reason: r.reason,
    line: lineOf(r), retry: () => retry(r), cancel: () => cancel(r), dismiss: () => forget(r)
  }
  return r.view
}

function lineOf(r: Rec): string | null {
  switch (r.phase) {
    case 'pending':
    case 'started':
      return doingWords(r.kind)
    case 'saved':
      return savedLine(r.kind, r.waits)
    case 'failed': {
      // Work that did not start says what did not happen and why: "Couldn't start the build: …". Flow's generic
      // failure on a start names the start ("Couldn't open the pull request."), never "Flow couldn't do that".
      const start = r.kind.startsWith('start.') || r.kind === 'stop'
      if (r.reason) return start && r.reason.code === 'failed.engine' ? `${couldnt(actionVerb(actionOfKind(r.kind)), null)} Try again.` : reasonLine(r.reason)
      return !r.error ? reasonLine('failed.engine') : start ? couldnt(actionVerb(actionOfKind(r.kind)), r.error) : plainError(r.error)
    }
    case 'not_needed':
      return reasonLine(r.reason)
    case 'late':
      return null
    default:
      return null
  }
}

function snapshot(card: string): IntentView[] {
  let s = snapshots.get(card)
  if (!s) {
    // A request whose work shows on the card says nothing of its own (the card says how it goes).
    const list = recs.get(card)?.filter((r) => r.phase !== 'running')
    s = list?.length ? list.map(viewOf) : EMPTY
    snapshots.set(card, s)
  }
  return s
}

function listen(card: string, l: () => void) {
  let set = listeners.get(card)
  if (!set) listeners.set(card, (set = new Set()))
  set.add(l)
  return () => void set!.delete(l)
}

function add(r: Rec) {
  recs.set(r.card, [...(recs.get(r.card) ?? []), r])
  watch(r.card)
  changed(r.card)
}

function forget(r: Rec) {
  clearTimeout(r.timer)
  unlay(r)
  const list = (recs.get(r.card) ?? []).filter((x) => x !== r)
  if (list.length) recs.set(r.card, list)
  else {
    recs.delete(r.card)
    watching.get(r.card)?.()
    watching.delete(r.card)
  }
  changed(r.card)
}

function set(r: Rec, patch: Partial<Rec>) {
  Object.assign(r, patch)
  changed(r.card)
}

/** The card's place, as an older engine shows a start arriving: its phase and its stops. */
export const whereOf = (s: TaskStatus | undefined): string => (s ? [s.phase, ...(s.needs_you ?? []).map((n) => n.code)].join('|') : '')

// ------------------------------------------------------------------------------------------------ overlays

/** The stores a click's result shows on: each takes the result at the click, keeps it until it holds a value known
 * to include it, and gives it back if the request fails. One list, so a click is settled the same way on all of them. */
const STORES = [taskStatus, address, readMarks] as const

/** The request itself on a card's status: its pending entry, or its saved line. */
function own<S extends Pick<TaskStatus, 'entries' | 'intents'>>(r: Rec, s: S): S {
  return r.phase === 'saved' ? withSaved(s, r.kind, r.id, r.waits, r.args) : withPending(s, r.kind, r.id)
}

/** The click's result on the card's status: its pending entry or saved line, and the row's own result. */
function onStatus(r: Rec): Overlay<TaskStatus> {
  const { kind, id, args } = r
  return (s) => {
    let v = own(r, s)
    // A decision recorded on a built change is on the record at once, saying Flow is making the code follow it,
    // whichever button or chat recorded it (shared/change.ts).
    if (kind === 'record.decision') v = withRecordedChange(v, args, id, new Date(r.at).toISOString())
    if (r.o.status) v = r.o.status(v)
    return v
  }
}

function lay(r: Rec) {
  const hold = { holdMs: GAVE_UP_MS }
  taskStatus.overlay(r.card, r.id, onStatus(r), hold)
  if (r.o.address) address.overlay(r.card, r.id, r.o.address, hold)
  if (r.o.marks) readMarks.overlay(r.card, r.id, r.o.marks, hold)
}

function unlay(r: Rec) {
  for (const store of STORES) store.drop(r.card, r.id)
}

/** Whether any store still shows the click's own result. */
const laid = (r: Rec): boolean => STORES.some((store) => store.overlays(r.card).includes(r.id))

// ------------------------------------------------------------------------------------------------ the boards

/** A card's own requests for work that Flow does not show yet (clicked, starting, or saved behind other work), read as
 * its page reads them (shared/intent.ts asked, over the same pending entry and saved line): what its board tile and the
 * sidebar's counts take in at the click (shared/stages.ts withAsked). Once its work shows, the card's status says so. */
function askedOn(card: string): Asked[] {
  const going = (recs.get(card) ?? []).filter((r) => r.phase === 'pending' || r.phase === 'started' || r.phase === 'saved')
  return going.length ? asked(going.reduce((s, r) => own(r, s), { entries: [], intents: [] } as Pick<TaskStatus, 'entries' | 'intents'>)) : []
}

/** Every card's own requests on their way (askedOn), by card: only the cards that have some. The same value while
 * they stay the same, so a click that asks for no work redraws nothing beyond its card. */
export function askedCards(): ReadonlyMap<string, Asked[]> {
  if (!askedSnapshot) {
    const by = new Map<string, Asked[]>()
    for (const card of recs.keys()) {
      const going = askedOn(card)
      if (going.length) by.set(card, going)
    }
    const key = JSON.stringify([...by])
    if (key !== askedKey) [askedShown, askedKey] = [by, key]
    askedSnapshot = askedShown
  }
  return askedSnapshot
}

/** askedCards, kept current: the board and the sidebar show a click on any card in the same frame as its page. */
export function useAskedCards(): ReadonlyMap<string, Asked[]> {
  return useSyncExternalStore(useCallback((l: () => void) => (everywhere.add(l), () => void everywhere.delete(l)), []), askedCards)
}

// ------------------------------------------------------------------------------------------------ reconciling

/** Looks at the card's status as it changes: a click the engine now shows lets go of its overlay. */
function watch(card: string) {
  if (watching.has(card)) return
  const check = () => {
    // The engine's own status, without the clicks laid over it: what it lists, not what the app showed.
    const s = taskStatus.base(card)
    for (const r of [...(recs.get(card) ?? [])]) settleOn(r, s)
  }
  // Every store catches up by its own reads: a click lets go of each when that one shows it.
  const offs = STORES.map((store) => store.listenBase(card, check))
  watching.set(card, () => offs.forEach((off) => off()))
}

function settleOn(r: Rec, s: TaskStatus | undefined) {
  if (!s) return
  // The owner's word first, for every kind alike (Stop excepted: it is done at once, and over once the work ends).
  if (r.kind !== 'stop' && byOwner(r, s)) return
  // What failed is said of the card as it was: gone for good once the card has moved since.
  if (r.phase === 'failed' && movedOn(r, s)) return forget(r)
  if (r.phase === 'running') {
    // Followed while the owner lists it or its work shows; past that it is over, whichever way it ended.
    const listed = (s.intents ?? []).some((i) => i.id === r.id && !i.pending)
    if (!listed && !(s.entries ?? []).some((e) => e.intent === r.id && !e.pending)) forget(r)
  } else if (r.phase === 'started' || r.phase === 'late') {
    // The engine lists the work (an owner), or an older engine shows a run going or the card moved on; one past its
    // minute that shows after all is no longer "didn't start".
    const owner = Array.isArray(s.entries)
    if (r.kind === 'stop') {
      // Stopped once nothing the person may stop runs any more.
      if (nothingToStop(s)) forget(r)
      return
    }
    const action = r.kind.startsWith('start.') ? r.kind.slice('start.'.length) : 'test'
    if ((s.applied ?? []).includes(r.id) || (!owner && arrived(action, r.where, s, whereOf(s)))) forget(r)
    else if (caughtUp(s, r.id, 'started')) listedRunning(r, s)
    // "It didn't start" is over as well once that work started on the card some other way since, or the card is at
    // another step: its own work showing after all is followed (above).
    else if (r.phase === 'late' && movedOn(r, s)) forget(r)
  } else if (r.phase === 'saved') {
    // The owner lists it as saved: its own line shows from the status (Next panel). Once it started, it is followed
    // quietly as any running request.
    const listed = (s.intents ?? []).find((i) => i.id === r.id && !i.pending)
    if (listed && (listed.state === 'starting' || listed.state === 'running')) listedRunning(r, s)
    else if (listed) unlay(r)
  } else if (r.phase === 'failed' && r.kind === 'stop') {
    // A Stop that failed is about the work it was to stop: over once that has ended, however it did.
    if (nothingToStop(s)) forget(r)
  } else if (r.phase === 'done' && !laid(r)) {
    // Every store it showed on now holds a value that includes it: nothing of the click's own is left to show.
    forget(r)
  }
}

/** Whether nothing the person may stop runs on the card any more. */
const nothingToStop = (s: TaskStatus): boolean => !runs(s).length && !(s.entries ?? []).some((e) => !e.pending && !e.reserve && e.by !== 'flow')

/** Whether a request is the card's own request for work: one that starts work and has no row of its own (the Next
 * panel's starts). A row's request is its row's: a new click on the row takes its place (start). */
const cardsOwn = (r: Pick<Rec, 'kind' | 'o'>): boolean => !r.o.target && startsWork(r.kind) !== null

/** The card as a request that failed or never started found it: `s`, a status from then or after. One the engine is
 * still building again can be from before it, so the next one that isn't is that card (movedOn). */
function asItWas(r: Rec, s: TaskStatus | undefined) {
  r.marks = true
  if (s && !s.stale) r.was = cardMark(s, sameWork(r.kind))
}

/** A read of the card was made since the request failed or never started. One that came back good shows the card as
 * it was then. One that failed leaves only what the app held before, which can be from before the click (the engine
 * a stop ahead of it) and is never taken for that card: the next status that comes in is (movedOn), and the line
 * stays meanwhile. */
function sinceRead(r: Rec) {
  if (taskStatus.get(r.card).error) r.marks = true
  else asItWas(r, taskStatus.base(r.card))
}

/**
 * Whether the card has moved since its own request for work failed or never started (shared/intent.ts movedSince):
 * the work it asked for started since, by any route (a row's button, a terminal, Flow's own due work, another window
 * or machine), or the card is at another step, or the stops that hold it changed. Its line then goes for good, on
 * every status from here on, never hidden while that work runs and shown again on the card the work left. A failure
 * that is still true stays, with Try again and Dismiss, whatever else runs on the card meanwhile.
 */
function movedOn(r: Rec, s: TaskStatus): boolean {
  if (!cardsOwn(r)) return false
  if (r.was) return movedSince(r.was, s, true)
  if (r.marks) asItWas(r, s)
  return false
}

/** Follows what the card's owner says of a request (shared/intent.ts ownerSays): failed shows failed with its reason,
 * not needed says why once, taken back or ended goes. True when that settled it. A request whose work already shows
 * on the card (`running`) says only a failure with a reason of its own; a generic one is the card's to tell, as it
 * shows the run that stopped. */
function byOwner(r: Rec, s: TaskStatus): boolean {
  if (r.phase === 'failed' || r.phase === 'not_needed' || r.phase === 'done') return false
  const said = ownerSays(s, r.id, r.phase === 'pending' ? undefined : r.rev)
  if (!said) return false
  switch (said.state) {
    case 'failed':
      if (r.phase === 'running' && (!said.reason || said.reason.code === 'failed.engine')) forget(r)
      // The status that lists it failed is the card as the failure left it.
      else fail(r, said.reason, null, s)
      return true
    case 'not_needed':
      notNeeded(r, said.reason)
      return true
    case 'cancelled':
    case 'gone':
      forget(r)
      return true
    case 'done':
      if (r.phase === 'pending') return false
      forget(r)
      return true
    default:
      return false
  }
}

/** Whether the card's owner lists the request as starting or running. */
const pickedUp = (r: Rec): boolean =>
  (taskStatus.base(r.card)?.intents ?? []).some((i) => i.id === r.id && !i.pending && (i.state === 'starting' || i.state === 'running')) ||
  caughtUp(taskStatus.base(r.card), r.id, 'started')

/** The owner lists its work. What runs is said as it is now, on every read and pushed line, while the rest of a status
 * Flow is building again (`stale`) can be from before it began: until one that isn't, the click's own result stays, or
 * its row would go back to how it was before the click. From then on the card says how the work goes, and the request
 * is followed quietly to its end. */
function listedRunning(r: Rec, s: TaskStatus) {
  if (!s.stale) return running(r)
  if (r.phase === 'started') return
  clearTimeout(r.timer)
  set(r, { phase: 'started' })
  lay(r)
}

/** Its work shows on the card: nothing of the click's own is laid any more, and its line goes. */
function running(r: Rec) {
  clearTimeout(r.timer)
  unlay(r)
  set(r, { phase: 'running' })
}

/** `s`: a status known to be from the failure or after (the one that lists it failed): the card its line is about.
 * Without one (the answer to the click itself), a read made from here on is (answered). */
function fail(r: Rec, reason: Reason | null, error: string | null, s?: TaskStatus) {
  clearTimeout(r.timer)
  unlay(r)
  set(r, { phase: 'failed', reason, error, was: undefined, marks: false })
  if (s) asItWas(r, s)
  if (!r.o.line) r.toast?.(lineOf(r) ?? reasonLine('failed.engine'), 'error', { label: 'Try again', run: () => retry(r) })
}

function notNeeded(r: Rec, reason: Reason | null) {
  clearTimeout(r.timer)
  unlay(r)
  set(r, { phase: 'not_needed', reason })
  if (!r.o.line) r.toast?.(reasonLine(reason), 'info')
  // Said once: the row's line goes after a while.
  r.timer = setTimeout(() => forget(r), 8000)
}

// ------------------------------------------------------------------------------------------------ sending

async function send(r: Rec): Promise<IntentAnswer> {
  if (r.o.after) await r.o.after.catch(() => undefined)
  if (r.o.via) {
    const res = await r.o.via().catch((e: unknown) => ({ ok: false, error: String((e as Error)?.message ?? e) }))
    return res.ok ? { id: r.id, state: 'done' } : { id: r.id, state: 'failed', error: res.error }
  }
  return flow().intent(r.card, { id: r.id, kind: r.kind, args: r.args }).catch((e: unknown) =>
    ({ id: r.id, state: 'failed' as const, error: String((e as Error)?.message ?? e) }))
}

function answered(r: Rec, a: IntentAnswer) {
  // The owner's status got here first (it failed, or isn't needed): that stands.
  if (r.phase !== 'pending') return
  // Merged into a request of the same kind already saved: that one is this click now.
  r.o.onAnswer?.(a)
  // Stop is answered at once; it is done once the work has ended, which takes a few seconds.
  const state = r.kind === 'stop' && a.state === 'done' ? 'started' : a.state
  switch (state) {
    case 'done':
      set(r, { phase: 'done', rev: a.rev })
      // Bounded as its overlay is: a store that never shows it lets go after the hold.
      r.timer = setTimeout(() => forget(r), Math.max(0, r.at + GAVE_UP_MS - Date.now()))
      // Flow did it. Each store it shows on reads again, and lets go of the click's result when it holds a value
      // known to include it: one read from here on (never the answer itself: answers to clicks made together land
      // in any order), or one that lists the request. A value that is behind keeps it, so nothing older flashes
      // back; the request goes once no store shows its result any more (settleOn).
      for (const store of STORES) if (store.overlays(r.card).includes(r.id)) void store.answered(r.card, r.id)
      settleOn(r, taskStatus.base(r.card))
      return
    case 'started': {
      set(r, { phase: 'started', rev: a.rev })
      // A start that never shows says so (shared/starting.ts), with Try again.
      r.timer = setTimeout(() => {
        // One the owner has picked up (it lists it starting or running) did start: it is followed to its end.
        if (r.phase !== 'started' || pickedUp(r)) return
        unlay(r)
        set(r, { phase: 'late' })
        // "It didn't start" is said of the card as it is now: that work starting on it from here on ends it (movedOn).
        sinceRead(r)
      }, Math.max(0, r.at + GAVE_UP_MS - Date.now()))
      settleOn(r, taskStatus.base(r.card))
      void taskStatus.refresh(r.card)
      return
    }
    case 'saved':
      set(r, { phase: 'saved', waits: a.waits ?? null, reason: a.reason ?? null, rev: a.rev })
      lay(r)
      void taskStatus.refresh(r.card)
      return
    case 'not_needed':
      notNeeded(r, a.reason ?? null)
      void taskStatus.refresh(r.card)
      return
    case 'cancelled':
      forget(r)
      void taskStatus.refresh(r.card)
      return
    default: {
      fail(r, a.reason ?? null, a.error ?? null)
      // The card as it was when it failed is the one this read shows: what the app held at the click can be from
      // before it (an answer given a moment earlier), and would make the failure look outlived at once.
      void taskStatus.refresh(r.card).then(() => r.phase === 'failed' && !r.marks && sinceRead(r))
    }
  }
}

function start(card: string, kind: IntentKind, args: Args, o: RunOptions, toast: Toast | null, id?: string): Rec {
  // The same press again while its request is on its way joins it: one request, one row, never a second one stacked
  // beside it. (A streamed call is the caller's own; it is never joined.)
  const joined = !o.via && startsWork(kind) !== null && (recs.get(card) ?? []).find((x) =>
    (x.phase === 'pending' || x.phase === 'started' || x.phase === 'saved') && !x.o.via && sameRequest({ kind: x.kind, args: x.args, target: x.o.target }, { kind, args, target: o.target }))
  if (joined) return joined
  const r: Rec = { card, id: id ?? newId(), kind, args, o, phase: 'pending', at: Date.now(), where: whereOf(taskStatus.get(card).value),
    waits: null, reason: null, error: null, toast }
  // A new request on a row takes the place of that row's failed ones: their line and Try again are over. So does a
  // new request for work on the card of the card's own that failed or never started: work is asked for again, so
  // what they say is over, and Dismiss on the new one never uncovers an older failure.
  if (o.target) for (const x of [...(recs.get(card) ?? [])]) if (x.o.target === o.target && x.phase === 'failed') forget(x)
  if (cardsOwn(r)) for (const x of [...(recs.get(card) ?? [])]) if (cardsOwn(x) && (x.phase === 'failed' || x.phase === 'late')) forget(x)
  lay(r)
  add(r)
  void send(r).then((a) => (r.cancelled ? takeBack(r, a) : recs.get(card)?.includes(r) && answered(r, a)))
  return r
}

/** Try again: the same request once more. One Flow never got (it couldn't be reached) keeps its id, so the owner
 * cannot do it twice; one Flow answered failed is asked anew. */
function retry(r: Rec) {
  forget(r)
  const same = r.reason?.code === 'failed.offline'
  start(r.card, r.kind, r.args, r.o, r.toast, same ? r.id : undefined)
}

/** Takes a request back, whatever phase it is in: the row shows it gone at once (its pending entry, its saved line, the
 * owner's place kept while it starts), and Flow is told. Before Flow answered, the answer takes it back once in. */
function cancel(r: Rec) {
  const phase = r.phase
  if (phase === 'failed' || phase === 'not_needed' || phase === 'done') return forget(r)
  hide(r.card, r.id)
  forget(r)
  if (phase === 'pending') {
    r.cancelled = true
    return
  }
  // A start that never showed (`late`), saved, or started: the owner takes it back, or stops what it started.
  void end(r.card, r.id)
}

/** The answer to a request cancelled before it came: what it started or saved is taken back now. */
function takeBack(r: Rec, a: IntentAnswer) {
  if (a.state === 'started' || a.state === 'saved') void end(r.card, a.id ?? r.id, a.entry ?? null)
  else void taskStatus.refresh(r.card)
}

/** The card's status with the request gone, from the click until a read after Flow took it back shows the same. */
function hide(card: string, id: string) {
  taskStatus.overlay(card, `cancel-${id}`, (s) => withoutRequest(s, id), { holdMs: GAVE_UP_MS })
}

/** Tells Flow to take a request back: the owner cancels it if it waits, or stops its work if it runs. An owner that
 * answers it still runs without stopping it (an older one) has its entry stopped instead. */
async function end(card: string, id: string, entry: string | null = null) {
  const res = await flow().cancelIntent(card, id).catch(() => null)
  const a = res?.ok ? (res.value as IntentAnswer | undefined) : undefined
  if (a?.state === 'started' && !a.stopping) await flow().stopEntry(card, a.entry ?? entry ?? `r-${id}`).catch(() => null)
  await taskStatus.refresh(card)
  taskStatus.drop(card, `cancel-${id}`)
}

const newId = () => `c-${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`

/** Takes back a request the card's status lists (its saved line, its place while it starts, its pending entry): one
 * of this window's, or one made in another window or before the app restarted. */
export function cancelRequest(card: string, id: string) {
  const mine = recs.get(card)?.find((r) => r.id === id)
  if (mine) return cancel(mine)
  hide(card, id)
  void end(card, id)
}

/** Takes back a saved request the card's status lists. */
export const cancelSaved = cancelRequest

/** Stops one running entry, or everything the person may stop on the card (no entry). Shown stopping at once. */
export function stopWork(card: string, entry: string | null, toast: Toast | null) {
  if (!entry) return start(card, 'stop', {}, { line: true, status: (s) => withStopping(s) }, toast)
  const id = `stop-${entry}-${Date.now()}`
  taskStatus.overlay(card, id, (s) => ({ ...s, entries: (s.entries ?? []).map((e) => (e.id === entry ? { ...e, stopping: true } : e)) }), { holdMs: GAVE_UP_MS })
  void flow().stopEntry(card, entry).then((r) => {
    if (!r.ok) {
      taskStatus.drop(card, id)
      toast?.(r.error ? plainError(r.error) : reasonLine('failed.engine'), 'error')
    }
    return taskStatus.refresh(card).then(() => taskStatus.drop(card, id))
  })
  return null
}

/** A click on a card that waits its turn (shared/stages.ts LineAct; design.md section 55). Build next: it is next in
 * line from the click, and nothing that works is stopped for it. Take out of line: its saved request is taken back,
 * or the work that waits in place is stopped; either way it no longer starts by itself. */
export function lineAct(card: string, a: LineAct, toast: Toast | null) {
  if (a.go === 'first') return void runIntent(card, 'line.first', {}, { status: withTurnFirst }, toast)
  if (a.intent) return cancelRequest(card, a.intent)
  if (a.entry) return void stopWork(card, a.entry, toast)
}

// ------------------------------------------------------------------------------------------------ the hook

/** One click on a card, outside a component (useIntent's `run`). */
export const runIntent = (card: string, kind: IntentKind, args: Args = {}, o: RunOptions = {}, toast: Toast | null = null): IntentView =>
  viewOf(start(card, kind, args, o, toast))

export interface UseIntent {
  /** Sends a request; returns at once (the click's result already laid over the card). */
  run: (kind: IntentKind, args?: Args, o?: RunOptions) => IntentView
  /** Every request on the card still showing something. */
  all: IntentView[]
  view: (id: string) => IntentView | null
  /** A row's own requests (its key, a thread, a scenario). */
  forTarget: (target: string) => IntentView[]
}

/** The card's requests: `run` for a click, and what each still says. `toast` says a failure whose row isn't showing. */
export function useIntent(card: string, toast?: Toast): UseIntent {
  const all = useSyncExternalStore(useCallback((l: () => void) => listen(card, l), [card]), () => snapshot(card))
  const run = useCallback((kind: IntentKind, args: Args = {}, o: RunOptions = {}) => runIntent(card, kind, args, o, toast ?? null),
    [card, toast])
  const view = useCallback((id: string) => all.find((v) => v.id === id) ?? null, [all])
  const forTarget = useCallback((t: string) => all.filter((v) => v.target === t), [all])
  return { run, all, view, forTarget }
}

/** A card's Next panel and its starts (start.*, Stop), named by their Next panel action: the action whose button is
 * on its way (`busy`, until the engine answers), and the line of the newest one until its work shows on the card
 * (`start`: starting, still starting, that it didn't start, or why it failed, each failure with Try again). */
export function startsOf(all: IntentView[]) {
  const v = latest(all, (k) => k.startsWith('start.') || k === 'stop')
  const action = v ? actionOfKind(v.kind) : null
  const showing = v && (v.phase === 'pending' || v.phase === 'started' || v.phase === 'late' || v.phase === 'failed')
  const going = v && (v.phase === 'pending' || v.phase === 'started')
  return {
    // Its button spins until the work shows running (or it didn't start), as its starting line says.
    busy: going ? action : null,
    // While it is on its way its line has Cancel (Stop has none: it is itself the way to end work).
    start: showing && action ? { action, at: v.at, late: v.phase === 'late' || v.phase === 'failed', error: v.phase === 'failed' ? v.line : null,
      id: v.id, cancel: going && v.kind !== 'stop' ? v.cancel : undefined } : null,
    retry: () => v?.retry(),
    dismiss: () => v?.dismiss()
  }
}

/** The newest request of these kinds on the card still showing something (the Next panel's starting line). */
export function latest(all: IntentView[], kinds: (k: IntentKind) => boolean): IntentView | null {
  for (let i = all.length - 1; i >= 0; i--) if (kinds(all[i].kind)) return all[i]
  return null
}

/** Forgets every card's requests (tests). */
export function clearIntents() {
  for (const list of recs.values()) list.forEach((r) => clearTimeout(r.timer))
  recs.clear()
  watching.forEach((off) => off())
  watching.clear()
  snapshots.clear()
  askedSnapshot = null
}

/** Every request still showing something on a card, for a test's eyes and the e2e guard. */
export const intentsOf = (card: string): IntentView[] => snapshot(card)

