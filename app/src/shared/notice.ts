// What a notification says and where it leads (design.md "Notifications"): the words of a card's own Next panel, and
// what it asks the person, named by keys that stay the same while the words change, so each need is told once. The main
// process decides when (main/notices.ts) and shows it (main/notifier.ts). No Node, no DOM: unit-tested.
import { askSession, type Asked } from './askdock'
import { choiceLikeness, plain, type Walkthrough } from './behaviour'
import { displayText } from './display'
import { firstSays, type FirstSeen } from './early'
import { findingsModel } from './findings'
import { newCommitsLabel, type InboxPr } from './inbox'
import { changeContext, choicesLeft, choicesOf, plainStop, reviewTally } from './nextcontext'
import { openOf } from './open'
import { pageOf } from './page'
import { toWorking } from './progress'
import { cardRecord } from './record'
import { reviewView, type ReviewView } from './review'
import { currentRound, reviewConversations } from './rounds'
import { actStage, nextView, reviewNextView, stoppedOf, type NextAct, type NextNote, type NextState, type ReviewAct } from './stages'
import type { TaskStatus } from './types'

/** What a notification is about, each kind with its own switch in Settings. */
export type NoticeKind = 'cards' | 'prs' | 'chats'

/** The app's own choices (this computer's, in its settings.json). */
export interface NoticeSettings extends Record<NoticeKind, boolean> {
  /** Null: never answered. On a Mac Flow asks the person first, so macOS's own question never comes out of nowhere. */
  on: boolean | null
  sound: boolean
  /** They said Not now to macOS keeping Flow's notifications back: the bar says so no more, until they switch it on
   * themselves. */
  hushed?: boolean
  /** Not a choice: macOS's own question is known to be answered, so what macOS says is taken at its word. */
  macAnswered?: boolean
}
export const NOTICE_DEFAULTS: NoticeSettings = { on: true, sound: true, cards: true, prs: true, chats: true }

/** The settings as kept, with what is missing or not a yes or no at its default. `asks`: this computer asks first, so
 * nothing kept of `on` is no answer yet, not a yes. (Any switch moved keeps the whole of it: that is an answer.) */
export function noticeSettings(kept: unknown, asks = false): NoticeSettings {
  const k = (kept && typeof kept === 'object' ? kept : {}) as Record<string, unknown>
  const s = Object.fromEntries(Object.entries(NOTICE_DEFAULTS).map(([name, on]) => [name, typeof k[name] === 'boolean' ? k[name] : on])) as unknown as NoticeSettings
  if (asks && typeof k.on !== 'boolean') s.on = null
  return { ...s, ...(k.hushed === true && { hushed: true }), ...(k.macAnswered === true && { macAnswered: true }) }
}

/** What became of the last notification, all the app can know of whether the system shows them (main/notifier.ts).
 * `unknown` until one was sent; `dropped`: macOS took it and showed nothing, as it does while its own question is not
 * answered; `none`: this computer has nothing to show them with. */
export type NoticeHealth = 'unknown' | 'shown' | 'dropped' | 'refused' | 'none'

/** What keeps Flow's notifications from the person on a Mac: macOS is asking them, or it doesn't let them through. */
export type NoticeHeld = 'asking' | 'blocked'

export interface NoticeView {
  settings: NoticeSettings
  health: NoticeHealth
  /** Said in Settings for as long as it is so. */
  held: NoticeHeld | null
  /** The bar at the top of every window (main/noticeask.ts): Flow's own question first, then what is held, until Not now. */
  bar: 'ask' | NoticeHeld | null
}

/** What is held as the person switches them on, before the confirmation says: what is known of the last one, else that
 * macOS asks. */
export const heldAtFirst = (health: NoticeHealth): NoticeHeld | null => (health === 'shown' ? null : health === 'refused' ? 'blocked' : 'asking')

/** The view a click on the bar or a switch gives, shown at once; what the main process makes of it follows. */
export function noticeClicked(v: NoticeView, patch: Partial<NoticeSettings>, mac: boolean): NoticeView {
  const settings = { ...v.settings, ...patch }
  if (patch.on !== undefined) {
    const held = mac && patch.on ? heldAtFirst(v.health) : null
    return { ...v, settings: { ...settings, hushed: undefined }, held, bar: held }
  }
  return { ...v, settings, bar: patch.hushed ? null : v.bar }
}

