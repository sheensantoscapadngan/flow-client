// Ask from anywhere (design.md section 59): the small window the shortcut opens over whatever app is in front. The
// text highlighted there is a quote above the box, or with none a picture of the app's window is. It opens ready for a
// new chat: type and send. Over the box are the repositories it is about, and over that the chats to go on with
// instead; what is typed and brought goes along to whichever is picked. The chats are Chat's own, so each goes on in
// Flow and here alike. Esc hides the window and the answer carries on.
import { ArrowUpRight, Check, ChevronDown, ImageOff, ImagePlus, LoaderCircle, MessageSquare, Plus, TextQuote, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { aboutOf, chatChanges, chatRepoRequest, DRAFT_SESSION, findChats, NEW_CHAT_TITLE, onlyHere, onlyHereLine, REPO_CHAT_EMPTY, repoChipLabel, titleFrom, type ChatAbout, type RepoChat } from '../../../shared/chats'
import { changeRows } from '../../../shared/chatchanges'
import type { Attachment } from '../../../shared/chat'
import { couldnt, plainError } from '../../../shared/errors'
import { asksOfWindow, goesOn, MAX_QUOTE, withQuotes, type OverlayNeeds, type Quote, type Seen } from '../../../shared/overlay'
import { otherMachines } from '../../../shared/terminal'
import { flow, timeAgo, usePoll } from '../api'
import { preparePicture, type Coming, type Prepared, type Upload } from '../attach'
import { Chat, filesWait, hasDraft, Lightbox, nothingSaid, putInBox, sendFromDraft, sendTurn, takeDraft, underWay, useChatSession, type TurnOptions } from '../components/Chat'
import { ChatAboutRow, ofRepo } from '../components/ChatAboutRow'
import { useMachines } from '../components/Machines'
import { Picker, type PickerItem } from '../components/Picker'
import { chatSeen, lastChat, usedChat } from '../last-chat'
import { THIS_MACHINE } from '../os'
import { repoNamed, startingRepo } from '../picks'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { useEscape } from '../ui/escape'
import { ChatRow } from './Chats'

const DRAG = '[-webkit-app-region:drag]'
const NO_DRAG = '[-webkit-app-region:no-drag]'
/** How many chats are offered over the box; the search at the top has them all. */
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
  const taken = flow().overlay.picture(of.id)
    .then((bytes) => (bytes?.length ? preparePicture(bytes as Uint8Array<ArrayBuffer>, nameOf(of), own(of)) : null)).catch(() => null)
  return { of, taken }
}
const notTaken = (of: Seen) => (own(of) ? 'Flow couldn’t read your screenshot.' : `Flow couldn’t take a picture of ${of.app || 'the window'}.`)

/** A file on its way to a chat with the message it goes with: a picture of a window, or one put in the box. */
interface Load {
  name: string
  kind: Attachment['kind']
  preview?: string
  /** What uploads; null when there is none after all (`none` says so). */
  ready: Promise<Parameters<Upload>[0] | null>
  none: string
}
const ofShot = (s: Shot): Load => ({ name: `${nameOf(s.of)}.png`, kind: 'image', preview: s.now?.preview, ready: s.taken, none: notTaken(s.of) })
const coming = (l: Load): Coming => ({
  name: l.name, type: l.kind === 'image' ? 'image/png' : 'application/octet-stream',
  file: l.ready.then((p) => (p ? new File([p.bytes], p.name, { type: p.type }) : Promise.reject(new Error(l.none))))
})

