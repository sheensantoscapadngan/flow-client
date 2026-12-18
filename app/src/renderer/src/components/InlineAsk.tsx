// Ask about anything on a card (design.md section 19): highlight text on any tab (Behaviour, Decisions, Evidence,
// How it's built, the PR) and an "Ask" pill appears (and "Raise as finding" on a review); `a` does the same, as does Ask on a row.
// The thread opens in a floating panel anchored beside or below its source, over the page: nothing on the page moves.
// The source stays marked while it is open. Esc (or –) minimizes it to a dock at the card's bottom right, as a chip
// with its words and a dot when Claude answered meanwhile; the chip, the row's "n replies", or ⌘. reopens it. One
// panel is open at a time; opening another minimizes the first. The pin keeps it on the card's right edge; a narrow
// card gets a bottom sheet. A decision, piece of evidence or finding answers in its own thread (its row opens it); a
// behaviour row has one thread for the row; any other passage has its own, by where it is and its words, and a small
// marker in the margin beside it once it has replies. The thread is the card's agent with the card in view (flow's
// thread turns), ending in the conversation's end slot.
import { MessageSquare, MessageSquarePlus, Minus, PanelRight, X } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { plain, type BehaviourRef, type RowKind } from '../../../shared/behaviour'
import { passageKey, passageOf, passagePreface, repliesLine } from '../../../shared/record'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { useEscape } from '../ui/escape'
import { useMenu } from '../ui/menu'
import { TopBarSlot } from '../ui/page'
import { Chat, useChatSession } from './Chat'
import { CommentSheet } from './behaviour/Side'
import { useBehaviourSlots } from './behaviour/slots'
import type { Quote } from './behaviour/context'
import { keys } from '../os'
import { askHosts } from './ask-hosts'

/** One thread to open: its key (a record uid, a finding's key, `ask:<hash>`), the card it belongs to, what it quotes. */
export interface InlineTarget {
  key: string
  task: string
  quote: Quote
  suggestions?: string[]
  /** A passage thread's first message starts with the passage quoted. */
  preface?: string
  /** The highlight, kept marked while the thread is open. */
  range?: Range | null
  /** Its card's own conversation, when it is not this view's (a Record page row). */
  session?: 'plan' | 'discuss'
  /**
   * A conversation of its own rather than a thread about something on the page (Repair with Claude on This Mac): its
   * session, and what sits above its box in place of the record's end slot. `title` heads the panel, over the quote
   * (Fix it with Flow's "Fixing: the app didn't start").
   */
  conversation?: { session: string; label: string; end?: ReactNode; title?: string }
  /** Closing the panel (×, not minimizing) ends it: Repair with Claude checks the machine again. */
  onClose?: () => void
  /** A line over the quote saying where it is from, when the page does not show it beside the panel (a diagram's part). */
  source?: string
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
   * False when the card cannot ask about it.
   */
  askAbout: (from: Element, text: string, o?: { where?: string; at?: Element; source?: string; range?: Range }) => boolean
  /** On a review, raises `q` as a finding of the reviewer's own, in the sheet a highlight's Raise as finding opens. */
  raise?: (q: Quote) => void
}

const Ctx = createContext<InlineCtx | null>(null)

/** The card's inline threads, when the view sits on a card (or the Record page); null elsewhere. */
export const useInlineAsk = () => useContext(Ctx)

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

/** The card's scroll area (App's `.content`), which the panel, the sheet and the dock sit over. */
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
/** Pinned, the panel takes the card's right side and the page makes room for it; below this width there is not room
 * for both, so the panel floats. */
const PIN_MIN = 860
const pinWidth = (area: DOMRect) => Math.min(WIDTH, Math.max(360, Math.round(area.width * 0.4)))

type Mode = 'float' | 'pinned' | 'sheet'

interface Entry {
  t: InlineTarget
  block: HTMLElement
  from: Element
}

