// ⌘F (design.md section 43). On a change or a review, the bar searches the whole card: every tab's rows, folded ones
// included, and every chat, closed ones and Earlier discussion too; its results are grouped by where they are, each
// with a snippet, and going to one opens its tab or chat, unfolds its row, scrolls to it and marks the words. Anywhere
// else it is Chromium's own find in the window (findInPage). The same bar for both: the words, a count, ↑ and ↓
// (Enter and Shift+Enter), Esc to close.
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { cardDocs, findIn, groupHits, normalQuery, samePlace, chatTurns, type CardFindInput, type FindChat, type FindHit, type FindPlace } from '../../../shared/search'
import { EARLIER_CHAT, type StripChat } from '../../../shared/chats'
import { clearMarks, closeFind, doneWant, mark, publishFinder, rangesIn, reveal, useFind, type CardFinder } from '../find'
import { cn } from '../ui/cn'
import { useEscape } from '../ui/escape'
import { chatLines } from './Chat'
import { askChapter } from './behaviour/DetailsByArea'
import type { RecordView } from './record/store'

/** How long typing settles before the card's words are matched again: results follow within about a tenth of a second. */
const SETTLE_MS = 60

// ------------------------------------------------------------------------------------------------ a card's words

/** A card's chats as the find bar reads them: each one's turns, read once in the background while the bar is open. */
function useChatWords(task: string, entries: StripChat[], closed: Set<string>, on: boolean): FindChat[] {
  const [read, setRead] = useState<Map<string, FindChat['turns']>>(new Map())
  const key = entries.map((e) => `${e.id}\u0000${e.session}`).join('\n')
  useEffect(() => {
    if (!on) return
    let live = true
    for (const e of entries) {
      void chatLines(task, e.session).then((lines) => {
        if (live) setRead((m) => new Map(m).set(e.id, chatTurns(lines, e.id === EARLIER_CHAT)))
      })
    }
    return () => void (live = false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task, key, on])
  return useMemo(() => entries.map((e) => ({ id: e.id, title: e.title, closed: closed.has(e.id), turns: read.get(e.id) ?? null })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, read, closed])
}

/**
 * What a card offers ⌘F while it is shown: its words (cardDocs) and how to go to a place: `open` a tab at a row (the
 * card's openView; with no row, the tab), `toChat` the Chat tab at a chat.
 */
export function useCardFind({ task, input, chats, open, toChat }: {
  task: string
  input: Omit<CardFindInput, 'chats'> | null
  /** The card's chats as its strip lists them, open and closed. */
  chats: { open: StripChat[]; closed: StripChat[] }
  open: (view: RecordView, id?: string | null) => void
  toChat: (id: string) => void
}) {
  const { open: on } = useFind()
  const entries = useMemo(() => [...chats.open, ...chats.closed], [chats.open, chats.closed])
  const closed = useMemo(() => new Set(chats.closed.map((c) => c.id)), [chats.closed])
  const words = useChatWords(task, entries, closed, on)
  const docs = useMemo(() => (input && on ? cardDocs({ ...input, chats: words }) : []), [input, words, on])
  const loading = on && words.some((c) => c.turns === null) ? 'Searching chats…' : null
  const go = useRef<CardFinder['go']>(() => null)
  go.current = (place: FindPlace) => {
    if (place.tab === 'conversation') {
      if (place.chat) toChat(place.chat)
      const e = entries.find((x) => x.id === place.chat)
      return e ? `[data-testid="chat"][data-session="${CSS.escape(e.session)}"]` : '[data-testid="chat"]'
    }
    if (place.chapter) askChapter(task, place.chapter)
    open(place.tab, place.entity ?? null)
    return null
  }
  useEffect(() => {
    if (input) publishFinder({ task, docs, loading, go: (p) => go.current(p) })
  }, [task, docs, loading, input])
  useEffect(() => () => publishFinder(null, task), [task])
}

// ------------------------------------------------------------------------------------------------ the bar

/** The bar: on a card (`card`, its name) its words; elsewhere the window's text. */
export function FindBar({ card }: { card: string | null }) {
  const { focus, finder, want } = useFind()
  const [query, setQuery] = useState(() => want?.query ?? '')
  const input = useRef<HTMLInputElement>(null)
  useEscape(() => closeFind())
  // ⌘F again (or ⌘K's pick): the keyboard back, the words selected to type over.
  useEffect(() => {
    if (want) setQuery(want.query)
    requestAnimationFrame(() => (input.current?.focus(), input.current?.select()))
  }, [focus, want])
  useEffect(() => () => clearMarks(), [])
  const onCard = Boolean(card)
  return (
    <div role="search" aria-label={onCard ? 'Find in this card' : 'Find on this page'} data-find-bar data-testid="find-bar" data-mode={onCard ? 'card' : 'page'}
      className="pointer-events-auto flex max-h-[min(70vh,560px)] w-[460px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-xl border border-border-strong bg-surface-raised shadow-[var(--shadow-raised)]">
      {onCard
        ? <CardFind key={card} card={card!} finder={finder?.task === card ? finder : null} query={query} setQuery={setQuery} input={input} />
        : <PageFind query={query} setQuery={setQuery} input={input} />}
    </div>
  )
}

/** The field, the count, ↑ and ↓ and ×: one row for both kinds of find. */
function Row({ query, setQuery, input, count, onNext, onPrev, onKey, placeholder, busy, trail }: {
  query: string
  setQuery: (q: string) => void
  input: React.RefObject<HTMLInputElement | null>
  count: string
  onNext: () => void
  onPrev: () => void
  onKey?: (e: React.KeyboardEvent<HTMLInputElement>) => boolean
  placeholder: string
  busy?: boolean
  trail?: ReactNode
}) {
  const can = Boolean(query.trim())
  const icon = 'inline-flex size-7 flex-none cursor-pointer items-center justify-center rounded-md text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4'
  return (
    <div className="flex h-11 flex-none items-center gap-1 border-b border-border pr-1.5 pl-3 [&:last-child]:border-b-0">
      <Search className="size-4 flex-none text-muted" aria-hidden />
      <input ref={input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={placeholder} aria-label={placeholder}
        className="h-full min-w-0 flex-1 bg-transparent pl-1.5 text-[14px] text-text outline-none placeholder:text-faint focus:shadow-none" data-testid="find-input"
        onKeyDown={(e) => {
          if (onKey?.(e)) return
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.preventDefault(), e.shiftKey ? onPrev() : onNext())
        }} />
      <span className={cn('flex-none px-1 text-[12px] tabular-nums text-muted', busy && 'animate-pulse')} data-testid="find-count" aria-live="polite">{count}</span>
      {trail}
      <button type="button" className={icon} onClick={onPrev} disabled={!can} aria-label="Previous match (Shift+Enter)" title="Previous (Shift+Enter)" data-testid="find-prev"><ChevronUp /></button>
      <button type="button" className={icon} onClick={onNext} disabled={!can} aria-label="Next match (Enter)" title="Next (Enter)" data-testid="find-next"><ChevronDown /></button>
      <button type="button" className={icon} onClick={() => closeFind()} aria-label="Close (Esc)" title="Close (Esc)" data-testid="find-close"><X /></button>
    </div>
  )
}

/** Typing settles for a moment before it is matched again; the field itself never waits. */
function useSettled(value: string, ms: number): string {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    if (value === settled) return
    const t = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(t)
  }, [value, settled, ms])
  return settled
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function CardFind({ card, finder, query, setQuery, input }: {
  card: string
  finder: CardFinder | null
  query: string
  setQuery: (q: string) => void
  input: React.RefObject<HTMLInputElement | null>
}) {
  const { want } = useFind()
  const q = useSettled(query, SETTLE_MS)
  const hits = useMemo(() => (finder ? findIn(finder.docs, q) : []), [finder, q])
  const groups = useMemo(() => groupHits(hits.map((h) => ({ ...h, group: h.doc.group }))), [hits])
  const [at, setAt] = useState(-1)
  const [listed, setListed] = useState(true)
  const stop = useRef<() => void>(() => {})
  const list = useRef<HTMLDivElement>(null)
  // New words: nothing gone to yet, the list shown, the marks gone.
  useEffect(() => {
    setAt(-1)
    setListed(true)
    stop.current()
    clearMarks()
  }, [q, card])
  const go = (i: number) => {
    const h = hits[i]
    if (!h || !finder) return
    setAt(i)
    setListed(false)
    stop.current()
    const scope = finder.go(h.doc.place)
    stop.current = reveal(h.doc.place, scope, q)
  }
  const step = (by: 1 | -1) => hits.length && go(at < 0 ? (by > 0 ? 0 : hits.length - 1) : (at + by + hits.length) % hits.length)
  useEffect(() => () => stop.current(), [])
  // ⌘K's pick: once the card's words have it (its chats read), the result at that place, else the first.
  useEffect(() => {
    if (!want || want.task !== card || !finder || normalQuery(want.query) !== normalQuery(q)) return
    const i = want.place ? hits.findIndex((h) => samePlace(h.doc.place, want.place!) && (want.place!.turn == null || h.doc.place.turn === want.place!.turn)) : -1
    const near = i >= 0 ? i : want.place ? hits.findIndex((h) => samePlace(h.doc.place, want.place!)) : -1
    if (near < 0 && finder.loading) return
    doneWant()
    if (hits.length) go(near >= 0 ? near : 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want, finder, hits, q, card])
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [at, listed])

  const loading = finder?.loading ?? (finder ? null : 'Reading this card…')
  const count = !q ? '' : !hits.length ? (loading ? '' : 'No matches') : at < 0 ? plural(hits.length, 'match', 'matches') : `${at + 1} of ${hits.length}`
  let n = 0
  return (
    <>
      <Row query={query} setQuery={setQuery} input={input} count={count} busy={Boolean(loading && q)} placeholder="Find in this card"
        onNext={() => step(1)} onPrev={() => step(-1)}
        onKey={(e) => {
          if (e.key === 'ArrowDown' && hits.length) return (e.preventDefault(), step(1), true)
          if (e.key === 'ArrowUp' && hits.length) return (e.preventDefault(), step(-1), true)
          return false
        }}
        trail={q && hits.length > 0 && !listed ? (
          <button type="button" onClick={() => setListed(true)} data-testid="find-show-list"
            className="flex-none cursor-pointer rounded-md px-1.5 py-1 text-[12px] text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">All</button>
        ) : null} />
      {q && listed && (
        <div ref={list} role="listbox" aria-label="Matches" className="min-h-0 flex-1 overflow-y-auto p-1.5" data-testid="find-results">
          {groups.map((g) => (
            <div key={g.group} className="mb-1 last:mb-0" data-testid="find-group" data-group={g.group}>
              <div className="px-2 pt-1.5 pb-1 text-[11px] font-medium text-muted">{g.group}</div>
              {g.hits.map((h) => {
                const i = n++
                return <HitRow key={h.doc.key} hit={h} selected={i === at} onPick={() => go(i)} />
              })}
            </div>
          ))}
          {loading && <div className="px-2 py-1.5 text-[12px] text-muted" role="status" data-testid="find-loading">{loading}</div>}
          {!hits.length && !loading && <div className="px-2 py-3 text-center text-[13px] text-muted" data-testid="find-empty">Nothing on this card says “{q}”</div>}
        </div>
      )}
    </>
  )
}

