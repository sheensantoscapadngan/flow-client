// Every conversation with Claude in the app (the plan session, the discussion, a finding's thread, a review thread)
// is this one chat. Flow owns the sessions; the chat draws them (src/shared/chat.ts folds the stream into turns) and
// sends turns. A turn reads as: what the person said and attached; one quiet row for the work ("Worked for 12s ·
// read 4 files, ran 2 commands"), which opens to the calls; then the answer. Messages typed while Claude works wait
// in a queue and go out in order; Stop (or Esc) interrupts the turn and the session goes on.
import { Check, Copy, FileText, Map as MapIcon, RotateCcw, TextQuote, X } from 'lucide-react'
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent, type ReactNode } from 'react'
import { chatKey, fileStamps, parseChat, turnFiles } from '../../../shared/chat-files'
import { ChatFilesContext, FileChips, type ChatFilesValue } from './ChatFiles'
import { MediaViewer, type Zoomed } from './Media'
import { answerText, chatBusy, linkIds, liveStatus, splitTurn, toChat, turnShots, turnSignature, workSummary, type Attachment, type ChatRef, type ChatTurn, type Note, type Step } from '../../../shared/chat'
import { chatRefs } from '../../../shared/chatrefs'
import { withoutLines } from '../../../shared/choose'
import { ChooseContext, SuggestedChoices, suggestedIn, threadOf, usePublishedChoose, type ChooseHost } from './SuggestedChoice'
import { usePublished, type RecordView } from './record/store'
import { dividerText, planTimeline, type TimelineEntry, type TimelineMarks } from '../../../shared/timeline'
import { DRAFT_SESSION } from '../../../shared/chats'
import type { StreamLine } from '../../../shared/types'
import type { TurnShare } from '../../../shared/turnshare'
import { readQuotes, type Quote } from '../../../shared/overlay'
import { answerMessage, nameIds } from '../../../shared/display'
import { useDisplay } from '../names'
import { queuedText } from '../../../shared/planquestions'
import type { ToolId } from '../../../shared/models'
import { signedOutText } from '../../../shared/signins'
import { runsOn, useCardEngine, useOpenMachine } from './Machines'
import { SignInAgain } from './SignInAgain'
import { LogView } from './LogView'
import { useStickToBottomContext } from 'use-stick-to-bottom'
import { Conversation, ConversationContent, ConversationEmptyState, ConversationFooter, ConversationScrollButton } from '../ai-elements/conversation'
import { Message, MessageAction, MessageActions, MessageContent, MessageResponse, type LinkHandler } from '../ai-elements/message'
import { PromptInput, PromptInputAddFiles, PromptInputAttachments, PromptInputFooter, PromptInputSubmit, PromptInputTextarea } from '../ai-elements/prompt-input'
import { Reasoning } from '../ai-elements/reasoning'
import { Shimmer } from '../ai-elements/shimmer'
import { Tool } from '../ai-elements/tool'
import { plainError } from '../../../shared/errors'
import { fileUrl, flow, sentUrl, timeAgo, WRITTEN_ONCE } from '../api'
import { drivesBrowser, paneAddress, watchTurn } from '../chat-browser'
import { askDock } from './ask-dock'
import { fileKey, notUp, useAttachments, type Coming, type Upload } from '../attach'
import { blocked, sentOf, type AttachedFile } from '../../../shared/attachments'
import { onComposerFiles } from '../composer'
import { Button } from '../ui/button'
import { Confirm } from '../ui/confirm'
import { cn } from '../ui/cn'
import * as Collapsible from '@radix-ui/react-collapsible'
import { ChevronRight, CircleCheck, Clock } from 'lucide-react'
import { actOnRow } from './record/Followed'

// ------------------------------------------------------------------------------------------------ session store
// One store per (task, session) so a turn keeps streaming, and the queue keeps going, when the person switches tabs.

interface Queued {
  key: string
  text: string
  files: Attachment[]
  /** An answer to a plan question (its key, `plan:Q1`): its row on Decisions says where its turn is (answerTurnOf). */
  answers?: string
  /** Taken out of the queue (its ✕, or Cancel on its row): what else goes with it (the answer taken back). */
  onUnqueue?: () => void
  /** Done before the message goes, with the message showing as sent meanwhile (a pasted pull request joins the chat, a
   * picture uploads and gets its id in `files`): answers why it could not be, and the message is then back in the box. */
  before?: () => Promise<string | null>
  /** Uploads its own files meanwhile: of `files`, the ones with no id yet, for a message that goes back to the box. */
  unsent?: (files: Attachment[]) => Coming[]
  /** What `before` answered kept it from going, and nobody had stopped it: it is back in the box. */
  onRefused?: () => void
}

/** What sendTurn takes beside the words: an answer to a plan question, and what taking it out of the queue undoes. */
export type TurnOptions = Pick<Queued, 'answers' | 'onUnqueue' | 'before' | 'unsent' | 'onRefused'>

interface Session {
  task: string
  session: string
  lines: StreamLine[]
  running: boolean
  /** The running turn's answer is whole (flow's `answered`): the box is free while flow finishes its bookkeeping, and
   * a message sent now waits for that, not for the answer. */
  answered: boolean
  finishing: boolean
  stopping: boolean
  /** Done was clicked while Flow's reply runs: it goes once the reply (and what was queued) ends. */
  after: boolean
  error: string | null
  queue: Queued[]
  /** The message whose turn runs now. */
  current: Queued | null
  /** The answers (their keys) whose turn ended in an error. */
  failed: readonly string[]
  /** Set by Stop: the turn ends and the queue goes back to the box instead of going out. */
  stopped: boolean
  returned: Queued[]
  /** The transcript has come back (or failed): an empty session is really empty. */
  loaded: boolean
  /** A reload of the transcript is in flight. */
  reloading?: boolean
  /** The turn another window sent, running now (shared/turnshare.ts); `joined`: this window came in the middle of it,
   * so its lines are read from the transcript. */
  remote?: { id: string; joined: boolean }
  /** The other window's turn ran while this one's message waited for it: the transcript has it. */
  missed?: boolean
  /** Stop, while a message's own files upload: Flow has nothing of it yet. */
  halt?: () => void
  /** The transcript is to be read whole again once the read under way ends. */
  reread?: boolean
  listeners: Set<() => void>
  snapshot: Snapshot
}

interface Snapshot {
  lines: StreamLine[]
  running: boolean
  /** The turn that runs was sent by the other window. */
  theirs: boolean
  answered: boolean
  finishing: boolean
  stopping: boolean
  after: boolean
  error: string | null
  queue: Queued[]
  current: Queued | null
  failed: readonly string[]
  returned: Queued[]
  loaded: boolean
}

const sessions = new Map<string, Session>()
let keys = 0

// ---- a conversation in two windows: the turns the other one sends, drawn here as they run

/** Turns that ended while this window was asking which run. */
const ended = new Set<string>()
let sharing = false
function followShares() {
  if (sharing) return
  sharing = true
  flow().turnShare?.on(onShare)
}

function onShare(v: TurnShare) {
  const s = sessions.get(`${v.name}\u0000${v.session}`)
  if ('stop' in v) {
    if (s?.running) (s.stopped = s.stopping = v.stop), emit(s)
    return
  }
  if ('end' in v) ended.add(v.id)
  // Not read yet: what runs is asked for once it is (joinRunning).
  if (!s?.loaded) return
  if ('start' in v) {
    // This window's own message waits for this turn (main/turnshare.ts).
    if (s.running) return void (s.missed = true)
    s.remote = { id: v.id, joined: false }
    s.lines = [...s.lines, { type: 'user_message', text: v.start.text, at: v.start.at, attachments: v.start.files }]
    s.running = true
    s.answered = false
    s.error = null
    return emit(s)
  }
  if (s.remote?.id !== v.id) return
  if ('line' in v) {
    if (s.remote.joined) return
    s.lines = [...s.lines, v.line]
    if (v.line.type === 'flow' && v.line.event === 'answered') s.answered = true
    return emitSoon(s)
  }
  const { joined } = s.remote
  s.remote = undefined
  s.running = s.answered = s.stopping = false
  if (!v.end.ok) {
    s.error = v.end.error ? plainError(v.end.error) : 'The turn did not finish'
    // Never taken: the window that sent it has it back in its box.
    if (!joined && s.lines[s.lines.length - 1]?.type === 'user_message') s.lines = s.lines.slice(0, -1)
  }
  if (joined) reload(s, true)
  if (s.stopped) {
    s.stopped = false
    s.returned = [...s.returned, ...s.queue.filter((x) => !x.answers)]
    s.queue = []
  }
  emit(s)
  if (!nextTurn(s)) catchUp(s)
}

