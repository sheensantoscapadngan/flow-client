// Ask about anything on a card (design.md section 19): highlight text on any tab (Behaviour, Decisions,
// How it's built, the PR) and an "Ask" pill appears (and "Raise as finding" on a review); `a` does the same, as does Ask on a row.
// The thread opens in a floating panel anchored beside or below its source, over the page: nothing on the page moves.
// The source stays marked while it is open. Esc (or –) minimizes it to the app's one dock of conversations (AskDock.tsx,
// fed by every host through ask-dock.ts): a chip along the window's foot, on every page, with its words, its card when
// that is not the one on screen, a mark while Flow answers and a dot when it answered meanwhile. Leaving the page with
// a panel open minimizes it the same way. The chip or ⌘. reopens it at its source: the app goes to its page and tab,
// this host takes it (claim) and opens it beside its source, found again by its row or its words, or at the card's top
// right until the page draws it; the row's "n replies" reopens it too. A conversation opened from a button of its own
// (Repair, Fix it with Flow, Let Flow set it up) is reopened through that button (useAskSource), with its live parts. One
// panel is open at a time in the whole app; opening another minimizes the first. Closing (×) ends it: the chip goes,
// and the thread leaves only its row's "n replies" or the marker in the margin. The pin keeps it on the card's right
// edge; a narrow card gets a bottom sheet. A decision, piece of evidence or finding answers in its own thread (its row
// opens it); a behaviour row has one thread for the row; any other passage has its own, by where it is and its words,
// and a small marker in the margin beside it once it has replies. The thread is the card's agent with the card in
// view (flow's thread turns), ending in the conversation's end slot.
import { MessageSquare, MessageSquarePlus, Minus, PanelRight, PencilLine, X } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { answersIn, type AskAt, type Asked, type AskPlace, type SavedAsk } from '../../../shared/askdock'
import { plain, type BehaviourRef, type RowKind } from '../../../shared/behaviour'
import { toChat } from '../../../shared/chat'
import { CHANGE_ADJUST, CHANGE_THIS, changeMessage } from '../../../shared/changethis'
import { useDisplay } from '../names'
import { passageKey, passageOf, passagePreface, repliesLine } from '../../../shared/record'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { SizeHandle, useColumn, type Sizing } from '../ui/column'
import { useEscape } from '../ui/escape'
import { Pill, pillAt } from '../ui/pill'
import { useCardChanges, useOffer } from '../changeThis'
import { Chat, sendTurn, sessionLines, useChatSession } from './Chat'
import { CommentSheet } from './behaviour/Side'
import { useBehaviourSlots } from './behaviour/slots'
import type { Quote } from './behaviour/context'
import { askDock, useFrontHost, usePendingAsk } from './ask-dock'
import { setFocus } from './record/store'

/**
 * One thread to open: its key (a record uid, a finding's key, `ask:<hash>`), the card it belongs to, what it quotes,
 * and (SavedAsk) what the dock keeps of it; with the live parts only a page can give.
 */
export interface InlineTarget extends Omit<SavedAsk, 'quote' | 'conversation'> {
  quote: Quote
  /** The highlight, kept marked while the thread is open. */
  range?: Range | null
  /**
   * A conversation of its own rather than a thread about something on the page (Repair with Claude on This Mac): its
   * session, and what sits above its box in place of the record's end slot. `title` heads the panel, over the quote
   * (Fix it with Flow's "Fixing: the app didn't start").
   */
  conversation?: NonNullable<SavedAsk['conversation']> & { end?: ReactNode }
  /** Closing the panel (×, not minimizing) ends it: Repair with Claude checks the machine again. */
  onClose?: () => void
}

/** What the dock keeps of a thread: all of it but its live parts. */
function saved({ range: _range, onClose: _onClose, conversation, ...t }: InlineTarget): SavedAsk {
  return { ...t, ...(conversation ? { conversation: { session: conversation.session, label: conversation.label, ...(conversation.title ? { title: conversation.title } : {}) } } : {}) }
}

interface InlineCtx {
  /** Opens `t` in the panel, anchored to the block `from` sits in (or to `at`); the panel open before goes to the dock. */
  open: (from: Element, t: InlineTarget, at?: Element) => void
  /** The key of the thread open now. */
  current: string | null
  /** Closes the thread `key` as its × does (its onClose runs). */
  close: (key: string) => void
  /**
   * Asks about `text` as though it were highlighted in `from` and Ask pressed (a diagram's part, clicked in the
   * diagram's full-size view): `where` names it in place of the part of the page, and the panel sits beside `at`.
   * False when the card cannot ask about it. `change`: Change was pressed instead.
   */
  askAbout: (from: Element, text: string, o?: { where?: string; at?: Element; source?: string; range?: Range; change?: boolean }) => boolean
  /** What the card shows can be changed (design.md section 49), so whatever offers Ask offers Change. */
  change: boolean
  /** On a review, raises `q` as a finding of the reviewer's own, in the sheet a highlight's Raise as finding opens. */
  raise?: (q: Quote) => void
  /** A conversation's own button answers for its thread (useAskSource), true when it opened it: returns the way to stop. */
  source: (key: string, show: () => boolean) => () => void
  /** Where in the app this host is, for a conversation shown on the page itself (useAskedHere). */
  here: AskPlace
}

const Ctx = createContext<InlineCtx | null>(null)

