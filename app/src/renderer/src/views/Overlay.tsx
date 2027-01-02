// Ask from anywhere (design.md section 59): the small window the shortcut opens over whatever app is in front. The
// text highlighted there is a quote above the box; the conversation is one of Chat's own, the one used last unless the
// person picks another, so it goes on in Flow and here alike. Esc hides it and the answer carries on.
import { ArrowUpRight, Check, ChevronDown, Plus, TextQuote, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { chatChanges, chatRepoRequest, repoChipLabel, REPO_CHAT_EMPTY, type RepoChat } from '../../../shared/chats'
import { changeRows } from '../../../shared/chatchanges'
import type { Attachment } from '../../../shared/chat'
import { couldnt, plainError } from '../../../shared/errors'
import { MAX_QUOTE, withQuotes, type Quote } from '../../../shared/overlay'
import { flow, usePoll } from '../api'
import { Chat, hasDraft, sendTurn, useChatSession } from '../components/Chat'
import { lastChat, usedChat } from '../last-chat'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { useEscape } from '../ui/escape'
import { useMenu } from '../ui/menu'

const DRAG = '[-webkit-app-region:drag]'
const NO_DRAG = '[-webkit-app-region:no-drag]'
/** How many chats the menu offers; the rest are in Flow. */
const RECENT = 8

const hide = () => void flow().overlay.hide()
const focusBox = () => document.querySelector<HTMLElement>('[data-testid="composer-input"]')?.focus({ preventScroll: true })

export function Overlay() {
  const [list, refresh, down] = usePoll(() => flow().repoChats.list(), 5000, [])
  const [id, setId] = useState<string | null>(lastChat)
  const [quotes, setQuotes] = useState<Quote[]>([])
  const [blocked, setBlocked] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** How many presses it has taken. */
  const [presses, setPresses] = useState(0)
  // A chat just started shows before the list has it; from then on the list says whether it is there.
  const [made, setMade] = useState<RepoChat | null>(null)
  useEffect(() => {
    if (made && list?.some((c) => c.id === made.id)) setMade(null)
  }, [made, list])
  const chats = useMemo(() => [...(made && !list?.some((c) => c.id === made.id) ? [made] : []), ...(list ?? [])].filter((c) => !c.closed), [made, list])
  const chat = chats.find((c) => c.id === id) ?? chats[0] ?? null
  const pick = (c: RepoChat) => (setId(c.id), usedChat(c.id))
  useEscape(hide)
  useEffect(() => flow().overlay.shows(chat?.id ?? null), [chat?.id])

  const latest = useRef({ chat, quotes })
  latest.current = { chat, quotes }
  useEffect(() => {
    const take = () => void flow().overlay.take().then((o) => {
      if (!o) return
      const now = latest.current
      const typed = Boolean(now.chat && hasDraft(now.chat.id, 'repo'))
      const kept = o.fresh && !typed ? [] : now.quotes
      // The chat used last, in Flow too, unless something here waits to be sent.
      if (!kept.length && !typed) setId((cur) => lastChat() ?? cur)
      const q = o.quote
      setQuotes(q && !kept.some((x) => x.text === q.text && x.app === q.app) ? [...kept, q] : kept)
      setBlocked(o.blocked)
      setError(null)
      setPresses((n) => n + 1)
      refresh()
    })
    take()
    return flow().overlay.onOpen(take)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const creating = useRef(false)
  /** A new chat about the same repositories as `from`, which is new itself while nobody has written in it. */
  const start = async (from: RepoChat | null) => {
    if (creating.current || (from && !from.turns && !from.running)) return focusBox()
    creating.current = true
    setError(null)
    const repos = from ? chatRepoRequest(from.repos.map((x) => ({ path: x.repo, github: x.github, branch: x.branch, pr: x.pr?.number })), Boolean(from.machine)) : []
    const r = await flow().repoChats.create(repos, from?.machine ?? null)
      .catch((e: unknown) => ({ ok: false, error: String((e as Error)?.message ?? e), value: undefined }))
    creating.current = false
    if (!r.ok || !r.value) return setError(couldnt('start a chat', r.error))
    setMade(r.value)
    pick(r.value)
  }
  // Nobody has a chat to go on with: a press starts one.
  const none = Array.isArray(list) && !chats.length
  useEffect(() => {
    if (none && presses) void start(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [none, presses])

  const why = error ?? (list === null ? 'This Flow can’t keep chats yet. Update Flow.' : !list && down ? plainError(down) : null)
  // The window shows once the box can be typed in, or once there is a reason it can't be.
  const there = Boolean(chat || why)
  useEffect(() => {
    if (!presses || !there) return
    focusBox()
    flow().overlay.ready()
  }, [presses, there])

  const above = blocked || quotes.length > 0 ? (
    <div className="mb-2 flex min-w-0 flex-col gap-1.5">
      {blocked && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-border bg-surface px-3 py-2 text-[13px]" data-testid="overlay-blocked">
          <span className="min-w-0 flex-1">To bring in the text you highlight, turn on Flow under Accessibility in System Settings.</span>
          <Button variant="outline" size="sm" onClick={() => void flow().overlay.allow()}>Open System Settings</Button>
        </div>
      )}
      {quotes.map((q) => <QuoteCard key={`${q.app}\n${q.text}`} q={q} onRemove={() => (setQuotes((all) => all.filter((x) => x !== q)), focusBox())} />)}
    </div>
  ) : null

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg" data-testid="overlay">
      <header className={cn('flex h-11 flex-none items-center gap-1 border-b border-border px-2', DRAG)}>
        {chat ? <ChatPicker chat={chat} chats={chats} onPick={pick} onNew={() => void start(chat)} /> : <span className="px-2 text-[13px] font-medium">Flow</span>}
        <span className="flex-1" />
        {chat && (
          <Button variant="ghost" size="sm" className={NO_DRAG} onClick={() => void flow().overlay.openChat(chat.id)} data-testid="overlay-open-chat">
            Open in Flow<ArrowUpRight />
          </Button>
        )}
        <Button variant="ghost" size="icon" className={NO_DRAG} aria-label="Hide" title="Hide (Esc)" onClick={hide} data-testid="overlay-hide"><X /></Button>
      </header>
      {why && <p className="m-0 flex-none px-4 pt-3 text-[12px] text-failed" role="alert" data-testid="overlay-error">{why}</p>}
      {chat ? <Talk key={chat.id} chat={chat} quotes={quotes} above={above} sent={() => setQuotes([])} refresh={refresh} />
        : <div className="mt-auto px-6 pb-4">{above}</div>}
    </div>
  )
}

/** The conversation, as Flow's Chat shows it, with the way to what it settled on. */
function Talk({ chat, quotes, above, sent, refresh }: { chat: RepoChat; quotes: Quote[]; above: ReactNode; sent: () => void; refresh: () => void }) {
  const { running } = useChatSession(chat.id, 'repo')
  // An answer that ends: the list learns the chat's title, and what it is ready to build.
  const was = useRef(running)
  useEffect(() => {
    if (was.current && !running) refresh()
    was.current = running
  }, [running, refresh])
  const send = (text: string, files: Attachment[]) => {
    usedChat(chat.id)
    sent()
    void sendTurn(chat.id, 'repo', withQuotes(quotes, text), files)
  }
  const over = useMemo(() => ({ openFile: (path: string) => void flow().overlay.openChat(chat.id, path) }), [chat.id])
  const ready = running ? [] : changeRows(chatChanges(chat, chat.proposal)).filter((c) => c.state === 'offered')
  return (
    <Chat task={chat.id} session="repo" bare autoFocus over={over} empty={REPO_CHAT_EMPTY} onSend={send} sendable={quotes.length > 0}
      placeholder={quotes.length ? 'Ask about this' : undefined}
      aboveComposer={<>
        {ready.length > 0 && (
          <div className="mb-2 flex min-w-0 items-center gap-3 rounded-[10px] border border-border bg-surface px-3 py-2 text-[13px]" data-testid="overlay-ready">
            <span className="min-w-0 flex-1 truncate">{ready.length === 1 ? `Ready to build: ${ready[0].title}` : `${ready.length} changes ready to build`}</span>
            <Button variant="outline" size="sm" onClick={() => void flow().overlay.openChat(chat.id)}>Open in Flow</Button>
          </div>
        )}
        {above}
      </>} />
  )
}

function QuoteCard({ q, onRemove }: { q: Quote; onRemove: () => void }) {
  return (
    <div className="flex min-w-0 items-start gap-2 rounded-[10px] border border-border bg-surface-2 py-2 pr-1.5 pl-3" data-testid="overlay-quote">
      <TextQuote className="mt-0.5 size-3.5 flex-none text-muted" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[11px] text-muted">{q.app ? `From ${q.app}` : 'Highlighted text'}{q.cut && ` · only the first ${MAX_QUOTE.toLocaleString()} characters`}</span>
        <div className="max-h-28 overflow-y-auto text-[13px] leading-5 break-words whitespace-pre-wrap text-text" data-testid="overlay-quote-text">{q.text}</div>
      </div>
      <button type="button" aria-label="Leave this out" title="Leave this out" onClick={onRemove} data-testid="overlay-quote-remove"
        className="inline-flex size-5 flex-none cursor-pointer items-center justify-center rounded text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3"><X /></button>
    </div>
  )
}

/** Which chat this is, and the way to another or a new one. */
function ChatPicker({ chat, chats, onPick, onNew }: { chat: RepoChat; chats: RepoChat[]; onPick: (c: RepoChat) => void; onNew: () => void }) {
  const { open, setOpen, toggle, menu, list } = useMenu({ width: 'content', least: 280 })
  const item = 'flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] text-text outline-none hover:bg-hover focus-visible:bg-hover'
  const about = (c: RepoChat) => c.repos.map(repoChipLabel).join(', ')
  return (
    <div {...menu} className={cn('min-w-0', NO_DRAG)}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} onClick={toggle} title="Switch chat, or start a new one" data-testid="overlay-chat"
        className="flex h-8 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[13px] outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60">
        <span className="min-w-0 truncate font-medium text-text" data-testid="overlay-chat-title">{chat.title}</span>
        {about(chat) && <span className="max-w-40 flex-none truncate text-[11px] text-muted">{about(chat)}</span>}
        <ChevronDown className="size-3.5 flex-none text-muted" aria-hidden />
      </button>
      {open && (
        <div {...list} role="menu" className="max-w-[420px] rounded-lg border border-border-strong bg-surface-raised p-1 shadow-[var(--shadow-raised)]" data-testid="overlay-chats">
          <button type="button" role="menuitem" className={item} onClick={() => (setOpen(false), onNew())} data-testid="overlay-new"><Plus className="size-3.5 flex-none text-muted" aria-hidden />New chat</button>
          {chats.slice(0, RECENT).map((c) => (
            <button key={c.id} type="button" role="menuitem" className={item} onClick={() => (setOpen(false), onPick(c))} data-testid="overlay-pick">
              <Check className={cn('size-3.5 flex-none text-muted', c.id !== chat.id && 'invisible')} aria-hidden />
              <span className="min-w-0 flex-1 truncate">{c.title}</span>
              {about(c) && <span className="max-w-32 flex-none truncate text-[11px] text-muted">{about(c)}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