/** The next message in the queue goes out. False when none waits. */
function nextTurn(s: Session): boolean {
  const next = s.queue[0]
  if (!next) return false
  s.queue = s.queue.slice(1)
  void runTurn(s, next)
  return true
}

const soon = new Set<Session>()
/** Draws at most every 30 ms, as a turn of its own does. */
function emitSoon(s: Session) {
  if (soon.has(s)) return
  soon.add(s)
  setTimeout(() => (soon.delete(s), emit(s)), 30)
}

/** Takes what the other window sent while this one's own message waited or ran: the transcript has both in the order
 * they went, and yet another may run by now. Asked at the end of every turn until it has been read (reload). */
function catchUp(s: Session) {
  if (!s.missed) return
  reload(s, true)
  void joinRunning(s)
}

/** A window that opens a chat in the middle of a turn the other one sent follows its transcript until it ends. */
async function joinRunning(s: Session) {
  const now = (await flow().turnShare?.now().catch(() => [])) ?? []
  const t = now.find((x) => x.name === s.task && x.session === s.session)
  if (!t || ended.has(t.id)) return
  // A message sent here meanwhile waits for it: the transcript is read again after.
  if (s.running) return void (s.missed = true)
  s.remote = { id: t.id, joined: true }
  s.running = true
  emit(s)
  const timer = setInterval(() => {
    if (s.remote?.id !== t.id) return clearInterval(timer)
    void flow().transcript(s.task, s.session).then((lines) => {
      if (s.remote?.id === t.id && lines.length > s.lines.length) (s.lines = lines), emit(s)
    }).catch(() => {})
  }, 1000)
}

function sessionOf(task: string, session: string): Session {
  const key = `${task}\u0000${session}`
  let s = sessions.get(key)
  if (!s) {
    const snapshot: Snapshot = { lines: [], running: false, theirs: false, answered: false, finishing: false, stopping: false, after: false, error: null, queue: [], current: null, failed: [], returned: [], loaded: false }
    s = { task, session, lines: [], running: false, answered: false, finishing: false, stopping: false, after: false, error: null, queue: [], current: null, failed: [], stopped: false, returned: [], loaded: false, listeners: new Set(), snapshot }
    sessions.set(key, s)
    const ss = s
    if (session === 'repo') followShares()
    // The box with no chat yet (shared/chats.ts DRAFT_SESSION) has nothing to read: sending starts a chat.
    if (session === DRAFT_SESSION) {
      s.loaded = true
      s.snapshot = { ...snapshot, loaded: true }
      return s
    }
    flow()
      .transcript(task, session)
      .then((lines) => {
        // A turn that started before the transcript arrived streams its own lines; keep those.
        if (!ss.lines.length && !ss.running) ss.lines = lines
        // What was said before them is read once it ends.
        else if (session === 'repo' && lines.length) ss.missed = true
        ss.loaded = true
        emit(ss)
        if (session === 'repo') void joinRunning(ss)
      })
      .catch(() => ((ss.loaded = true), emit(ss)))
  }
  return s
}

function emit(s: Session) {
  // A message that waits goes next: it is never idle between two of them, so what waits for its replies waits for all.
  const running = s.running || (s.queue.length > 0 && !s.stopped)
  s.snapshot = { lines: s.lines, running, theirs: s.remote !== undefined, answered: s.answered, finishing: s.finishing, stopping: s.stopping, after: s.after, error: s.error, queue: s.queue, current: s.current, failed: s.failed, returned: s.returned, loaded: s.loaded }
  for (const l of s.listeners) l()
}

/** What follows from a turn's lines as they arrive, beyond its chat (a choice recorded in a thread goes to the plan's
 * conversation, planAnswer.ts): each hook sees every live line once, never a transcript read back. */
const lineHooks = new Set<(task: string, session: string, l: StreamLine) => void>()
export function onTurnLine(hook: (task: string, session: string, l: StreamLine) => void): () => void {
  lineHooks.add(hook)
  return () => void lineHooks.delete(hook)
}

/** Runs one streamed call, drawing at most every 30 ms (a timer, so a hidden window still catches up). */
async function stream(s: Session, call: (onLine: (l: StreamLine) => void) => Promise<{ ok: boolean; error?: string; unsent?: boolean }>) {
  s.running = true
  s.answered = false
  s.error = null
  emit(s)
  let pending = false
  const onLine = (l: StreamLine) => {
    s.lines = [...s.lines, l]
    for (const hook of lineHooks) hook(s.task, s.session, l)
    // Drawn at once: the box frees the moment the answer is whole.
    if (l.type === 'flow' && l.event === 'answered') {
      s.answered = true
      emit(s)
      return
    }
    if (!pending) {
      pending = true
      setTimeout(() => ((pending = false), emit(s)), 30)
    }
  }
  const r: { ok: boolean; error?: string; unsent?: boolean } = await call(onLine).catch((e) => ({ ok: false, error: String(e?.message ?? e) }))
  s.running = false
  s.answered = false
  s.stopping = false
  if (!r.ok) s.error = r.error ? plainError(r.error) : 'The turn did not finish'
  emit(s)
  return r
}

async function runTurn(s: Session, q: Queued) {
  // The person's words show at once; flow's turn_start for them is folded into this one.
  let said: StreamLine = { type: 'user_message', text: q.text, at: new Date().toISOString(), attachments: q.files }
  s.lines = [...s.lines, said]
  s.stopped = false
  s.current = q
  if (q.answers) s.failed = s.failed.filter((k) => k !== q.answers)
  if (q.before) {
    s.running = true
    s.error = null
    emit(s)
    const ready = q.before()
    const why = await (q.unsent ? Promise.race([ready, new Promise<null>((done) => (s.halt = () => done(null)))]) : ready)
    s.halt = undefined
    if (why || s.stopped) {
      s.running = s.stopping = s.stopped = false
      s.current = null
      s.error = why
      s.lines = s.lines.slice(0, -1)
      s.returned = [...s.returned, q, ...s.queue]
      s.queue = []
      emit(s)
      catchUp(s)
      if (why) q.onRefused?.()
      return { ok: false, error: why ?? undefined }
    }
    const shown = said
    said = { ...shown, attachments: q.files.map((f) => ({ ...f })) }
    s.lines = s.lines.map((l) => (l === shown ? said : l))
    emit(s)
  }
  // A card's chat may drive Flow's browser: the pane's page goes with the turn, and its browser steps open the pane's
  // live tab (chat-browser.ts).
  let heard = false
  let began = false
  const sent = await stream(s, (onLine) => {
    const turn = watchTurn(s.task, s.session, (l) => ((heard = true), (began ||= l.type === 'flow' && l.event === 'turn_start'), onLine(l)))
    const at = drivesBrowser(s.session) ? paneAddress(s.task) : undefined
    return flow().turn(s.task, s.session, q.text, q.files, turn.onLine, at, askDock.askedAt(s.task, s.session)).finally(turn.end)
  })
  // Flow never got it: whoever sent it hears so.
  const r = sent.unsent ? { ...sent, ok: false } : sent
  s.current = null
  if (!r.ok && !s.stopped && q.answers) s.failed = [...s.failed, q.answers]
  // Flow never took the message (its Flow could not be reached, or refused it before a turn began): it is not left
  // showing as sent with an answer on its way. It is back in the box to send again, under why (stream's error); an
  // answer to a plan question stays on its own row, which offers Try again.
  // The same for one stopped while it waited for the other window's turn (main/turnshare.ts).
  if ((r.unsent || (!r.ok && !heard && !s.stopped)) && s.lines[s.lines.length - 1]?.type === 'user_message') {
    s.lines = s.lines.slice(0, -1)
    if (!q.answers) s.returned = [...s.returned, q]
  } else if (s.missed && heard && !began && s.lines.includes(said)) {
    // It ended before its turn began (the code it reads could not be had), so the transcript, which is read again now,
    // has nothing of it: it is back in the box as well.
    const at = s.lines.indexOf(said)
    if (!s.stopped) s.error ??= toChat(s.lines.slice(at)).at(-1)?.error ?? null
    s.lines = s.lines.slice(0, at)
    s.returned = [...s.returned, q]
  }
  emit(s)
  if (s.stopped) {
    // Stopped on purpose: what was queued goes back to the box, to send again or change. An answer to a plan question
    // stays recorded, on its row, which offers to send it to the plan again (shared/planquestions.ts takingInLine).
    s.stopped = false
    if (s.queue.length) {
      s.returned = [...s.returned, ...s.queue.filter((x) => !x.answers)]
      s.queue = []
      emit(s)
    }
    catchUp(s)
    return r
  }
  if (!nextTurn(s)) catchUp(s)
  return r
}