/** The card's inline threads, when the view sits on a card (or the Record page); null elsewhere. */
export const useInlineAsk = () => useContext(Ctx)

/**
 * A conversation opened from a button of its own (Repair, Fix it with Flow, Let Flow set it up) answers for its thread
 * while the button is on the page: a chip or ⌘. reopens it through `show`, which opens its panel beside the button
 * and starts nothing, so the panel has what only the page gives it (what sits above its box, what closing does), even
 * after the page was left or the app restarted. The ref goes on the button.
 */
export function useAskSource<E extends HTMLElement>(key: string, show: (from: E) => void): RefObject<E | null> {
  const register = useContext(Ctx)?.source
  const button = useRef<E>(null)
  const latest = useRef(show)
  latest.current = show
  useEffect(() => register?.(key, () => Boolean(button.current && (button.current.scrollIntoView({ block: 'nearest' }), latest.current(button.current), true))), [register, key])
  return button
}

/**
 * A thread shown on the page itself, not in the panel, says where it is while it shows (`ask`; null: it doesn't), as the
 * panel does, so a notification of Flow's reply in it opens it there. `row`: inside its own row, which opens on
 * `flow-ask` and is found by its key (`data-entity` or `data-ask-row`).
 */
export function useAskedHere(ask: SavedAsk | null, row = false) {
  const here = useContext(Ctx)?.here
  const latest = useRef(ask)
  latest.current = ask
  const { key, task } = ask ?? {}
  useEffect(() => {
    if (here && key && task) askDock.asked({ ask: latest.current!, place: here, ...(row ? { row } : {}) })
  }, [here, key, task, row])
}

/** What a row's own thread quotes: its title. */
export const rowAsk = (task: string, key: string, title: string): SavedAsk => ({ key, task, quote: { text: title, where: 'A finding' } })

/** Where a row, a highlighted passage or an Ask button sits: the block the panel is anchored to, and marked while open. */
export function blockOf(el: Element, root: Element): HTMLElement {
  const entity = el.closest<HTMLElement>('[data-ask-row], [data-testid="finding"], [data-testid="pick"], [data-behaviour-id], .askable')
  if (entity && root.contains(entity)) return entity
  let b = el.closest<HTMLElement>('p, li, pre, blockquote, table, h1, h2, h3, h4, h5, figure, dl, [data-ask-block]')
  if (!b || !root.contains(b)) b = el.closest<HTMLElement>('[data-part]')
  if (!b || !root.contains(b)) b = (el instanceof HTMLElement ? el : el.parentElement) as HTMLElement
  // Never inside a button or a link: the block is the button.
  const inter = b.closest<HTMLElement>('button, a, summary, label')
  if (inter && root.contains(inter)) b = inter
  // Nor one cell of a row: a block laid out across (a flex row, a grid) gives its place to the row itself.
  for (let p = b.parentElement; p && p !== root && root.contains(p); p = p.parentElement) {
    const s = getComputedStyle(p)
    if (!(/flex/.test(s.display) && !s.flexDirection.startsWith('column')) && !/grid/.test(s.display)) break
    b = p
  }
  return b
}

/** The part of the card a passage is in: a Behaviour part's title, else the tab's name. */
const partOf = (el: Element, place: string) => el.closest('[data-part]')?.getAttribute('data-part') || place

/** A behaviour row's BehaviourRef, from the attributes every row carries. */
function behaviourAt(el: Element): BehaviourRef | null {
  const row = el.closest<HTMLElement>('[data-behaviour-id]')
  if (!row) return null
  return { id: row.dataset.behaviourId!, kind: (row.dataset.behaviourKind ?? 'criterion') as RowKind, question: (row.dataset.question ?? 'behaves') as BehaviourRef['question'], statement: row.textContent?.trim().slice(0, 200) ?? '' }
}

/** A highlight that is on this card, long enough to ask about, and not in a field or a thread. */
function selectionIn(root: HTMLElement): { text: string; range: Range; el: Element } | null {
  const sel = window.getSelection()
  const text = sel?.toString().trim() ?? ''
  if (!sel || sel.rangeCount === 0 || text.length < 3) return null
  const range = sel.getRangeAt(0)
  const node = range.commonAncestorContainer
  const el = node instanceof Element ? node : node.parentElement
  if (!el || !root.contains(el) || el.closest('input, textarea, [contenteditable=true], [data-inline-ask]')) return null
  return { text, range: range.cloneRange(), el: range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement ?? el }
}

// The highlight stays marked while its thread is open (the CSS Custom Highlight API; ::highlight(flow-ask) in styles.css).
function mark(range: Range | null | undefined) {
  const reg = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights
  const H = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight
  if (!reg || !H) return
  if (range) reg.set('flow-ask', new H(range))
  else reg.delete('flow-ask')
}

/** The card's scroll area (App's `.content`), which the panel and the sheet sit over. */
function useArea(root: React.RefObject<HTMLElement | null>) {
  const [, bump] = useState(0)
  useEffect(() => {
    const again = () => bump((n) => n + 1)
    window.addEventListener('resize', again)
    const area = root.current?.closest('.content')
    const watch = area ? new ResizeObserver(again) : null
    if (area) watch!.observe(area)
    return () => (window.removeEventListener('resize', again), watch?.disconnect())
  }, [root])
  const el = root.current?.closest('.content') ?? null
  return el ? el.getBoundingClientRect() : new DOMRect(0, 0, window.innerWidth, window.innerHeight)
}

