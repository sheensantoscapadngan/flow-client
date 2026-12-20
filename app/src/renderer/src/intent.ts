// Every click on a card shows its result at once and never waits for Flow (design.md "Clicks answer at once"). One
// mechanism for every button: `run(kind, args)` returns in the same tick, having laid the click's expected result over
// the card's status in the shared store (shared/resource.ts `overlay`: a pending entry for work it starts, plus the
// row's own result the caller gives), so the next frame shows it. Then it sends the request (main/intents.ts: to the
// card's owner, or by its older call, kept while Flow can't be reached), and settles on the answer:
//   done        the overlay stays until a status shows the engine applied it (`applied`, or the read after the
//               answer), so nothing older flashes back, then goes
//   started     the pending entry stays until the engine lists the work (or a run shows); past GAVE_UP_MS it says it
//               didn't start, with Try again
//   saved       the request shows waiting, with what it waits for and Cancel (shared/reasons.ts waitLine)
//   not needed  the overlay goes, and the reason is said once
//   failed      the overlay goes (the visible rollback), and the reason is said in plain words with Try again: on the
//               row when the row shows it (`line`), else as a toast
// A kind the app streams (a chat turn, Go ahead, Fix it, Mark done) gives its own streamed call as `via`: the same
// overlay and the same rollback, its stream showing the rest.
import { useCallback, useSyncExternalStore } from 'react'
import type { AddressView } from '../../shared/address'
import { withRecordedChange } from '../../shared/change'
import { actionOfKind, caughtUp, doingWords, savedLine, withPending, withSaved, withStopping, withoutIntent, type IntentAnswer, type IntentKind, type IntentPhase, type Waits } from '../../shared/intent'
import { reasonLine, type Reason } from '../../shared/reasons'
import type { Overlay } from '../../shared/resource'
import { arrived, runs } from '../../shared/running'
import { GAVE_UP_MS } from '../../shared/starting'
import { actionVerb, couldnt, plainError } from '../../shared/errors'
import type { TaskStatus } from '../../shared/types'
import { flow } from './api'
import { address, taskStatus } from './resources'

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
  /** The expected result on the comments on the card's PR (Reviewers said). */
  address?: Overlay<AddressView | null>
  /** The caller shows the request's line (its reason, Try again, the saved line): no toast for it. */
  line?: boolean
  /** The request's own streamed call, sent instead of an intent. */
  via?: Via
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
  /** Takes a saved request back. */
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
}

// ------------------------------------------------------------------------------------------------ the store

/** Each card's requests still showing something, in the order they were made. Module-level, so a row unmounted and
 * mounted again (a tab switch) still shows its request. */
const recs = new Map<string, Rec[]>()
const listeners = new Map<string, Set<() => void>>()
const snapshots = new Map<string, IntentView[]>()
const watching = new Map<string, () => void>()

const EMPTY: IntentView[] = []

