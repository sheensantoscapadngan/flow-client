// What the record's pieces on a card share: the card's record (the Behaviour view's chips read it without the view
// knowing about it), how to open the Behaviour or Decisions view at one entity, and a screenshot Add what you saw is
// waiting for from the browser pane.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { cardRecord, type CardRecord } from '../../../../shared/record'
import { autoProveOf, proofRun, type AutoProve, type ProofRun } from '../../../../shared/autoprove'
import type { TaskStatus } from '../../../../shared/types'

/** The views a card opens at one entity. A behaviour's proof is on its row in Behaviour (there is no Evidence view). */
export type RecordView = 'decisions' | 'built' | 'behaviour'
/** Opens a view of the card, scrolled to an entity (a decision or behaviour id) when given. */
export type OpenView = (view: RecordView, id?: string | null) => void

interface Entry {
  record: CardRecord
  open: OpenView | null
  /** What Flow tests by itself on the card (shared/autoprove.ts): the chips say a behaviour is being tested. */
  auto?: AutoProve | null
  /** A test run going on (shared/autoprove.ts proofRun): a row whose proof is out of date says it is retested now. */
  run?: ProofRun | null
  /** The card's status, for what its threads name (shared/chatrefs.ts). */
  s?: TaskStatus | null
}

const cards = new Map<string, Entry>()
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))

/** The card's record, made once per status, and published for the chips while the card is open. */
export function useCardRecord(task: string, s: TaskStatus | undefined, open: OpenView): CardRecord | null {
  const record = useMemo(() => (s ? cardRecord(s) : null), [s])
  const auto = useMemo(() => (s ? autoProveOf(s) : null), [s])
  const run = useMemo(() => (s ? proofRun(s.test?.running, null, auto, s.working) : null), [s, auto])
  useEffect(() => {
    if (!record) return
    cards.set(task, { record, open, auto, run, s })
    changed()
  }, [task, record, open, auto, run, s])
  useEffect(() => () => {
    cards.delete(task)
    changed()
  }, [task])
  return record
}

/** The record a card published, for its chips. */
export function usePublished(task: string): Entry | null {
  return useSyncExternalStore(subscribe, () => cards.get(task) ?? null)
}

// ------------------------------------------------------------------------------------------------ focus

/** The entity a view was opened at: it scrolls there and shows it marked, once. */
let focus: { task: string; id: string; at: number } | null = null
const focusWatchers = new Set<(task: string) => void>()
export function setFocus(task: string, id: string | null | undefined) {
  focus = id ? { task, id, at: Date.now() } : null
  // A view already open goes there too (one about to open takes it as it mounts): after the frame the tab changes in.
  if (id) requestAnimationFrame(() => focusWatchers.forEach((w) => w(task)))
}
/** Called when a view is asked to go to an entity while it is open; returns the way to stop. */
export function watchFocus(fn: (task: string) => void): () => void {
  focusWatchers.add(fn)
  return () => void focusWatchers.delete(fn)
}
/** The entity a view is about to be opened at, without taking it (a folded part opens for it). */
export function peekFocus(task: string): string | null {
  return focus && focus.task === task && Date.now() - focus.at < 5000 ? focus.id : null
}
export function takeFocus(task: string): string | null {
  const f = focus
  focus = null
  return f && f.task === task && Date.now() - f.at < 5000 ? f.id : null
}

// ------------------------------------------------------------------------------------------------ back to where you were

/** The tabs a row can send the person from to another (each a Shell, behaviour/Behaviour.tsx), by the Shell's testid. */
const FROM: Record<string, { view: RecordView; label: string }> = {
  behaviour: { view: 'behaviour', label: 'Back to Behaviour' },
  'how-built': { view: 'built', label: 'Back to How it’s built' }
}

/** Where the person was when a row sent them to another tab: that tab, the row (a selector), how far down the page it
 * sat, and the Behaviour rows they had open. */
export interface Jump {
  from: RecordView
  label: string
  to: RecordView
  anchor: string | null
  /** The row's top, from the top of the page's scrolling area. */
  offset: number
  open: string[]
}