/** Below this card width the panel is a bottom sheet. */
const NARROW = 760
const WIDTH = 448
/** Pinned, the panel takes the card's right side, as wide as the person drags it, and the page makes room for it; below
 * this width there is not room for both, so the panel floats. */
const PIN_MIN = 860

type Mode = 'float' | 'pinned' | 'sheet'

interface Entry {
  t: InlineTarget
  /** The block it is anchored to and marks; null while its source is not drawn on the page (yet). */
  block: HTMLElement | null
  from: Element
  /** Where it was opened: what the dock goes back to. */
  place: AskPlace
}

/** How long a thread reopened before its page drew its source looks for it as the page draws. */
const PLACE_MS = 5000
/** How long a thread shown in its own row waits for the page to draw the row, before it opens in the panel instead. */
const ROW_MS = 2000
/** Back in front of the person for this long, an open panel's reply is seen: not one the way elsewhere passes by. */
const SEEN_MS = 800

export function InlineAsk({ task, kind, session, at, place, passages, threads, change = false, className, children }: {
  /** The card's task; none on the Record page, where only the rows (each with its card) can be asked about. */
  task: string | null
  kind: 'build' | 'review'
  /** The card's own conversation: what a thread's end slot records a decision against. */
  session: 'plan' | 'discuss'
  /** Where in the app this host is (its page, tab and part): what a minimized thread's chip goes back to. */
  at: AskAt
  /** The tab, for a passage outside any Behaviour part ("Decisions", "Comments"). */
  place: string
  /** The card's passage threads and their first messages (status `passages`), for the markers. */
  passages?: Record<string, string>
  threads?: Record<string, number>
  /** What the card shows can be changed: its highlights and diagram parts offer Change beside Ask. */
  change?: boolean
  className?: string
  children: ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  const [entries, setEntries] = useState<Record<string, Entry>>({})
  const [open, setOpen] = useState<string | null>(null)
  const [pinned, setPinned] = useState(false)
  const [pill, setPill] = useState<{ x: number; y: number; row: boolean } | null>(null)
  const [comment, setComment] = useState<Quote | null>(null)
  const area = useArea(root)
  const mode: Mode = area.width < NARROW ? 'sheet' : pinned && area.width >= PIN_MIN ? 'pinned' : 'float'
  const now = useRef<string | null>(null)
  now.current = open
  // The threads as they are now, for a close called from a callback made before its thread was opened (Fix it with
  // Flow's Try again is made in the same click that opens its panel): `entries` there is from an earlier render.
  const latest = useRef(entries)
  latest.current = entries
  const here = useMemo<AskPlace>(() => ({ ...at, label: place }), [at.view, at.name, at.tab, at.part, place]) // eslint-disable-line react-hooks/exhaustive-deps
  const hereRef = useRef(here)
  hereRef.current = here
  // This host, to the dock: which host has the panel open, app-wide.
  const [me] = useState(() => ({}))
  // The conversations' own buttons on the page, by thread (useAskSource).
  const sources = useRef(new Map<string, () => boolean>())
  const source = useCallback((key: string, answer: () => boolean) => {
    sources.current.set(key, answer)
    return () => void (sources.current.get(key) === answer && sources.current.delete(key))
  }, [])
  // Pinned, the page moves over so the panel never covers what it is about (nothing floats over text).
  const pin = useColumn('ask-pin', area.width)
  const push = open && mode === 'pinned' ? pin.size + 24 : 0
  useLayoutEffect(() => {
    const el = root.current?.closest<HTMLElement>('.content')
    if (!el || !push) return
    el.style.paddingRight = `${push}px`
    return () => void (el.style.paddingRight = '')
  }, [push])

  /** Flow's answers the person has seen in each thread's panel, so one that came behind other windows is new on its chip. */
  const read = useRef(new Map<string, number>())
  /** The thread `k` onto the app's dock, from where it was opened, with what closing it does. */
  const toDock = useCallback((k: string) => {
    const e = latest.current[k]
    if (e) askDock.minimize({ ask: saved(e.t), place: e.place, seen: read.current.get(k) ?? null }, e.t.onClose)
  }, [])
  // Opening one puts the one open before on the dock: one panel at a time. From the dock (`kept`): where it was asked,
  // and, `unplaced`, its source is not on the page (yet), so the panel waits at the card's top right until it is.
  const openAt = useCallback((el: Element, t: InlineTarget, anchor?: Element, kept?: { place: AskPlace; unplaced: boolean; row?: boolean }) => {
    const r = root.current
    if (!r) return
    const block = kept?.unplaced ? null : (anchor as HTMLElement | undefined) ?? blockOf(el, r)
    setPill(null)
    const place = kept?.place ?? hereRef.current
    setEntries((e) => ({ ...e, [t.key]: { t: { ...e[t.key]?.t, ...t, range: t.range ?? null, change: t.change ?? false }, block, from: el, place } }))
    askDock.asked({ ask: saved(t), place, ...(kept?.row ? { row: true } : {}) })
    const was = now.current
    if (was && was !== t.key) toDock(was)
    askDock.take(t.key)
    askDock.front(me, t.key)
    setOpen(t.key)
  }, [toDock, me])
  /** Its change was said: from here on it is a conversation like any other, also reopened from the dock. */
  const said = useCallback((k: string) => {
    const was = latest.current[k]
    if (was?.t.change) askDock.asked({ ask: { ...saved(was.t), change: false }, place: was.place })
    setEntries((e) => (e[k]?.t.change ? { ...e, [k]: { ...e[k], t: { ...e[k].t, change: false } } } : e))
  }, [])
  /** Focus back on the row the thread came from, so `a` and `j`/`k` carry on. */
  const refocus = (k: string | null) => {
    const back = k ? latest.current[k]?.from.closest<HTMLElement>('[data-ask-row], [data-testid="finding"]') : null
    if (back?.isConnected) requestAnimationFrame(() => back.focus({ preventScroll: true }))
  }
  /** The open thread onto the dock; `back`: focus goes back to its row (not when another host's panel took over). */
  const minimize = useCallback((back = true) => {
    const k = now.current
    if (!k) return
    toDock(k)
    setOpen(null)
    askDock.back(me)
    if (back) refocus(k)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toDock, me])
  const close = useCallback((k: string) => {
    latest.current[k]?.t.onClose?.()
    askDock.take(k)
    if (now.current === k) (setOpen(null), askDock.back(me), refocus(k))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me])
  // Leaving the page with a panel open minimizes it: nothing asked is lost from sight.
  useEffect(() => () => {
    if (now.current) toDock(now.current)
    askDock.back(me)
  }, [toDock, me])
  // A row opened to answer again (Change from a chat, Change the decision from the Next panel: the row's
  // `flow-change`, record/Followed.tsx actOnRow) is where the person goes next: the open thread goes to the dock, as on
  // leaving the page, so it never covers the row. Focus stays on the row.
  useEffect(() => {
    const r = root.current
    if (!r) return
    const away = () => void (now.current && minimize(false))
    r.addEventListener('flow-change', away)
    return () => r.removeEventListener('flow-change', away)
  }, [minimize])
  // Another host opened its panel: this one's goes to the dock.
  const front = useFrontHost()
  useEffect(() => {
    if (open && front && front !== me) minimize(false)
  }, [front, open, me, minimize])

  // The tab a thread was asked on is the one drawn: its words may stand on another tab too, which is not where it is.
  const drawn = (p: AskPlace) => !p.tab || p.tab === hereRef.current.tab
  // A thread shown in its own row, waiting for the page to draw it (below).
  const [row, setRow] = useState<Asked | null>(null)
  // A chip, ⌘. or a notification reopens its thread here, at its source, brought into view: in its own row when that
  // is where it shows; through the conversation's own button when it has one; else as it was opened, found again on the
  // page by its row or its words; else at the card's top right until the page draws it.
  const reopen = useCallback((d: Asked, inRow = d.row) => {
    const r = root.current
    const k = d.ask.key
    if (!r) return
    if (inRow) return setRow(d)
    if (sources.current.get(k)?.()) return
    const e = latest.current[k]
    const t: InlineTarget = e?.t ?? d.ask
    const from = e?.block && e.from.isConnected ? e.from : drawn(d.place) ? sourceIn(r, k, t) : null
    if (from) blockOf(from, r).scrollIntoView({ block: 'center' })
    openAt(from ?? r, { ...t, range: e?.t.range?.startContainer.isConnected ? e.t.range : null }, undefined, { place: d.place, unplaced: !from, row: d.row })
  }, [openAt])
  // The row, once its tab is drawn: unfolded and marked as any link to it does (setFocus), then opened at its thread.
  // A row the page doesn't show (inside something closed): the thread in the panel, never lost.
  useEffect(() => {
    const r = root.current
    if (!r || !row) return
    const { task, key } = row.ask
    let frame = 0
    let asked = false
    const look = () => {
      frame = 0
      if (!drawn(row.place)) return
      if (!asked) (asked = true, setFocus(task, key))
      const el = r.querySelector<HTMLElement>(`[data-entity="${CSS.escape(key)}"], [data-ask-row="${CSS.escape(key)}"]`)
      if (!el) return
      setRow(null)
      el.dispatchEvent(new CustomEvent('flow-ask', { bubbles: true }))
      el.scrollIntoView({ block: 'center' })
    }
    const watch = new MutationObserver(() => void (frame ||= requestAnimationFrame(look)))
    watch.observe(r, { childList: true, subtree: true })
    frame = requestAnimationFrame(look)
    const instead = setTimeout(() => (setRow(null), reopen(row, false)), ROW_MS)
    return () => (watch.disconnect(), clearTimeout(instead), cancelAnimationFrame(frame))
  }, [row, reopen])
  const waiting = usePendingAsk()
  useEffect(() => {
    const d = waiting && askDock.claim(here)
    if (d) reopen(d)
  }, [waiting, here, reopen])

  // The source stays marked while its panel is open: the highlight, or the row.
  const current = open ? entries[open] : null
  useEffect(() => {
    if (!current) return
    if (current.t.range?.startContainer.isConnected) mark(current.t.range)
    else if (current.block) current.block.dataset.asking = ''
    return () => (mark(null), void (current.block && delete current.block.dataset.asking))
  }, [current])
  // Reopened before the page drew its source (another card or tab): placed beside it as soon as it shows.
  const unplaced = current && !current.block ? open : null
  useEffect(() => {
    const r = root.current
    if (!r || !unplaced) return
    let frame = 0
    let asked = false
    const look = () => {
      frame = 0
      const e = latest.current[unplaced]
      if (!e || e.block || !drawn(e.place)) return
      const from = sourceIn(r, unplaced, e.t)
      // A decision or a piece of evidence folded away: unfolded, as any link to it does.
      if (!from && !asked && unplaced.includes('/')) (asked = true, setFocus(e.t.task, unplaced.slice(unplaced.indexOf('/') + 1)))
      if (!from) return
      const block = blockOf(from, r)
      block.scrollIntoView({ block: 'center' })
      setEntries((x) => (x[unplaced] ? { ...x, [unplaced]: { ...x[unplaced], from, block } } : x))
    }
    const watch = new MutationObserver(() => void (frame ||= requestAnimationFrame(look)))
    watch.observe(r, { childList: true, subtree: true, characterData: true })
    const enough = setTimeout(() => watch.disconnect(), PLACE_MS)
    look()
    return () => (watch.disconnect(), clearTimeout(enough), cancelAnimationFrame(frame))
  }, [unplaced])

  // Ask about words in `el`: a decision, evidence or finding row answers in its own thread (the row's view opens it);
  // anything else is a passage thread.
  const askAbout = useCallback((el: Element, text: string, o: { where?: string; at?: Element; source?: string; range?: Range; change?: boolean } = {}) => {
    const r = root.current
    if (!r || !r.contains(el)) return false
    setPill(null)
    const where = o.where ?? partOf(el, place)
    const row = el.closest<HTMLElement>('[data-ask-row], [data-testid="finding"], [data-testid="pick"]')
    if (row && r.contains(row)) {
      row.dispatchEvent(new CustomEvent('flow-ask', { bubbles: true, detail: { text } }))
      return true
    }
    if (!task) return false
    const about = behaviourAt(el)
    const key = about ? passageKey(`behaviour ${about.id}`, '') : passageKey(where, text)
    openAt(el, { key, task, quote: { text, where, about, item: null }, preface: passagePreface(where, text), range: o.range, source: o.source, change: o.change }, o.at)
    return true
  }, [place, task, openAt])
  // Ask about the highlight.
  const askSelection = useCallback((as: 'ask' | 'comment' | 'change') => {
    const r = root.current
    const s = r && selectionIn(r)
    if (!r || !s) return false
    window.getSelection()?.removeAllRanges()
    setPill(null)
    if (as === 'comment') return setComment({ text: s.text, where: partOf(s.el, place) }), true
    return askAbout(s.el, s.text, { range: s.range, change: as === 'change' })
  }, [place, askAbout])

  // The pill follows a highlight made with the mouse; `a` asks about the highlight from the keyboard (⌘. is the
  // dock's, AskDock.tsx).
  useEffect(() => {
    const r = root.current
    if (!r) return
    const up = () => requestAnimationFrame(() => {
      const s = selectionIn(r)
      if (!s || (!task && !s.el.closest('[data-ask-row]'))) return setPill(null)
      setPill({ ...pillAt(s.range.getBoundingClientRect(), r), row: Boolean(s.el.closest(ROW)) })
    })
    const clear = () => !window.getSelection()?.toString().trim() && setPill(null)
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'a' || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return
      const t = e.target as HTMLElement
      if (t.closest?.('input, textarea, select, [contenteditable=true]')) return
      if (askSelection('ask')) (e.preventDefault(), e.stopPropagation())
    }
    r.addEventListener('mouseup', up)
    document.addEventListener('selectionchange', clear)
    document.addEventListener('keydown', key, true)
    return () => (r.removeEventListener('mouseup', up), document.removeEventListener('selectionchange', clear), document.removeEventListener('keydown', key, true))
  }, [task, askSelection])

  const raise = useMemo(() => (kind === 'review' && task ? (q: Quote) => (setPill(null), setComment(q)) : undefined), [kind, task])
  const ctx = useMemo<InlineCtx>(() => ({ open: openAt, current: open, close, askAbout, raise, change, source, here }), [openAt, open, close, askAbout, raise, change, source, here])

  return (
    <Ctx.Provider value={ctx}>
      <div ref={root} className={cn('inline-asks relative', className)} data-testid="inline-asks">
        {children}
        {pill && <AskToolbar at={pill} onAsk={() => askSelection('ask')}
          // A decision's or a finding's row is answered on the row itself.
          onChange={change && !pill.row ? () => askSelection('change') : undefined} onRaise={raise && (() => askSelection('comment'))} />}
        {task && <Markers root={root} task={task} place={place} passages={passages} threads={threads} open={open} onOpen={openAt} />}
      </div>
      {current && createPortal(
        <Panel key={open!} entry={current} session={current.t.session ?? session} mode={mode} area={area} pin={pin}
          onMinimize={() => minimize()} onClose={() => close(open!)} onPin={() => setPinned((p) => !p)} onSaid={() => said(open!)}
          onSeen={(answers) => void read.current.set(open!, answers)} />,
        document.body
      )}
      {comment && task && <CommentSheet key={comment.text} task={task} quote={comment} onClose={() => setComment(null)} />}
    </Ctx.Provider>
  )
}

