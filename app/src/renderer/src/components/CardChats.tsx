// More than one chat on a card (design.md section 37). The Chat tab keeps its main chat (the plan's conversation,
// then the discussion, exactly as before) and a quiet row over it: Main, each open extra chat by its title, and
// + New chat. An extra chat is its own session `chat:<id>`, with the same box, attachments, streaming and proposals
// as Main; only Main changes the plan or ends the discussion. A chat can be renamed in place (double-click, or ⋯)
// and closed (×); closed ones wait under "Closed (n)" and can be reopened. The chat you were on is remembered per
// card. An engine without chats gives the status no `chats`, and the row is not shown.
import { ChevronDown, MessageSquarePlus, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { chatStrip, currentChat, MAIN_CHAT, pickedKey, stillPending, toCardChats, type CardChat } from '../../../shared/chats'
import { couldnt } from '../../../shared/errors'
import type { TaskStatus } from '../../../shared/types'
import { flow } from '../api'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { MoreMenu, useMenu } from '../ui/menu'

function readPicked(task: string): string | null {
  try {
    return localStorage.getItem(pickedKey(task))
  } catch {
    return null
  }
}

function writePicked(task: string, id: string) {
  try {
    if (id === MAIN_CHAT) localStorage.removeItem(pickedKey(task))
    else localStorage.setItem(pickedKey(task), id)
  } catch {
    // Not kept: the card opens on Main next time.
  }
}

export interface CardChats {
  /** The engine keeps chats on a card; without it there is only Main and no row. */
  supported: boolean
  open: CardChat[]
  closed: CardChat[]
  /** Main, or an open chat's id. */
  current: string
  pick: (id: string) => void
  create: () => Promise<void>
  close: (id: string) => Promise<void>
  reopen: (id: string) => Promise<void>
  rename: (id: string, title: string) => Promise<boolean>
}

/** A card's chats from its status, with what was just done here standing in until the status agrees. */
export function useCardChats(task: string, s: TaskStatus | undefined, toast: (t: string) => void): CardChats {
  const raw = JSON.stringify(s?.chats ?? null)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const known = useMemo(() => toCardChats(s?.chats), [raw])
  const [pending, setPending] = useState<CardChat[]>([])
  useEffect(() => {
    if (known) setPending((p) => (p.length ? stillPending(known, p) : p))
  }, [known])
  const strip = useMemo(() => (known ? chatStrip(known, pending) : { open: [], closed: [] }), [known, pending])
  const [picked, setPicked] = useState<string | null>(() => readPicked(task))
  const current = currentChat(picked, strip.open)
  const pick = (id: string) => {
    setPicked(id)
    writePicked(task, id)
  }
  const land = (c: CardChat) => setPending((p) => [...p.filter((x) => x.id !== c.id), c])
  const create = async () => {
    const r = await flow().chats.create(task)
    if (!r.ok || !r.value) return toast(couldnt('start a new chat', r.error))
    land(r.value)
    pick(r.value.id)
  }
  const close = async (id: string) => {
    const r = await flow().chats.close(task, id)
    if (!r.ok || !r.value) return toast(couldnt('close the chat', r.error))
    land(r.value)
    if (current === id) pick(MAIN_CHAT)
  }
  const reopen = async (id: string) => {
    const r = await flow().chats.reopen(task, id)
    if (!r.ok || !r.value) return toast(couldnt('reopen the chat', r.error))
    land(r.value)
    pick(id)
  }
  const rename = async (id: string, title: string) => {
    const r = await flow().chats.rename(task, id, title)
    if (!r.ok || !r.value) return (toast(couldnt('rename the chat', r.error)), false)
    land(r.value)
    return true
  }
  return { supported: Boolean(known), ...strip, current, pick, create, close, reopen, rename }
}

/** The row over the card's chat. `ended`: a finished card's open chats can be read, not added to or closed. */
export function ChatStrip({ chats, ended, className }: { chats: CardChats; ended?: boolean; className?: string }) {
  const [renaming, setRenaming] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  if (!chats.supported) return null
  // Nothing more than Main on a finished card: no row at all.
  if (ended && !chats.open.length) return null
  const extra = chats.open.find((c) => c.id === chats.current)
  return (
    <div className={cn('flex min-w-0 flex-wrap items-center gap-1 py-2', className)} role="tablist" aria-label="Chats" data-testid="chat-strip">
      <Chip label="Main" active={chats.current === MAIN_CHAT} onPick={() => chats.pick(MAIN_CHAT)} testid="chat-chip-main"
        title="The change’s own chat: its plan, then the discussion" />
      {chats.open.map((c) => (
        <Chip key={c.id} id={c.id} label={c.title} active={chats.current === c.id} running={c.running} onPick={() => chats.pick(c.id)}
          renaming={renaming === c.id} onRenaming={(on) => setRenaming(on ? c.id : null)} onRename={ended ? undefined : (t) => chats.rename(c.id, t)}
          onClose={ended ? undefined : () => void chats.close(c.id)} testid="chat-chip" />
      ))}
      {!ended && (
        <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-[12px] font-normal" loading={creating} data-testid="chat-new"
          onClick={() => {
            setCreating(true)
            void chats.create().finally(() => setCreating(false))
          }}>
          {!creating && <MessageSquarePlus aria-hidden />}New chat
        </Button>
      )}
      <span className="flex-1" />
      {chats.closed.length > 0 && !ended && <ClosedMenu closed={chats.closed} onOpen={(id) => void chats.reopen(id)} />}
      {extra && !ended && (
        <MoreMenu label="This chat" items={[
          { label: 'Rename', onSelect: () => setRenaming(extra.id), testid: 'chat-rename' },
          { label: 'Close', onSelect: () => void chats.close(extra.id), testid: 'chat-close-menu' }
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
    <div role="tab" aria-selected={active} data-testid={testid} data-id={id ?? MAIN_CHAT} data-active={active}
      className={cn('group/chip flex h-7 max-w-[220px] min-w-0 items-center rounded-md transition-colors duration-150',
        active ? 'bg-hover text-text' : 'text-muted hover:bg-hover hover:text-text')}>
      <button type="button" onClick={onPick} onDoubleClick={onRename ? () => onRenaming?.(true) : undefined} title={title ?? (onRename ? `${label} · double-click to rename` : label)}
        className={cn('flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md text-[12.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60', onClose ? 'pr-1 pl-2.5' : 'px-2.5', active && 'font-medium')}>
        {running && <span className="size-1.5 flex-none animate-pulse rounded-full bg-running" aria-label="Working" data-testid="chat-running" />}
        <span className="truncate" data-testid="chat-chip-title">{label}</span>
      </button>
      {onClose && (
        <button type="button" onClick={onClose} aria-label={`Close ${label}`} title="Close this chat" data-testid="chat-close"
          className={cn('mr-1 inline-flex size-5 flex-none cursor-pointer items-center justify-center rounded text-faint outline-none hover:bg-surface-2 hover:text-text focus-visible:opacity-100 [&_svg]:size-3',
            active ? 'opacity-100' : 'opacity-0 group-hover/chip:opacity-100')}>
          <X />
        </button>
      )}
    </div>
  )
}

/** "Closed (n)": the chats set aside, each opened again with a click. */
function ClosedMenu({ closed, onOpen }: { closed: CardChat[]; onOpen: (id: string) => void }) {
  const { open, setOpen, toggle, menu } = useMenu()
  return (
    <div {...menu} className="relative">
      <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-[12px] font-normal" aria-haspopup="menu" aria-expanded={open} onClick={toggle} data-testid="chat-closed">
        Closed ({closed.length})<ChevronDown aria-hidden />
      </Button>
      {open && (
        <div role="menu" className="absolute top-[calc(100%+4px)] right-0 z-30 w-64 max-w-[calc(100vw-32px)] rounded-lg border border-border-strong bg-surface-raised p-1 shadow-[var(--shadow-raised)]">
          {closed.map((c) => (
            <button key={c.id} role="menuitem" type="button" data-testid="chat-closed-item" onClick={() => (setOpen(false), onOpen(c.id))}
              className="flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[13px] text-text outline-none hover:bg-hover focus-visible:bg-hover">
              <span className="min-w-0 flex-1 truncate">{c.title}</span>
              <span className="flex-none text-[11px] text-muted">Reopen</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
