// Read marks on a card (design.md section 28): "Mark read" on each behaviour and each decided decision, as GitHub's
// Viewed is on each file, so the person can go through a change piece by piece. A read item folds to its one line,
// dimmed, with its status still in view, and opens again on a click. The marks are kept with the card by the engine
// (GET/POST /api/tasks/<id>/read), each with a hash of what was read: when the item changes, it is unread again and
// says so. Each tab has its progress, Next unread (or `n`) and Show unread only; the page counts what is left.
import { ArrowDown } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type HTMLAttributes, type ReactNode } from 'react'
import { carryMarks, linkedMarks, meaningAsks, nextUnread, progressLine, readProgress, readState, whatChanged, type MarkChange, type MarkSet, type MeaningAsk, type MeaningMap, type ReadItem, type ReadMarks, type ReadProgress, type ReadSeenMap, type ReadState, type ReadTab } from '../../../../shared/readmarks'
import { couldnt } from '../../../../shared/errors'
import { flow } from '../../api'
import { peekFocus, setFocus, watchFocus } from './store'
import { Checkbox } from '../../ui/checkbox'
import { cn } from '../../ui/cn'

// ------------------------------------------------------------------------------------------------ the store

interface Entry {
  /** Null until read; stays null where the engine keeps no marks (older than the route), and nothing offers them. */
  marks: ReadMarks | null
  /** What the person saw with each mark, where it was kept: what a changed row says changed. */
  seen: ReadSeenMap
  /** The meaning check's verdicts on rows whose words changed since they were read (readmarks.ts meaningPair). */
  meaning: MeaningMap
  error: string | null
  /** Read items opened again by a click, this session: they show in full while staying read. */
  peek: Set<string>
  unreadOnly: Set<ReadTab>
  /** Where Next unread was last: the next one is after it. */
  at: string | null
}

