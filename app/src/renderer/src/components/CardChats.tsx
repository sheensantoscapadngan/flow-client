// A card's chats (design.md section 37). There is no Main chat (0.4.3): the Chat tab's quiet row lists the chats, each
// by its title, and + New chat. While the plan is open its conversation is the chat named Plan; once approved, Plan waits
// under "Closed (n)" to read, beside an old card's "Earlier discussion" (what the person typed in its Main chat). A
// review's own chat is its first chat, titled by its first message. A chat of the card's own is its session
// `chat:<id>`, with the box, attachments, streaming and proposals, and can be renamed in place (double-click, or ⋯).
// Every open chat on an unfinished card closes alike (× and ⋯ › Close), Plan and a review's own chat too
// (shared/chats.ts chatActions); closed ones wait under Closed and reopen from there, their conversations as they were.
// With no chat open, the tab is the box alone, and sending starts a chat. The chat you were on is remembered per card.
// An engine without chats gives the status no `chats`, and the row is not shown.
import { ChevronDown, MessageSquarePlus, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { cardStrip, chatActions, chatChanged, chatSession, chatStrip, currentChat, DRAFT_CHAT, DRAFT_SESSION, pickedKey, stillPending, toCardChats, type CardChat, type StripChat, type StripPlace } from '../../../shared/chats'
import { couldnt } from '../../../shared/errors'
import type { TaskStatus } from '../../../shared/types'
import { ask } from '../ask'
import { useIntent } from '../intent'
import type { Toast } from '../intent'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { MoreMenu, useMenu } from '../ui/menu'
import { moveDraft, sendFromDraft } from './Chat'
import type { Attachment } from '../../../shared/chat'

function readPicked(task: string): string | null {
  try {
    return localStorage.getItem(pickedKey(task))
  } catch {
    return null
  }
}

function writePicked(task: string, id: string) {
  try {
    localStorage.setItem(pickedKey(task), id)
  } catch {
    // Not kept: the card opens on its first chat next time.
  }
}

export interface CardChats {
  /** The engine keeps chats on a card; without it there is no row, and the card's own conversation is the chat. */
  supported: boolean
  open: StripChat[]
  closed: StripChat[]
  /** An entry's id (a chat's, Plan, Earlier discussion, a review's own chat), or DRAFT_CHAT: the box with no chat. */
  current: string
  /** The entry shown; null for the box with no chat. */
  entry: StripChat | null
  pick: (id: string) => void
  create: () => Promise<void>
  /** Sends from the box with no chat: a chat is made with this as its first message, and shown. */
  start: (text: string, files: Attachment[]) => Promise<void>
  close: (id: string) => void
  reopen: (id: string) => void
  rename: (id: string, title: string) => Promise<boolean>
}

/** Sent to one of the card's chats, by its session (a notification of Flow's reply in it): shown as soon as the card
 * lists it, a closed one to read. `want`: the way the card was opened, a new object each time; null for no chat. */
export function useToChat(want: { chat?: string } | null, chats: CardChats) {
  const went = useRef<object | null>(null)
  const id = want?.chat ? [...chats.open, ...chats.closed].find((c) => c.session === want.chat)?.id : undefined
  useEffect(() => {
    if (!want || !id || went.current === want) return
    went.current = want
    chats.pick(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want, id])
}

/** The chat being made for what was sent from a card's box with none, by card. After Stop it is made all the same: the
 * next message goes there. */
const making = new Map<string, Promise<CardChat | null>>()

/** A card's chats from its status, with what was just done here standing in until the status agrees. */
export function useCardChats(task: string, s: TaskStatus | undefined, place: StripPlace, toast: Toast): CardChats {
  const { run } = useIntent(task, toast)
  const raw = JSON.stringify(s?.chats ?? null)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const known = useMemo(() => toCardChats(s?.chats), [raw])
  const [pending, setPending] = useState<CardChat[]>([])
  useEffect(() => {
    if (known) setPending((p) => (p.length ? stillPending(known, p) : p))
  }, [known])
  const placeKey = JSON.stringify(place)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const strip = useMemo(() => (known ? cardStrip(place, chatStrip(known, pending)) : { open: [], closed: [] }), [known, pending, placeKey])
  const [picked, setPicked] = useState<string | null>(() => readPicked(task))
  // Something opened from Closed to read (Plan, Earlier discussion, a finished card's closed chat): shown until
  // something else is picked, never remembered.
  const [reading, setReading] = useState<string | null>(null)
  const current = currentChat(picked, strip, reading)
  const entry = [...strip.open, ...strip.closed].find((c) => c.id === current) ?? null
  // `choose` keeps a chat (or the box) as the one to show; `pick`, the row's and the card's, reads what is closed.
  const choose = (id: string) => {
    // The box with no chat is out of reach once there is one: what is in it goes along.
    if (current === DRAFT_CHAT && id !== DRAFT_CHAT) moveDraft(task, DRAFT_SESSION, [...strip.open, ...strip.closed].find((c) => c.id === id)?.session ?? chatSession(id))
    setReading(null)
    setPicked(id)
    writePicked(task, id)
  }
  const pick = (id: string) => {
    if (id !== DRAFT_CHAT) making.delete(task)
    if (strip.closed.some((c) => c.id === id)) setReading(id)
    else choose(id)
  }
  const land = (c: CardChat) => setPending((p) => [...p.filter((x) => x.id !== c.id), c])
  // A new chat needs its id from Flow before it can show: the button says it is on its way meanwhile.
  const made = async (): Promise<CardChat | null> => {
    const r = await ask<CardChat | null>(task, 'chat.new', {})
    if (!r.ok || !r.value) return (toast(couldnt('start a new chat', r.ok ? 'Flow did not answer.' : r.error), 'error'), null)
    land(r.value)
    return r.value
  }
  const create = async () => {
    const c = await made()
    if (c) choose(c.id)
  }
  const start = async (text: string, files: Attachment[]) => {
    // The box stays until its message has a chat: after Stop it is back there.
    choose(DRAFT_CHAT)
    await sendFromDraft(task, text, files, async () => {
      const on = making.get(task) ?? made()
      making.set(task, on)
      const c = await on
      if (!c) making.delete(task)
      return c ? { task, session: chatSession(c.id), id: c.id } : null
    }, {
      made: ({ session, id }) => {
        making.delete(task)
        // What was typed since goes along.
        moveDraft(task, DRAFT_SESSION, session)
        choose(id)
      }
    })
  }
  // Closed, reopened and renamed at once; a failure puts it back and says why, with Try again.
  const close = (id: string) => {
    making.delete(task)
    run('chat.close', { chat: id }, { status: chatChanged(id, { closed: true }) })
    if (current === id) choose(strip.open.find((c) => c.id !== id)?.id ?? DRAFT_CHAT)
  }
  const reopen = (id: string) => {
    run('chat.reopen', { chat: id }, { status: chatChanged(id, { closed: false }) })
    choose(id)
  }
  const rename = (id: string, title: string) => {
    run('chat.rename', { chat: id, title }, { status: chatChanged(id, { title }) })
    return Promise.resolve(true)
  }
  return { supported: Boolean(known), ...strip, current, entry, pick, create, start, close, reopen, rename }
}

/** The row over the card's chat. `ended`: a finished card's chats can be read, not added to or closed. */
export function ChatStrip({ chats, ended, className }: { chats: CardChats; ended?: boolean; className?: string }) {
  const [renaming, setRenaming] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  if (!chats.supported) return null
  // Nothing to pick between on a finished card: no row at all.
  if (ended && !chats.open.length && !chats.closed.length) return null
  // A conversation read from Closed (Plan, Earlier discussion) shows as a chip while it is the one shown.
  const reading = chats.entry && !chats.open.includes(chats.entry) ? chats.entry : null
  const can = (c: StripChat) => chatActions(c, chats, ended)
  const shown = chats.entry ? { c: chats.entry, ...can(chats.entry) } : null
  return (
    <div className={cn('flex min-w-0 flex-wrap items-center gap-1 py-2', className)} role="tablist" aria-label="Chats" data-testid="chat-strip" data-intent-region="">
      {[...chats.open, ...(reading ? [reading] : [])].map((c) => (
        <Chip key={c.id} id={c.id} label={c.title} active={chats.current === c.id} running={c.running} onPick={() => chats.pick(c.id)}
          title={c.readOnly ? `${c.title} · to read` : undefined}
          renaming={renaming === c.id} onRenaming={(on) => setRenaming(on ? c.id : null)} onRename={can(c).rename ? (t) => chats.rename(c.id, t) : undefined}
          onClose={can(c).close ? () => chats.close(c.id) : undefined} testid="chat-chip" />
      ))}
      {!ended && (
        <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-[12px] font-normal" loading={creating} data-testid="chat-new" data-intent="chat.new"
          onClick={() => {
            setCreating(true)
            void chats.create().finally(() => setCreating(false))
          }}>
          <MessageSquarePlus aria-hidden />New chat
        </Button>
      )}
      <span className="flex-1" />
      {chats.closed.length > 0 && <ClosedMenu closed={chats.closed} reopens={(c) => can(c).reopen} onOpen={(c) => (can(c).reopen ? chats.reopen(c.id) : chats.pick(c.id))} />}
      {shown && (shown.rename || shown.close) && (
        <MoreMenu label="This chat" testid="chat-more" items={[
          ...(shown.rename ? [{ label: 'Rename', onSelect: () => setRenaming(shown.c.id), testid: 'chat-rename' }] : []),
          ...(shown.close ? [{ label: 'Close', onSelect: () => chats.close(shown.c.id), testid: 'chat-close-menu' }] : [])
        ]} />
      )}
    </div>
  )
}

function Chip({ id, label, active, running, onPick, onClose, onRename, renaming, onRenaming, title, testid }: {
  id?: string
  label: string
  active: boolean
  running?: boolean
  onPick: () => void
  onClose?: () => void
  onRename?: (title: string) => Promise<boolean>
  renaming?: boolean
  onRenaming?: (on: boolean) => void
  title?: string
  testid: string
}) {
  const input = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState(label)
  const done = useRef(false)
  useEffect(() => {
    if (!renaming) return
    setDraft(label)
    done.current = false
    requestAnimationFrame(() => input.current?.select())
  }, [renaming, label])
  if (renaming && onRename) {
    const save = async () => {
      if (done.current) return
      done.current = true
      const t = draft.replace(/\s+/g, ' ').trim()
      if (t && t !== label) await onRename(t)
      onRenaming?.(false)
    }
    return (
      <input type="text" ref={input} value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Chat name" maxLength={120} data-testid="chat-title-input"
        className="h-7 w-[200px] max-w-full min-w-0 rounded-md px-2 text-[12.5px]"
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.preventDefault(), void save())
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            done.current = true
            onRenaming?.(false)
          }
        }} />
    )
  }
  return (
    <div role="tab" aria-selected={active} data-testid={testid} data-id={id} data-active={active}
      className={cn('group/chip flex h-7 max-w-[220px] min-w-0 items-center rounded-md transition-colors duration-150',
        active ? 'bg-hover text-text' : 'text-muted hover:bg-hover hover:text-text')}>
      <button type="button" onClick={onPick} onDoubleClick={onRename ? () => onRenaming?.(true) : undefined} title={title ?? (onRename ? `${label} · double-click to rename` : label)}
        className={cn('flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md text-[12.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60', onClose ? 'pr-1 pl-2.5' : 'px-2.5', active && 'font-medium')}>
        {running && <span className="size-1.5 flex-none animate-pulse rounded-full bg-running" aria-label="Working" data-testid="chat-running" />}
        <span className="truncate" data-testid="chat-chip-title">{label}</span>
      </button>
      {onClose && (
        <button type="button" onClick={onClose} aria-label={`Close ${label}`} title="Close this chat" data-testid="chat-close" data-intent="chat.close"
          className={cn('mr-1 inline-flex size-5 flex-none cursor-pointer items-center justify-center rounded text-faint outline-none hover:bg-surface-2 hover:text-text focus-visible:opacity-100 [&_svg]:size-3',
            active ? 'opacity-100' : 'opacity-0 group-hover/chip:opacity-100')}>
          <X />
        </button>
      )}
    </div>
  )
}