/** Where a click on a notification leads. `go`: on to where the Next panel's button goes, else just the card, at `tab`
 * when what it tells is there. */
export type NoticePlace =
  | { at: 'card'; name: string; kind: 'build' | 'review'; go: boolean; tab?: 'behaviour' }
  /** Flow's reply, in the very conversation it is in: `session` its chat on the card, or `asked`, a thread and where on
   * the page it was asked. A thread nobody said the place of: the card's Chat tab. */
  | { at: 'reply'; name: string; kind: 'build' | 'review'; session: string; asked: Asked | null }
  | { at: 'pr'; key: string }
  /** `file`: one of the chat's own files, opened beside it (from the small window over other apps). */
  | { at: 'chat'; id: string; file?: string }
  | { at: 'board'; kind: 'build' | 'review' }

/** The conversation a turn's reply is told of: a chat about repositories, or one on a card, down to its thread. */
export type ReplyTo = { chat: string } | { card: string; session: string; asked: Asked | null }

/** Where the reply to a turn is (`name`, `session`: as it was sent; `asked`: where the window says its thread is).
 * Null for the two held on a page of their own, which are never told: a repair, and setting up how an app runs. */
export function replyTo(name: string, session: string, asked: Asked | null = null): ReplyTo | null {
  if (session === 'repo') return { chat: name }
  if (session === 'repair' || session === 'stack-init') return null
  return { card: name, session, asked: asked && askSession(asked.ask) === session ? asked : null }
}

/** What the window in front shows, as the window says it. */
export type InFront = { at: 'card'; name: string } | { at: 'pr'; key: string } | { at: 'chat'; id: string | null } | { at: 'board'; kind: 'build' | 'review' } | { at: 'other' }

/** One thing asked of the person: a key that stays while its words change, and its words, for one whose key moved with
 * them (a finding a later review worded anew). */
export interface Ask {
  key: string
  words?: string
}

export interface CardAsk {
  /** The Next panel's sentence. */
  says: string
  state: NextState
  asks: Ask[]
}

/** What the page has beyond the status: the walkthrough (for its choices), and the comments the inbox counts on the
 * card's pull request. */
export interface AskContext {
  walkthrough?: Walkthrough | null
  comments?: number
  elsewhere?: string | null
}

const stripEnd = (s: string) => s.trim().replace(/[.\s]+$/, '')

/**
 * What a card asks of the person now, from its status: the sentence of its Next panel, and each thing asked. Null when
 * it asks nothing: Flow is working or about to carry on by itself, it waits on someone else, or what is left is the
 * person's to start when they like (a merge, a build kept for later). A change built and tested is asked about once:
 * it is ready for them to look at.
 */
export function cardAsk(s: TaskStatus, ctx: AskContext = {}): CardAsk | null {
  return s.task?.kind === 'review' ? reviewAsk(s, ctx) : changeAsk(s, ctx)
}

function changeAsk(s: TaskStatus, ctx: AskContext): CardAsk | null {
  const record = cardRecord(s)
  const v = nextView(s, { ...changeContext(s, record, { choices: choicesLeft(ctx.walkthrough ?? null, record, 'build'), comments: ctx.comments }), plainError: plainStop,
    elsewhere: ctx.elsewhere })
  const items = itemAsks(s)
  // An engine that lists no comments: as many as the inbox counts, each a need of its own as they grow.
  const comments = openOf(s)?.items.some((i) => i.kind === 'comment') ? [] : Array.from({ length: ctx.comments ?? 0 }, (_, i) => ({ key: `comment:#${i + 1}` }))
  const listed = [...items, ...comments]
  if (v.state === 'needs_you' || v.state === 'stopped')
    return { state: v.state, says: v.says, asks: [...listed, ...leadAsks(s, v, listed.length > 0, `turn:${actStage(s)}`)] }
  if (v.state !== 'ready') return null
  // Something needs them beside a card that is ready: its own line says it.
  const note = v.notes.find((n) => n.needs)
  if (note && listed.length) return { state: 'needs_you', says: `${stripEnd(note.text)}.`, asks: listed }
  return actStage(s) === 'discussion' ? { state: 'ready', says: v.says, asks: [{ key: 'ready' }] } : null
}