function changed(card: string) {
  snapshots.delete(card)
  listeners.get(card)?.forEach((l) => l())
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
    case 'failed':
      // Work that did not start says what did not happen and why: "Couldn't approve the plan: …".
      return r.reason ? reasonLine(r.reason) : !r.error ? reasonLine('failed.engine')
        : r.kind.startsWith('start.') || r.kind === 'stop' ? couldnt(actionVerb(actionOfKind(r.kind)), r.error) : plainError(r.error)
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
    const list = recs.get(card)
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

function lay(r: Rec) {
  const { kind, id, args } = r
  taskStatus.overlay(r.card, id, (s) => {
    let v = r.phase === 'saved' ? withSaved(s, kind, id, r.waits, args) : withPending(s, kind, id)
    // A decision recorded on a built change is on the record at once, saying Flow is making the code follow it,
    // whichever button or chat recorded it (shared/change.ts).
    if (kind === 'record.decision') v = withRecordedChange(v, args, id, new Date(r.at).toISOString())
    if (r.o.status) v = r.o.status(v)
    return v
  }, { holdMs: GAVE_UP_MS })
  if (r.o.address) address.overlay(r.card, id, r.o.address, { holdMs: GAVE_UP_MS })
}

function unlay(r: Rec) {
  taskStatus.drop(r.card, r.id)
  address.drop(r.card, r.id)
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
  // The comments on the PR catch up by their own reads too: a click there lets go when they show it.
  const offStatus = taskStatus.listenBase(card, check)
  const offAddress = address.listenBase(card, check)
  watching.set(card, () => (offStatus(), offAddress()))
}

function settleOn(r: Rec, s: TaskStatus | undefined) {
  if (!s) return
  if (r.phase === 'started') {
    // The engine lists the work (an owner), or an older engine shows a run going or the card moved on.
    const owner = Array.isArray(s.entries)
    if (r.kind === 'stop') {
      // Stopped once nothing the person may stop runs any more.
      if (!runs(s).length && !(s.entries ?? []).some((e) => !e.pending && !e.reserve && e.by !== 'flow')) forget(r)
      return
    }
    const action = r.kind.startsWith('start.') ? r.kind.slice('start.'.length) : 'test'
    if (caughtUp(s, r.id, 'started') || (s.applied ?? []).includes(r.id) || (!owner && arrived(action, r.where, s, whereOf(s)))) forget(r)
  } else if (r.phase === 'saved') {
    // The owner lists it as saved: its own line shows from the status (Next panel). Once it is no longer saved there
    // (it started, or was cancelled), the request is over.
    const listed = (s.intents ?? []).find((i) => i.id === r.id && !i.pending)
    if (listed && listed.state !== 'saved') forget(r)
    else if (listed) unlay(r)
  } else if (r.phase === 'done' && (caughtUp(s, r.id, 'done', { rev: r.rev }) || shows(r))) {
    // The engine does a card's requests in order: what shows this one holds every earlier one done too.
    for (const x of [...(recs.get(r.card) ?? [])]) if (x.phase === 'done' && x.at <= r.at) forget(x)
  }
}

/** Whether the engine's own status already shows what the click laid (its row's result): then the overlay is the
 * same as what Flow says, and goes without anything flashing back. A status that never converges is bounded by the
 * overlay's hold (GAVE_UP_MS). */
function shows(r: Rec): boolean {
  const b = taskStatus.base(r.card)
  const a = address.base(r.card)
  return (!r.o.status || b === undefined || JSON.stringify(r.o.status(b)) === JSON.stringify(b))
    && (!r.o.address || a === undefined || JSON.stringify(r.o.address(a)) === JSON.stringify(a))
}

// ------------------------------------------------------------------------------------------------ sending

async function send(r: Rec): Promise<IntentAnswer> {
  if (r.o.via) {
    const res = await r.o.via().catch((e: unknown) => ({ ok: false, error: String((e as Error)?.message ?? e) }))
    return res.ok ? { id: r.id, state: 'done' } : { id: r.id, state: 'failed', error: res.error }
  }
  return flow().intent(r.card, { id: r.id, kind: r.kind, args: r.args }).catch((e: unknown) =>
    ({ id: r.id, state: 'failed' as const, error: String((e as Error)?.message ?? e) }))
}

function answered(r: Rec, a: IntentAnswer) {
  // Merged into a request of the same kind already saved: that one is this click now.
  r.o.onAnswer?.(a)
  // Stop is answered at once; it is done once the work has ended, which takes a few seconds.
  const state = r.kind === 'stop' && a.state === 'done' ? 'started' : a.state
  switch (state) {
    case 'done':
      set(r, { phase: 'done', rev: a.rev })
      // Bounded as its overlay is: a status that never shows it lets go after the hold.
      r.timer = setTimeout(() => forget(r), Math.max(0, r.at + GAVE_UP_MS - Date.now()))
      // The read after the answer carries what the engine did: once a status shows it (applied, or the same as the
      // click showed), the overlay goes. A read that is still behind keeps it, so nothing older flashes back.
      void taskStatus.refresh(r.card).then(async () => {
        if (!recs.get(r.card)?.includes(r)) return
        // The comments' view read again, never taken from the answer: answers to clicks made together land in any
        // order, and a read after this one's answer is never older than it.
        if (r.o.address) await address.refresh(r.card)
        settleOn(r, taskStatus.base(r.card))
      })
      return
    case 'started': {
      set(r, { phase: 'started', rev: a.rev })
      // A start that never shows says so (shared/starting.ts), with Try again.
      r.timer = setTimeout(() => {
        if (r.phase !== 'started') return
        unlay(r)
        set(r, { phase: 'late' })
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
      unlay(r)
      set(r, { phase: 'not_needed', reason: a.reason ?? null })
      if (!r.o.line) r.toast?.(reasonLine(a.reason), 'info')
      void taskStatus.refresh(r.card)
      // Said once: the row's line goes after a while.
      r.timer = setTimeout(() => forget(r), 8000)
      return
    case 'cancelled':
      forget(r)
      void taskStatus.refresh(r.card)
      return
    default: {
      unlay(r)
      set(r, { phase: 'failed', reason: a.reason ?? null, error: a.error ?? null })
      if (!r.o.line) r.toast?.(lineOf(r) ?? reasonLine('failed.engine'), 'error', { label: 'Try again', run: () => retry(r) })
      void taskStatus.refresh(r.card)
    }
  }
}

function start(card: string, kind: IntentKind, args: Args, o: RunOptions, toast: Toast | null, id?: string): Rec {
  const r: Rec = { card, id: id ?? newId(), kind, args, o, phase: 'pending', at: Date.now(), where: whereOf(taskStatus.get(card).value),
    waits: null, reason: null, error: null, toast }
  // A new request on a row takes the place of that row's failed ones: their line and Try again are over.
  if (o.target) for (const x of [...(recs.get(card) ?? [])]) if (x.o.target === o.target && x.phase === 'failed') forget(x)
  lay(r)
  add(r)
  void send(r).then((a) => recs.get(card)?.includes(r) && answered(r, a))
  return r
}

/** Try again: the same request once more. One Flow never got (it couldn't be reached) keeps its id, so the owner
 * cannot do it twice; one Flow answered failed is asked anew. */
function retry(r: Rec) {
  forget(r)
  const same = r.reason?.code === 'failed.offline'
  start(r.card, r.kind, r.args, r.o, r.toast, same ? r.id : undefined)
}

function cancel(r: Rec) {
  if (r.phase !== 'saved') return forget(r)
  taskStatus.overlay(r.card, `cancel-${r.id}`, (s) => withoutIntent(s, r.id), { holdMs: GAVE_UP_MS })
  forget(r)
  void flow().cancelIntent(r.card, r.id).then(() => taskStatus.refresh(r.card).then(() => taskStatus.drop(r.card, `cancel-${r.id}`)))
}

const newId = () => `c-${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`

/** Takes back a saved request the card's status lists (one made in another window, or before the app restarted). */
export function cancelSaved(card: string, id: string) {
  const mine = recs.get(card)?.find((r) => r.id === id)
  if (mine) return cancel(mine)
  taskStatus.overlay(card, `cancel-${id}`, (s) => withoutIntent(s, id), { holdMs: GAVE_UP_MS })
  void flow().cancelIntent(card, id).then(() => taskStatus.refresh(card).then(() => taskStatus.drop(card, `cancel-${id}`)))
}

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
  return {
    // Its button spins until the work shows running (or it didn't start), as its starting line says.
    busy: v && (v.phase === 'pending' || v.phase === 'started') ? action : null,
    start: showing && action ? { action, at: v.at, late: v.phase === 'late' || v.phase === 'failed', error: v.phase === 'failed' ? v.line : null } : null,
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
}

/** Every request still showing something on a card, for a test's eyes and the e2e guard. */
export const intentsOf = (card: string): IntentView[] => snapshot(card)