/** The rows that answer in a thread of their own (askAbout). */
const ROW = '[data-ask-row], [data-testid="finding"], [data-testid="pick"]'

/**
 * The small bar over a highlight, or over a diagram's part clicked in its full-size view: Ask, and beside it Change on
 * the person's own change, or on a review Raise as finding. `at` is the middle of the top of what it is about, in its positioned parent; `below` puts it under a
 * `at` that is the middle of the bottom instead, when there is no room above.
 */
export function AskToolbar({ at, below, onAsk, onChange, onRaise }: { at: { x: number; y: number }; below?: boolean; onAsk: () => void; onChange?: () => void; onRaise?: () => void }) {
  return (
    <Pill at={at} below={below} testid="selection-ask">
      <Button variant="ghost" size="sm" onClick={onAsk} title="Ask about this (a)"><MessageSquare />Ask</Button>
      {onChange && <Button variant="ghost" size="sm" onClick={onChange} title="Change this" data-testid="change-selection"><PencilLine />Change</Button>}
      {onRaise && <Button variant="ghost" size="sm" onClick={onRaise} data-testid="raise-finding"><MessageSquarePlus />Raise as finding</Button>}
    </Pill>
  )
}

/** The least the floating panel is given: its quote, the suggested questions or the end of the thread, and the whole box. */
const MIN_HEIGHT = 300

