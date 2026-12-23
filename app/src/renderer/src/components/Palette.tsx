// ⌘K: go anywhere from the keyboard. The pages (Build, Review, Chat, Machines, Settings), New change, New review and New
// chat, Hide (or Show) the sidebar, every open chat about a repository by its title or repositories, and every change and review by its title,
// ticket, PR number or repository; Ask about this, when a decision, evidence or finding row was in
// focus; what the page offers now (a button marked `data-palette`: Check the merge on a card, Repair with Claude on
// This Mac); every keyboard shortcut, under Keyboard shortcuts (or by typing "keys"); and, from three letters on, what
// the cards themselves say, under In cards (design.md section 44), opened at the match. Arrows move, Enter goes, Esc
// closes.
import { ChevronsUpDown, FileSearch, PanelLeft, CircleArrowRight, GitMerge, GitPullRequest, Hammer, Keyboard, MessageSquare, MessagesSquare, Minus, Play, Plus, Search, Server, Settings, Signpost, SquareTerminal, Wrench } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { BUILD_STAGES, columnOf, REVIEW_STAGES } from '../../../shared/stages'
import type { TaskSummary } from '../../../shared/types'
import { repoChipLabel, type RepoChat } from '../../../shared/chats'
import { cn } from '../ui/cn'
import { useEscape } from '../ui/escape'
import { keys, OS } from '../os'
import { TERMINALS_KEY } from './Terminal'
import { flow } from '../api'
import { shownSnippet, whereWords, type CardSearch, type CardSearchHit } from '../../../shared/search'
import { Snip } from './FindBar'

export type PaletteGo = 'build' | 'review' | 'chat' | 'machine' | 'settings' | 'new-card' | 'new-review' | 'new-chat'

interface Item {
  key: string
  icon: ReactNode
  label: string
  detail?: string
  kbd?: string
  run: () => void
  /** A match inside a card (In cards): its words, the match marked, under the card's title and where it is. */
  hit?: CardSearchHit
}

/** In cards waits this long after the last key, so the rows above it never wait on it. */
const CARDS_SETTLE_MS = 180
const NO_HITS: CardSearchHit[] = []

/** The icon of a page's offer, by its button's `data-palette-icon`. */
const PALETTE_ICON: Record<string, ReactNode> = { merge: <GitMerge />, repair: <Wrench />, decision: <Signpost /> }


/** What a query matches: every word somewhere in the text, in any order. */
export function matchesAll(text: string, query: string): boolean {
  const t = text.toLowerCase()
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => t.includes(w))
}