/** A match: what it is, then the words around it with the match marked. */
function HitRow({ hit, selected, onPick }: { hit: FindHit; selected: boolean; onPick: () => void }) {
  return (
    <div role="option" aria-selected={selected} onClick={onPick} data-testid="find-hit" data-tab={hit.doc.place.tab}
      className={cn('flex cursor-default flex-col gap-0.5 rounded-md px-2 py-1.5 hover:bg-hover', selected && 'bg-hover')}>
      <span className="truncate text-[12px] text-muted">{hit.doc.label}</span>
      <Snip s={hit.snippet} />
    </div>
  )
}

/** A snippet, its match marked as the page marks it. */
export function Snip({ s, className }: { s: { before: string; match: string; after: string }; className?: string }) {
  return (
    <span className={cn('line-clamp-2 text-[13px] leading-snug text-text [overflow-wrap:anywhere]', className)} data-testid="find-snippet">
      {s.before}<mark className="find-mark">{s.match}</mark>{s.after}
    </span>
  )
}

/**
 * The page's own text (a board, the inbox, Settings): every place the words show, marked as on a card, ↑ and ↓ going
 * through them in reading order. Not Chromium's find in the window, which counts the bar's own field as a match and
 * takes the keyboard from it. What the page draws anew while the bar is open is found again.
 */
