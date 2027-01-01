// The changes a chat settled on (design.md section 37, "Several changes from one chat"): Flow keeps a list of them
// on the chat, the app shows a row for each above the message box, and one request starts the ones the person
// picked, each as its own card. This file is the only place that reads and writes the engine's shapes for it (a
// chat's `changes`, the `changes` line of a turn's stream, what Build this at the top offers, the request that
// starts changes and its stream), and holds the small rules the rows and the sheet share.
import type { StreamLine } from './types'
import { engineClause } from './display'

/** Where a change is: offered (ready, or waiting when `waits` is set), set aside with Not yet, its card being made,
 * or started (its card exists). */
export type ChangeState = 'offered' | 'aside' | 'starting' | 'started'

/** One change the chat settled on. */
export interface ChatChange {
  /** Its id in the chat (ch1, ch2, …): the same while its words change. */
  id: string
  title: string
  /** One line on what it does; empty on a chat kept by an older Flow. */
  line: string
  notes: string
  /** The chat's repositories it covers, each by its key (repoKey). */
  repos: string[]
  state: ChangeState
  /** The one change Build this at the top drafted while nothing was proposed: never a row. */
  draft: boolean
  /** It shows above the message box now (the engine's rule: a started change stays while another is offered or
   * starting, then until the person's next message). */
  row: boolean
  /** What it waits for, in words ("After the export"), and that change's id when it is in the list. */
  waits: { id: string | null; words: string } | null
  /** Its card, once it exists. */
  card: { task: string; title: string } | null
  /** Why its last start made no card, kept until the next try or Not yet. */
  failed: { message: string; reason: string | null } | null
}

/** The id the one proposal of an older Flow goes by in the app: it has no list, so no ids of its own. */
export const OLD_CHANGE = 'proposal'

/** A chat offers at most this many changes at a time, started ones not counted (the engine keeps to it). */
export const MAX_CHANGES = 12

type Raw = Record<string, unknown>
const obj = (v: unknown): Raw | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : null)
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const STATES: readonly string[] = ['offered', 'aside', 'starting', 'started']

/** A chat repository's key, as a change names it: its GitHub `owner/name`, else its checkout's path. */
export const repoKey = (r: { github: string | null; repo: string | null; name?: string }): string => r.github ?? r.repo ?? r.name ?? ''

function toCard(v: unknown): { task: string; title: string } | null {
  const o = obj(v)
  const task = str(o?.task)
  return o && task ? { task, title: str(o.title) ?? task } : null
}

/** One change as the engine gives it; null when it is not one. */
export function toChange(v: unknown): ChatChange | null {
  const o = obj(v)
  const id = str(o?.id)
  const title = str(o?.title)?.trim()
  if (!o || !id || !title) return null
  const card = toCard(o.card)
  const state = STATES.includes(String(o.state)) ? (o.state as ChangeState) : card ? 'started' : 'offered'
  const draft = o.draft === true
  const waits = obj(o.waits)
  const words = str(waits?.words)?.trim()
  const failed = obj(o.failed)
  const message = str(failed?.message)?.trim()
  return {
    id, title,
    line: typeof o.line === 'string' ? o.line.trim() : '',
    notes: typeof o.notes === 'string' ? o.notes : '',
    repos: (Array.isArray(o.repos) ? o.repos : []).filter((r): r is string => typeof r === 'string' && Boolean(r)),
    state, draft,
    // An engine that leaves `row` out: what is offered or starting shows, as the rule has it.
    row: typeof o.row === 'boolean' ? o.row : !draft && (state === 'offered' || state === 'starting'),
    waits: words ? { id: str(waits?.id), words } : null,
    card: state === 'started' ? card : null,
    failed: message && state === 'offered' ? { message, reason: str(failed?.reason) } : null
  }
}

/** A chat's `changes`; null from an engine that keeps one proposal and no list. */
export function toChanges(v: unknown): ChatChange[] | null {
  return Array.isArray(v) ? v.map(toChange).filter((c): c is ChatChange => c !== null) : null
}

/** An older Flow's one proposal as a list of one, so the rows and the sheet show it as they show any change. */
export function oldChange(brief: { title: string; notes: string }, repos: string[] = []): ChatChange {
  return { id: OLD_CHANGE, title: brief.title, line: '', notes: brief.notes, repos, state: 'offered', draft: false, row: true, waits: null, card: null, failed: null }
}