export function Palette({ tasks, chats, onGo, onOpen, onOpenChat, onOpenAt, onClose, terminal, sidebar }: {
  tasks: TaskSummary[] | undefined
  /** The chats about a repository; null where this Flow has no Chat (none is offered). */
  chats?: RepoChat[] | null
  /** The page's terminals (components/Terminal.tsx): what its terminal button and Ctrl+` do here. */
  terminal?: { label: string; run: () => void }
  /** The sidebar, hidden or shown (App.tsx): Hide the sidebar, or Show the sidebar. */
  sidebar?: { hidden: boolean; toggle: () => void }
  onGo: (to: PaletteGo) => void
  onOpen: (t: TaskSummary) => void
  onOpenChat?: (id: string) => void
  /** Open a card at a match inside it; none where this Flow can't search inside cards (no In cards). */
  onOpenAt?: (hit: CardSearchHit, query: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  // In cards: the engine's answer for the query as it settled (null while it is on its way).
  const inCards = Boolean(onOpenAt)
  const openAt = useRef(onOpenAt)
  openAt.current = onOpenAt
  const asked = query.trim().length >= 3 && inCards ? query.trim() : ''
  const [found, setFound] = useState<{ q: string; answer: CardSearch | null } | null>(null)
  useEffect(() => {
    if (!asked) return
    let live = true
    const t = setTimeout(() => void flow().searchCards(asked).then(
      (r) => live && setFound({ q: asked, answer: r.ok ? r.value ?? null : null }),
      () => live && setFound({ q: asked, answer: null })), CARDS_SETTLE_MS)
    return () => (live = false, clearTimeout(t))
  }, [asked])
  const searching = Boolean(asked) && found?.q !== asked
  const hits = (asked && found?.q === asked ? found.answer?.hits : null) ?? NO_HITS
  useEscape(onClose)
  // Closing puts focus back where it was (a page opened from here takes it anyway).
  useEffect(() => {
    const was = document.activeElement as HTMLElement | null
    return () => void (was?.isConnected && was.focus({ preventScroll: true }))
  }, [])
  // The row in focus when the palette opened: Ask about this sends it `flow-ask`, as `a` would (InlineAsk, record/Ask.tsx).
  const [row] = useState(() => (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-ask-row], [data-testid="finding"], [data-testid="pick"]') ?? null)
  // What the page offers now, as it was when the palette opened: each enabled button marked with `data-palette`.
  // A label offered twice (Record a decision in the card's chat and in an Ask panel) keeps the last: the newest surface.
  const [offers] = useState(() => [...new Map([...document.querySelectorAll<HTMLButtonElement>('button[data-palette]')]
    .filter((b) => !b.disabled).map((b) => [b.dataset.palette!, b] as const)).values()])

  const sections = useMemo(() => {
    const go = (to: PaletteGo) => () => (onClose(), onGo(to))
    const pages: Item[] = [
      { key: 'build', icon: <Hammer />, label: 'Build', kbd: '⌘1', run: go('build') },
      { key: 'review', icon: <GitPullRequest />, label: 'Review', kbd: '⌘2', run: go('review') },
      ...(chats ? [{ key: 'chat', icon: <MessagesSquare />, label: 'Chat', kbd: '⌘3', run: go('chat') }] : []),
      { key: 'machine', icon: <Server />, label: 'Machines', run: go('machine') },
      { key: 'settings', icon: <Settings />, label: 'Settings', detail: 'Models, review lanes', kbd: '⌘,', run: go('settings') },
      { key: 'new-card', icon: <Plus />, label: 'New change', kbd: '⌘N', run: go('new-card') },
      { key: 'new-review', icon: <Plus />, label: 'New review', run: go('new-review') },
      ...(chats ? [{ key: 'new-chat', icon: <Plus />, label: 'New chat', detail: 'Talk an idea through before you build', run: go('new-chat') }] : []),
      ...(sidebar ? [{ key: 'sidebar', icon: <PanelLeft />, label: sidebar.hidden ? 'Show the sidebar' : 'Hide the sidebar', kbd: '⌘\\', run: () => (onClose(), sidebar.toggle()) }] : [])
    ].filter((i) => !query.trim() || matchesAll(i.label, query))
    // The shortcuts are found by typing; with nothing typed, one row opens them.
    if (!query.trim()) pages.push({ key: 'keys', icon: <Keyboard />, label: 'Keyboard shortcuts', run: () => setQuery('keys') })
    const cards: Item[] = (tasks ?? [])
      .filter((t) => !query.trim() || matchesAll([t.title, t.ticket?.key, t.pr ? `#${t.pr.number}` : '', t.repo, t.branch].filter(Boolean).join(' '), query))
      .slice(0, 30)
      .map((t) => ({
        key: `card:${t.name}`,
        icon: t.kind === 'review' ? <GitPullRequest /> : <Hammer />,
        label: t.title || t.name,
        // Where it is, in the board's own words.
        detail: [[...BUILD_STAGES, ...REVIEW_STAGES].find((x) => x.id === columnOf(t))?.label ?? '',
          t.pr ? `#${t.pr.number}` : '', t.repo ?? ''].filter(Boolean).join(' · '),
        run: () => (onClose(), onOpen(t))
      }))
    // The open chats, newest first, by title or repository.
    const talks: Item[] = (chats ?? []).filter((c) => !c.closed)
      .filter((c) => !query.trim() || matchesAll([c.title, ...c.repos.flatMap((r) => [repoChipLabel(r), r.pr?.title ?? ''])].join(' '), query))
      .slice(0, 12)
      .map((c) => ({ key: `chat:${c.id}`, icon: <MessagesSquare />, label: c.title, detail: c.repos.map(repoChipLabel).join(', '),
        run: () => (onClose(), onOpenChat?.(c.id)) }))
    const here: Item[] = row?.isConnected ? [{
      key: 'ask', icon: <MessageSquare />, label: 'Ask about this', kbd: 'A',
      run: () => (onClose(), requestAnimationFrame(() => row.dispatchEvent(new CustomEvent('flow-ask', { bubbles: true }))))
    }].filter((i) => !query.trim() || matchesAll(i.label, query)) : []
    const shells: Item[] = (terminal ? [{ key: 'terminal', icon: <SquareTerminal />, label: terminal.label, kbd: TERMINALS_KEY, run: () => (onClose(), terminal.run()) }] : [])
      .filter((i) => !query.trim() || matchesAll(`${i.label} terminal shell`, query))
    const page: Item[] = offers.map((b, i) => ({
      key: `offer:${i}`, icon: PALETTE_ICON[b.dataset.paletteIcon ?? ''] ?? <CircleArrowRight />, label: b.dataset.palette!,
      run: () => (onClose(), requestAnimationFrame(() => b.isConnected && !b.disabled && b.click()))
    })).filter((i) => !query.trim() || matchesAll(i.label, query))
    // The keys, as help: every shortcut the app takes, the ones anywhere first, then a card's rows and threads.
    const keys: Item[] = [
      { key: 'key-palette', icon: <Search />, label: 'Open this list', kbd: '⌘K', run: onClose },
      { key: 'key-new', icon: <Plus />, label: chats ? 'New change; New review on Review, New chat on Chat' : 'New change, or New review on the Review board', kbd: '⌘N', run: onClose },
      { key: 'key-pages', icon: <Signpost />, label: chats ? 'Go to Build, Review or Chat' : 'Go to Build or Review', kbd: chats ? '⌘1 ⌘2 ⌘3' : '⌘1 ⌘2', run: onClose },
      { key: 'key-settings', icon: <Settings />, label: 'Go to Settings', kbd: '⌘,', run: onClose },
      { key: 'key-find', icon: <Search />, label: 'Find on this change or review, or on the page', kbd: '⌘F', run: onClose },
      ...(inCards ? [{ key: 'key-in-cards', icon: <FileSearch />, label: 'Search inside every change and review: type three letters here', kbd: '⌘K', run: onClose }] : []),
      { key: 'key-sidebar', icon: <PanelLeft />, label: 'Hide or show the sidebar', kbd: '⌘\\', run: onClose },
      { key: 'key-approve', icon: <CircleArrowRight />, label: 'Approve the plan, on a change waiting for it', kbd: '⌘↵', run: onClose },
      { key: 'key-pane', icon: <Play />, label: 'Try it beside the change or review, or close it again', kbd: '⌘T', run: onClose },
      { key: 'key-ask', icon: <MessageSquare />, label: 'Ask about the highlight or the row in focus', kbd: 'A', run: onClose },
      { key: 'key-rows', icon: <ChevronsUpDown />, label: 'Next or previous decision or evidence', kbd: 'J  K', run: onClose },
      { key: 'key-min', icon: <Minus />, label: 'Minimize the thread; in a chat, stop the reply', kbd: 'Esc', run: onClose },
      { key: 'key-back', icon: <MessageSquare />, label: 'Open the last minimized thread again', kbd: '⌘.', run: onClose },
      { key: 'key-terminals', icon: <SquareTerminal />, label: 'Show or hide the terminals', kbd: TERMINALS_KEY, run: onClose }
    ].filter((i) => query.trim() ? matchesAll(`${i.label} keys shortcuts keyboard`, query) : false)
      // The terminals' own row above already shows its key: named once.
      .filter((i) => i.key !== 'key-terminals' || !shells.length)
    // What the cards say: one row a match, opened at it.
    const said: Item[] = hits.map((h, i) => ({
      key: `hit:${h.card}:${i}`, icon: <FileSearch />, label: h.title, detail: whereWords(h.kind, h.place, h.chat), hit: h,
      run: () => (onClose(), openAt.current?.(h, asked))
    }))
    return [{ title: 'This row', items: here }, { title: 'On this page', items: page }, { title: 'Go to', items: pages }, { title: 'Terminal', items: shells }, { title: 'Changes and reviews', items: cards }, { title: 'Chats', items: talks }, { title: 'Keyboard shortcuts', items: keys }, { title: 'In cards', items: said }].filter((s) => s.items.length)
  }, [query, tasks, chats, onGo, onOpen, onOpenChat, onClose, row, offers, terminal, sidebar, hits, asked, inCards])
  const flat = sections.flatMap((s) => s.items)
  const at = Math.min(active, Math.max(0, flat.length - 1))

  useEffect(() => setActive(0), [query])
  useEffect(() => {
    list.current?.querySelector(`[data-index="${at}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [at])

  let n = 0
  return (
    <div className="overlay items-start pt-[12vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-label="Go to" data-testid="palette"
        className="flex max-h-[60vh] w-[560px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-xl border border-border-strong bg-surface-raised shadow-[var(--shadow-raised)]">
        <div className="flex h-11 flex-none items-center gap-2 border-b border-border px-3">
          <Search className="size-4 flex-none text-muted" aria-hidden />
          <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a page, a change, a review or something to do"
            aria-label="Go to" role="combobox" aria-expanded aria-controls="palette-list" aria-activedescendant={flat[at] ? `palette-${at}` : undefined}
            className="h-full min-w-0 flex-1 bg-transparent text-[14px] text-text outline-none placeholder:text-faint focus:shadow-none" data-testid="palette-input"
            onKeyDown={(e) => {
              // Ctrl+N and Ctrl+P move too on a Mac; on Linux Ctrl+N is Flow's New change.
              const emacs = OS === 'mac' && e.ctrlKey
              if (e.key === 'ArrowDown' || (e.key === 'n' && emacs)) (e.preventDefault(), setActive((a) => Math.min(a + 1, flat.length - 1)))
              else if (e.key === 'ArrowUp' || (e.key === 'p' && emacs)) (e.preventDefault(), setActive((a) => Math.max(a - 1, 0)))
              else if (e.key === 'Enter' && flat[at]) (e.preventDefault(), flat[at].run())
            }} />
        </div>
        <div ref={list} id="palette-list" role="listbox" className="min-h-0 flex-1 overflow-y-auto p-1.5" data-testid="palette-list">
          {!flat.length && !searching && <div className="px-3 py-6 text-center text-[13px] text-muted" data-testid="palette-empty">Nothing matches “{query.trim()}”</div>}
          {sections.map((s) => (
            <div key={s.title} className="mb-1 last:mb-0">
              <div className="px-2 pt-1.5 pb-1 text-[11px] font-medium text-muted">{s.title}</div>
              {s.items.map((it) => {
                const i = n++
                if (it.hit) return (
                  <div key={it.key} id={`palette-${i}`} role="option" aria-selected={i === at} data-index={i} data-testid="palette-hit"
                    onMouseMove={() => i !== at && setActive(i)} onClick={it.run}
                    className={cn('flex cursor-default items-start gap-2.5 rounded-md px-2 py-1.5 text-[13px] text-text [&_svg]:mt-0.5 [&_svg]:size-3.5 [&_svg]:flex-none [&_svg]:text-muted',
                      i === at && 'bg-hover')}>
                    {it.icon}
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span className="min-w-0 flex-1 truncate">{it.label}</span>
                        <span className="max-w-[45%] flex-none truncate text-[12px] text-muted">{it.detail}</span>
                      </span>
                      <Snip s={shownSnippet(it.hit.snippet)} className="text-[12px] text-muted" />
                    </span>
                  </div>
                )
                return (
                  <div key={it.key} id={`palette-${i}`} role="option" aria-selected={i === at} data-index={i} data-testid="palette-item"
                    onMouseMove={() => i !== at && setActive(i)} onClick={it.run}
                    className={cn('flex h-9 cursor-default items-center gap-2.5 rounded-md px-2 text-[13px] text-text [&_svg]:size-3.5 [&_svg]:flex-none [&_svg]:text-muted',
                      i === at && 'bg-hover')}>
                    {it.icon}
                    <span className="min-w-0 flex-1 truncate">{it.label}</span>
                    {it.detail && <span className="max-w-[45%] flex-none truncate text-[12px] text-muted">{it.detail}</span>}
                    {it.kbd && <kbd className="flex-none font-sans text-[11px] text-muted">{keys(it.kbd)}</kbd>}
                  </div>
                )
              })}
            </div>
          ))}
          {searching && <div className="px-2 pt-1.5 pb-2 text-[12px] text-muted" data-testid="palette-searching">Searching inside changes and reviews…</div>}
        </div>
      </div>
    </div>
  )
}