function PageFind({ query, setQuery, input }: { query: string; setQuery: (q: string) => void; input: React.RefObject<HTMLInputElement | null> }) {
  const q = useSettled(query, SETTLE_MS)
  const [found, setFound] = useState<{ at: number; of: number } | null>(null)
  const at = useRef(-1)
  // The words found now, the one gone to marked as current; `go` brings it into view.
  const show = (i: number, go: boolean) => {
    const ranges = q.trim() ? rangesIn(document.body, q).filter((r) => r.getClientRects().length > 0) : []
    at.current = ranges.length ? Math.min(Math.max(i, -1), ranges.length - 1) : -1
    if (ranges.length) mark(ranges, Math.max(at.current, 0))
    else clearMarks()
    if (go && at.current >= 0) ranges[at.current].startContainer.parentElement?.scrollIntoView({ block: 'center' })
    setFound(q.trim() ? { at: at.current, of: ranges.length } : null)
    return ranges.length
  }
  useEffect(() => {
    show(-1, false)
    if (!q.trim()) return
    let t = 0
    const again = new MutationObserver((changes) => {
      if (changes.every((c) => (c.target instanceof Element ? c.target : c.target.parentElement)?.closest('[data-find-bar]'))) return
      clearTimeout(t)
      t = window.setTimeout(() => show(at.current, false), 150)
    })
    again.observe(document.body, { subtree: true, childList: true, characterData: true })
    return () => (again.disconnect(), clearTimeout(t))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q])
  const step = (by: 1 | -1) => {
    const n = found?.of ?? 0
    if (n) show(at.current < 0 ? (by > 0 ? 0 : n - 1) : (at.current + by + n) % n, true)
  }
  const count = !found ? '' : !found.of ? 'No matches' : found.at < 0 ? plural(found.of, 'match', 'matches') : `${found.at + 1} of ${found.of}`
  return <Row query={query} setQuery={setQuery} input={input} count={count} placeholder="Find on this page" onNext={() => step(1)} onPrev={() => step(-1)} />
}