/** Offered, and waiting for nothing. */
export const isReady = (c: ChatChange) => c.state === 'offered' && !c.draft && !c.waits
/** Offered, after another change. */
export const isWaiting = (c: ChatChange) => c.state === 'offered' && !c.draft && Boolean(c.waits)

// ------------------------------------------------------------------------------------------------ the rows

/**
 * What the app has shown ahead of the chat's own word, for clicks that answer at once: changes whose start was just
 * sent (by id, with the title they were started with), ones whose card the start's own stream has named (`made`),
 * ones just set aside with Not yet, started rows put away when the person sent a message, and why a start made no
 * card, as its stream said it or because it never reached Flow (the machine could not be reached, the whole request
 * was refused). Each stays until the chat itself says the same, so a list read a moment too early never takes a
 * row back to Build this.
 */
export interface ChangesOver {
  starting: Record<string, string>
  made: Record<string, { task: string; title: string }>
  aside: string[]
  hidden: string[]
  refused: Record<string, string>
}
export const NO_OVER: ChangesOver = { starting: {}, made: {}, aside: [], hidden: [], refused: {} }

/** The chat's list with the app's own clicks laid over it. */
export function overlaid(list: ChatChange[], over: ChangesOver = NO_OVER): ChatChange[] {
  return list.map((c): ChatChange => {
    // Its card exists, as its start's stream said: the row links to it before the list is read again.
    const made = c.state === 'started' ? null : over.made[c.id]
    if (made) c = { ...c, state: 'started', title: made.title, card: made, row: true, failed: null, waits: null, draft: false }
    if (c.state === 'started') return over.hidden.includes(c.id) ? { ...c, row: false } : c
    if (c.state === 'starting') return c
    // A draft that is started is an ordinary change from there: it has a row while it starts.
    if (c.id in over.starting) return { ...c, state: 'starting', title: over.starting[c.id] || c.title, row: true, failed: null }
    if (over.aside.includes(c.id)) return { ...c, state: 'aside', row: false, failed: null }
    // A start that made no card has a row to say why on, a draft's too: it was started as an ordinary change.
    if (c.id in over.refused && c.state === 'offered') return { ...c, draft: false, row: true, failed: { message: over.refused[c.id], reason: null } }
    return c
  })
}

/** The rows above the message box, in the chat's order. */
export const changeRows = (list: ChatChange[], over: ChangesOver = NO_OVER): ChatChange[] => overlaid(list, over).filter((c) => c.row)

/** How many of the rows are still to build (offered or starting): what the folded line counts. */
export const toBuild = (rows: ChatChange[]): number => rows.filter((c) => c.state === 'offered' || c.state === 'starting').length

/** The started rows that go when the person sends a message: all of them, once no row is offered or starting. */
export function goesOnSend(rows: ChatChange[]): string[] {
  return toBuild(rows) ? [] : rows.filter((c) => c.state === 'started').map((c) => c.id)
}

/** What a chat is building, in two parts so the title alone gives way in a narrow row: "Building: Invoice PDFs",
 * and " and 2 more" when it started more (the newest card first). */
export function buildingParts(cards: { title: string }[]): { building: string; more: string } | null {
  const newest = cards[cards.length - 1]
  return newest ? { building: `Building: ${newest.title}`, more: cards.length > 1 ? ` and ${cards.length - 1} more` : '' } : null
}

/** "Building: Invoice PDFs", "Building: Invoice PDFs and 2 more". */
export function buildingLine(cards: { title: string }[]): string | null {
  const parts = buildingParts(cards)
  return parts && parts.building + parts.more
}

/** The list's own line, which is all a folded list shows: "7 changes to build"; with only started rows left, the
 * newest of them and how many more. */
export function listLine(rows: ChatChange[]): string {
  const n = toBuild(rows)
  if (n) return `${n} ${n === 1 ? 'change' : 'changes'} to build`
  return buildingLine(rows.filter((c) => c.state === 'started').map((c) => ({ title: c.card?.title ?? c.title }))) ?? ''
}

/** What a folded list says of the rows whose last start made no card, so a fold never hides one: "1 didn’t start",
 * "2 didn’t start"; empty when every row is fine. */
export function didntStartLine(rows: ChatChange[]): string {
  const n = rows.filter((c) => c.failed).length
  return n ? `${n} didn’t start` : ''
}

/** What a chat's only change says before its title: "Ready to build" when it waits for nothing; a change that waits
 * says what it waits for ("After the export"), never that it is ready. */
export const onlyLabel = (c: ChatChange): string => c.waits?.words ?? 'Ready to build'