/** Sends a message, or queues it while a turn runs. An answer to a plan question waiting in the queue already is
 * answered again in its place: the newer answer goes instead. */
export function sendTurn(task: string, session: string, text: string, files: Attachment[] = [], o: TurnOptions = {}) {
  const s = sessionOf(task, session)
  const q: Queued = { key: `q${keys++}`, text, files, ...o }
  if (s.running) {
    const was = o.answers ? s.queue.findIndex((x) => x.answers === o.answers) : -1
    s.queue = was < 0 ? [...s.queue, q] : s.queue.map((x, i) => (i === was ? q : x))
    if (o.answers) s.failed = s.failed.filter((k) => k !== o.answers)
    emit(s)
    return Promise.resolve({ ok: true })
  }
  return runTurn(s, q)
}

/** A chat made for a message: where it goes, and what goes with it when that differs (files that upload to the chat). */
export interface MadeChat {
  task: string
  session: string
  files?: Attachment[]
  options?: TurnOptions
}

/**
 * Sends from the box with no chat yet (shared/chats.ts DRAFT_SESSION): the message shows at once as sent, with the
 * chat working, while `create` makes the chat (an engine round trip); then it goes to that chat as its first message,
 * and `made` hears of it in the same breath, so the chat shows with the message in it. Answers the chat, or null when
 * there is none: the message is back in the box to send again, as `back` says it when it is more than was typed.
 * After Stop a chat that is made all the same is `unused`.
 */
export async function sendFromDraft<T extends MadeChat>(task: string, text: string, files: Attachment[], create: () => Promise<T | null>, o: {
  made?: (chat: T) => void
  back?: (stopped: boolean) => Pick<Queued, 'text' | 'files' | 'unsent'>
  unused?: (chat: T) => void
} = {}): Promise<T | null> {
  const d = sessionOf(task, DRAFT_SESSION)
  d.stopped = false
  d.lines = [...d.lines, { type: 'user_message', text, at: new Date().toISOString(), attachments: files }]
  d.running = true
  emit(d)
  // Stop is for every message on its way here.
  const before = d.halt
  const halted = new Promise<null>((done) => (d.halt = () => (before?.(), done(null))))
  const making = create()
  const chat = await Promise.race([making, halted])
  if (!chat) void making.then((late) => late && o.unused?.(late))
  const stopped = d.stopped
  d.halt = undefined
  d.running = d.stopping = false
  d.lines = []
  if (!chat) d.returned = [...d.returned, { key: `q${keys++}`, text, files, ...o.back?.(stopped) }]
  else {
    void sendTurn(chat.task, chat.session, text, chat.files ?? files, chat.options)
    o.made?.(chat)
  }
  emit(d)
  return chat
}

/** A question sent from this window, or its answer, is on its way in a conversation, or a question waits to go or to be
 * back in its box. Flow finishing up after an answer that is there is neither. */
export function underWay(task: string, session: string): boolean {
  const s = sessions.get(`${task}\u0000${session}`)
  return Boolean(s && ((s.running && !s.answered && !s.remote) || s.queue.length || s.returned.length))
}

/** Nothing was ever said in a conversation this window has read: its only question came back to the box. */
export function nothingSaid(task: string, session: string): boolean {
  const s = sessions.get(`${task}\u0000${session}`)
  return Boolean(s?.loaded && !s.lines.length && !s.running && !s.queue.length)
}

/** A file put in some box may still be wanted there: it waits in one, or is in a message that can come back to one. */
export const filesWait = () => [...drafts.values()].some((d) => d.files.length || d.coming.length)
  || [...sessions.values()].some((s) => s.running || s.queue.length || s.returned.length)

/** Takes what is typed and attached in a conversation's box out of it, for another one's (putInBox). */
export function takeDraft(task: string, session: string): Draft | null {
  const key = `${task}\u0000${session}`
  const draft = drafts.get(key)
  drafts.delete(key)
  return draft ?? null
}

/** What is typed and attached in one of a card's boxes goes to another, one not shown yet, after what is there: a
 * card's chats share its files. */
export function moveDraft(task: string, from: string, to: string) {
  const draft = takeDraft(task, from)
  const there = takeDraft(task, to)
  if (!draft && !there) return
  const all = [there, draft].flatMap((d) => d ?? [])
  drafts.set(`${task}\u0000${to}`, { text: all.map((d) => d.text).filter(Boolean).join('\n\n'), files: all.flatMap((d) => d.files), coming: all.flatMap((d) => d.coming) })
}

/** Puts words and files in a conversation's box, after what is there; the files upload to that conversation. */
export function putInBox(task: string, session: string, text: string, files: Coming[]) {
  const s = sessionOf(task, session)
  s.returned = [...s.returned, { key: `q${keys++}`, text, files: [], unsent: () => files }]
  emit(s)
}

/** The queued messages Stop sent back, taken once by the box. */
function takeReturned(task: string, session: string): Queued[] {
  const s = sessionOf(task, session)
  const r = s.returned
  if (!r.length) return r
  s.returned = []
  emit(s)
  return r
}

export function unqueue(task: string, session: string, key: string) {
  const s = sessionOf(task, session)
  const q = s.queue.find((x) => x.key === key)
  if (!q) return
  s.queue = s.queue.filter((x) => x !== q)
  emit(s)
  q.onUnqueue?.()
}

/** Cancel on a plan question's answer still waiting in the queue: out of the queue, and taken back with it. False when
 * it is not waiting there. */
export function unqueueAnswer(task: string, session: string, answers: string): boolean {
  const q = sessionOf(task, session).queue.find((x) => x.answers === answers)
  if (q) unqueue(task, session, q.key)
  return Boolean(q)
}

// The box taking focus gets the conversation's next turn and its agent ready (design.md section 45), so Send pays no
// start: at most once a minute per conversation (a card's, or a repository chat's), on a Flow that has it.
const WARM_EVERY_MS = 60_000
const warmedAt = new Map<string, number>()
const warmable = (session: string) => session === 'plan' || session === 'discuss' || session === 'repo'
  || session.startsWith('thread:') || (session.startsWith('chat:') && session !== DRAFT_SESSION)

function warmTurn(task: string, session: string) {
  const key = `${task}\u0000${session}`
  const now = Date.now()
  if (!warmable(session) || now - (warmedAt.get(key) ?? 0) < WARM_EVERY_MS) return
  warmedAt.set(key, now)
  // A head start only: nothing to say when it does not happen, the turn then starts when it is sent.
  void flow().warmTurn(task, session).catch(() => {})
}

export async function stopTurn(task: string, session: string) {
  const s = sessionOf(task, session)
  if (s.stopping) return
  s.stopping = true
  s.stopped = true
  emit(s)
  if (s.halt) return s.halt()
  // Not an intent: a repository's chat (no card) stops the same way.
  const r = await flow().stopTurn(task, session)
  if (!r.ok) {
    s.stopped = false
    s.stopping = false
    s.error = r.error ? plainError(r.error) : 'Flow did not stop'
    emit(s)
  }
}

/** A session's lines as the app holds them now, for code outside a view (Repair with Claude's close). */
export const sessionLines = (task: string, session: string) => sessionOf(task, session).lines

/** Forgets what the app holds of a session, for one that starts over (a new Repair with Claude). */
export function resetSession(task: string, session: string) {
  const s = sessionOf(task, session)
  if (s.running) return
  s.lines = []
  s.queue = []
  s.failed = []
  s.returned = []
  s.error = null
  emit(s)
}

/** Resolves once nothing runs in the session and nothing waits to go out. */
function idle(s: Session): Promise<void> {
  return new Promise((done) => {
    const heard = () => {
      if (s.running || s.queue.length) return
      s.listeners.delete(heard)
      done()
    }
    s.listeners.add(heard)
    heard()
  })
}

/** Ends the session. Clicked while Flow's reply runs, it shows at once that it goes when the reply ends, and does. */
export async function finishSession(task: string, session: 'plan' | 'discuss' | 'stack-init' | 'repair' | `chat:${string}`) {
  const s = sessionOf(task, session)
  s.finishing = true
  if (s.running || s.queue.length) {
    s.after = true
    emit(s)
    await idle(s)
    s.after = false
  }
  const r = await stream(s, (onLine) => flow().done(task, session, onLine))
  s.finishing = false
  // The box is never refused while Done runs: what was sent meanwhile goes out now, as the next turn.
  nextTurn(s)
  emit(s)
  return r
}