export function InlineAsk({ task, kind, session, place, passages, threads, className, children }: {
  /** The card's task; none on the Record page, where only the rows (each with its card) can be asked about. */
  task: string | null
  kind: 'build' | 'review'
  /** The card's own conversation: what a thread's end slot records a decision against. */
  session: 'plan' | 'discuss'
  /** The tab, for a passage outside any Behaviour part ("Evidence", "Pull request"). */
  place: string
  /** The card's passage threads and their first messages (status `passages`), for the markers. */
  passages?: Record<string, string>
  threads?: Record<string, number>
  className?: string
  children: ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  const [entries, setEntries] = useState<Record<string, Entry>>({})
  const [open, setOpen] = useState<string | null>(null)
  // Minimized threads, oldest first; the last is what ⌘. reopens.
  const [dock, setDock] = useState<string[]>([])
  const [pinned, setPinned] = useState(false)
  const [pill, setPill] = useState<{ x: number; y: number } | null>(null)
  const [comment, setComment] = useState<Quote | null>(null)
  const area = useArea(root)
  const mode: Mode = area.width < NARROW ? 'sheet' : pinned && area.width >= PIN_MIN ? 'pinned' : 'float'
  const now = useRef<string | null>(null)
  now.current = open
  // The threads as they are now, for a close called from a callback made before its thread was opened (Fix it with
  // Flow's Try again is made in the same click that opens its panel): `entries` there is from an earlier render.
  const latest = useRef(entries)
  latest.current = entries
  // ⌘. is one host's on a page with two (ask-hosts.ts): the one that minimized a thread last.
  const [me] = useState(() => ({}))
  const docked = useRef(0)
  useEffect(() => {
    if (dock.length > docked.current) askHosts.docked(me)
    else if (!dock.length) askHosts.empty(me)
    docked.current = dock.length
  }, [dock, me])
  useEffect(() => () => askHosts.empty(me), [me])
  // Pinned, the page moves over so the panel never covers what it is about (nothing floats over text).
  const push = open && mode === 'pinned' ? pinWidth(area) + 24 : 0
  useLayoutEffect(() => {
    const el = root.current?.closest<HTMLElement>('.content')
    if (!el || !push) return
    el.style.paddingRight = `${push}px`
    return () => void (el.style.paddingRight = '')
  }, [push])

  // Opening one puts the one open before in the dock: one panel at a time.
  const openAt = useCallback((el: Element, t: InlineTarget, at?: Element) => {
    const r = root.current
    if (!r) return
    const block = (at as HTMLElement | undefined) ?? blockOf(el, r)
    setPill(null)
    setEntries((e) => ({ ...e, [t.key]: { t: { ...e[t.key]?.t, ...t, range: t.range ?? null }, block, from: el } }))
    const was = now.current
    setDock((d) => [...d.filter((k) => k !== t.key && k !== was), ...(was && was !== t.key ? [was] : [])])
    setOpen(t.key)
  }, [])
  /** Focus back on the row the thread came from, so `a` and `j`/`k` carry on. */
  const refocus = (k: string | null) => {
    const back = k ? latest.current[k]?.from.closest<HTMLElement>('[data-ask-row], [data-testid="finding"]') : null
    if (back?.isConnected) requestAnimationFrame(() => back.focus({ preventScroll: true }))
  }
  const minimize = useCallback(() => {
    const k = now.current
    if (!k) return
    setDock((d) => [...d.filter((x) => x !== k), k])
    setOpen(null)
    refocus(k)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries])
  const close = useCallback((k: string) => {
    latest.current[k]?.t.onClose?.()
    setDock((d) => d.filter((x) => x !== k))
    if (now.current === k) (setOpen(null), refocus(k))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // A chip (or ⌘.) reopens its thread at its source, brought into view; a source no longer on the page (another tab)
  // is looked for again, and without one the panel opens at the card's top right.
  const reopen = useCallback((k: string) => {
    const e = entries[k]
    const r = root.current
    if (!e || !r) return
    const id = k.includes('/') ? k.slice(k.indexOf('/') + 1) : null
    const from = e.from.isConnected ? e.from
      : (id && r.querySelector(`[data-ask-row="${CSS.escape(id)}"], [data-ask-row="${CSS.escape(k)}"]`)) || findText(r, e.t.quote.text) || r
    if (from !== r) blockOf(from, r).scrollIntoView({ block: 'center' })
    openAt(from, { ...e.t, range: e.t.range?.startContainer.isConnected ? e.t.range : null })
  }, [entries, openAt])

  // The source stays marked while its panel is open: the highlight, or the row.
  const current = open ? entries[open] : null
  useEffect(() => {
    if (!current) return
    if (current.t.range?.startContainer.isConnected) mark(current.t.range)
    else current.block.dataset.asking = ''
    return () => (mark(null), void delete current.block.dataset.asking)
  }, [current])

  // Ask about words in `el`: a decision, evidence or finding row answers in its own thread (the row's view opens it);
  // anything else is a passage thread.
  const askAbout = useCallback((el: Element, text: string, o: { where?: string; at?: Element; source?: string; range?: Range } = {}) => {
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
    openAt(el, { key, task, quote: { text, where, about, item: null }, preface: passagePreface(where, text), range: o.range, source: o.source }, o.at)
    return true
  }, [place, task, openAt])
  // Ask about the highlight.
  const askSelection = useCallback((as: 'ask' | 'comment') => {
    const r = root.current
    const s = r && selectionIn(r)
    if (!r || !s) return false
    window.getSelection()?.removeAllRanges()
    setPill(null)
    if (as === 'comment') return setComment({ text: s.text, where: partOf(s.el, place) }), true
    return askAbout(s.el, s.text, { range: s.range })
  }, [place, askAbout])

  // The pill follows a highlight made with the mouse; `a` asks about the highlight from the keyboard; ⌘. reopens the
  // last thread minimized.
  const topBar = useContext(TopBarSlot)
  const last = dock[dock.length - 1]
  useEffect(() => {
    const r = root.current
    if (!r) return
    const up = () => requestAnimationFrame(() => {
      const s = selectionIn(r)
      if (!s || (!task && !s.el.closest('[data-ask-row]'))) return setPill(null)
      const box = s.range.getBoundingClientRect()
      const host = r.getBoundingClientRect()
      setPill({ x: Math.min(Math.max(box.left + box.width / 2 - host.left, 90), host.width - 90), y: box.top - host.top })
    })
    const clear = () => !window.getSelection()?.toString().trim() && setPill(null)
    const key = (e: KeyboardEvent) => {
      if (e.key === '.' && (e.metaKey || e.ctrlKey) && last) return askHosts.owns(me) ? (e.preventDefault(), reopen(last)) : undefined
      if (e.key !== 'a' || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return
      const t = e.target as HTMLElement
      if (t.closest?.('input, textarea, select, [contenteditable=true]')) return
      if (askSelection('ask')) (e.preventDefault(), e.stopPropagation())
    }
    r.addEventListener('mouseup', up)
    document.addEventListener('selectionchange', clear)
    document.addEventListener('keydown', key, true)
    return () => (r.removeEventListener('mouseup', up), document.removeEventListener('selectionchange', clear), document.removeEventListener('keydown', key, true))
  }, [task, askSelection, last, reopen, me])

  const raise = useMemo(() => (kind === 'review' && task ? (q: Quote) => (setPill(null), setComment(q)) : undefined), [kind, task])
  const ctx = useMemo<InlineCtx>(() => ({ open: openAt, current: open, close, askAbout, raise }), [openAt, open, close, askAbout, raise])

  return (
    <Ctx.Provider value={ctx}>
      <div ref={root} className={cn('inline-asks relative', className)} data-testid="inline-asks">
        {children}
        {pill && <AskToolbar at={pill} onAsk={() => askSelection('ask')} onRaise={raise && (() => askSelection('comment'))} />}
        {task && <Markers root={root} task={task} place={place} passages={passages} threads={threads} open={open} onOpen={openAt} />}
      </div>
      {current && createPortal(
        <Panel key={open!} entry={current} session={current.t.session ?? session} mode={mode} area={area}
          onMinimize={minimize} onClose={() => close(open!)} onPin={() => setPinned((p) => !p)} />,
        document.body
      )}
      {/* Minimized threads live in the top bar, never over the page: one button with their count, a list under it. */}
      {dock.length > 0 && (topBar ? createPortal(
        <Dock dock={dock} entries={entries} onOpen={reopen} onClose={close} />, topBar
      ) : createPortal(
        <div className="fixed top-1 right-3 z-30"><Dock dock={dock} entries={entries} onOpen={reopen} onClose={close} /></div>, document.body
      ))}
      {comment && task && <CommentSheet key={comment.text} task={task} quote={comment} onClose={() => setComment(null)} />}
    </Ctx.Provider>
  )
}

/**
 * The small bar over a highlight, or over a diagram's part clicked in its full-size view: Ask, and on a review Raise as
 * finding. `at` is the middle of the top of what it is about, in its positioned parent; `below` puts it under a
 * `at` that is the middle of the bottom instead, when there is no room above.
 */
export function AskToolbar({ at, below, onAsk, onRaise }: { at: { x: number; y: number }; below?: boolean; onAsk: () => void; onRaise?: () => void }) {
  return (
    <div className={cn('absolute z-20 flex -translate-x-1/2 gap-1 rounded-[10px] border border-border bg-surface-raised p-1 shadow-[var(--shadow-raised)]', !below && '-translate-y-full')}
      style={{ left: at.x, top: below ? at.y + 6 : at.y - 6 }} data-testid="selection-ask" onMouseDown={(e) => e.preventDefault()}>
      <Button variant="ghost" size="sm" onClick={onAsk} title="Ask about this (a)"><MessageSquare />Ask</Button>
      {onRaise && <Button variant="ghost" size="sm" onClick={onRaise} data-testid="raise-finding"><MessageSquarePlus />Raise as finding</Button>}
    </div>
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
function Panel({ entry, session, mode, area, onMinimize, onClose, onPin }: {
  entry: Entry
  session: 'plan' | 'discuss'
  mode: Mode
  area: DOMRect
  onMinimize: () => void
  onClose: () => void
  onPin: () => void
}) {
  const { t, block } = entry
  const anchor = () => (t.range?.startContainer.isConnected && t.range.getBoundingClientRect().width ? t.range.getBoundingClientRect() : block.isConnected ? block.getBoundingClientRect() : null)
  const [, bump] = useState(0)
  useLayoutEffect(() => {
    let frame = 0
    const again = () => void (frame ||= requestAnimationFrame(() => ((frame = 0), bump((n) => n + 1))))
    window.addEventListener('scroll', again, true)
    window.addEventListener('resize', again)
    return () => (window.removeEventListener('scroll', again, true), window.removeEventListener('resize', again), cancelAnimationFrame(frame))
  }, [])
  // Esc minimizes, from anywhere on the card; inside the panel it never reaches the chat (which would stop a turn).
  useEscape(() => void onMinimize(), true)
  const slotEnd = useBehaviourSlots().conversationEnd?.({ task: t.task, session, thread: t.key, quote: t.quote, kind: 'ask', about: t.quote.about ?? null })
  const end = t.conversation ? t.conversation.end : slotEnd
  const style: CSSProperties = mode === 'sheet'
    ? { left: area.left, width: area.width, bottom: 0, maxHeight: Math.round(window.innerHeight * 0.6) }
    : mode === 'pinned'
      ? { right: Math.max(12, window.innerWidth - area.right + 12), top: area.top + 12, bottom: Math.max(12, window.innerHeight - area.bottom + 12), width: pinWidth(area) }
      : { ...place(anchor(), area), width: WIDTH }
  return (
    <div role="dialog" aria-label={t.conversation?.label ?? 'Ask about this'} data-testid="inline-ask" data-thread={t.key} data-mode={mode} data-inline-ask="" style={style}
      onKeyDownCapture={(e) => e.key === 'Escape' && !e.nativeEvent.isComposing && (e.preventDefault(), e.stopPropagation(), onMinimize())}
      className={cn('fixed z-30 flex flex-col overflow-hidden border border-border bg-surface-raised shadow-[var(--shadow-raised)]',
        mode === 'sheet' ? 'rounded-t-[var(--radius)] border-b-0' : 'rounded-[var(--radius)]')}>
      <div className="flex flex-none items-start gap-1.5 border-b border-border py-2 pr-2 pl-3">
        <div className="min-w-0 flex-1">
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
      <div className={cn('flex min-h-0 flex-1 flex-col [&_.convo]:min-h-0',
        mode === 'pinned' ? '[&_.convo]:h-full [&_[role=log]]:justify-end' : '[&_.convo]:h-auto')}>
        <Chat task={t.task} session={t.conversation?.session ?? `thread:${t.key}`} empty="" compact chipsFirst autoFocus preface={t.preface} suggestions={t.suggestions ?? PASSAGE_SUGGESTIONS}
          className="border-0 bg-transparent px-2 pt-2 pb-1" aboveComposer={end ? <div className="pb-2 empty:hidden" data-slot="conversation-end">{end}</div> : undefined} />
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

/** The top bar's conversations button: how many threads are minimized, a dot when one has a new reply, and the list. */
function Dock({ dock, entries, onOpen, onClose }: { dock: string[]; entries: Record<string, Entry>; onOpen: (k: string) => void; onClose: (k: string) => void }) {
  const m = useMenu()
  const [unread, setUnread] = useState<Set<string>>(new Set())
  const mark = useCallback((k: string, on: boolean) => setUnread((u) => (u.has(k) === on ? u : (on ? new Set(u).add(k) : new Set([...u].filter((x) => x !== k))))), [])
  const shown = dock.filter((k) => entries[k])
  return (
    <div {...m.menu} className="relative flex-none [-webkit-app-region:no-drag]" data-testid="ask-dock" data-inline-ask="">
      <Button variant="ghost" size="sm" aria-expanded={m.open} aria-haspopup="menu" onClick={m.toggle} data-testid="ask-dock-button"
        title={`${shown.length} minimized ${shown.length === 1 ? 'conversation' : 'conversations'} (${keys('⌘.')} reopens the last)`}>
        <MessageSquare />
        <span className="tabular-nums">{shown.length}</span>
        {unread.size > 0 && <span className="size-2 flex-none rounded-full bg-[var(--running)]" aria-label="New reply" data-testid="ask-dock-unread" />}
      </Button>
      {/* Kept mounted while closed, so each thread keeps watching for a reply. */}
      <div role="menu" hidden={!m.open}
        className="absolute top-full right-0 z-40 mt-1 flex w-[320px] flex-col gap-0.5 rounded-[10px] border border-border bg-surface-raised p-1 shadow-[var(--shadow-raised)]">
        {shown.map((k) => (
          <Chip key={k} k={k} e={entries[k]} onUnread={mark}
            onOpen={() => (m.setOpen(false), onOpen(k))} onClose={() => onClose(k)} />
        ))}
      </div>
    </div>
  )
}

/** A minimized thread in the dock: its words, and a dot once Claude has said something since it was minimized. */
function Chip({ k, e, onOpen, onClose, onUnread }: { k: string; e: Entry; onOpen: () => void; onClose: () => void; onUnread: (k: string, on: boolean) => void }) {
  const snap = useChatSession(e.t.task, e.t.conversation?.session ?? `thread:${k}`)
  const [seen] = useState(() => snap.lines.length)
  const unread = !snap.running && snap.lines.length > seen
  useEffect(() => {
    onUnread(k, unread)
    return () => onUnread(k, false)
  }, [k, unread, onUnread])
  return (
    <div className="flex h-8 min-w-0 items-center rounded-md pr-1 hover:bg-hover" data-testid="ask-dock-chip" data-thread={k}>
      <button type="button" role="menuitem" onClick={onOpen} title={`Reopen: ${plain(e.t.quote.text)}`}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md py-1 pr-1 pl-2 text-left text-[12px] text-text outline-none focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5 [&_svg]:flex-none [&_svg]:text-muted">
        <MessageSquare aria-hidden />
        <span className="min-w-0 truncate">{plain(e.t.quote.text).replace(/\s+/g, ' ')}</span>
        {unread && <span className="size-2 flex-none rounded-full bg-[var(--running)]" aria-label="New reply" data-testid="ask-unread" />}
      </button>
      <button type="button" aria-label="Close" title="Close" onClick={onClose} data-testid="ask-dock-close"
        className="inline-flex size-6 flex-none cursor-pointer items-center justify-center rounded-full text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3">
        <X aria-hidden />
      </button>
    </div>
  )
}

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
  const wanted = useMemo(() => Object.entries(passages ?? {}).flatMap(([key, first]) => {
    const p = passageOf(first)
    return p && key !== open ? [{ key, ...p, n: threads?.[key] ?? 1 }] : []
  }), [passages, threads, open])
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
      {found.map((f) => (
        <button key={f.key} type="button" data-testid="passage-marker" aria-label={repliesLine(f.n)} title={`${repliesLine(f.n)}: reopen`}
          onClick={() => onOpen(f.el, { key: f.key, task, quote: { text: f.text, where: f.where || place, about: behaviourAt(f.el), item: null } })}
          className="absolute z-10 inline-flex h-5 -translate-x-full cursor-pointer items-center gap-0.5 rounded-full bg-surface-2 px-1.5 text-[11px] font-medium tabular-nums text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3"
          style={{ left: f.x - 4, top: f.y }}>
          <MessageSquare aria-hidden />{f.n}
        </button>
      ))}
    </div>
  )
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