const jumps = new Map<string, Jump>()
const jumpListeners = new Set<() => void>()
const jumped = () => jumpListeners.forEach((l) => l())

/** The page's scrolling area around an element. */
function scroller(el: Element): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement
}

/**
 * Opens another tab of the card at an entity from a row (`from`, the element clicked), remembering where the person
 * was, so the tab it opens offers the way back (BackTo) to the same row, as it was, at the same height on the page.
 */
export function jumpTo(task: string, view: RecordView, id: string | null, from?: Element | null) {
  const shell = from?.closest<HTMLElement>('[data-testid="behaviour"], [data-testid="how-built"]')
  const at = shell && FROM[shell.dataset.testid ?? '']
  if (from && at && at.view !== view) {
    const row = from.closest<HTMLElement>('[data-row-id]') ?? from.closest<HTMLElement>('[data-behaviour-id]')
    const anchor = row?.dataset.rowId ? `[data-row-id="${CSS.escape(row.dataset.rowId)}"]`
      : row?.dataset.behaviourId ? `[data-behaviour-id="${CSS.escape(row.dataset.behaviourId)}"]` : null
    const offset = row ? row.getBoundingClientRect().top - scroller(row).getBoundingClientRect().top : 0
    const open = [...shell.querySelectorAll<HTMLElement>('[data-testid="behaviour-item"][data-open]')].map((el) => el.dataset.rowId ?? '').filter(Boolean)
    jumps.set(task, { from: at.view, label: at.label, to: view, anchor, offset, open })
  } else jumps.delete(task)
  jumped()
  setFocus(task, id)
  cards.get(task)?.open?.(view, id)
}

/** The way back from a jump, on the tab it opened (`here`); null when the person did not come here from a row. */
export function useJumpBack(task: string, here: RecordView): { label: string; back: () => void } | null {
  const j = useSyncExternalStore((l) => (jumpListeners.add(l), () => void jumpListeners.delete(l)), () => jumps.get(task) ?? null)
  if (!j || j.to !== here) return null
  return { label: j.label, back: () => cards.get(task)?.open?.(j.from) }
}

/** The jump back to this tab, if any, while it draws (its rows open as they were). */
export const peekJump = (task: string, view: RecordView): Jump | null => {
  const j = jumps.get(task)
  return j && j.from === view ? j : null
}

/**
 * On the tab a jump left (`view`), once it shows: the row back at the height it was, and the jump done with. Comes back
 * by the tab, too: the way back and the tab's own button both return the person to where they were. Tries for a
 * second while the tab draws.
 */
export function useJumpReturn(task: string, view: RecordView, ready: boolean) {
  useEffect(() => {
    const j = peekJump(task, view)
    if (!j || !ready) return
    let tries = 60
    let frame = 0
    const look = () => {
      const el = j.anchor ? document.querySelector<HTMLElement>(j.anchor) : null
      if (!el && j.anchor && tries-- > 0) return void (frame = requestAnimationFrame(look))
      if (el) {
        const box = scroller(el)
        box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - j.offset
      }
      if (jumps.get(task) === j) jumps.delete(task)
      jumped()
    }
    frame = requestAnimationFrame(look)
    return () => cancelAnimationFrame(frame)
  }, [task, view, ready])
}

// ------------------------------------------------------------------------------------------------ a screenshot for "Add what you saw"

type Waiting = (shot: File, path: string) => void
const waiting = new Map<string, Waiting>()
const waitListeners = new Set<() => void>()

/** Add what you saw (on Behaviour) asks for the next capture from the browser pane; null stops waiting. */
export function waitForShot(task: string, take: Waiting | null) {
  if (take) waiting.set(task, take)
  else waiting.delete(task)
  waitListeners.forEach((l) => l())
}

/** The card's pane captured a screenshot: true when "Add what you saw" took it. */
export function offerShot(task: string, shot: File, path: string): boolean {
  const take = waiting.get(task)
  if (!take) return false
  waiting.delete(task)
  waitListeners.forEach((l) => l())
  take(shot, path)
  return true
}

export function useWaitingForShot(task: string): boolean {
  return useSyncExternalStore((l) => (waitListeners.add(l), () => void waitListeners.delete(l)), () => waiting.has(task))
}