/** Why a start made no card, as the row says it: the chat's own words, with nothing of Flow's own in them by its
 * path, file name or command (shared/display.ts), ended as a sentence. They are never capitalised here: they often
 * begin with a repository's name. */
export function reasonText(message: string): string {
  // Words that were only where a log is leave the row its plain fact.
  const t = engineClause(message) || (message.trim() ? 'It didn’t start' : '')
  return !t || /[.!?…]$/.test(t) ? t : `${t}.`
}

/** The key a chat's folded list is remembered under. */
export const foldedKey = (chat: string) => `flow.chat.changes.folded.${chat}`

/** What Build all that can start now starts: the ready rows, never a waiting one. */
export const startable = (rows: ChatChange[]): ChatChange[] => rows.filter((c) => isReady(c))

/**
 * What Build this at the top of the chat offers from the list the app has, as the engine decides it: the ready
 * changes; with none ready the waiting ones; with none waiting the ones set aside. Empty: Flow is asked (its draft
 * from the conversation, or that everything settled has started).
 */
export function offeredAtTop(list: ChatChange[]): ChatChange[] {
  const ready = list.filter(isReady)
  if (ready.length) return ready
  const waiting = list.filter(isWaiting)
  if (waiting.length) return waiting
  return list.filter((c) => c.state === 'aside' && !c.draft)
}

// ------------------------------------------------------------------------------------------------ a turn's stream

/** What an answer left of the chat's changes (its stream's `changes` line): the list, the ids the person asked to
 * start ("start 1 and 2"), and a key that tells one such line from another. */
export interface TurnChanges {
  changes: ChatChange[]
  asked: string[]
  key: string
}

/** The latest turn's; null when the latest turn has no such line (its pass has not run yet, or failed). */
export function turnChanges(lines: readonly StreamLine[]): TurnChanges | null {
  let found: TurnChanges | null = null
  for (const l of lines) {
    if (l.type === 'user_message' || (l.type === 'flow' && l.event === 'turn_start')) found = null
    else if (l.type === 'flow' && l.event === 'changes') {
      const changes = toChanges(l.changes)
      const ids = obj(l.asked)?.ids
      if (changes) found = { changes, asked: (Array.isArray(ids) ? ids : []).filter((x): x is string => typeof x === 'string'), key: JSON.stringify([l.asked ?? null, l.changes]) }
    }
  }
  return found
}

/** The changes the person asked to start, as the sheet takes them: the ones asked for that are still offered. */
export function askedChanges(turn: TurnChanges | null): ChatChange[] {
  if (!turn) return []
  return turn.asked.flatMap((id) => turn.changes.filter((c) => c.id === id && c.state === 'offered' && !c.draft))
}

// ------------------------------------------------------------------------------------------------ Build this at the top

/** What Build this at the top offers (POST /api/chats/<id>/brief {changes: true}). */
export interface TopOffer {
  changes: ChatChange[]
  /** Nothing to offer: everything the chat settled has started, and `cards` are its cards. */
  allStarted: boolean
  cards: { task: string; title: string }[]
}

/** The answer, from this engine or an older one ({title, notes} only: its one draft). */
export function toTopOffer(v: unknown): TopOffer {
  const o = obj(v) ?? {}
  const changes = toChanges(o.changes)
  const cards = (Array.isArray(o.cards) ? o.cards : []).map(toCard).filter((c): c is { task: string; title: string } => c !== null)
  if (changes) return { changes, allStarted: o.all_started === true || (!changes.length && cards.length > 0), cards }
  const title = typeof o.title === 'string' ? o.title : ''
  return { changes: [{ ...oldChange({ title: title || 'New change', notes: typeof o.notes === 'string' ? o.notes : '' }), draft: true, row: false }], allStarted: false, cards: [] }
}

/** What is sent to ask for it: this engine is asked for the list; an older one takes no body and answers its draft. */
export const TOP_OFFER_BODY = { changes: true }

// ------------------------------------------------------------------------------------------------ starting changes

/** One change as the sheet holds it when Start is clicked. */
export interface StartChange {
  id: string
  title: string
  notes: string
  /** The repositories it covers, when the chat has any (the sheet's correction). */
  repos?: string[]
}

/** What the sheet starts: the changes, and the base branch picked for each repository, by its key (none picked: {},
 * each repository's own). `bases` null is Try again on a row: Flow starts the change from the bases its last start
 * named, which it keeps with the change (lib/flowchats.py start_take). `base` is the first repository's, which is
 * all an older Flow takes. */