function reviewAsk(s: TaskStatus, ctx: AskContext): CardAsk | null {
  const record = cardRecord(s)
  const v = reviewView(s)
  const { all, matches } = choicesOf(ctx.walkthrough ?? null, record, 'review')
  const answered = (c: (typeof all)[number]) => {
    const at = matches.of.get(c.id)
    return at?.state === 'answered' ? at.earlier.chosen : null
  }
  const m = findingsModel({ v, points: s.discuss?.points, choices: all, answered, under: matches.under, page: pageOf(s) })
  const tally = reviewTally(s, record, m)
  const view = reviewNextView(s, v, { plainError: displayText, findings: tally })
  if (view.state !== 'needs_you' && view.state !== 'stopped') return null
  const items = openOf(s) ? itemAsks(s) : [...m.rows, ...m.tidy].filter((r) => r.state === 'open').map((r) => ({ key: `finding:${r.key}`, words: r.title }))
  const listed = [...items, ...reviewTurnAsks(v)]
  const lead = leadAsks(s, view, listed.length > 0, `turn:${v.stage === 'triage' ? 'ready_to_read' : v.stage}`)
  // Everything decided, and the next step is Flow's (it drafts the comments) or nobody's: nothing is asked.
  if (!listed.length && !view.primary && view.state === 'needs_you' && (tally?.total || v.stage === 'comments')) return null
  if (v.stage === 'comments' && !listed.length && view.primary?.kind === 'tab') return null
  return { state: view.state, says: view.says, asks: [...listed, ...lead] }
}

/** The drafted comments and replies to look at, and the round of the author's changes that is read. */
function reviewTurnAsks(v: ReviewView): Ask[] {
  if (v.stage !== 'comments' && v.stage !== 'round') return []
  return [
    ...v.drafts.filter((d) => !d.posted).map((d) => ({ key: `draft:${d.ids.join(',') || d.n}` })),
    ...(v.stage === 'round' ? [
      ...reviewConversations(v).filter((c) => c.draft).map((c) => ({ key: `reply:${c.id}:${currentRound(v)}` })),
      { key: `round:${currentRound(v)}${v.followup.author_pushed ? ':pushed' : ''}` }
    ] : [])
  ]
}

/** What waits on the person in the engine's one list. A test's step is asked again once the test ran again. */
function itemAsks(s: TaskStatus): Ask[] {
  const ran = new Map((s.test?.scenarios ?? []).map((x) => [x.id, x.ran_at]))
  return (openOf(s)?.items ?? []).filter((i) => i.needs)
    .map((i) => (i.kind === 'step' ? { key: `step:${i.key}@${ran.get(i.key) ?? ''}` } : { key: `${i.kind}:${i.key}`, words: i.title }))
}

const STOPPED = 'stopped:'

/** A run that stopped, as what it asks: each attempt its own (`started`: when its command began). The card's tile
 * carries the same two (its `next.stopped`, its progress), so whether the stop still stands shows without its page. */
export const stopKey = (st: { command?: string; why?: string } | null | undefined, started: string | null | undefined): string =>
  `${STOPPED}${st?.command ?? ''}:${st?.why ?? ''}@${started ?? ''}`

/** Whether what is asked is a run that stopped: told while that stop is the card's, and over once it is gone from the
 * card, at work or at rest (main/notices.ts). */
export const isStop = (a: Ask): boolean => a.key.startsWith(STOPPED)

/** Whether a command that runs now (its name, when it began) is a new attempt of the run a stop's key is of. */
export const newAttempt = (key: string, command: string, started: string | null): boolean =>
  started !== null && key.startsWith(`${STOPPED}${command}:`) && !key.endsWith(`@${started}`)

/** What the panel leads with when that is not one of the things listed: a run that stopped (each attempt its own), a
 * stop the card settles with a button, a decision not followed, or the person's turn at this step. */
function leadAsks(s: TaskStatus, v: { state: NextState; primary: NextAct | ReviewAct | null }, listed: boolean, turn: string): Ask[] {
  if (v.state === 'stopped') return [{ key: stopKey(stoppedOf(s), toWorking(s.working)?.commandStarted) }]
  if (v.primary?.kind === 'follow') return [{ key: `follow:${v.primary.decision}` }]
  if (listed && (!v.primary || v.primary.kind === 'tab' || v.primary.kind === 'step')) return []
  const holding = (s.needs_you ?? []).filter((n) => n.blocks !== false)
  return holding.length ? holding.map((n) => ({ key: `stop:${n.code}` })) : [{ key: turn }]
}

/** The least two wordings share to be the same thing asked, when the key moved with the words. */
export const SAME_ASK = 0.6