/**
 * Where the floating panel goes, always on screen and at most 60% of the window high, never so short that its box is
 * cut: beside a passage when the card has room to its right; else below its source, or above it; and when neither side
 * has room for the box, over the source, on the side with more room (qa: ask-panel-clipped-input.png).
 */
function place(anchor: DOMRect | null, area: DOMRect): CSSProperties {
  const vh = window.innerHeight
  const floor = area.top + 8
  const ceil = Math.min(vh, area.bottom) - 12
  const room = Math.max(0, ceil - floor)
  const least = Math.min(MIN_HEIGHT, room)
  const most = Math.min(room, Math.max(least, Math.round(vh * 0.6)))
  const a = anchor && anchor.height + anchor.width > 0 ? anchor : new DOMRect(area.right - WIDTH - 16, area.top + 48, WIDTH, 0)
  const left = Math.min(Math.max(a.left, area.left + 12), area.right - WIDTH - 12)
  if (area.right - a.right >= WIDTH + 28) {
    const top = Math.min(Math.max(a.top, floor), ceil - least)
    return { left: a.right + 16, top, maxHeight: Math.min(most, ceil - top) }
  }
  // A source partly scrolled out of view: the panel starts at the edge of the card instead.
  const under = Math.max(a.bottom + 8, floor)
  const over = Math.min(a.top - 8, ceil)
  const below = ceil - under
  const above = over - floor
  if (below >= Math.min(most, 320) || (below >= least && below >= above)) return { left, top: under, maxHeight: Math.min(most, below) }
  if (above >= least) return { left, bottom: vh - over, maxHeight: Math.min(most, above) }
  if (below >= above) return { left, bottom: vh - ceil, maxHeight: most }
  return { left, top: floor, maxHeight: most }
}