const entries = new Map<string, Entry>()
const listeners = new Set<() => void>()
const changed = (task: string) => {
  const e = entries.get(task)
  // A new object each change, so useSyncExternalStore sees it.
  if (e) entries.set(task, { ...e })
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
const loading = new Map<string, Promise<void>>()

function entry(task: string): Entry {
  let e = entries.get(task)
  if (!e) entries.set(task, (e = { marks: null, seen: {}, meaning: {}, error: null, peek: new Set(), unreadOnly: new Set(), at: null }))
  return e
}

/** Reads the card's marks: the first time they are wanted, and again when the card opens (`fresh`), so a mark made in
 * another window shows. */
function load(task: string, fresh: boolean) {
  if (!task || loading.has(task) || (!fresh && entries.get(task)?.marks)) return
  const p = flow().readMarks(task).then((r) => {
    const e = entry(task)
    if (r.ok && r.value) {
      e.marks = r.value.marks
      e.seen = r.value.seen
      e.meaning = { ...e.meaning, ...r.value.meaning }
    }
    changed(task)
  }, () => {}).finally(() => loading.delete(task))
  loading.set(task, p)
}

/** The card's marks, and how to change one. `marks` is null until read, and where the engine keeps none; `fresh` reads
 * them again (the card's page, as it opens). */
export function useReadMarks(task: string, fresh = false) {
  useEffect(() => load(task, fresh), [task, fresh])
  const e = useSyncExternalStore(subscribe, () => entries.get(task) ?? null)
  const set = useCallback((item: Pick<ReadItem, 'key' | 'hash' | 'seen' | 'was'>, read: boolean) => setMark(task, item, read), [task])
  return { marks: e?.marks ?? null, seen: e?.seen ?? null, meaning: e?.meaning ?? null, error: e?.error ?? null, entry: e, set }
}

/** Marks the item read (or not; unmarked, the Evidence mark it carried over comes off too, readmarks.ts linkedMarks). */
function setMark(task: string, item: Pick<ReadItem, 'key' | 'hash' | 'seen' | 'was'>, read: boolean) {
  const e = entry(task)
  if (!e.marks) return
  return keepMarks(task, linkedMarks(item, read, e.marks), read)
}

/** The rows read by a mark carried over from the Evidence tab (readmarks.ts carryMarks), being kept as their own. */
const carrying = new Map<string, Set<string>>()

/**
 * Keeps, as each row's own, the marks carried over from the Evidence tab before it joined Behaviour (2026-12-18): the
 * row already reads as read (markOf); this makes it so for good, with what it shows now, so a later change to its proof
 * says what changed. Once per row; nothing when there is nothing to carry.
 */
export function useCarryMarks(task: string, items: ReadItem[]) {
  const { marks } = useReadMarks(task)
  useEffect(() => {
    const busy = carrying.get(task) ?? new Set<string>()
    carrying.set(task, busy)
    const due = carryMarks(items, marks).filter((c) => !busy.has(c.key))
    if (!due.length) return
    for (const c of due) busy.add(c.key)
    void carry(task, due)
  }, [task, items, marks])
}

/** Keeps carried marks one after another. The rows read as read meanwhile, and still do if the engine refuses
 * (markOf), so nothing on the page changes, and nothing is said when it fails: the next look tries again. */
async function carry(task: string, due: MarkChange[]) {
  for (const c of due) {
    const r = await flow().markRead(task, c.key, c.hash, c.seen).catch(() => null)
    if (!r?.ok || !r.value) break
    const e = entry(task)
    e.marks = r.value.marks
    e.seen = r.value.seen
    changed(task)
  }
  for (const c of due) carrying.get(task)?.delete(c.key)
}

/** Changes these marks: each at once on the page, then to the engine one after another, so the last answer holds
 * them all. */
async function keepMarks(task: string, changes: MarkChange[], read: boolean) {
  const e = entry(task)
  if (!e.marks) return
  const before = { marks: e.marks, seen: e.seen }
  const next = { ...before.marks }
  const seen = { ...before.seen }
  for (const c of changes) {
    delete seen[c.key]
    if (c.hash !== null) {
      next[c.key] = c.hash
      if (c.seen) seen[c.key] = c.seen
    } else delete next[c.key]
    e.peek.delete(c.key)
  }
  e.marks = next
  e.seen = seen
  e.error = null
  changed(task)
  let last: MarkSet | null = null
  let failed: string | null = null
  for (const c of changes) {
    const r = await flow().markRead(task, c.key, c.hash, c.seen)
    if (r.ok && r.value) last = r.value
    else {
      failed = r.error ?? null
      break
    }
  }
  const now = entry(task)
  if (last && failed === null) {
    now.marks = last.marks
    now.seen = last.seen
  } else {
    now.marks = before.marks
    now.seen = before.seen
    now.error = couldnt(read ? 'keep the mark' : 'take the mark off', failed ?? undefined)
  }
  changed(task)
}

/** The progress of one card's items: null while the marks are not read, or where the engine keeps none. */
export function useReadProgress(task: string, items: ReadItem[]): ReadProgress | null {
  const { marks, seen, meaning } = useReadMarks(task)
  return useMemo(() => (marks ? readProgress(items, marks, seen, meaning) : null), [marks, seen, meaning, items])
}

// ------------------------------------------------------------------------------------------------ the meaning check

/** The pairs asked about this session, per card: each is asked once (the engine keeps its verdict for good). */
const askedMeaning = new Map<string, Set<string>>()
/** While a check runs, the marks' verdicts are read again this often, this many times at most (three minutes). */
const MEANING_EVERY = 5000
const MEANING_TRIES = 36

/**
 * Asks whether the rows whose words changed since they were read still mean the same (design.md section 28): once per
 * row and wording, for the card's rows on every tab (`items`), while `on`. The engine answers the verdicts it has and
 * starts one cheap check for the rest in the background; the marks are read again until those come. Until then, and
 * when the check fails, a row says what changed word by word.
 */
export function useMeaningCheck(task: string, items: ReadItem[], on: boolean) {
  const { marks, seen, meaning } = useReadMarks(task)
  const asks = useMemo(() => (on && marks ? meaningAsks(items, marks, seen, meaning) : []), [on, marks, seen, meaning, items])
  useEffect(() => {
    if (asks.length) void askMeaning(task, asks)
  }, [task, asks])
}

/** Asks the meaning check about these pairs (once per pair this session), and reads its verdicts as they come: they
 * land in the card's read marks (`meaning`). Also how a walkthrough choice answered in other words is checked
 * (behaviour/ToDecide.tsx useChoiceMatches). */
export async function askMeaning(task: string, asks: MeaningAsk[]) {
  const done = askedMeaning.get(task) ?? new Set<string>()
  askedMeaning.set(task, done)
  const fresh = asks.filter((a) => !done.has(a.key))
  if (!fresh.length) return
  for (const a of fresh) done.add(a.key)
  // A Flow from before the check has none (an error here): the rows say what changed word by word, as for a verdict the
  // check could not give (until then a row only reworded says nothing: whatChanged holds it for the verdict).
  const r = await flow().readMeaning(task, fresh).catch(() => null)
  if (!r?.ok || !r.value) return gaveUp(task, fresh.map((a) => a.key))
  const e = entry(task)
  e.meaning = { ...e.meaning, ...r.value.meaning }
  changed(task)
  if (r.value.pending.length) awaitMeaning(task, new Set(r.value.pending), MEANING_TRIES)
}

/** Reads the marks' verdicts again, a few seconds apart, until every key in `keys` has one or the tries run out. */
function awaitMeaning(task: string, keys: Set<string>, tries: number) {
  setTimeout(() => {
    void flow().readMarks(task).then((r) => {
      const e = entry(task)
      if (r.ok && r.value?.meaning) {
        e.meaning = { ...e.meaning, ...r.value.meaning }
        changed(task)
      }
      const left = new Set([...keys].filter((k) => !e.meaning[k]))
      if (left.size && tries > 1) awaitMeaning(task, left, tries - 1)
      else if (left.size) gaveUp(task, [...left])
    }, () => gaveUp(task, [...keys]))
  }, MEANING_EVERY)
}

/** No verdict will come for these pairs (no check, or it never answered): they read as a failed check, so their rows
 * say what changed word by word. */
function gaveUp(task: string, keys: string[]) {
  const e = entry(task)
  const left = keys.filter((k) => !e.meaning[k])
  if (!left.length) return
  e.meaning = { ...e.meaning, ...Object.fromEntries(left.map((k) => [k, { failed: true }])) }
  changed(task)
}

/** Cards in a later review round: there a mark that no longer matches changed in the author's new commits. */
const inRounds = new Set<string>()

/** Says a card is past its first review round (design.md section 29), so a changed row reads "Changed since your last
 * round" rather than "since you read it". */
export function useReadRounds(task: string, on: boolean) {
  useEffect(() => {
    if (on === inRounds.has(task)) return
    if (on) inRounds.add(task)
    else inRounds.delete(task)
    changed(task)
  }, [task, on])
}

// ------------------------------------------------------------------------------------------------ going to the next unread

/** Asked from outside the tab (the Next panel's note): the tab's bar goes there once it shows. */
const pendingGo = new Map<string, ReadTab>()

/** Opens where the next unread item is: the tab's bar takes it when it draws (or now, when it is open). */
export function goToNextUnread(task: string, tab: ReadTab) {
  pendingGo.set(task, tab)
  changed(task)
}

/** Scrolls to the item's row, puts the cursor on it and marks it for a moment; `reveal` shows it first where it is
 * folded away (+N more, a folded group). Tries for a second while the tab draws. */
function goTo(key: string, reveal?: (key: string) => void, tries = 30) {
  const el = document.querySelector<HTMLElement>(`[data-read-key="${CSS.escape(key)}"]`)
  if (!el || el.hidden) {
    if (tries === 30) reveal?.(key)
    if (tries > 0) requestAnimationFrame(() => goTo(key, reveal, tries - 1))
    return
  }
  el.scrollIntoView({ block: 'center', behavior: 'smooth' })
  const focusable = el.matches('[tabindex]') ? el : el.querySelector<HTMLElement>('button, [tabindex]')
  focusable?.focus({ preventScroll: true })
  el.dataset.focused = 'true'
  setTimeout(() => delete el.dataset.focused, 1600)
}

// ------------------------------------------------------------------------------------------------ one row

export interface ReadRow {
  state: ReadState
  /** Read and not opened again: the row shows its one line, dimmed. */
  collapsed: boolean
  /** Read, while Show unread only is on. */
  hidden: boolean
  /** The row's own attributes: where Next unread finds it, its state for the page's styles (styles.css folds a
   * `data-read-collapsed` row to its first line), and a click or Enter on a folded row opens it. */
  props: HTMLAttributes<HTMLElement> & Record<`data-${string}`, string | undefined>
  /** Opens a folded read row again, keeping it read. */
  expand: () => void
  /** Folds a read row opened again back to its line. */
  fold: () => void
  /** The Mark read control; null where the engine keeps no marks. */
  mark: ReactNode
  /** On a row that changed since it was read: what changed, in a line under it (ChangedLine); else null. */
  changes: ReactNode
}

/** A click on a folded row opens it, unless it was on one of its own controls. */
const onControl = (t: EventTarget) => t instanceof HTMLElement && Boolean(t.closest('button, a, label, input, [role=button]'))

/**
 * `inside`: the ids of what shows only inside this row (a piece of proof under a behaviour). Opened at the row, or at
 * one of those, from anywhere (a link, a chip, Next), a read row opens, still read, so what was asked for is in view.
 */
export function useReadRow(task: string, item: ReadItem | null, inside?: readonly string[]): ReadRow {
  const { marks, entry: e, set } = useReadMarks(task)
  const insideKey = inside?.join('\n') ?? ''
  useEffect(() => {
    if (!item) return
    const ids = new Set([item.id, ...(insideKey ? insideKey.split('\n') : [])])
    const open = (watching: boolean) => {
      const id = peekFocus(task)
      const cur = entry(task)
      if (!id || !ids.has(id) || cur.peek.has(item.key)) return
      cur.peek.add(item.key)
      changed(task)
      // On a view already open, what was asked for draws only now: ask for it again, so the view goes to it.
      if (watching && id !== item.id) requestAnimationFrame(() => setFocus(task, id))
    }
    open(false)
    return watchFocus((t) => t === task && open(true))
  }, [task, item?.key, item?.id, insideKey])
  const on = Boolean(item && marks)
  const state: ReadState = item && marks ? readState(marks, item, e?.seen, e?.meaning) : 'unread'
  const peeking = Boolean(item && e?.peek.has(item.key))
  const collapsed = on && state === 'read' && !peeking
  const hidden = on && state === 'read' && Boolean(item && e?.unreadOnly.has(item.tab))
  const expand = useCallback(() => {
    if (!item) return
    entry(task).peek.add(item.key)
    changed(task)
  }, [task, item])
  const fold = useCallback(() => {
    if (!item) return
    entry(task).peek.delete(item.key)
    changed(task)
  }, [task, item])
  const props: ReadRow['props'] = !on ? {} : {
    'data-read-key': item!.key,
    'data-read': state,
    'data-read-collapsed': collapsed ? '' : undefined,
    hidden: hidden || undefined,
    ...(collapsed ? {
      title: 'Read. Click to open it again.',
      onClick: (ev) => !onControl(ev.target) && expand(),
      onKeyDown: (ev) => ev.key === 'Enter' && ev.target === ev.currentTarget && (ev.preventDefault(), expand())
    } : {})
  }
  return {
    state,
    collapsed,
    hidden,
    props,
    expand,
    fold,
    mark: on ? <ReadMark state={state} onChange={(read) => void set(item!, read)} round={inRounds.has(task)} /> : null,
    changes: on && state === 'changed' ? <ChangedLine lines={whatChanged(e?.seen[item!.key], item!.seen, e?.meaning)} kept={Boolean(e?.seen[item!.key])} round={inRounds.has(task)} /> : null
  }
}

/** Why a row read before is unread again: "Changed since you read it", or "… your last round" on a review in a later round. */
export const changedSince = (round?: boolean) => (round ? 'Changed since your last round' : 'Changed since you read it')

/** What changed on a row since it was read, from what the person saw then: a lead line saying so, then one line each. */
export function ChangedLine({ lines, kept, round, className }: { lines: string[]; kept: boolean; round?: boolean; className?: string }) {
  // A row is "changed" only where there is something to say (readState): nothing to say, nothing shown.
  if (!lines.length) return null
  return (
    <div className={cn('mt-1 text-[12px] text-needs', className)} data-testid="read-changes" data-kept={kept}>
      <div className="font-medium" data-testid="read-changes-lead">{changedSince(round)}:</div>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {lines.map((w, i) => <li key={i} className="m-0">{w}</li>)}
      </ul>
    </div>
  )
}

/**
 * "Mark read" → "Read", a real checkbox. A row that changed after it was read says "Mark read again": the control
 * always says what a click does, and why it is unread again is said over the lines of what changed (ChangedLine).
 */
export function ReadMark({ state, onChange, round, className }: { state: ReadState; onChange: (read: boolean) => void; round?: boolean; className?: string }) {
  const label = state === 'read' ? 'Read' : state === 'changed' ? 'Mark read again' : 'Mark read'
  return (
    <label className={cn('inline-flex h-6 flex-none cursor-pointer items-center gap-1.5 rounded-md px-1 text-[12px] whitespace-nowrap select-none transition-colors duration-150 hover:text-text',
      state === 'read' ? 'text-muted' : state === 'changed' ? 'text-needs' : 'text-muted', className)}
      data-testid="read-mark" data-state={state} onClick={(ev) => ev.stopPropagation()}>
      <Checkbox checked={state === 'read'} onChange={(ev) => onChange(ev.currentTarget.checked)}
        aria-label={state === 'read' ? 'Read: take the mark off' : state === 'changed' ? `${changedSince(round)}: mark read again` : label} />
      {label}
    </label>
  )
}

// ------------------------------------------------------------------------------------------------ the tab's bar

/**
 * A tab's progress, "4 of 9 read", with Next unread (also `n`) and Show unread only. `items` in page order; `reveal`
 * shows an item that is folded away before Next unread goes to it.
 */
export function ReadBar({ task, tab, items, reveal, className }: { task: string; tab: ReadTab; items: ReadItem[]; reveal?: (key: string) => void; className?: string }) {
  const { marks, seen, meaning, entry: e, error } = useReadMarks(task)
  const p = useMemo(() => (marks ? readProgress(items, marks, seen, meaning) : null), [marks, seen, meaning, items])
  const revealRef = useRef(reveal)
  revealRef.current = reveal
  const next = useCallback(() => {
    if (!p) return
    const cur = entry(task)
    const it = nextUnread(p, items, cur.at)
    if (!it) return
    cur.at = it.key
    goTo(it.key, revealRef.current)
  }, [p, items, task])
  // Asked from the Next panel: go there once the marks are read.
  const asked = pendingGo.get(task) === tab
  useEffect(() => {
    if (!asked || !p) return
    pendingGo.delete(task)
    entry(task).at = null
    next()
  }, [asked, p, task, tab, next])
  // `n`, anywhere on the tab but a text field: the next unread.
  useEffect(() => {
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'n' || ev.metaKey || ev.ctrlKey || ev.altKey || ev.defaultPrevented) return
      const t = ev.target as HTMLElement | null
      if (t?.closest?.('input, textarea, select, [contenteditable=true], [role=dialog], [role=alertdialog]')) return
      ev.preventDefault()
      next()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [next])
  if (!p || !items.length) return null
  const only = Boolean(e?.unreadOnly.has(tab))
  const toggle = () => {
    const cur = entry(task)
    if (only) cur.unreadOnly.delete(tab)
    else cur.unreadOnly.add(tab)
    changed(task)
  }
  return (
    <div className={cn('flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted', className)} data-testid="read-bar" data-tab={tab}>
      <span className="tabular-nums" data-testid="read-progress" title={p.changed ? `${p.changed} changed since you read ${p.changed === 1 ? 'it' : 'them'}` : undefined}>
        {progressLine(p)}
        {p.changed > 0 && <span className="text-needs"> · {p.changed} changed</span>}
      </span>
      {p.unread.length > 0 && (
        <button type="button" onClick={next} data-testid="next-unread" title="Next unread (n)"
          className="inline-flex cursor-pointer items-center gap-1 rounded-sm text-text underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
          <ArrowDown className="size-3" aria-hidden />Next unread
          <kbd className="ml-0.5 rounded border border-border px-1 font-sans text-[10px] text-muted">n</kbd>
        </button>
      )}
      {(p.read > 0 || only) && (
        <label className="inline-flex cursor-pointer items-center gap-1.5 select-none hover:text-text" data-testid="unread-only">
          <Checkbox checked={only} onChange={toggle} />
          Show unread only
        </label>
      )}
      {only && p.unread.length === 0 && <span data-testid="all-read">Everything here is read.</span>}
      {error && <span className="text-failed" role="alert">{error}</span>}
    </div>
  )
}