/** "Closed (n)": the chats set aside, each opened again with a click, and the conversations kept to read (Plan once
 * approved, an old card's Earlier discussion). */
function ClosedMenu({ closed, reopens, onOpen }: { closed: StripChat[]; reopens: (c: StripChat) => boolean; onOpen: (c: StripChat) => void }) {
  const { open, setOpen, toggle, menu, list } = useMenu({ width: 256, from: 'end' })
  return (
    <div {...menu}>
      <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-[12px] font-normal" aria-haspopup="menu" aria-expanded={open} onClick={toggle} data-testid="chat-closed-menu">
        Closed ({closed.length})<ChevronDown aria-hidden />
      </Button>
      {open && (
        <div {...list} role="menu" className="rounded-lg border border-border-strong bg-surface-raised p-1 shadow-[var(--shadow-raised)]">
          {closed.map((c) => (
            <button key={c.id} role="menuitem" type="button" data-testid="chat-closed-item" data-id={c.id} onClick={() => (setOpen(false), onOpen(c))}
              className="flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[13px] text-text outline-none hover:bg-hover focus-visible:bg-hover">
              {/* A chat closed while Flow still answers in it: said here, and stopped once it is opened. */}
              {c.running && <span className="size-1.5 flex-none animate-pulse rounded-full bg-running" aria-label="Working" data-testid="chat-running" />}
              <span className="min-w-0 flex-1 truncate">{c.title}</span>
              <span className="flex-none text-[11px] text-muted">{reopens(c) ? 'Reopen' : 'Read'}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