// The bytes of what was put in this window's boxes, by the chat and the id it has there: a file belongs to one chat, so
// it uploads again when the person takes what they wrote to another. The box of a chat not made yet has only these.
const putHere = new Map<string, Parameters<Upload>[0]>()
const hereKey = (chat: string | null, id: string) => `${chat ?? ''}\n${id}`
let holds = 0
const hold: Upload = async (file) => {
  const id = `here-${++holds}`
  putHere.set(hereKey(null, id), file)
  return { ok: true, value: { id, name: file.name, kind: file.type.startsWith('image/') ? 'image' : 'file', size: file.bytes.byteLength } }
}
const uploadTo = (chat: string): Upload => async (file) => {
  const r = await flow().repoChats.upload(chat, file)
  if (r.ok && r.value) putHere.set(hereKey(chat, r.value.id), file)
  return r
}
/** Files in a box of this window, as they go to another chat. */
const loadsOf = (chat: string | null, files: (Pick<Attachment, 'name' | 'kind' | 'preview'> & { id?: string })[]): Load[] => files.flatMap((f) => {
  const file = f.id ? putHere.get(hereKey(chat, f.id)) : undefined
  return file ? [{ name: f.name, kind: f.kind, preview: f.preview, ready: Promise.resolve(file), none: `${f.name} is gone.` }] : []
})

/** Uploads what goes with a message to its chat: the message shows as sent meanwhile, and one that goes back to the box
 * has them again. */
function carry(chat: string, loads: Load[]): { files: Attachment[]; options: TurnOptions } {
  const files = loads.map((l): Attachment => ({ id: '', name: l.name, kind: l.kind, preview: l.preview }))
  const none = new Set<Attachment>()
  const up = Promise.all(loads.map(async (l, i): Promise<string | null> => {
    const p = await l.ready
    if (!p) return (none.add(files[i]), l.none)
    const r = await uploadTo(chat)({ name: p.name, type: p.type, bytes: p.bytes })
      .catch((e: unknown) => ({ ok: false, error: String((e as Error)?.message ?? e), value: undefined }))
    if (!r.ok || !r.value) return r.error ? plainError(r.error) : `${l.name} was not accepted.`
    Object.assign(files[i], r.value, { preview: l.preview ?? (p as Partial<Prepared>).preview })
    return null
  }))
  return {
    files,
    options: {
      before: async () => (await up).find((x) => x) ?? null,
      unsent: (lost) => loads.flatMap((l, i) => (!lost.includes(files[i]) || none.has(files[i]) ? [] : [coming(l)]))
    }
  }
}

/** The person said they don't want pictures: the line that asks for macOS's permission stays away (Settings has it). */
const NO_PICTURES = 'flow.overlay.no-pictures'

/** Where a chat's words are kept (components/Chat.tsx); null is the chat not made yet. */
const boxOf = (chat: string | null): [string, string] => (chat ? [chat, 'repo'] : ['', DRAFT_SESSION])
/** What is typed and attached in one chat's box goes to another's. */
function takeAlong(from: string | null, to: string | null) {
  const d = from === to ? null : takeDraft(...boxOf(from))
  if (d) putInBox(...boxOf(to), d.text, [...loadsOf(from, d.files).map(coming), ...d.coming])
}

/** With no chat to go by: the repository New change opens with. */
const firstAbout = (): ChatAbout => ({ repos: [startingRepo()].flatMap((r) => (r ? [ofRepo(r)] : [])), machine: null })