/** Ends the session (validates the plan and reviews it, or checks the fixes: the discussion's, or a chat's that may
 * edit, `chat:<id>`); it always reads "Done". */
export function ChatDone({ task, session, onDone }: { task: string; session: 'plan' | 'discuss' | `chat:${string}`; onDone?: () => void }) {
  const snap = useSession(task, session)
  // Nothing said yet, nothing to end: no standing button.
  if (!snap.lines.length) return null
  const label = session === 'plan' ? 'Done planning' : 'Done discussing'
  // Never refused while Flow answers: it says it goes once the reply ends.
  return (
    <Button variant="outline" size="sm" data-testid="chat-done" data-phase={snap.after ? 'saved' : snap.finishing ? 'running' : undefined}
      data-intent={session.startsWith('chat:') ? 'chat.card_done' : 'check.edits'} loading={snap.finishing && !snap.after}
      onClick={() => !snap.finishing && void finishSession(task, session).then((r) => r.ok && onDone?.())}>
      {snap.after ? `${label}: goes when Flow’s reply ends` : session === 'plan' ? 'Done planning' : 'Done discussing'}
    </Button>
  )
}

/**
 * Takes the transcript again while nothing is in flight here, so turns made elsewhere (the plan review the primary
 * button starts, a turn from the terminal) show without a restart. Only a longer transcript replaces what is shown,
 * or any (`whole`): a turn followed from its middle has ended, and the transcript is all there is of it.
 */
function reload(s: Session, whole = false) {
  if (s.running || s.session === DRAFT_SESSION) return
  // What is being read may be from before the turn that just ended: it is read once more.
  if (s.reloading) return void (s.reread ||= whole)
  s.reloading = true
  flow()
    .transcript(s.task, s.session)
    .then((lines) => {
      if (!s.running && (whole || lines.length > s.lines.length)) {
        if (whole) s.missed = false
        s.lines = lines
        emit(s)
      }
    })
    .catch(() => {})
    .finally(() => {
      s.reloading = false
      if (!s.reread) return
      s.reread = false
      reload(s, true)
    })
}

/** Follows a session's transcript closely while a turn runs there that nobody sent from here (a kept edit Flow makes once
 * the code is free, shared/chatsteps.ts), and takes it once more when it ends. */
export function useFollowed(task: string, session: string, on: boolean) {
  useEffect(() => {
    if (!on) return
    const s = sessionOf(task, session)
    reload(s)
    const timer = setInterval(() => reload(s), 1000)
    return () => (clearInterval(timer), reload(s))
  }, [task, session, on])
}

/** A session's lines and state, for views that draw it their own way (setting up how a repo runs). */
export function useChatSession(task: string, session: string) {
  return useSession(task, session)
}

/** A session's lines once its transcript has come (the same read the chat shows): what ⌘F searches (design.md
 * section 44), without opening the chat. */
export function chatLines(task: string, session: string): Promise<StreamLine[]> {
  const s = sessionOf(task, session)
  if (s.loaded) return Promise.resolve(s.lines)
  return new Promise((done) => {
    const heard = () => {
      if (!s.loaded) return
      s.listeners.delete(heard)
      done(s.lines)
    }
    s.listeners.add(heard)
  })
}

function useSession(task: string, session: string) {
  const s = sessionOf(task, session)
  useEffect(() => {
    const again = () => document.visibilityState === 'visible' && reload(s)
    const timer = setInterval(again, 10_000)
    window.addEventListener('focus', again)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', again)
    }
  }, [s])
  return useSyncExternalStore(
    (cb) => (s.listeners.add(cb), () => s.listeners.delete(cb)),
    () => s.snapshot
  )
}

/**
 * The turns of a transcript, keeping each unchanged turn the same object between renders, so a long transcript only
 * redraws the turn that is streaming.
 */
function useTurns(lines: StreamLine[]): ChatTurn[] {
  const cache = useRef(new Map<string, { sig: string; turn: ChatTurn }>())
  return useMemo(() => {
    const next = new Map<string, { sig: string; turn: ChatTurn }>()
    const turns = toChat(lines).map((t) => {
      const sig = turnSignature(t)
      const hit = cache.current.get(t.id)
      const kept = hit && hit.sig === sig ? hit.turn : t
      next.set(t.id, { sig, turn: kept })
      return kept
    })
    cache.current = next
    return turns
  }, [lines])
}

// ------------------------------------------------------------------------------------------------ view

/** A passage thread's first message without the passage it quotes, which the thread shows above it (InlineAsk). */
const withoutPassage = (text: string) => text.replace(/^About this passage \(.*?\):\n\n(?:> ?.*\n)+\n/, '')

export interface Pending {
  message: string
  nonce: number
  send: boolean // send at once, or only put it in the box
}

const sentNonces = new Set<number>()

/** Where the plan was approved, or reopened: a quiet rule with "Plan settled · 18h ago" (shared/timeline.ts). */
function Divider({ label, at }: { label: string; at: number | null }) {
  return (
    <div className="flex items-center gap-3 py-1 text-[12px] text-muted" role="separator" data-testid="chat-divider" data-label={label}>
      <span className="h-px flex-1 bg-border" />
      <span title={at == null ? undefined : new Date(at).toLocaleString()}>{dividerText(label, at, timeAgo)}</span>
      <span className="h-px flex-1 bg-border" />
    </div>
  )
}
/** What is typed and attached in a conversation's box: the files there, and those still on their way. */
interface Draft { text: string; files: AttachedFile[]; coming: Coming[] }
const drafts = new Map<string, Draft>()
/** Something is typed or attached in a conversation's box, not sent. */
export const hasDraft = (task: string, session: string) => drafts.has(`${task}\u0000${session}`)
/** A card's reading column, the same as its head and tabs: 880 wide with 24 px sides. */
const COLUMN = 'mx-auto w-full max-w-[880px] px-6'