export interface ChatStart {
  changes: StartChange[]
  bases: Record<string, string> | null
  base?: string
}

/** The request (POST /api/chats/<id>/build): every picked change in one, so the starts go on if the app closes. An
 * older Flow (`old`) takes its one proposal's words and one base. */
export function startBody(start: ChatStart, old = false): Raw {
  const first = start.changes[0]
  if (old || first?.id === OLD_CHANGE) return { title: first?.title ?? '', notes: first?.notes ?? '', ...(start.base ? { base: start.base } : {}) }
  return {
    changes: start.changes.map((c) => ({ id: c.id, title: c.title, notes: c.notes, ...(c.repos?.length ? { repos: c.repos } : {}) })),
    // Always named by the sheet, also when nothing is picked: left out, Flow uses the ones the last start named.
    ...(start.bases ? { bases: start.bases } : {})
  }
}

/** A start as the main process takes it from the window: its words checked and cut to what the engine accepts. */
export function cleanStart(v: unknown, titleMax = 120): ChatStart {
  const o = obj(v) ?? {}
  const text = (x: unknown) => (typeof x === 'string' ? x : '')
  const changes = (Array.isArray(o.changes) ? o.changes : []).map(obj).filter((c): c is Raw => Boolean(c)).slice(0, MAX_CHANGES).map((c): StartChange => {
    const repos = (Array.isArray(c.repos) ? c.repos : []).filter((r): r is string => typeof r === 'string' && Boolean(r))
    return { id: text(c.id), title: text(c.title).replace(/\s+/g, ' ').trim().slice(0, titleMax), notes: text(c.notes).slice(0, 20_000), ...(repos.length ? { repos } : {}) }
  })
  if (!changes.length) throw new Error('Pick a change to start.')
  if (changes.some((c) => !c.id || !c.title)) throw new Error('Give each change a title.')
  const bases = obj(o.bases) ? Object.fromEntries(Object.entries(obj(o.bases)!).flatMap(([k, b]) => (typeof b === 'string' && b.trim() ? [[k, b.trim()]] : []))) : null
  const base = text(o.base).trim()
  return { changes: changes.map((c) => ({ ...c, notes: c.notes.trim() || c.title })), bases, ...(base ? { base } : {}) }
}

/** What one line of the start's stream says about a change, for the rows: the engine took its start, its card
 * exists, it got no card (and why), or the request is over. */
export type StartEvent =
  | { kind: 'starting'; change: string }
  | { kind: 'card'; change: string; task: string; title: string }
  | { kind: 'failed'; change: string; error: string; reason: string | null; card: { task: string; title: string } | null }
  | { kind: 'ready'; change: string | null; task: string }
  | { kind: 'exit'; code: number; error: string; reason: string | null; failed: string[] }

export function startEvent(l: StreamLine): StartEvent | null {
  if (l.type !== 'flow') return null
  const change = str(l.change)
  if (l.event === 'change_starting' && change) return { kind: 'starting', change }
  if (l.event === 'change_card' && change && str(l.task)) return { kind: 'card', change, task: String(l.task), title: str(l.title) ?? String(l.task) }
  if (l.event === 'change_failed' && change) return { kind: 'failed', change, error: str(l.error) ?? '', reason: str(l.reason), card: toCard(l.card) }
  if (l.event === 'card_ready' && str(l.task)) return { kind: 'ready', change, task: String(l.task) }
  if (l.event === 'exit') {
    return { kind: 'exit', code: Number(l.code ?? 0) || 0, error: str(l.error) ?? '', reason: str(l.reason),
      failed: (Array.isArray(l.failed) ? l.failed : []).filter((x): x is string => typeof x === 'string') }
  }
  return null
}

/** A failure that made nothing because the change is already on its way: said once, never kept on the row. */
export const alreadyUnderWay = (reason: string | null) => reason === 'already_started' || reason === 'starting'

/** What the app says of it. */
export const underWayLine = (reason: string | null, title: string) =>
  reason === 'starting' ? `“${title}” is already starting.` : `“${title}” has already started.`

/** Where a route's or a line's cards and chats are named, so a chat on another machine is keyed as that machine's
 * (main/homes.ts): the tasks of a list of changes. */
export function keyChanges(list: ChatChange[] | null, key: (task: string) => string): ChatChange[] | null {
  return list && list.map((c) => (c.card ? { ...c, card: { ...c.card, task: key(c.card.task) } } : c))
}