export function Overlay() {
  const [list, refresh, down] = usePoll(() => flow().repoChats.list(), 5000, [])
  /** The chat shown; null is a new one, not made yet. */
  const [id, setId] = useState<string | null>(null)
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
  // A chat just made shows before the list has it, and by the title its first message gives it until that is answered:
  // Flow calls it by its repositories before.
  const [made, setMade] = useState<(RepoChat & { listed?: boolean }) | null>(null)
  const listed = made && list?.find((c) => c.id === made.id)
  useEffect(() => {
    if (!made || !Array.isArray(list)) return
    if (listed ? listed.turns > 0 : made.listed) setMade(null)
    else if (listed && !made.listed) setMade({ ...made, listed: true })
  }, [made, listed, list])
  const all = useMemo(() => [...(made ? [{ ...(list?.find((c) => c.id === made.id) ?? made), title: made.title }] : []), ...(list ?? []).filter((c) => c.id !== made?.id)], [made, list])
  const chats = useMemo(() => all.filter((c) => !c.closed), [all])
  const chat = id === null ? null : all.find((c) => c.id === id) ?? null
  useEscape(hide)
  useEffect(() => flow().overlay.shows(chat?.id ?? null), [chat?.id])

  // A new chat starts about what the chat used last is about, in Flow or here, until the person picks for it; a pick
  // holds until they have gone on with another chat since.
  const [last, setLast] = useState(lastChat)
  const [picked, setPicked] = useState<{ after: string | null; about: ChatAbout } | null>(null)
  const pick = picked && picked.after === (last?.id ?? null) ? picked.about : last?.about ?? null
  const from = all.find((c) => c.id === last?.id) ?? chats[0]
  const [machines] = useMachines()
  /** As it is, or on this computer when its machine was removed since. */
  const standing = (a: ChatAbout): ChatAbout => (!a.machine || !machines || otherMachines(machines).some((m) => m.id === a.machine) ? a
    : { machine: null, repos: a.repos.map((r) => ({ ...r, path: repoNamed(r.github ?? '')?.path ?? null })) })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const about = useMemo(() => standing(pick ?? (Array.isArray(list) && !from ? firstAbout() : aboutOf(from))), [pick, list, from, machines])
  const used = (chat: RepoChat) => (usedChat(chat), setLast(lastChat()))

  /** Goes on in a chat, or in a new one, with what is typed and brought here. */
  const go = (to: string | null) => {
    setError(null)
    // A chat made here whose first question was stopped has nothing in it: it goes with the question, unless they have
    // opened it in Flow, where they may be writing.
    const empty = made && made.id === chat?.id && to !== made.id && !chat.turns && nothingSaid(...boxOf(made.id)) && !chatSeen(made.id) ? made.id : null
    takeAlong(chat?.id ?? null, to)
    setId(to)
    const next = all.find((c) => c.id === to)
    if (next) used(next)
    if (empty) (setMade(null), void flow().repoChats.remove(empty).then(refresh))
    if (to === (chat?.id ?? null)) focusBox()
  }
  // The chat shown was deleted in Flow.
  const gone = id !== null && Array.isArray(list) && !chat
  useEffect(() => {
    if (!gone) return
    takeAlong(id, null)
    setId(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone])

  /** Its card shows the picture, or that there is none, once that is known. */
  const known = (shot: Shot) => void shot.taken.then((now) => setShots((all) => all.map((x) => (x.taken === shot.taken ? { ...x, now } : x))))
  /** A new picture of a window takes the place of the one before it. */
  const addShot = (of: Seen, kept?: Shot[]) => {
    const shot = shoot(of)
    setShots((all) => [...(kept ?? all).filter((x) => x.of.id !== of.id), shot])
    known(shot)
  }

  /** The last answer to a question from here, so one the person has not seen is there on the next press. */
  const ended = useRef<{ chat: string; at: number } | null>(null)
  /** When it came, in this chat; null for one they have read in Flow since. */
  const unread = (chat: string | null) => (ended.current && ended.current.chat === chat && ended.current.at > chatSeen(chat) ? ended.current.at : null)
  const latest = useRef({ id: chat?.id ?? null, quotes, shots })
  latest.current = { id: chat?.id ?? null, quotes, shots }
  useEffect(() => {
    const take = () => void flow().overlay.take().then((o) => {
      if (!o) return
      const now = latest.current
      const typed = hasDraft(...boxOf(now.id))
      const busy = underWay(...boxOf(now.id))
      const on = goesOn({ fresh: o.fresh, hidden: o.hidden, typed, busy, ended: unread(now.id) })
      const old = o.fresh && !typed
      if (old && !filesWait()) putHere.clear()
      const kept = old ? [] : now.quotes
      const keptShots = old ? [] : now.shots
      if (!on) setId(null)
      setLast(lastChat())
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

  /** A question that could not go after all: the window is back where it waits, if the person had hidden it. */
  const back = (to: RepoChat | null) => void flow().overlay.back().then((hidden) => hidden && (setId(to?.id ?? null), to && used(to)))

  const cant = about.machine ? onlyHere(about.repos) : []
  const cantLine = cant.length ? onlyHereLine(cant, about.machine!, THIS_MACHINE) : null
  const making = useRef<Promise<{ chat?: RepoChat; why?: string }> | null>(null)
  /** The chat for what was sent, or why there is none; questions sent while one is being made are all for that one. */
  const make = (title: string) => {
    if (making.current) return making.current
    const now = create(title)
    making.current = now
    void now.finally(() => making.current === now && (making.current = null))
    return now
  }
  const create = async (title: string): Promise<{ chat?: RepoChat; why?: string }> => {
    if (cantLine) return { why: cantLine }
    // Sent before the chats were read: what it is about may not be known here yet.
    const of = list === undefined && !pick ? await flow().repoChats.list().then((l) => {
      const c = l?.find((c) => c.id === last?.id) ?? l?.find((c) => !c.closed)
      return c ? standing(aboutOf(c)) : firstAbout()
    }, () => about) : about
    const r = await flow().repoChats.create(chatRepoRequest(of.repos, Boolean(of.machine)), of.machine)
      .catch((e: unknown) => ({ ok: false, error: String((e as Error)?.message ?? e), value: undefined }))
    return r.ok && r.value ? { chat: { ...r.value, title } } : { why: couldnt('start a chat', r.error) }
  }

  /** The first message of a new chat: it shows as sent at once, and the chat is made with it on its way. */
  const sendNew = (text: string, files: Attachment[]) => {
    const was = { quotes, shots: shots.filter((s) => s.now !== null) }
    const typed = loadsOf(null, files)
    const loads = [...was.shots.map(ofShot), ...typed]
    const whole = withQuotes(quotes, text)
    let why: string | null = null
    setQuotes([])
    setShots([])
    setError(null)
    void sendFromDraft(boxOf(null)[0], whole, loads.map((l) => ({ id: '', name: l.name, kind: l.kind, preview: l.preview })), async () => {
      const { chat: c, why: not } = await make(titleFrom(whole))
      why = not ?? null
      if (!c) return null
      const { files, options } = carry(c.id, loads)
      return { task: c.id, session: 'repo', files, options: { ...options, onRefused: () => back(c) }, chat: c }
    }, {
      made: ({ chat: c }) => {
        setMade(c)
        used(c)
        // Unless they have gone on in another chat meanwhile. What they typed since goes along.
        if (latest.current.id !== null) return
        takeAlong(null, c.id)
        setId(c.id)
      },
      back: (stopped) => {
        // After Stop that chat goes: the next question has one of its own.
        if (stopped) making.current = null
        else (setError(why), back(null))
        if (latest.current.id !== null) return { text: whole, files: [], unsent: () => loads.map(coming) }
        setQuotes((now) => [...was.quotes, ...now.filter((q) => !was.quotes.some((x) => x.text === q.text && x.app === q.app))])
        setShots((now) => [...was.shots.filter((x) => !now.some((s) => s.of.id === x.of.id)), ...now])
        was.shots.forEach(known)
        return { text, files: [], unsent: () => typed.map(coming) }
      },
      unused: ({ chat: c }) => void flow().repoChats.remove(c.id)
    })
  }

  const why = error ?? cantLine ?? (list === null ? 'This Flow can’t keep chats yet. Update Flow.' : !list && down ? plainError(down) : null)
  // The window shows once the box can be typed in, or once there is a reason it can't be.
  const there = Boolean(list || why)
  useEffect(() => {
    if (!presses || !there) return
    focusBox()
    flow().overlay.ready()
  }, [presses, there])

  const offered = offer && !shots.some((s) => s.of.id === offer.id) ? offer : null
  // However much is brought, the box and the chats stay in the window: the cards scroll by themselves.
  const above = needs || quotes.length > 0 || shots.length > 0 ? (
    <div className="mb-2 flex max-h-[45vh] min-w-0 flex-col gap-1.5 overflow-y-auto *:flex-none" data-testid="overlay-brought">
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

  const sent = () => (setQuotes([]), setShots([]))
  return (
    <div className="flex h-full min-h-0 flex-col bg-bg" data-testid="overlay">
      <header className={cn('flex h-11 flex-none items-center gap-1 border-b border-border px-2', DRAG)}>
        <ChatFinder key={presses} chat={chat} chats={chats} onPick={go} onClose={focusBox} />
        {chat && (
          <Button variant="ghost" size="sm" className={NO_DRAG} onClick={() => void flow().overlay.openChat(chat.id)} data-testid="overlay-open-chat">
            Open in Flow<ArrowUpRight />
          </Button>
        )}
        <Button variant="ghost" size="icon" className={NO_DRAG} aria-label="Hide" title="Hide (Esc)" onClick={hide} data-testid="overlay-hide"><X /></Button>
      </header>
      {why && <p className="m-0 flex-none px-6 pt-3 text-[12px] text-failed" role="alert" data-testid="overlay-error">{why}</p>}
      {list === null ? null : chat ? (
        <Talk key={chat.id} chat={chat} quotes={quotes} shots={shots} above={above} sent={sent} used={() => used(chat)} back={() => back(chat)}
          ended={() => (ended.current = { chat: chat.id, at: Date.now() })} refresh={refresh} />
      ) : (
        <Chat key="new" task="" session={DRAFT_SESSION} bare autoFocus over={NO_FILES} upload={hold} onSend={sendNew} sendable={quotes.length > 0}
          empty={chats.length ? { offer: <Recent chats={chats} onPick={go} /> } : REPO_CHAT_EMPTY}
          placeholder={quotes.length || shots.length ? 'Ask about this' : undefined}
          aboveComposer={<>{above}<ChatAboutRow key={presses} about={about} onChange={(about) => (setError(null), setPicked({ after: last?.id ?? null, about }))} onDone={focusBox} /></>} />
      )}
      {viewing && <Lightbox {...viewing} onClose={() => (setViewing(null), focusBox())} />}
    </div>
  )
}

/** A chat not made yet has no files to open. */
const NO_FILES = { openFile: () => {} }

/** The chats to go on with instead of a new one, newest first. */
function Recent({ chats, onPick }: { chats: RepoChat[]; onPick: (id: string) => void }) {
  return (
    <div className="flex flex-col gap-px px-3.5 pt-3 pb-4" data-testid="overlay-recent">
      <h2 className="m-0 px-2.5 pb-1 text-[12px] font-medium text-muted">Go on with a chat</h2>
      {chats.slice(0, RECENT).map((c) => <ChatRow key={c.id} c={c} active={false} onOpen={() => onPick(c.id)} />)}
    </div>
  )
}

/** The conversation, as Flow's Chat shows it, with the way to what it settled on. `back`: a question could not go after
 * all, and is in the box again. */
function Talk({ chat, quotes, shots, above, sent, used, back, ended, refresh }: {
  chat: RepoChat; quotes: Quote[]; shots: Shot[]; above: ReactNode; sent: () => void; used: () => void; back: () => void; ended: () => void; refresh: () => void
}) {
  const { running, answered, theirs } = useChatSession(chat.id, 'repo')
  // The answer to a question from here is there; and, once Flow has finished up after it, the list learns the chat's title and what it is ready
  // to build.
  const answering = running && !answered && !theirs
  const was = useRef({ running, answering })
  useEffect(() => {
    if (was.current.answering && !answering) ended()
    if (was.current.running && !running) refresh()
    was.current = { running, answering }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, answering, refresh])
  const send = (text: string, files: Attachment[]) => {
    used()
    sent()
    const going = shots.filter((s) => s.now !== null)
    if (!going.length) return void sendTurn(chat.id, 'repo', withQuotes(quotes, text), files)
    // The message shows as sent at once; the pictures upload meanwhile, one still being taken too.
    const pictures = carry(chat.id, going.map(ofShot))
    void sendTurn(chat.id, 'repo', withQuotes(quotes, text), [...pictures.files, ...files], { ...pictures.options, onRefused: back })
  }
  const over = useMemo(() => ({ openFile: (path: string) => void flow().overlay.openChat(chat.id, path) }), [chat.id])
  const upload = useMemo(() => uploadTo(chat.id), [chat.id])
  const ready = running ? [] : changeRows(chatChanges(chat, chat.proposal)).filter((c) => c.state === 'offered')
  return (
    <Chat task={chat.id} session="repo" bare autoFocus over={over} upload={upload} empty={REPO_CHAT_EMPTY} onSend={send} sendable={quotes.length > 0}
      placeholder={quotes.length || shots.length ? 'Ask about this' : undefined}
      aboveComposer={<>
        {chat.machine && chat.offline && <p className="m-0 mb-2 text-[12px] text-muted" data-testid="overlay-offline">Can’t reach {chat.machine} right now. This is the chat as it last was.</p>}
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

/** A card just put there is in sight, among more than fit. */
const inView = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' })
const lower = (t: string) => t.charAt(0).toLowerCase() + t.slice(1)

/** A picture of the window, opened large by a click: what goes with the message is there to see before it does. */
function ShotCard({ s, onOpen, onRemove }: { s: Shot; onOpen: (v: { src: string; name: string }) => void; onRemove: () => void }) {
  const name = own(s.of) ? 'Your screenshot' : `Picture of ${s.of.app || 'the window'}`
  const src = s.now?.preview
  return (
    <div ref={inView} className="flex min-w-0 items-center gap-3 rounded-[10px] border border-border bg-surface-2 py-1.5 pr-1.5 pl-1.5" data-testid="overlay-shot" data-state={s.now === undefined ? 'taking' : s.now ? 'there' : 'failed'}>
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
    <div ref={inView} className="flex min-w-0 items-start gap-2 rounded-[10px] border border-border bg-surface-2 py-2 pr-1.5 pl-3" data-testid="overlay-quote">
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

/** Which chat this is. A click makes it a search over every open chat, with a new one first. */
function ChatFinder({ chat, chats, onPick, onClose }: { chat: RepoChat | null; chats: RepoChat[]; onPick: (id: string | null) => void; onClose: () => void }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const about = (c: RepoChat) => [c.machine, ...c.repos.map(repoChipLabel)].filter(Boolean).join(', ')
  const here = <Check className="size-3.5" aria-label="Open now" />
  const found = findChats(chats, query).map((c): PickerItem => ({
    key: c.id, label: c.title, detail: about(c) || undefined, icon: <MessageSquare />, trail: c.id === chat?.id ? here : timeAgo(c.updated ?? c.created)
  }))
  if (open) return (
    <Picker label="Go to a chat" testid="overlay-chats" value={null} placeholder="Search your chats" className={cn('flex-1 px-1', NO_DRAG)} query={query} onQuery={setQuery}
      empty="No chat matches" onPick={(key) => onPick(key === NEW ? null : key)} onClose={() => (setOpen(false), onClose())}
      sections={query.trim() ? [{ title: '', items: found }]
        : [{ title: '', items: [{ key: NEW, label: 'New chat', icon: <Plus />, trail: chat ? undefined : here }] }, { title: 'Chats', items: found }]} />
  )
  return (
    <div className="flex min-w-0 flex-1">
      <button type="button" aria-haspopup="listbox" onClick={() => setOpen(true)} title="Go to another chat, or start a new one" data-testid="overlay-chat"
        className={cn('flex h-8 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[13px] outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60', NO_DRAG)}>
        <span className="min-w-0 truncate font-medium text-text" data-testid="overlay-chat-title">{chat?.title ?? NEW_CHAT_TITLE}</span>
        {chat && about(chat) && <span className="max-w-40 flex-none truncate text-[11px] text-muted">{about(chat)}</span>}
        <ChevronDown className="size-3.5 flex-none text-muted" aria-hidden />
      </button>
    </div>
  )
}
/** The search's own row for a new chat; a chat's id never reads so. */
const NEW = 'new'