/** The thread: a raised panel over the page, anchored to its source, following it as the page scrolls. */
function Panel({ entry, session, mode, area, pin, onMinimize: toDock, onClose, onPin, onSaid, onSeen }: {
  entry: Entry
  session: 'plan' | 'discuss'
  mode: Mode
  area: DOMRect
  /** Its width while pinned. */
  pin: Sizing
  onMinimize: () => void
  onClose: () => void
  onPin: () => void
  /** The change it was opened for was said. */
  onSaid: () => void
  /** The person has seen this many of Flow's answers in it. */
  onSeen: (answers: number) => void
}) {
  const { t, block } = entry
  const chat = t.conversation?.session ?? `thread:${t.key}`
  // What the person sees of it, while the window has the keyboard: an answer that comes meanwhile at once; one that
  // came before they were back, once they have been for a moment, or as they minimize it.
  const snap = useChatSession(t.task, chat)
  const answers = useMemo(() => answersIn(toChat(snap.lines)), [snap.lines])
  const see = () => void (snap.loaded && document.hasFocus() && onSeen(answers))
  const seen = useRef(see)
  seen.current = see
  useEffect(() => seen.current(), [snap.loaded, answers])
  useEffect(() => {
    let back: ReturnType<typeof setTimeout> | undefined
    const focused = () => (clearTimeout(back), (back = setTimeout(() => seen.current(), SEEN_MS)))
    window.addEventListener('focus', focused)
    return () => (window.removeEventListener('focus', focused), clearTimeout(back))
  }, [])
  const onMinimize = () => (see(), toDock())
  // A row drawn again (answered and folded, or opened to change) is the same source: found again by its entity.
  const again = () => {
    const id = t.key.includes('/') ? t.key.slice(t.key.indexOf('/') + 1) : t.key
    return [...document.querySelectorAll<HTMLElement>(`[data-ask-row="${CSS.escape(id)}"], [data-entity="${CSS.escape(id)}"]`)].find((el) => !el.closest('[data-inline-ask]')) ?? null
  }
  const anchor = () => (t.range?.startContainer.isConnected && t.range.getBoundingClientRect().width ? t.range.getBoundingClientRect()
    : block?.isConnected ? block.getBoundingClientRect() : block ? again()?.getBoundingClientRect() ?? null : null)
  const [, bump] = useState(0)
  useLayoutEffect(() => {
    let frame = 0
    const again = () => void (frame ||= requestAnimationFrame(() => ((frame = 0), bump((n) => n + 1))))
    window.addEventListener('scroll', again, true)
    window.addEventListener('resize', again)
    // Its source grows while it is open (a change proposed here says so under the row): the panel makes room, never covers it.
    const grows = block ? new ResizeObserver(again) : null
    if (block) grows!.observe(block)
    return () => (window.removeEventListener('scroll', again, true), window.removeEventListener('resize', again), grows?.disconnect(), cancelAnimationFrame(frame))
  }, [block])
  // Esc minimizes, from anywhere on the card; inside the panel it never reaches the chat (which would stop a turn).
  useEscape(() => void onMinimize(), true)
  const slots = useBehaviourSlots()
  const about = { task: t.task, session, thread: t.key, quote: t.quote, kind: 'ask' as const, about: t.quote.about ?? null }
  const slotEnd = slots.conversationEnd?.(about)
  const end = t.conversation ? t.conversation.end : slotEnd
  // Opened by Change: the first thing said here is the change, and once an offer waits, saying more adjusts it.
  const changing = Boolean(t.change)
  const box = useRef<HTMLDivElement>(null)
  // `t` is new each time it is opened: Change pressed again, with the panel already there, is ready to type in too.
  useEffect(() => {
    if (t.change) box.current?.querySelector('textarea')?.focus({ preventScroll: true })
  }, [t])
  const say = (text: string, files: Parameters<typeof sendTurn>[3]) => {
    onSaid()
    void sendTurn(t.task, chat, (t.preface && !sessionLines(t.task, chat).length ? t.preface : '') + changeMessage(text), files)
  }
  const offered = useOffer(t.task, t.conversation ? null : t.key)?.change.state === 'open'
  const style: CSSProperties = mode === 'sheet'
    // Over the card's foot, never over what sits below it (the terminals, the dock of conversations).
    ? { left: area.left, width: area.width, bottom: Math.max(0, window.innerHeight - area.bottom), maxHeight: Math.round(window.innerHeight * 0.6) }
    : mode === 'pinned'
      ? { right: Math.max(12, window.innerWidth - area.right + 12), top: area.top + 12, bottom: Math.max(12, window.innerHeight - area.bottom + 12), width: pin.size }
      : { ...place(anchor(), area), width: WIDTH }
  return (
    <div role="dialog" aria-label={t.conversation?.label ?? (changing ? 'Change this' : 'Ask about this')} data-testid="inline-ask" data-thread={t.key} data-mode={mode} data-inline-ask="" style={style}
      // Its own keys only: a picture or a diagram opened from it, over it, sends its keys through here too, and Esc is that one's first.
      onKeyDownCapture={(e) => e.key === 'Escape' && !e.nativeEvent.isComposing && e.currentTarget.contains(e.target as Node) && (e.preventDefault(), e.stopPropagation(), onMinimize())}
      className={cn('fixed z-30 flex flex-col overflow-hidden border border-border bg-surface-raised shadow-[var(--shadow-raised)]',
        mode === 'sheet' ? 'rounded-t-[var(--radius)] border-b-0' : 'rounded-[var(--radius)]')}>
      {/* Inside the panel, which clips what is past its edge: its line is on the edge all the same. */}
      {mode === 'pinned' && <SizeHandle {...pin} edge="left" label="Resize the panel" testid="ask-pin-resize" className="left-0 [&>span]:left-0 [&>span]:translate-x-0" />}
      <div className="flex flex-none items-start gap-1.5 border-b border-border py-2 pr-2 pl-3">
        <div className="min-w-0 flex-1">
          {changing && <div className="mb-1 text-[13px] font-medium text-text" data-testid="inline-change">Change this</div>}
          {t.conversation?.title && <div className="mb-1 truncate text-[13px] font-medium text-text" data-testid="inline-title" title={t.conversation.title}>{t.conversation.title}</div>}
          {t.source && <div className="mb-1 truncate text-[11px] text-faint" data-testid="inline-source" title={t.source}>{t.source}</div>}
          <blockquote className="m-0 border-l-2 border-[var(--running)] pl-2.5 text-[12px] leading-[18px] text-muted [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2] overflow-hidden"
            data-testid="inline-quote" title={t.quote.where}>
            {plain(t.quote.text)}
          </blockquote>
        </div>
        {mode !== 'sheet' && area.width >= PIN_MIN && (
          <HeadButton label={mode === 'pinned' ? 'Unpin from the side' : 'Pin to the side'} onClick={onPin} testid="ask-pin" on={mode === 'pinned'}><PanelRight /></HeadButton>
        )}
        <HeadButton label="Minimize (Esc)" onClick={onMinimize} testid="ask-minimize"><Minus /></HeadButton>
        <HeadButton label="Close" onClick={onClose} testid="inline-close"><X /></HeadButton>
      </div>
      <div ref={box} className={cn('flex min-h-0 flex-1 flex-col [&_.convo]:min-h-0',
        mode === 'pinned' ? '[&_.convo]:h-full [&_[role=log]]:justify-end' : '[&_.convo]:h-auto')}>
        <Chat task={t.task} session={chat} empty="" compact flush autoFocus preface={t.preface} suggestions={changing ? NO_SUGGESTIONS : t.suggestions ?? PASSAGE_SUGGESTIONS}
          onSend={changing ? say : undefined} placeholder={changing ? CHANGE_THIS : offered ? CHANGE_ADJUST : undefined}
          className="border-0 bg-transparent px-2 pt-2 pb-1" atEnd={t.conversation ? undefined : slots.conversationOffer?.(about)} aboveComposer={end ? <div className="pb-2 empty:hidden" data-slot="conversation-end">{end}</div> : undefined} />
      </div>
    </div>
  )
}

