// Ask from anywhere (design.md section 59): the small window the shortcut opens over whatever app is in front. The
// text highlighted there is a quote above the box, or with none a picture of the app's window is; the conversation is
// one of Chat's own, the one used last unless the person picks another, so it goes on in Flow and here alike. Esc hides
// it and the answer carries on.
import { ArrowUpRight, Check, ChevronDown, ImageOff, ImagePlus, LoaderCircle, Plus, TextQuote, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { chatChanges, chatRepoRequest, repoChipLabel, REPO_CHAT_EMPTY, type RepoChat } from '../../../shared/chats'
import { changeRows } from '../../../shared/chatchanges'
import type { Attachment } from '../../../shared/chat'
import { couldnt, plainError } from '../../../shared/errors'
import { asksOfWindow, MAX_QUOTE, withQuotes, type OverlayNeeds, type Quote, type Seen } from '../../../shared/overlay'
import { flow, usePoll } from '../api'
import { dataUrl, prepare, type Prepared } from '../attach'
import { Chat, hasDraft, Lightbox, sendTurn, useChatSession } from '../components/Chat'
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

/** A picture of the window the person was at, from the moment it is taken. */
interface Shot {
  of: Seen
  /** The picture once it is there; null when none could be taken. */
  taken: Promise<Prepared | null>
  /** The same, once known. */
  now?: Prepared | null
}

/** The person's own screenshot, which has a number below any window's (main/overlay.ts). */
const own = (of: Seen) => of.id < 0
const nameOf = (of: Seen) => (own(of) ? 'Screenshot' : of.app || 'Window')

function shoot(of: Seen): Shot {
  const taken = flow().overlay.picture(of.id).then(async (bytes): Promise<Prepared | null> => {
    if (!bytes?.length) return null
    if (own(of)) return prepare(new File([bytes as Uint8Array<ArrayBuffer>], `${nameOf(of)}.png`, { type: 'image/png' }))
    const type = bytes[0] === 0xff ? 'image/jpeg' : 'image/png'
    const file = new Blob([bytes as Uint8Array<ArrayBuffer>], { type })
    return { name: `${nameOf(of)}.${type === 'image/png' ? 'png' : 'jpg'}`, type, bytes: await file.arrayBuffer(), kind: 'image', preview: await dataUrl(file) }
  }).catch(() => null)
  return { of, taken }
}
const notTaken = (of: Seen) => (own(of) ? 'Flow couldn’t read your screenshot.' : `Flow couldn’t take a picture of ${of.app || 'the window'}.`)

/** The person said they don't want pictures: the line that asks for macOS's permission stays away (Settings has it). */
const NO_PICTURES = 'flow.overlay.no-pictures'

export function Overlay() {
  const [list, refresh, down] = usePoll(() => flow().repoChats.list(), 5000, [])
  const [id, setId] = useState<string | null>(lastChat)
  const [quotes, setQuotes] = useState<Quote[]>([])
  const [shots, setShots] = useState<Shot[]>([])
  /** The window highlighted text came from: a picture of it is one click away. */
  const [offer, setOffer] = useState<Seen | null>(null)
  const [viewing, setViewing] = useState<{ src: string; name: string } | null>(null)
  /** What macOS does not let Flow do yet, of what this press was for. */
  const [needs, setNeeds] = useState<OverlayNeeds | null>(null)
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

  /** A new picture of a window takes the place of the one before it. */
  const addShot = (of: Seen, kept?: Shot[]) => {
    const shot = shoot(of)
    setShots((all) => [...(kept ?? all).filter((x) => x.of.id !== of.id), shot])
    void shot.taken.then((now) => setShots((all) => all.map((x) => (x.taken === shot.taken ? { ...x, now } : x))))
  }

  const latest = useRef({ chat, quotes, shots })
  latest.current = { chat, quotes, shots }
  useEffect(() => {
    const take = () => void flow().overlay.take().then((o) => {
      if (!o) return
      const now = latest.current
      const typed = Boolean(now.chat && hasDraft(now.chat.id, 'repo'))
      const old = o.fresh && !typed
      const kept = old ? [] : now.quotes
      const keptShots = old ? [] : now.shots
      // The chat used last, in Flow too, unless something here waits to be sent.
      if (!kept.length && !keptShots.length && !typed) setId((cur) => lastChat() ?? cur)
      const q = o.quote
      setQuotes(q && !kept.some((x) => x.text === q.text && x.app === q.app) ? [...kept, q] : kept)
      // A screenshot just taken says more closely what they ask about than the window does.
      const window = asksOfWindow(o) && !o.shot ? o.window : null
      if (o.shot) addShot({ id: o.shot, app: '' }, keptShots)
      else if (window && o.pictures) addShot(window, keptShots)
      else setShots(keptShots)
      setOffer(q && o.pictures ? o.window : null)
      setNeeds(o.blocked && !o.shot ? 'text' : window && !o.pictures && !localStorage.getItem(NO_PICTURES) ? 'pictures' : null)
      setViewing(null)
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

  const offered = offer && !shots.some((s) => s.of.id === offer.id) ? offer : null
  const above = needs || quotes.length > 0 || shots.length > 0 ? (
    <div className="mb-2 flex min-w-0 flex-col gap-1.5">
      {needs && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-border bg-surface px-3 py-2 text-[13px]" data-testid="overlay-blocked">
          <span className="min-w-56 flex-1">{needs === 'text' ? 'To bring in the text you highlight, turn on Flow under Accessibility in System Settings.'
            : `To bring in a picture of the window you’re looking at, turn on Flow under ${flow().overlay.recordingPage} in System Settings.`}</span>
          {needs === 'pictures' && (
            <Button variant="ghost" size="sm" onClick={() => (localStorage.setItem(NO_PICTURES, '1'), setNeeds(null), focusBox())} data-testid="overlay-no-pictures">Don’t ask again</Button>
          )}
          <Button variant="outline" size="sm" onClick={() => void flow().overlay.allow(needs)}>Open System Settings</Button>
        </div>
      )}
      {shots.map((s) => <ShotCard key={s.of.id} s={s} onOpen={setViewing} onRemove={() => (setShots((all) => all.filter((x) => x.taken !== s.taken)), focusBox())} />)}
      {quotes.map((q) => <QuoteCard key={`${q.app}\n${q.text}`} q={q} onRemove={() => (setQuotes((all) => all.filter((x) => x !== q)), focusBox())} />)}
      {offered && quotes.length > 0 && (
        <Button variant="ghost" size="sm" className="self-start text-muted" onClick={() => (addShot(offered), focusBox())} data-testid="overlay-add-picture">
          <ImagePlus />Add a picture of {offered.app || 'the window'}
        </Button>
      )}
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
      {chat ? <Talk key={chat.id} chat={chat} quotes={quotes} shots={shots} above={above} sent={() => (setQuotes([]), setShots([]))} back={() => void flow().overlay.back().then((hidden) => hidden && pick(chat))} refresh={refresh} />
        : <div className="mt-auto px-6 pb-4">{above}</div>}
      {viewing && <Lightbox {...viewing} onClose={() => (setViewing(null), focusBox())} />}
    </div>
  )
}

/** The conversation, as Flow's Chat shows it, with the way to what it settled on. `back`: a question could not go after
 * all, and is in the box again. */
function Talk({ chat, quotes, shots, above, sent, back, refresh }: {
  chat: RepoChat; quotes: Quote[]; shots: Shot[]; above: ReactNode; sent: () => void; back: () => void; refresh: () => void
}) {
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
    const going = shots.filter((s) => s.now !== null)
    if (!going.length) return void sendTurn(chat.id, 'repo', withQuotes(quotes, text), files)
    // The message shows as sent at once; the pictures upload meanwhile, one still being taken too.
    const pictures = going.map((s): Attachment => ({ id: '', name: `${nameOf(s.of)}.png`, kind: 'image', preview: s.now?.preview }))
    const none = new Set<Attachment>()
    const up = Promise.all(going.map(async (s, i): Promise<string | null> => {
      const p = await s.taken
      if (!p) return (none.add(pictures[i]), notTaken(s.of))
      const r = await flow().repoChats.upload(chat.id, { name: p.name, type: p.type, bytes: p.bytes })
        .catch((e: unknown) => ({ ok: false, error: String((e as Error)?.message ?? e), value: undefined }))
      if (!r.ok || !r.value) return r.error ? plainError(r.error) : own(s.of) ? 'Your screenshot was not accepted.' : `The picture of ${s.of.app || 'the window'} was not accepted.`
      Object.assign(pictures[i], r.value, { preview: p.preview })
      return null
    }))
    void sendTurn(chat.id, 'repo', withQuotes(quotes, text), [...pictures, ...files], {
      before: async () => (await up).find((x) => x) ?? null,
      onRefused: back,
      unsent: (lost) => going.flatMap((s, i) => (!lost.includes(pictures[i]) || none.has(pictures[i]) ? [] : [{
        name: pictures[i].name, type: 'image/png',
        file: s.taken.then((p) => (p ? new File([p.bytes], p.name, { type: p.type }) : Promise.reject(new Error(notTaken(s.of)))))
      }]))
    })
  }
  const over = useMemo(() => ({ openFile: (path: string) => void flow().overlay.openChat(chat.id, path) }), [chat.id])
  const ready = running ? [] : changeRows(chatChanges(chat, chat.proposal)).filter((c) => c.state === 'offered')
  return (
    <Chat task={chat.id} session="repo" bare autoFocus over={over} empty={REPO_CHAT_EMPTY} onSend={send} sendable={quotes.length > 0}
      placeholder={quotes.length || shots.length ? 'Ask about this' : undefined}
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

const lower = (t: string) => t.charAt(0).toLowerCase() + t.slice(1)

/** A picture of the window, opened large by a click: what goes with the message is there to see before it does. */
function ShotCard({ s, onOpen, onRemove }: { s: Shot; onOpen: (v: { src: string; name: string }) => void; onRemove: () => void }) {
  const name = own(s.of) ? 'Your screenshot' : `Picture of ${s.of.app || 'the window'}`
  const src = s.now?.preview
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-[10px] border border-border bg-surface-2 py-1.5 pr-1.5 pl-1.5" data-testid="overlay-shot" data-state={s.now === undefined ? 'taking' : s.now ? 'there' : 'failed'}>
      {src ? (
        <button type="button" onClick={() => onOpen({ src, name })} aria-label={`Open the ${lower(name)}`} title="Open"
          className="h-14 w-22 flex-none cursor-zoom-in overflow-hidden rounded-md border border-border outline-none focus-visible:ring-2 focus-visible:ring-ring/60" data-testid="overlay-shot-open">
          <img src={src} alt={name} className="size-full object-cover object-top" draggable={false} />
        </button>
      ) : (
        <span className="flex h-14 w-22 flex-none items-center justify-center rounded-md border border-border text-muted [&_svg]:size-4">
          {s.now === null ? <ImageOff aria-hidden /> : <LoaderCircle className="animate-spin" aria-hidden />}
        </span>
      )}
      <span role="status" className={cn('min-w-0 flex-1 text-[13px]', s.now === null ? 'text-muted' : 'text-text')}>{s.now === null ? notTaken(s.of) : name}</span>
      <button type="button" aria-label={`Leave out the ${lower(name)}`} title="Leave this out" onClick={onRemove} data-testid="overlay-shot-remove"
        className="inline-flex size-5 flex-none cursor-pointer items-center justify-center self-start rounded text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3"><X /></button>
    </div>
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