const clock = (t: number | null) => (t == null ? '' : new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
const fullTime = (t: number | null) => (t == null ? undefined : new Date(t).toLocaleString())

export function Chat({
  task,
  session,
  title,
  empty,
  suggestions = [],
  pending,
  links,
  onLink,
  bare,
  closed,
  aboveComposer,
  atEnd,
  compact,
  flush,
  autoFocus,
  preface,
  marks,
  only,
  onSend,
  onPasteText,
  sendable,
  placeholder,
  choose,
  over,
  upload: uploadTo,
  className
}: {
  task: string
  session: string
  title?: string
  /** What an empty conversation says; or what it offers in its place, which scrolls by itself from its top. */
  empty?: string | { offer: ReactNode }
  suggestions?: string[]
  pending?: Pending | null
  /** IDs the card knows (finding keys, behaviour, decision and scenario IDs), the panel each opens and its name
   * (shared/chatrefs.ts). Without it, a chat on a card (a thread) takes the card's record's, and opens them there. */
  links?: Record<string, string | ChatRef>
  onLink?: LinkHandler
  /** The page's own chat: no box, no title row; it takes the height it is given and only the transcript scrolls. */
  bare?: boolean
  /** The card is finished: the transcript only, no box. */
  closed?: string
  /** Pinned just above the box (a thread's decision buttons). */
  aboveComposer?: ReactNode
  /** The transcript's last word, after its last reply and scrolling with it (a change to say yes to): however tall, the
   * reply above it is a scroll away and the box below it always shows. */
  atEnd?: ReactNode
  /** Until something is said, only the box, the suggested questions over it: no empty transcript holding space (a
   * finding's thread). The box always shows, so the first thing said can be typed; a suggestion is a shortcut. */
  compact?: boolean
  /** Flush with the text above it, not centred in its own column (a thread inside a row). */
  flush?: boolean
  /** The box opens with the cursor in it, so the first key types (Ask about this, a finding's thread). */
  autoFocus?: boolean
  /** Put before the first message only, unseen in the box: a highlighted passage, quoted, for its own thread. */
  preface?: string
  /** The Plan chat (design.md section 37): where its plan was approved and reopened, as quiet dividers. */
  marks?: TimelineMarks
  /** Only these turns of the session (What Flow did: Flow's own; Earlier discussion: what the person typed). */
  only?: (t: ChatTurn) => boolean
  /** Sending goes here instead of to `session`: the box with no chat yet, which starts one with the message. */
  onSend?: (text: string, files: Attachment[]) => void
  /** Text pasted in the box: true when the host took it (a pull request's link in a repository chat). */
  onPasteText?: (text: string) => boolean
  /** Send works with nothing typed: `aboveComposer` holds something that goes by itself (a pasted link). */
  sendable?: boolean
  /** The box's hint instead of "Message Claude" ("What should change in the plan?" while it is being changed). */
  placeholder?: string
  /** What a reply's suggested answers are about, shown as buttons under it (SuggestedChoice.tsx). Without it, a thread
   * on a card takes the card's own, its item being the thread's. */
  choose?: ChooseHost | null
  /** In the small window over other apps (views/Overlay.tsx): Esc is the window's own, so only the button stops an
   * answer, and with no pane beside the chat its files open in Flow's own window. */
  over?: { openFile: (path: string) => void }
  /** Where a file put in the box goes, when that is not the conversation's own place: the same function each time. */
  upload?: Upload
  className?: string
}) {
  const snap = useSession(task, session)
  const all = useTurns(snap.lines)
  const live = useCardEngine(task).has('liveSessions')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const turns = useMemo(() => (only ? all.filter(only) : all), [all])
  const marksKey = JSON.stringify(marks ?? null)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const timeline = useMemo(() => (marks ? planTimeline(turns, marks) : null), [turns, marksKey])
  // The card redraws on every status poll; keep these the same so the turns do not.
  // A thread on a card: the ids its status and record know, shown by name, and opened in the card's views.
  const published = usePublished(task)
  const cardChoose = usePublishedChoose(task)
  const ownRefs = useMemo(() => (links || !published ? null : chatRefs(published.s, published.record, cardChoose?.targets.filter((x) => /^(risk|raise):/.test(x.key)).map((x) => ({ id: x.key, title: x.title })))),
    [links, published, cardChoose])
  const linksKey = JSON.stringify(links ?? ownRefs ?? null)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const refs = useMemo(() => links ?? ownRefs ?? undefined, [linksKey])
  const onLinkRef = useRef(onLink)
  // A test opens Behaviour's All N tests Flow ran at it (chatrefs.ts `tests`).
  onLinkRef.current = onLink ?? (published?.open ? (panel, id) => (panel === 'tests' ? published.open?.('behaviour', `test:${id.replace(/^test:/, '')}`)
    : published.open?.(panel as RecordView, id)) : undefined)
  const link = useCallback<LinkHandler>((panel, id) => onLinkRef.current?.(panel, id), [])
  // The answers a reply suggests: the host given, else the card's, a thread being about its own item.
  const thread = threadOf(session)
  const chooseHost = useMemo<ChooseHost | null>(() => choose ?? (cardChoose && thread ? { ...cardChoose, own: thread } : null),
    [choose, cardChoose, thread])
  const busy = (snap.running && !snap.answered) || chatBusy(turns)
  // A turn's files and logs are read from the card's folder; a repository chat has no card.
  const fileTask = session === 'repo' ? '' : task
  // What is typed (and attached) stays when the person switches tabs and comes back.
  const kept = drafts.get(`${task}\u0000${session}`)
  const [draft, setDraft] = useState(kept?.text ?? '')
  // A repository chat keeps its files itself; a card's chats share the card's.
  const upload = useCallback<Upload>((file) => (uploadTo ? uploadTo(file) : session === 'repo' ? flow().repoChats.upload(task, file) : flow().upload(task, file)), [task, session, uploadTo])
  const { files, setFiles, add, remove, removeLast } = useAttachments(upload, kept?.files ?? [])
  // Files that were still on their way when the person left start again; they show from the first frame.
  const again = useRef(kept?.coming ?? [])
  useLayoutEffect(() => {
    const list = again.current
    again.current = []
    if (list.length) add(list)
  }, [add])
  useEffect(() => {
    const ready = files.filter((f) => f.state === 'ready')
    const coming = notUp(files)
    if (draft || ready.length || coming.length) drafts.set(`${task}\u0000${session}`, { text: draft, files: ready, coming })
    else drafts.delete(`${task}\u0000${session}`)
  }, [task, session, draft, files])
  const [dragging, setDragging] = useState(false)
  const [viewing, setViewing] = useState<{ src: string; name: string } | null>(null)
  // The chat's own folder of files: its replies' images, links and the files they made (components/ChatFiles.tsx).
  const [zoom, setZoom] = useState<Zoomed | null>(null)
  const chat = chatKey(task, session)
  // Which version of each of its files the chat's turns know; the same while that holds, so only a file written or
  // named again redraws the places it shows.
  const stampsKey = useMemo(() => JSON.stringify([...fileStamps(chat, all)]), [chat, all])
  const away = over?.openFile
  const chatFiles = useMemo<ChatFilesValue | null>(() => (chat ? { chat, view: setZoom, stamps: new Map(JSON.parse(stampsKey)), away } : null), [chat, stampsKey, away])
  const box = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (!pending || sentNonces.has(pending.nonce)) return
    sentNonces.add(pending.nonce)
    if (pending.send) void (onSend ? onSend(pending.message, []) : sendTurn(task, session, pending.message))
    else {
      setDraft(pending.message)
      box.current?.focus()
    }
  }, [pending, task, session])

  const addFiles = useCallback((list: File[]) => {
    add(list)
    box.current?.focus()
  }, [add])

  // After Stop, the queued messages come back into the box, after what is already there.
  useEffect(() => {
    if (!snap.returned.length) return
    const back = takeReturned(task, session)
    setDraft((d) => [d.trim(), ...back.map((q) => queuedText(q.text).trim())].filter(Boolean).join('\n\n'))
    setFiles((fs) => [...fs, ...back.flatMap((q) => q.files.filter((f) => f.id).map((f) => ({ key: fileKey(), id: f.id, name: f.name, kind: f.kind, size: f.size, preview: f.preview, state: 'ready' as const })))])
    add(back.flatMap((q) => q.unsent?.(q.files.filter((f) => !f.id)) ?? []))
    box.current?.focus()
  }, [snap.returned, task, session])

  // Files the card offers this chat ("Comment on this screen" in the browser pane) join the composer.
  // A screenshot from the browser pane lands here with the cursor in the box, asking what is wrong with it: the
  // button's result in plain sight (what "Comment on this screen" did was not clear).
  const [shotHint, setShotHint] = useState(false)
  useEffect(() => (bare ? onComposerFiles(task, (list) => {
    addFiles(list)
    setShotHint(true)
    requestAnimationFrame(() => box.current?.focus())
  }) : undefined), [bare, task, addFiles])

  // An upload still running, or a file that was not taken: why the message cannot go yet.
  const held = blocked(files)
  const failed = files.some((f) => f.state === 'failed')
  const canSend = !snap.finishing && !held && Boolean(draft.trim() || files.length || sendable)
  const send = (text = draft) => {
    const t = text.trim()
    if (snap.finishing || held || (!t && !files.length && !sendable)) return
    const sent = sentOf(files)
    setDraft('')
    setFiles([])
    if (onSend) return onSend(t, sent)
    void sendTurn(task, session, preface && !snap.lines.length ? preface + t : t, sent)
  }
  const stop = () => void stopTurn(task, session)
  // Try again on a failed turn sends what the person said, as they said it, once more.
  const retry = useCallback((t: ChatTurn) => void (t.user && sendTurn(task, session, t.user.text, t.user.attachments)), [task, session])
  // A failure is old news once a later turn has answered: it is not shown.
  const answered = turns.findLastIndex((t) => t.state === 'done')

  // Esc stops the turn from anywhere in the chat, not only the box.
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = root.current
    if (!el) return
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !over && busy && !viewing && !zoom && el.contains(document.activeElement)) stop()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const drop = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    setDragging(false)
    if (e.dataTransfer.files.length) addFiles([...e.dataTransfer.files])
  }

  // A chat that opens to be typed in has the cursor in its box.
  useEffect(() => void (autoFocus && box.current?.focus({ preventScroll: true })), [autoFocus])
  const reason = snap.finishing
    ? session === 'plan' ? 'Wait for the plan review to finish.' : 'Wait for the check to finish.'
    : held

  return (
    <ChatFilesContext.Provider value={chatFiles}>
    <ChooseContext.Provider value={chooseHost}>
    <div
      ref={root}
      className={cn('convo relative flex flex-col overflow-hidden', bare ? 'bare min-h-0 flex-1 bg-bg [--chat-bg:var(--bg)]' : 'rounded-[var(--radius)] border border-border bg-surface', className)}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          setDragging(true)
        }
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDragging(false)}
      onDrop={drop}
      data-testid="chat"
      data-session={session}
      data-busy={busy}
      data-intent-region=""
    >
      {title && !bare && (
        <div className="flex h-11 shrink-0 items-center border-b border-border px-3.5">
          <strong className="text-[13px] font-medium">{title}</strong>
        </div>
      )}
      {/* Over another app the conversation is at its end as the window opens: only an answer being written scrolls. */}
      <Conversation className="flex flex-col" resize={over && !busy ? 'instant' : 'smooth'}>
        <FollowLatest turns={turns} />
        {/* A grid, so the scroller's 100% height has a size to fill even in a panel that grows with its words: without
            it a long thread ran on under the box, its last answer or failure out of sight. */}
        <div className={cn('relative grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)]', compact && !turns.length && 'hidden')}>
        {!turns.length && typeof empty === 'object' ? <div className="min-h-0 overflow-y-auto">{empty.offer}</div> : (
        // In a card the chat is the page's reading column, edge to edge with the tabs.
        <ConversationContent className={bare ? COLUMN : 'mx-auto w-full max-w-[760px]'}>
          {!turns.length && !timeline?.length && <ConversationEmptyState className="py-16" description={typeof empty === 'string' ? empty : 'Nothing said yet.'} />}
          {(timeline ?? turns.map((turn): TimelineEntry => ({ kind: 'turn', turn }))).map((e) => {
            if (e.kind === 'divider') return <Divider key={e.id} label={e.label} at={e.at} />
            const t = e.turn
            const i = turns.indexOf(t)
            return (
              <Turn key={t.id} t={t} index={i} task={fileTask} links={refs} onLink={link} last={i === turns.length - 1} onView={setViewing}
                failure={t.state !== 'failed' ? undefined : i < answered ? 'stale' : i === turns.length - 1 ? 'latest' : 'shown'} onRetry={retry} />
            )
          })}
          {snap.error && <p className="m-0 text-[12px] text-failed" data-testid="chat-error">{snap.error}</p>}
          {atEnd}
        </ConversationContent>
        )}
        </div>

      {closed ? (
        <ConversationFooter className={cn(bare ? 'pb-4' : 'px-5 pb-3')}>
          <ConversationScrollButton />
          <p className={cn('m-0 text-[12px] text-muted', bare && COLUMN)} data-testid="chat-closed">{closed}</p>
        </ConversationFooter>
      ) : (
      <ConversationFooter className={cn(bare ? 'pb-4' : flush ? 'pb-1' : 'px-5 pb-3')}>
        <ConversationScrollButton />
        <div className={bare ? COLUMN : flush ? 'w-full' : 'mx-auto w-full max-w-[720px]'}>
          {aboveComposer}
          {!turns.length && suggestions.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5" data-testid="chat-suggestions">
              {suggestions.map((q) => (
                <button key={q} type="button" className="chip" onClick={() => send(q)}>{q}</button>
              ))}
            </div>
          )}
          <PromptInput>
            {/* Queued messages wait inside the box, in the order they go. */}
            {snap.queue.length > 0 && (
              <div className="flex flex-col gap-0.5 px-2 pt-2" data-testid="queue">
                {snap.queue.map((q) => (
                  <div key={q.key} className="group/q flex h-7 min-w-0 items-center gap-2 rounded-md bg-surface-2 pr-1 pl-2 text-[12px]" data-testid="queued">
                    <Clock className="size-3 shrink-0 text-muted" aria-label="Queued" />
                    <span className="min-w-0 flex-1 truncate text-text">{queuedText(q.text) || q.files.map((f) => f.name).join(', ')}</span>
                    {q.files.length > 0 && <span className="shrink-0 text-muted">{q.files.length === 1 ? '1 file' : `${q.files.length} files`}</span>}
                    <button type="button" aria-label="Remove from the queue" onClick={() => unqueue(task, session, q.key)}
                      className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-faint hover:bg-hover hover:text-text [&_svg]:size-3">
                      <X />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <PromptInputAttachments files={files} onRemove={remove}
              onOpen={(f) => f.preview && setViewing({ src: f.preview, name: f.name })} />
            <PromptInputTextarea
              inputRef={box}
              value={draft}
              onChange={setDraft}
              onSubmit={() => send()}
              onStop={over ? undefined : stop}
              busy={busy}
              onPasteFiles={addFiles}
              onPasteText={onPasteText}
              onRemoveLast={files.length ? removeLast : undefined}
              onFocus={live ? () => warmTurn(task, session) : undefined}
              placeholder={shotHint && files.length ? 'Say what’s wrong with this screen, or what to change' : busy ? 'Queue a message' : placeholder ?? 'Message Flow'}
            />
            <PromptInputFooter>
              <PromptInputAddFiles onFiles={addFiles} />
              <span className={cn('min-w-0 flex-1 truncate px-1 text-[11px]', failed ? 'text-failed' : 'text-muted', !reason && 'text-right')} data-testid="composer-note">
                {reason ?? (over ? 'Esc to hide' : busy ? 'Esc to stop' : '')}
              </span>
              <PromptInputSubmit busy={busy} canSend={canSend} onSend={() => send()} onStop={stop} stopping={snap.stopping} escStops={!over} />
            </PromptInputFooter>
          </PromptInput>
        </div>
      </ConversationFooter>
      )}
      </Conversation>

      {dragging && (
        <div className="pointer-events-none absolute inset-1 flex items-center justify-center rounded-[calc(var(--radius)-2px)] bg-bg/85 text-[13px] text-text ring-2 ring-ring/60">
          Drop to attach
        </div>
      )}
      {viewing && <Lightbox {...viewing} onClose={() => setViewing(null)} />}
      {zoom && <MediaViewer zoom={zoom} onClose={() => setZoom(null)} />}
    </div>
    </ChooseContext.Provider>
    </ChatFilesContext.Provider>
  )
}

/** The chat as it was, without a box: the card being made. */
export function Transcript({ lines, empty }: { lines: StreamLine[]; empty?: string }) {
  const turns = useTurns(lines)
  const [viewing, setViewing] = useState<{ src: string; name: string } | null>(null)
  return (
    <div className="convo relative flex flex-col overflow-hidden rounded-[var(--radius)] border border-border bg-surface" data-testid="chat">
      {viewing && <Lightbox {...viewing} onClose={() => setViewing(null)} />}
      <Conversation>
        <ConversationContent className="mx-auto w-full max-w-[760px]">
          {!turns.length && <ConversationEmptyState className="py-16" description={empty} />}
          {turns.map((t, i) => <Turn key={t.id} t={t} task="" last={i === turns.length - 1} onView={setViewing} />)}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>
    </div>
  )
}

/**
 * A new turn brings the conversation to its foot, so what Claude says next, or why it failed, never lands under the
 * box out of sight; reading further up between turns is left alone. A conversation just read is at its foot at once.
 */
function FollowLatest({ turns }: { turns: ChatTurn[] }) {
  const { scrollToBottom } = useStickToBottomContext()
  const last = turns[turns.length - 1]?.id
  const seen = useRef(last)
  useEffect(() => {
    if (last === seen.current) return
    const read = !seen.current
    seen.current = last
    void scrollToBottom(read ? 'instant' : undefined)
  }, [last, scrollToBottom])
  return null
}

// ------------------------------------------------------------------------------------------------ a turn

/** A reply as shown: each id the card knows by its name (linkIds), and any other id Flow keeps for itself as a plain
 * noun (display.ts nameIds), so none reaches the person even when the agent names one. */
const shownText = (text: string, links?: Record<string, string | ChatRef>) => nameIds(links ? linkIds(text, links) : text)

/** A reply as copied: as shown, its links as their words. */
export const copiedText = (text: string, links?: Record<string, string | ChatRef>) =>
  shownText(text, links).replace(/\[([^\]]*)\]\(#flow\/[^)\s]*(?:\s+"[^"]*")?\)/g, '$1')

const Turn = memo(function Turn({ t, index, task, links, onLink, last, onView, failure, onRetry }: {
  t: ChatTurn
  /** Its place among the chat's turns, as ⌘F names it (shared/search.ts FindPlace `turn`). */
  index?: number
  task: string
  links?: Record<string, string | ChatRef>
  onLink?: LinkHandler
  last: boolean
  onView: (v: { src: string; name: string }) => void
  /** A failed turn: the latest one (it offers Try again), an earlier one, or one a later answer made stale (hidden). */
  failure?: 'latest' | 'shown' | 'stale'
  onRetry?: (t: ChatTurn) => void
}) {
  const { work, answer } = splitTurn(t)
  const running = t.state === 'running'
  // While the AI tool summarises, the status line shows even when the reply so far is only its words.
  const showWork = work.length > 0 || (running && (!answer.length || !!t.summarising))
  const failed = t.state === 'failed' && failure !== 'stale'
  const chat = useContext(ChatFilesContext)?.chat ?? null
  const made = useMemo(() => turnFiles(chat, t), [chat, t])
  // The answers it suggests, as buttons under it once it is done; their lines leave the reply.
  const host = useContext(ChooseContext)
  const suggested = useMemo(() => (running ? [] : suggestedIn(answerText(t), host)), [running, t, host])
  return (
    <div className="flex flex-col gap-2" data-testid="turn" data-state={t.state} data-turn-index={index}>
      {t.user && <UserMessage text={withoutPassage(t.user.text)} files={t.user.attachments} at={t.startedAt} task={task} onView={onView} />}
      {(showWork || answer.length > 0 || made.length > 0 || t.notes.length > 0 || failed || t.state === 'stopped') && (
        <Message from="assistant">
          {showWork && <Work t={t} work={work} live={running && last} />}
          <BrowserShots t={t} />
          {answer.map((s) =>
            s.type === 'text' ? (
              <MessageContent key={s.id} data-testid="answer">
                <MessageResponse streaming={s.streaming} onLink={onLink}>{shownText(suggested.length ? withoutLines(s.text, suggested) : s.text, links)}</MessageResponse>
              </MessageContent>
            ) : null
          )}
          {suggested.length > 0 && host && <SuggestedChoices items={suggested} host={host} />}
          <FileChips files={made} />
          {t.state === 'stopped' && !showWork && <p className="m-0 text-[12px] text-muted" data-testid="turn-stopped">Stopped</p>}
          {failed && <TurnError error={t.error} refused={t.refused} log={t.log} task={task} signin={t.signin} onRetry={failure === 'latest' && t.user && onRetry ? () => onRetry(t) : undefined} />}
          {t.notes.length > 0 && <Notes notes={t.notes} onLink={onLink} task={task} />}
          {!running && answer.length > 0 && <AnswerActions t={t} links={links} />}
        </Message>
      )}
    </div>
  )
})

/**
 * A failed turn: "Flow couldn’t answer.", Try again (the same message, sent again), and Details, which says why in
 * plain words and opens the turn's log when flow kept one, read from the card's machine (its logs folder), with Copy.
 * A refusal the app has words for (`refused`: what it is about went from the card's list) says why and what to do
 * under the line itself. flow's exit code, its own words and the log's path are never in the message.
 */
function TurnError({ error, refused, log, task, signin, onRetry }: { error?: string; refused?: boolean; log?: string; task: string; signin?: ToolId; onRetry?: () => void }) {
  const [open, setOpen] = useState(false)
  if (signin) return <SignedOut tool={signin} task={task} onRetry={onRetry} />
  return (
    <div className="flex flex-col gap-1.5" data-testid="turn-failed">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p className="m-0 text-[13px] text-text" data-testid="turn-error">Flow couldn&rsquo;t answer.</p>
        {onRetry && (
          <Button variant="outline" size="sm" className="-my-1" onClick={onRetry} data-testid="turn-retry"><RotateCcw />Try again</Button>
        )}
        {((error && !refused) || log) && (
          <Button variant="ghost" size="sm" className="-my-1 text-muted" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="turn-log">
            {open ? 'Hide details' : 'Details'}
          </Button>
        )}
      </div>
      {refused && error && <p className="m-0 text-[13px] text-muted" data-testid="turn-error-why">{error}</p>}
      {open && <LogView task={task} log={log} reason={refused ? null : error} testid="turn-log-view" reasonTestid="turn-error-reason" />}
    </div>
  )
}

/**
 * A turn refused because the AI tool isn't signed in on the card's machine: which tool and which machine, and the way
 * to sign in: on This Mac, the sign-in right here, then Try again; on another machine, its page, where its sign-ins are.
 */
function SignedOut({ tool, task, onRetry }: { tool: ToolId; task: string; onRetry?: () => void }) {
  const where = runsOn(task)
  const openMachine = useOpenMachine()
  const [signing, setSigning] = useState(false)
  return (
    <div className="flex flex-col gap-1.5" data-testid="turn-failed" data-signin={tool}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p className="m-0 text-[13px] text-text" data-testid="turn-error">{signedOutText(tool, where)}</p>
        {where ? openMachine && (
          <Button variant="outline" size="sm" className="-my-1" onClick={() => openMachine(where)} data-testid="turn-signin-machine">Sign in on {where}</Button>
        ) : !signing && (
          <Button variant="outline" size="sm" className="-my-1" onClick={() => setSigning(true)} data-testid="turn-signin">Sign in</Button>
        )}
        {onRetry && <Button variant="ghost" size="sm" className="-my-1 text-muted" onClick={onRetry} data-testid="turn-retry"><RotateCcw />Try again</Button>}
      </div>
      {signing && !where && <SignInAgain tool={tool} onDone={() => (setSigning(false), onRetry?.())} />}
    </div>
  )
}

/** Text from another app (shared/overlay.ts), and where it is from; a long one is folded until asked for. */
function Quoted({ q }: { q: Quote }) {
  const long = q.text.length > 400 || q.text.split('\n').length > 6
  const [open, setOpen] = useState(!long)
  return (
    <span className="flex min-w-0 flex-col items-start gap-0.5 border-l-2 border-border-strong pl-2.5" data-testid="message-quote">
      <span className="flex items-center gap-1 text-[11px] text-muted"><TextQuote className="size-3" aria-hidden />{q.app ? `From ${q.app}` : 'Highlighted text'}</span>
      <span className={cn('max-w-full text-muted', !open && 'line-clamp-6')}>{q.text}</span>
      {long && (
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
          className="cursor-pointer rounded text-[12px] text-muted underline-offset-2 outline-none hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </span>
  )
}

/** What the person said; a plan answer reads as the question it answers, then the answer. */
function UserText({ text }: { text: string }) {
  const a = answerMessage(text)
  const said = useMemo(() => readQuotes(text), [text])
  if (!a && said.quotes.length) return (
    <MessageContent className="flex flex-col gap-2 whitespace-pre-wrap break-words">
      {said.quotes.map((q, i) => <Quoted key={i} q={q} />)}
      {said.text && <span>{said.text}</span>}
    </MessageContent>
  )
  if (!a) return <MessageContent className="whitespace-pre-wrap break-words">{text}</MessageContent>
  return (
    <MessageContent className="whitespace-pre-wrap break-words" data-testid="answer-message">
      <span className="block text-[12px] text-muted">{a.question ? `Answered: ${a.question}` : 'Answered a question in the plan'}</span>
      {a.answer}
    </MessageContent>
  )
}

/** A file as it went with a message: a picture to open large, anything else by its name. So is a picture that can't be
 * read (an older Flow on that machine). */
function SentFile({ f, task, onView }: { f: Attachment; task: string; onView: (v: { src: string; name: string }) => void }) {
  const at = useContext(ChatFilesContext)
  const place = at && parseChat(at.chat)
  const kept = !f.id ? '' : task ? fileUrl(task, `attachments/${f.id}`, WRITTEN_ONCE) : place?.kind === 'repo' ? sentUrl(place.id, f.id) : ''
  const src = f.kind === 'image' ? f.preview ?? kept : ''
  const [unread, setUnread] = useState('')
  return src && src !== unread ? (
    <button type="button" className="size-20 cursor-zoom-in overflow-hidden rounded-lg border border-border bg-surface-2"
      onClick={() => onView({ src, name: f.name })} title={f.name} data-testid="sent-image">
      <img src={src} alt={f.name} className="size-full object-cover" draggable={false} onError={() => setUnread(src)} />
    </button>
  ) : (
    <span className="inline-flex h-8 max-w-[220px] items-center gap-1.5 rounded-lg border border-border bg-surface-2 px-2.5 text-[12px]" title={f.name} data-testid="sent-file">
      <FileText className="size-3.5 shrink-0 text-muted" />
      <span className="truncate">{f.name}</span>
    </span>
  )
}

function UserMessage({ text, files, at, task, onView }: { text: string; files: Attachment[]; at: number | null; task: string; onView: (v: { src: string; name: string }) => void }) {
  return (
    <Message from="user" data-testid="user-message">
      {files.length > 0 && (
        <div className="flex max-w-[80%] flex-wrap justify-end gap-1.5">
          {files.map((f, i) => <SentFile key={f.id || i} f={f} task={task} onView={onView} />)}
        </div>
      )}
      {text && <UserText text={text} />}
      <MessageActions>
        <span title={fullTime(at)}>{clock(at)}</span>
        <CopyButton text={text} />
      </MessageActions>
    </Message>
  )
}

/** The folded work: one row in plain words that opens to the calls; while live, what Claude is doing now. */
function Work({ t, work, live }: { t: ChatTurn; work: Step[]; live: boolean }) {
  const [open, setOpen] = useState(false)
  const running = t.state === 'running'
  const summary = running ? (live ? liveStatus(t) : 'Working…') : workSummary(t, work)
  const stopped = t.state === 'stopped'
  // A thought Claude kept to itself says nothing; the row's words already count the time.
  const shown = work.filter((s) => s.type !== 'reasoning' || s.streaming || s.text.trim())
  const view = useContext(ChatFilesContext)?.view
  return (
    <Collapsible.Root open={open && shown.length > 0} onOpenChange={setOpen} className="group/work" data-testid="work">
      <Collapsible.Trigger disabled={!shown.length}
        className="flex h-6 max-w-full cursor-pointer items-center gap-1.5 text-[12px] text-muted transition-colors duration-150 hover:text-text disabled:cursor-default disabled:hover:text-muted [&_svg]:size-3.5 [&_svg]:shrink-0"
        data-testid="work-row">
        {running ? <Shimmer className="truncate">{summary}</Shimmer> : <span className="truncate">{summary}{stopped && <span data-testid="turn-stopped"> · stopped</span>}</span>}
        {shown.length > 0 && <ChevronRight className="transition-transform duration-150 group-data-[state=open]/work:rotate-90" />}
      </Collapsible.Trigger>
      <Collapsible.Content className="collapsible-content">
        <div className="mt-1 flex flex-col gap-0.5 border-l border-border pl-2.5">
          {shown.map((s) =>
            s.type === 'tool' ? (
              <Tool key={s.id} call={s.call} onImage={view ? (src) => view({ src, caption: s.call.title }) : undefined} />
            ) : s.type === 'reasoning' ? (
              <Reasoning key={s.id} text={s.text} streaming={s.streaming} className="px-1.5" />
            ) : (
              <div key={s.id} className="px-1.5 py-1 text-[12px] text-muted">
                <MessageResponse streaming={s.streaming}>{s.text}</MessageResponse>
              </div>
            )
          )}
        </div>
      </Collapsible.Content>
    </Collapsible.Root>
  )
}

/** The screenshots a turn's browser steps took (a card's chat driving Flow's browser), small, under its work: one click
 * shows one large, ←/→ the others. */
function BrowserShots({ t }: { t: ChatTurn }) {
  const view = useContext(ChatFilesContext)?.view
  const shots = useMemo(() => turnShots(t), [t])
  if (!shots.length) return null
  const items = shots.map((s) => ({ src: s.src, caption: s.title }))
  return (
    <div className="flex flex-wrap gap-1.5" data-testid="browser-shots">
      {shots.slice(-3).map((s) => (
        <button key={s.id} type="button" disabled={!view} onClick={() => view?.({ src: s.src, caption: s.title, items })} title={s.title}
          className="h-20 w-32 cursor-zoom-in overflow-hidden rounded-lg border border-border bg-surface-2 disabled:cursor-default" data-testid="browser-shot">
          <img src={s.src} alt={s.title} className="size-full object-cover object-top" draggable={false} />
        </button>
      ))}
    </div>
  )
}

function Notes({ notes, onLink, task }: { notes: Note[]; onLink?: LinkHandler; task: string }) {
  const { displayText } = useDisplay()
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      {notes.map((n) =>
        n.kind === 'waiting' ? (
          <WaitingNote key={n.id} text={n.text} behind={n.behind} task={task} />
        ) : n.kind === 'summary' ? (
          <SummaryNote key={n.id} summary={n.summary} />
        ) : n.kind === 'recorded' ? (
          // The person's choice here, recorded on the card: Change opens its row there, ready to answer again.
          <span key={n.id} className="inline-flex min-w-0 items-center gap-1.5 text-[12px] text-muted" data-testid="chat-recorded" data-row={n.entity}>
            <CircleCheck className="size-3 flex-none text-ready" aria-hidden />
            <span className="min-w-0 [overflow-wrap:anywhere]">Recorded: <span className="text-text">{displayText(n.chosen)}</span></span>
            <span aria-hidden className="text-faint">·</span>
            <button type="button" onClick={() => (onLink?.('decisions', n.entity), actOnRow(n.entity, 'flow-change'))} data-testid="chat-recorded-change"
              className="flex-none cursor-pointer font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:underline">Change</button>
          </span>
        ) : n.kind === 'plan-updated' ? (
          <button key={n.id} type="button" onClick={() => onLink?.('plan', '')} data-testid="plan-updated"
            className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-full border border-border px-2.5 text-[11.5px] font-medium text-text transition-colors duration-150 hover:bg-hover [&_svg]:size-3">
            <MapIcon className="text-muted" /> Plan updated
          </button>
        ) : (
          <span key={n.id} className={cn('text-[12px]', n.tone === 'bad' ? 'text-failed' : n.tone === 'good' ? 'text-text' : 'text-muted')} data-testid="note">
            {n.text}
          </span>
        )
      )}
    </div>
  )
}

/**
 * The message waits for something to finish first, said once. Behind a conversation open in a terminal, the person may
 * take it over: that session ends (asked first, since it is someone's conversation) and the message goes on.
 */
function WaitingNote({ text, behind, task }: { text: string; behind?: string; task: string }) {
  const [asking, setAsking] = useState(false)
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle')
  const [error, setError] = useState<string | null>(null)
  const take = async () => {
    setAsking(false)
    setState('busy')
    setError(null)
    // Confirmed above: the session in the terminal ends.
    const r = await flow().stopEntry(task, behind!, true)
    if (r.ok) setState('done')
    else {
      setState('idle')
      setError(r.error ?? 'The terminal session did not stop.')
    }
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-[12px] text-muted" data-testid="chat-waiting">
      <Clock className="size-3 shrink-0" />
      {text}
      {behind && task && state !== 'done' && (
        <Button variant="outline" size="sm" loading={state === 'busy'} onClick={() => setAsking(true)} data-testid="chat-take-over">Take it over</Button>
      )}
      {state === 'done' && <span>Taking it over…</span>}
      {error && <span className="text-failed">{error}</span>}
      {asking && (
        <Confirm title="Take over the conversation?" action="Take it over" testid="chat-take-over-confirm"
          onCancel={() => setAsking(false)} onConfirm={() => void take()}>
          The session open in the terminal ends, and your message goes on here. What was said there stays in the conversation.
        </Confirm>
      )}
    </span>
  )
}

/** Where the earlier messages were summarised for the agent (the conversation had grown long). The AI tool does this
 * itself and keeps its summary, so the line opens to nothing; on a conversation an earlier Flow moved to a fresh
 * session, what Flow gave the agent instead opens under it. Every message stays in the transcript. */
function SummaryNote({ summary }: { summary?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <Collapsible.Root open={open} onOpenChange={setOpen} className="group/summary w-full text-[12px] text-muted" data-testid="chat-summary">
      <Collapsible.Trigger disabled={!summary} className="inline-flex cursor-pointer items-center gap-1 disabled:cursor-default [&_svg]:size-3">
        {summary && <ChevronRight className="transition-transform duration-150 group-data-[state=open]/summary:rotate-90" />}
        Earlier messages summarised for Flow
      </Collapsible.Trigger>
      {summary && <Collapsible.Content className="mt-1 whitespace-pre-wrap pl-4 text-text">{summary}</Collapsible.Content>}
    </Collapsible.Root>
  )
}

function AnswerActions({ t, links }: { t: ChatTurn; links?: Record<string, string | ChatRef> }) {
  const at = t.endedAt ?? t.startedAt
  return (
    <MessageActions className="-ml-1">
      <CopyButton text={copiedText(answerText(t), links)} />
      <span title={fullTime(at)}>{clock(at)}</span>
    </MessageActions>
  )
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const id = setTimeout(() => setDone(false), 1200)
    return () => clearTimeout(id)
  }, [done])
  if (!text) return null
  return (
    <MessageAction label={done ? 'Copied' : 'Copy'} data-testid="copy" onClick={() => void flow().copy(text).then(() => setDone(true))}>
      {done ? <Check /> : <Copy />}
    </MessageAction>
  )
}

export function Lightbox({ src, name, onClose }: { src: string; name: string; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), onClose())
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-50 flex cursor-zoom-out items-center justify-center bg-black/80 p-8" onClick={onClose} role="dialog" aria-label={name} data-testid="lightbox">
      <img src={src} alt={name} className="max-h-full max-w-full rounded-lg object-contain shadow-2xl" />
    </div>
  )
}
