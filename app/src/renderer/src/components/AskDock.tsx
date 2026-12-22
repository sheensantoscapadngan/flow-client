// The app's one dock of minimized conversations (design.md section 19, "Minimize and reopen"): a row along the
// window's foot, on every page, that the page makes room for, so it never covers anything. A chip per thread
// minimized from any Ask panel (InlineAsk, through ask-dock.ts), the newest first: what it is about, which card it is
// on when that is not the one on screen, a spinning mark while Flow answers, and a dot once Flow answered since it was
// minimized. A click goes back to its page and tab and reopens it there; × closes it; ⌘. reopens the newest. Chips
// that don't fit the row wait under "+n more". Each chip stays mounted, the hidden ones too, to watch for a reply.
import { LoaderCircle, MessageSquare, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { answersIn, askSession, chipWords, fitting, lastDocked, placeCard, unread, type AskAt, type AskPlace, type DockThread } from '../../../shared/askdock'
import { chatBusy, toChat } from '../../../shared/chat'
import type { MachineEntry } from '../../../shared/machines'
import type { TaskSummary } from '../../../shared/types'
import { cn } from '../ui/cn'
import { useMenu } from '../ui/menu'
import { keys, mod, OS, otherMod } from '../os'
import { askDock, useDocked } from './ask-dock'
import { useChatSession } from './Chat'

type Marks = Record<string, { unread: boolean; answering: boolean }>

export function AskDock({ here, cards, machines, onGo }: {
  /** The page on screen: a chip of another page names where it is. */
  here: Pick<AskAt, 'view' | 'name'> | null
  /** The boards' cards, once read: their titles, and which chips' cards are gone. */
  cards: TaskSummary[] | undefined
  /** The machines Flow lists, once read: which chips' machines are gone, and whether every one answered. */
  machines: MachineEntry[] | undefined
  /** Goes to a thread's page and tab, where its host takes it. */
  onGo: (place: AskPlace) => void
}) {
  const threads = useDocked()
  useEffect(() => askDock.verify(), [])
  useEffect(() => askDock.prune({ cards, machines }), [cards, machines])
  const titles = useMemo(() => new Map((cards ?? []).map((c) => [c.name, c.title])), [cards])
  const whereOf = (p: AskPlace): string | null => {
    if (here && p.view === here.view && p.name === here.name) return null
    const card = placeCard(p)
    return card ? titles.get(card) ?? null : p.label
  }
  const go = useCallback((key: string) => {
    const t = askDock.reopen(key)
    if (t) onGo(t.place)
  }, [onGo])
  // ⌘. reopens the thread minimized last, from any page.
  const list = useRef(threads)
  list.current = threads
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== '.' || !mod(e) || otherMod(e) || e.altKey || e.shiftKey) return
      const t = lastDocked(list.current)
      if (!t) return
      e.preventDefault()
      go(t.ask.key)
    }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [go])

  // One row: as many chips as its width takes, the rest under "+n more".
  const row = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const any = threads.length > 0
  useLayoutEffect(() => {
    const el = row.current
    if (!el) return
    setWidth(el.clientWidth)
    const watch = new ResizeObserver(() => setWidth(el.clientWidth))
    watch.observe(el)
    return () => watch.disconnect()
  }, [any])
  const shown = fitting(threads.length, width)
  const [marks, setMarks] = useState<Marks>({})
  const onMarks = useCallback((k: string, m: Marks[string] | null) => setMarks((was) => {
    if (m ? was[k]?.unread === m.unread && was[k]?.answering === m.answering : !(k in was)) return was
    const next = { ...was }
    if (m) next[k] = m
    else delete next[k]
    return next
  }), [])
  const m = useMenu()
  if (!any) return null
  const rest = threads.slice(shown)
  const restNew = rest.some((t) => marks[t.ask.key]?.unread)
  const chip = (t: DockThread, inMenu: boolean) => (
    <Chip key={t.ask.key} t={t} where={whereOf(t.place)} inMenu={inMenu} last={t === threads[0]} onMarks={onMarks}
      onOpen={() => (inMenu && m.setOpen(false), go(t.ask.key))} onClose={() => askDock.close(t.ask.key)} />
  )
  return (
    <div role="region" aria-label="Minimized conversations" data-testid="ask-dock"
      className="flex h-11 flex-none items-center border-t border-border bg-bg px-3">
      <div ref={row} className="flex h-full min-w-0 flex-1 items-center gap-1.5">
        {threads.slice(0, shown).map((t) => chip(t, false))}
        {rest.length > 0 && (
          <div {...m.menu} className="relative flex-none">
            <button type="button" aria-haspopup="menu" aria-expanded={m.open} onClick={m.toggle} data-testid="ask-dock-more"
              aria-label={`${rest.length} more ${rest.length === 1 ? 'conversation' : 'conversations'}${restNew ? '. New reply' : ''}`}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
              {shown > 0 ? `+${rest.length} more` : `${rest.length} ${rest.length === 1 ? 'conversation' : 'conversations'}`}
              {restNew && <span className="size-2 flex-none rounded-full bg-[var(--running)]" aria-hidden data-testid="ask-dock-more-unread" />}
            </button>
            {/* Kept mounted while closed, so each thread keeps watching for a reply. */}
            <div role="menu" aria-label="More conversations" hidden={!m.open}
              className={cn('absolute bottom-full z-40 mb-1 flex max-h-[60vh] w-[320px] flex-col gap-0.5 overflow-y-auto rounded-[10px] border border-border bg-surface-raised p-1 shadow-[var(--shadow-raised)]',
                shown > 0 ? 'right-0' : 'left-0')}>
              {rest.map((t) => chip(t, true))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/** A minimized thread: what it is about and where, whether Flow is answering or answered since; a click reopens it. */
function Chip({ t, where, inMenu, last, onOpen, onClose, onMarks }: {
  t: DockThread
  where: string | null
  inMenu: boolean
  /** The one ⌘. reopens. */
  last: boolean
  onOpen: () => void
  onClose: () => void
  onMarks: (k: string, m: Marks[string] | null) => void
}) {
  const k = t.ask.key
  const snap = useChatSession(t.ask.task, askSession(t.ask))
  const turns = useMemo(() => toChat(snap.lines), [snap.lines])
  const answers = answersIn(turns)
  // As the thread's own chat says it (Chat.tsx): its turn streaming here, or the last turn still going.
  const answering = (snap.running && !snap.answered) || chatBusy(turns)
  const fresh = !answering && unread(t, answers)
  // Read once loaded: what it had when minimized, so what comes after is new.
  useEffect(() => {
    if (snap.loaded && t.seen === null) askDock.seen(k, answers)
  }, [snap.loaded, t.seen, k, answers])
  useEffect(() => onMarks(k, { unread: fresh, answering }), [k, fresh, answering, onMarks])
  useEffect(() => () => onMarks(k, null), [k, onMarks])
  const words = chipWords(t.ask)
  const label = `Reopen the conversation about “${words}”${where ? `, on ${where}` : ''}${answering ? '. Flow is answering' : fresh ? '. New reply' : ''}`
  return (
    <div className={cn('flex h-8 min-w-0 flex-none items-center rounded-md pr-0.5', inMenu ? 'w-full hover:bg-hover' : 'w-60 border border-border bg-surface hover:border-border-strong')}
      data-testid="ask-dock-chip" data-thread={k} data-answering={answering || undefined}>
      <button type="button" role={inMenu ? 'menuitem' : undefined} onClick={onOpen} aria-label={label} aria-keyshortcuts={last ? (OS === 'mac' ? 'Meta+.' : 'Control+.') : undefined}
        title={last ? `${label} (${keys('⌘.')})` : label}
        className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md pr-1 pl-2 text-left text-[12px] text-text outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
        {answering
          ? <LoaderCircle className="size-3.5 flex-none animate-spin text-muted" aria-hidden data-testid="ask-dock-answering" />
          : <MessageSquare className="size-3.5 flex-none text-muted" aria-hidden />}
        <span className="min-w-0 flex-1 truncate">{words}</span>
        {where && <span className="min-w-0 max-w-[45%] truncate text-[11px] text-muted" data-testid="ask-dock-where">{where}</span>}
        {fresh && <span className="size-2 flex-none rounded-full bg-[var(--running)]" aria-hidden data-testid="ask-unread" />}
      </button>
      <button type="button" aria-label={`Close the conversation about “${words}”`} title="Close" onClick={onClose} data-testid="ask-dock-close"
        className="inline-flex size-6 flex-none cursor-pointer items-center justify-center rounded-md text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3">
        <X aria-hidden />
      </button>
    </div>
  )
}