/** What of `now` was not told before. One told before and gone, with a new one of its kind saying the same in other
 * words, is that one still. */
export function newAsks(now: readonly Ask[], told: readonly Ask[]): Ask[] {
  const here = new Set(now.map((a) => a.key))
  const known = new Set(told.map((a) => a.key))
  const gone = told.filter((a) => a.words && !here.has(a.key))
  const kind = (k: string) => k.slice(0, k.indexOf(':'))
  return now.filter((a) => {
    if (known.has(a.key)) return false
    const at = a.words ? gone.findIndex((g) => kind(g.key) === kind(a.key) && choiceLikeness(g.words!, a.words!) >= SAME_ASK) : -1
    if (at < 0) return true
    gone.splice(at, 1)
    return false
  })
}

/**
 * Where on the card a notification opens it: where the Next panel's button goes, when that is a place on the card; the
 * decision a button would act on; the line that needs the person beside a card that is ready. Null when the button does
 * something (approve, try again): the card opens with the panel at its top, and nothing is done for the person.
 */
export function placeOfNext<A extends NextAct | ReviewAct>(v: { state: NextState; primary: A | null; notes: NextNote[] }): { act: A } | { note: NextNote } | null {
  const p = v.primary
  if (v.state === 'ready') {
    const note = v.notes.find((n) => n.needs)
    if (!note) return null
    return note.act && !['tab', 'step'].includes(note.act.kind) ? null : { note }
  }
  if (!p) return null
  if (p.kind === 'follow') return { note: { text: '', tab: 'decisions', focus: p.decision } }
  return p.kind === 'tab' || p.kind === 'step' ? { act: p } : null
}

export interface Words {
  title: string
  body: string
}

/** The most of each line shown; the system cuts past 256 bytes, without a word of its own. */
const LONG = 170
const fit = (text: string, most = LONG): string => {
  const t = text.replace(/\s+/g, ' ').trim()
  if (t.length <= most) return t
  const cut = t.slice(0, most - 1)
  return `${cut.slice(0, cut.lastIndexOf(' ') > most / 2 ? cut.lastIndexOf(' ') : undefined).replace(/[\s,.;:]+$/, '')}…`
}

const nameOf = (title: string) => fit(displayText(title) || title, 90)

export const cardWords = (title: string, says: string): Words => ({ title: nameOf(title), body: fit(says) })

/** A change's first tests are in while it is still being built: the one thing told that asks nothing of the person. */
export const firstWords = (title: string, first: FirstSeen): Words => ({ title: nameOf(title), body: `${firstSays(first)}.` })

/** A pull request waiting for the person's review: what came since they reviewed it, that it is asked again, or whose
 * it is. */
export function prWords(p: Pick<InboxPr, 'title' | 'author' | 'newCommits' | 'reRequested'>): Words {
  const body = p.newCommits > 0 ? `${newCommitsLabel(p.newCommits)}.`
    : p.reRequested ? 'Your review is asked again.'
    : p.author ? `${p.author}'s pull request waits for your review.` : 'This pull request waits for your review.'
  return { title: nameOf(p.title), body }
}

/** Flow's reply in a chat, or in a thread, which says what it is about: the first words it was asked on. */
export function replyWords(title: string, ok: boolean, asked: Asked | null = null): Words {
  const about = asked ? fit(displayText(plain(asked.ask.quote.text.trim().split('\n')[0])), 90) : ''
  const where = about ? `about “${about}”` : 'in the chat'
  return { title: nameOf(title), body: ok ? `Flow replied ${where}.` : `Flow couldn't finish its reply ${where}.` }
}

/** Several at nearly the same time, as one: how many of what, and the first few by name. */
export function manyWords(of: { kind: NoticeKind; title: string }[]): Words {
  const kinds = new Set(of.map((n) => n.kind))
  const title = kinds.size > 1 ? `${of.length} things need you` : kinds.has('prs') ? `${of.length} pull requests wait for your review`
    : kinds.has('chats') ? `Flow replied in ${of.length} chats` : `${of.length} cards need you`
  const names = of.slice(0, 3).map((n) => fit(n.title, 44))
  return { title, body: fit(of.length > 3 ? `${names.join(', ')} and ${of.length - 3} more` : names.length === 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`) }
}

export const TEST_WORDS: Words = { title: 'Flow can notify you', body: 'You hear from Flow here when something needs you.' }