function HeadButton({ label, onClick, testid, on, children }: { label: string; onClick: () => void; testid: string; on?: boolean; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} data-testid={testid} aria-pressed={on}
      className={cn('inline-flex size-6 flex-none cursor-pointer items-center justify-center rounded-md text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5',
        on && 'bg-hover text-text')}>
      {children}
    </button>
  )
}

const NO_SUGGESTIONS: string[] = []
const PASSAGE_SUGGESTIONS = ['What does this mean?', 'Why is it this way?', 'Is this right?']

/** A small marker in the margin beside each passage whose thread has replies, found again by its words; a click
 * reopens it. It sits over the margin, so nothing on the page moves. */
function Markers({ root, task, place, passages, threads, open, onOpen }: {
  root: React.RefObject<HTMLDivElement | null>
  task: string
  place: string
  passages?: Record<string, string>
  threads?: Record<string, number>
  open: string | null
  onOpen: (from: Element, t: InlineTarget) => void
}) {
  const { displayText } = useDisplay()
  const wanted = useMemo(() => Object.entries(passages ?? {}).flatMap(([key, first]) => {
    const p = passageOf(first)
    return p && key !== open ? [{ key, ...p, n: threads?.[key] ?? 1 }] : []
  }), [passages, threads, open])
  // A change asked of a highlighted passage has no row to say so: its marker does.
  const changed = useCardChanges(task)
  const [found, setFound] = useState<{ key: string; el: Element; where: string; text: string; n: number; x: number; y: number }[]>([])
  useEffect(() => {
    const r = root.current
    if (!r || !wanted.length) return setFound([])
    let frame = 0
    const look = () => {
      frame = 0
      const at = r.getBoundingClientRect()
      const next = wanted.flatMap((w) => {
        const el = findText(r, w.text)
        if (!el) return []
        const b = blockOf(el, r).getBoundingClientRect()
        return [{ ...w, el, x: Math.round(b.left - at.left), y: Math.round(b.top - at.top) }]
      })
      setFound((was) => (was.length === next.length && was.every((x, i) => x.key === next[i].key && x.el === next[i].el && x.x === next[i].x && x.y === next[i].y) ? was : next))
    }
    look()
    // The tab's content comes and goes (a fold opens, the status redraws): look again, ignoring the markers themselves.
    const watch = new MutationObserver((records) => {
      if (records.every((m) => (m.target as Element).closest?.('[data-inline-ask]'))) return
      if (!frame) frame = requestAnimationFrame(look)
    })
    watch.observe(r, { childList: true, subtree: true, characterData: true })
    const sized = new ResizeObserver(() => void (frame ||= requestAnimationFrame(look)))
    sized.observe(r)
    return () => {
      watch.disconnect()
      sized.disconnect()
      if (frame) cancelAnimationFrame(frame)
    }
  }, [root, wanted])
  if (!found.length) return null
  return (
    <div data-inline-ask="">
      {found.map((f) => {
        const l = changed?.get(f.key)?.at(-1)
        const says = l ? `${l.lead}: ${displayText(l.summary)}` : repliesLine(f.n)
        return (
        <button key={f.key} type="button" data-testid="passage-marker" data-change={l?.state} aria-label={says} title={`${says}${l ? '' : ': reopen'}`}
          onClick={() => onOpen(f.el, { key: f.key, task, quote: { text: f.text, where: f.where || place, about: behaviourAt(f.el), item: null } })}
          className="absolute z-10 inline-flex h-5 -translate-x-full cursor-pointer items-center gap-0.5 rounded-full bg-surface-2 px-1.5 text-[11px] font-medium tabular-nums text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3"
          style={{ left: f.x - 4, top: f.y }}>
          {l ? <PencilLine aria-hidden /> : <MessageSquare aria-hidden />}{f.n}
        </button>
        )
      })}
    </div>
  )
}

/** Where a thread's source is on the page now: its row, else the first words it quotes; null when it is not drawn here. */
function sourceIn(root: HTMLElement, key: string, t: SavedAsk): Element | null {
  const id = key.includes('/') ? key.slice(key.indexOf('/') + 1) : null
  return (id && root.querySelector(`[data-ask-row="${CSS.escape(id)}"], [data-ask-row="${CSS.escape(key)}"]`)) || findText(root, t.quote.text)
}

/** The element whose text holds the passage's first words, outside any thread or marker. */
function findText(root: HTMLElement, text: string): Element | null {
  const words = text.replace(/\s+/g, ' ').trim().slice(0, 60)
  if (!words) return null
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest('[data-inline-ask], [data-testid="selection-ask"]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  })
  const head = words.slice(0, 24)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (!n.textContent?.replace(/\s+/g, ' ').includes(head)) continue
    // The passage may run on past this text node; the block holding it must have it all.
    const el = n.parentElement!
    const block = blockOf(el, root)
    if ((block.textContent ?? '').replace(/\s+/g, ' ').includes(words)) return el
  }
  return null
}
