// When the person is told that something needs them (design.md "Notifications"). It is given each new list of cards and
// each new inbox (main/noticewatch.ts), works out what needs them with the same rule as the sidebar (shared/needsyou.ts),
// and tells of what is new: once the card has stood still for a few seconds, once per need, several at nearly the same
// time as one, and nothing for what is in front of them. A card's words and what it asks come from its own Next panel
// (shared/notice.ts), read once each time the card comes to rest. No Electron: unit-tested with a fake clock.
import { displayText } from '../shared/display'
import type { Inbox, InboxPr } from '../shared/inbox'
import { cardNeedsYou, commentsWaiting, whatNeedsYou } from '../shared/needsyou'
import { cardWords, firstWords, isStop, manyWords, newAttempt, stopKey, newAsks, prWords, replyWords, TEST_WORDS, type ReplyTo, type Ask, type CardAsk, type InFront, type NoticeKind, type NoticePlace, type NoticeSettings, type Words } from '../shared/notice'
import { underWay } from '../shared/running'
import { columnOf } from '../shared/stages'
import type { TaskSummary } from '../shared/types'
import type { Notifier } from './notifier'

/** How long a card has to stand still before it is read: Flow often carries on by itself. A card that keeps changing
 * is read after HELD_MS all the same. */
export const SETTLE_MS = 5_000
const HELD_MS = 4 * SETTLE_MS
/** What comes within this of the first one is told as one. */
export const BURST_MS = 3_000
/** After the computer wakes, the machines answer one by one: what arrived meanwhile waits this long, to be one. */
export const WAKE_MS = 20_000
/** A change this soon after the person's own click on the card is that click's. */
export const CLICK_MS = 10_000
/** A card that says it needs them while its page says Flow is busy is read again, this many times. */
const TRIES = 4
const READS = 3

export interface NoticeTimes { settle: number; burst: number; wake: number }

export interface NoticesOptions {
  /** What a card asks now, from its status (shared/notice.ts cardAsk); null when it asks nothing. */
  read: (t: TaskSummary, comments: number) => Promise<CardAsk | null>
  notifier: Notifier
  settings: () => NoticeSettings
  /** What the focused window shows; null when none is focused. */
  front: () => InFront | null
  /** Flow comes forward, there; null: just forward. */
  open: (place: NoticePlace | null) => void
  /** How much needs the person, each time it is counted. */
  counted?: (n: number) => void
  times?: Partial<NoticeTimes>
}

interface CardState {
  /** The tile it was last read at: read again only once that moves. */
  at: string | null
  /** What it was asking then, told or seen by the person. */
  told: Ask[]
  timer: ReturnType<typeof setTimeout> | null
  /** When it started to move, for HELD_MS, and the tile it is settling on. */
  since: number
  settling: string | null
  /** Its first read since the app opened: what already waited is not told. */
  first: boolean
  /** The person saw the change, or made it. */
  seen: boolean
  clicked: number
  /** They started work on it here, and it ran: its end is news, whatever it asked before. */
  started: boolean
  ran: boolean
  /** They stopped what ran: how it comes to rest is their doing. */
  stopped: boolean
  tries: number
  /** The first tests it told of, or that were there or seen: each told once. */
  firstTests: string | null
}

interface Waiting {
  /** What it is about: `card:<key>`, `first:<key>` (its first tests), `pr:<key>`, `chat:<id>`. */
  ref: string
  kind: NoticeKind
  title: string
  words: Words
  place: NoticePlace
  /** What of a card it tells: marked told once it is. */
  asks?: Ask[]
}

const signature = (t: TaskSummary, comments: number) =>
  JSON.stringify([t.needsYou, t.next?.action, t.next?.state, t.next?.why, t.phase, t.reached?.stage, comments, t.working?.commandStarted])

/** Built and tested, and the next step is the person's to start: ready for them to look at. Not counted as needing
 * them (the sidebar doesn't), and told all the same. */
const readyToLook = (t: TaskSummary) => t.kind !== 'review' && !underWay(t) && t.next?.state === 'ready' && columnOf(t) === 'discussion'

export class Notices {
  private tasks: TaskSummary[] | null = null
  private inbox: Inbox | null = null
  /** The last inbox GitHub answered for: what a failed read leaves out is not gone. */
  private good: Inbox | null = null
  private cards = new Map<string, CardState>()
  /** The machines that listed their cards since the app opened ('' this one). */
  private machines = new Set<string>()
  /** The PRs waiting for their review that were told, or were there first; null before the inbox answered. */
  private prs: Set<string> | null = null
  private prTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private replies = new Map<string, ReturnType<typeof setTimeout>>()
  private queue: Waiting[] = []
  private queued = 0
  private flushing: ReturnType<typeof setTimeout> | null = null
  private reading = 0
  /** Reads waiting for their turn: at most READS at once, so a machine coming back asks its Flow little at a time. */
  private turns: (() => void)[] = []
  private gather = 0
  /** Shown and not gone: what each is about, still needing them. */
  private live = new Map<string, { of: Map<string, Waiting> }>()
  private n = 0
  private badged: number | null = null
  private times: NoticeTimes

  constructor(private o: NoticesOptions) {
    this.times = { settle: SETTLE_MS, burst: BURST_MS, wake: WAKE_MS, ...o.times }
  }

  /** Every machine's cards, as just listed. */
  listed(tasks: TaskSummary[]) {
    this.tasks = tasks
    this.look()
  }

  /** The review inbox, as just read. */
  inboxRead(inbox: Inbox) {
    this.inbox = inbox
    if (inbox.signedIn && !inbox.error && !inbox.stale) this.good = inbox
    this.look()
  }

  /** The computer woke: what arrived meanwhile comes as one. */
  woke() {
    this.gather = Date.now() + this.times.wake
  }

  /** The person clicked something on a card: it starts work there, stops it, or neither. */
  clicked(card: string, does: 'starts' | 'stops' | 'other') {
    const c = this.cards.get(card)
    if (!c) return
    c.clicked = Date.now()
    if (does === 'starts') Object.assign(c, { started: true, ran: false })
    if (does === 'stops') c.stopped = true
  }

  /** A window came to the front, or shows something else: what it shows needs no telling. */
  fronted() {
    const at = this.o.front()
    const ref = at?.at === 'card' ? `card:${at.name}` : at?.at === 'pr' ? `pr:${at.key}` : at?.at === 'chat' && at.id ? `chat:${at.id}` : null
    if (at?.at === 'card') {
      const c = this.cards.get(at.name)
      if (c?.timer) c.seen = true
      const waits = this.queue.find((w) => w.ref === ref)
      if (c && waits?.asks) c.told = waits.asks
      this.gone(`first:${at.name}`)
      this.gone(`reply:${at.name}`)
    }
    if (ref) this.gone(ref)
  }

  /** Flow's reply in a conversation ended: told when Flow is not in front of the person, once for a card, the newest. */
  replied(to: Exclude<ReplyTo, { chat: string }> | { chat: string; title: string }, ok: boolean) {
    const ref = 'card' in to ? `reply:${to.card}` : `chat:${to.chat}`
    clearTimeout(this.replies.get(ref))
    if (this.o.front()) return
    this.replies.set(ref, setTimeout(() => {
      this.replies.delete(ref)
      if ('chat' in to) return this.enqueue({ ref, kind: 'chats', title: to.title, words: replyWords(to.title, ok), place: { at: 'chat', id: to.chat } })
      const t = this.tile(to.card)
      if (!t) return
      this.enqueue({ ref, kind: 'chats', title: nameOf(t), words: replyWords(nameOf(t), ok, to.asked),
        place: { at: 'reply', name: to.card, kind: t.kind === 'review' ? 'review' : 'build', session: to.session, asked: to.asked } })
    }, this.times.settle))
  }

  /** The person writes in it again: the reply before is read. */
  asked(to: ReplyTo) {
    const ref = 'card' in to ? `reply:${to.card}` : `chat:${to.chat}`
    clearTimeout(this.replies.get(ref))
    this.replies.delete(ref)
    this.gone(ref)
  }

  /** The switches moved: off is off at once, the number on the icon included; a kind switched off takes its own away. */
  settingsChanged() {
    const s = this.o.settings()
    this.queue = this.queue.filter((w) => s.on && s[w.kind])
    for (const l of [...this.live.values()]) for (const w of [...l.of.values()]) if (!s.on || !s[w.kind]) this.gone(w.ref)
    if (!s.on) this.forget()
    this.badge()
  }

  /** Send a test, and the confirmation when they are switched on: shown at once, whatever is in front. */
  test() {
    this.o.notifier.show('test', TEST_WORDS, { sound: this.o.settings().sound, click: () => this.o.open(null) })
  }

  dispose() {
    this.forget()
    this.badged = null
  }

  /** As at the start: what waits when the cards are next listed is not told. */
  private forget() {
    for (const c of this.cards.values()) if (c.timer) clearTimeout(c.timer)
    for (const t of [...this.prTimers.values(), ...this.replies.values()]) clearTimeout(t)
    if (this.flushing) clearTimeout(this.flushing)
    this.flushing = null
    this.queue = []
    this.cards.clear()
    this.machines.clear()
    this.prTimers.clear()
    this.replies.clear()
    this.prs = null
    this.tasks = this.inbox = this.good = null
  }

  private tile = (key: string) => this.tasks?.find((t) => t.name === key) ?? null

  private badge() {
    const s = this.o.settings()
    const off = s.on === false
    // Nothing known yet: the icon keeps what it says until the cards are listed.
    if (!off && !this.tasks) return
    // The number asks nothing of macOS: it is there before the person answered whether to be told.
    const n = off ? 0 : whatNeedsYou(this.tasks ?? undefined, this.inbox).total
    if (n !== this.badged) this.o.notifier.badge((this.badged = n))
    this.o.counted?.(n)
  }

  private look() {
    this.badge()
    // Off, or not answered yet: nothing is told, nor macOS asked.
    if (!this.o.settings().on) return
    const tasks = this.tasks
    if (!tasks) return
    if (tasks.length || this.inbox?.prs.length) this.o.notifier.prepare()
    // The first inbox says of comments that were there before Flow opened, as the first list of cards does of cards.
    const early = !this.prs && Boolean(this.good)
    const answered = new Set<string>()
    for (const t of tasks) {
      // Its machine isn't answering, or its status could not be read: as it was, until it is known again.
      if (t.offline || t.stale === 'unread') continue
      const m = t.machine ?? ''
      answered.add(m)
      this.card(t, !this.machines.has(m) || (early && commentsWaiting(this.good, t) > 0))
    }
    for (const m of ['', ...answered]) this.machines.add(m)
    const here = new Set(tasks.map((t) => t.name))
    for (const [key, c] of this.cards) {
      if (here.has(key)) continue
      if (c.timer) clearTimeout(c.timer)
      this.cards.delete(key)
      this.gone(`card:${key}`)
      this.gone(`first:${key}`)
      this.gone(`reply:${key}`)
    }
    this.pulls()
  }

  private card(t: TaskSummary, first: boolean) {
    let c = this.cards.get(t.name)
    if (!c) this.cards.set(t.name, (c = { at: null, told: [], timer: null, since: 0, settling: null, first: false, seen: false, clicked: 0, started: false, ran: false, stopped: false, tries: 0, firstTests: null }))
    c.first ||= first
    this.early(t, c, first)
    this.stopOver(t, c)
    if (underWay(t)) {
      if (c.timer) clearTimeout(c.timer)
      // Read again when it comes to rest, wherever that is: a flicker finds the same asks, all told.
      Object.assign(c, { at: null, timer: null, settling: null, first: false, seen: false, clicked: 0, tries: 0, ran: c.started })
      return
    }
    const at = signature(t, commentsWaiting(this.good, t))
    if (at === c.at || at === c.settling) return
    this.settle(t.name, c, at)
  }

  /** A run that stopped is told of while that stop is the card's. Once the tile carries another stop or none, at work
   * or at rest, whoever did that, what told of it goes, and what it told is forgotten: where the card comes to rest is
   * told in its words then, the same stop come back included. Work running while the same stop stands changes nothing.
   * While a command of the card's runs the engine says nothing of a stop, so it is gone then only when what runs is a
   * new attempt of the command that stopped; any other leaves it to where the card rests. */
  private stopOver(t: TaskSummary, c: CardState) {
    const shown = this.shownFor(`card:${t.name}`)
    const told = shown?.asks?.find(isStop)
    // A tile that never says why its card stopped: judged when the card is read at rest (settled).
    if (!shown?.asks || !told || !t.next || !('stopped' in t.next)) return
    const now = t.next.stopped
    const gone = now ? stopKey(now, t.working?.commandStarted) !== told.key
      : !t.running || Boolean(t.working && newAttempt(told.key, t.working.command, t.working.commandStarted))
    if (!gone) return
    const keys = new Set(shown.asks.map((a) => a.key))
    c.told = c.told.filter((a) => !keys.has(a.key))
    this.gone(`card:${t.name}`)
  }

  /** The first tests of a change still being built are in: told once, at once, though it asks nothing. Not what was
   * there before Flow opened, nor what the person looks at. Built meanwhile, the card says what it has itself. */
  private early(t: TaskSummary, c: CardState, first: boolean) {
    const seen = t.firstTests
    const told = c.firstTests
    c.firstTests = seen?.at ?? told
    if (!seen || !underWay(t)) return this.gone(`first:${t.name}`)
    if (seen.at === told || first || this.inFront(t.name)) return
    this.enqueue({ ref: `first:${t.name}`, kind: 'cards', title: nameOf(t), words: firstWords(t.title, seen),
      place: { at: 'card', name: t.name, kind: 'build', go: false, tab: 'behaviour' } })
  }

  private settle(key: string, c: CardState, at: string) {
    const now = Date.now()
    if (c.timer) clearTimeout(c.timer)
    else c.since = now
    c.settling = at
    c.seen ||= this.inFront(key) || c.stopped || now - c.clicked < CLICK_MS
    c.timer = setTimeout(() => void this.settled(key, c), Math.min(this.times.settle, Math.max(0, c.since + (HELD_MS / SETTLE_MS) * this.times.settle - now)))
  }

  private async settled(key: string, c: CardState) {
    const at = c.settling
    Object.assign(c, { timer: null, settling: null, at })
    const t = this.tile(key)
    if (!t || this.cards.get(key) !== c) return
    if (!cardNeedsYou(t, this.good) && !readyToLook(t)) {
      // At rest and asking nothing: what it asked before is over, and asked again is new.
      Object.assign(c, { told: [], first: false, seen: false, started: false, ran: false, stopped: false, tries: 0 })
      return this.gone(`card:${key}`)
    }
    let ask: CardAsk | null = null
    let failed = false
    if (++this.reading > READS) await new Promise<void>((go) => this.turns.push(go))
    try {
      ask = await this.o.read(t, commentsWaiting(this.good, t))
    } catch {
      failed = true
    } finally {
      this.reading--
      this.turns.shift()?.()
    }
    // It moved while it was read: that change settles by itself.
    if (this.cards.get(key) !== c || c.at !== at || c.timer) return
    if (failed || !ask) {
      if (!failed) this.gone(`card:${key}`)
      // Not answered, or its page says Flow is on it: looked at again in a while, then left until its tile moves.
      if (++c.tries < TRIES) this.settle(key, c, at!)
      return
    }
    c.tries = 0
    const held = new Set(ask.asks.map((a) => a.key))
    const shown = this.shownFor(`card:${key}`)
    // What is shown tells of a run that stopped, and the card is not at that stop any more (it ran again unseen): all
    // it asks now is news, as after a run that was seen.
    const over = Boolean(shown?.asks?.some((a) => isStop(a) && !held.has(a.key)))
    const fresh = (c.started && c.ran) || over ? ask.asks : newAsks(ask.asks, c.told)
    const rest = ask.asks.filter((a) => !fresh.includes(a))
    const silent = c.first || c.seen || this.inFront(key)
    c.told = silent ? ask.asks : rest
    Object.assign(c, { first: false, seen: false, started: false, ran: false, stopped: false })
    this.queue = this.queue.filter((w) => w.ref !== `card:${key}`)
    if (shown?.asks && (over || !shown.asks.some((a) => held.has(a.key)))) this.gone(`card:${key}`)
    if (silent || !fresh.length) return
    this.enqueue({ ref: `card:${key}`, kind: 'cards', title: nameOf(t), words: cardWords(t.title, ask.says), asks: ask.asks,
      place: { at: 'card', name: key, kind: t.kind === 'review' ? 'review' : 'build', go: true } })
  }

  /** The PRs waiting for the person's review, told or there first. */
  private pulls() {
    if (!this.good) return
    const prs = new Map(whatNeedsYou(this.tasks ?? undefined, this.good).prs.map((p) => [p.key, p]))
    if (!this.prs) return void (this.prs = new Set(prs.keys()))
    for (const key of this.prs) if (!prs.has(key)) this.prs.delete(key)
    for (const [key, timer] of this.prTimers) if (!prs.has(key)) (clearTimeout(timer), this.prTimers.delete(key))
    for (const w of [...this.queue, ...[...this.live.values()].flatMap((l) => [...l.of.values()])])
      if (w.kind === 'prs' && !prs.has(w.ref.slice(3))) this.gone(w.ref)
    for (const [key, p] of prs) {
      if (this.prs.has(key) || this.prTimers.has(key) || p.starting) continue
      this.prTimers.set(key, setTimeout(() => (this.prTimers.delete(key), this.pull(p)), this.times.settle))
    }
  }

  private pull(p: InboxPr) {
    this.prs?.add(p.key)
    const at = this.o.front()
    if (at?.at === 'pr' && at.key === p.key) return
    this.enqueue({ ref: `pr:${p.key}`, kind: 'prs', title: displayText(p.title) || p.title, words: prWords(p), place: { at: 'pr', key: p.key } })
  }

  private inFront(key: string): boolean {
    const at = this.o.front()
    return at?.at === 'card' && at.name === key
  }

  private enqueue(w: Waiting) {
    if (!this.queue.length) this.queued = Date.now()
    this.queue = [...this.queue.filter((x) => x.ref !== w.ref), w]
    this.flushing ??= setTimeout(() => this.flush(), Math.max(this.times.burst, this.gather - Date.now()))
  }

  private flush() {
    this.flushing = null
    // Some of the same moment are still being read, or the computer just woke: they come along.
    if ((this.reading && Date.now() - this.queued < 5 * this.times.burst) || this.gather > Date.now()) return void (this.flushing = setTimeout(() => this.flush(), Math.max(this.times.burst / 3, this.gather - Date.now())))
    const s = this.o.settings()
    const queue = this.queue
    this.queue = []
    for (const w of queue) {
      const c = w.asks && this.cards.get(w.ref.slice(5))
      if (!c) continue
      const t = this.tile(w.ref.slice(5))
      // Under way again before it was told: not told, so it is news if it comes back.
      if (t && underWay(t)) w.asks = undefined
      else c.told = w.asks!
    }
    const cards = new Set(queue.filter((w) => w.kind === 'cards' && w.asks).map((w) => w.ref.slice(5)))
    const tell = queue.filter((w) => {
      if (!s.on || !s[w.kind]) return false
      if (w.ref.startsWith('first:')) return !this.inFront(w.ref.slice(6))
      if (w.kind === 'cards') return w.asks && !this.inFront(w.ref.slice(5))
      // Back in Flow since: the reply is there to see. A card that needs them says more than that Flow replied in it.
      if (w.kind === 'chats') return !this.o.front() && !(w.ref.startsWith('reply:') && ((s.cards && cards.has(w.ref.slice(6))) || this.shownFor(`card:${w.ref.slice(6)}`)))
      return true
    })
    // First tests need nobody: each is said by itself, never counted among what does.
    const [news, needs] = [tell.filter((w) => w.ref.startsWith('first:')), tell.filter((w) => !w.ref.startsWith('first:'))]
    for (const w of news) this.show([w])
    if (needs.length) this.show(needs)
  }

  private show(tell: Waiting[]) {
    const one = tell.length === 1 ? tell[0] : null
    const id = one ? one.ref : `many:${++this.n}`
    // What was shown for these is said anew.
    for (const w of tell) this.gone(w.ref)
    this.live.set(id, { of: new Map(tell.map((w) => [w.ref, w])) })
    this.o.notifier.show(id, one ? one.words : manyWords(tell), { sound: this.o.settings().sound, click: () => this.click(id) })
  }

  private shownFor(ref: string): Waiting | undefined {
    for (const l of this.live.values()) if (l.of.has(ref)) return l.of.get(ref)
    return undefined
  }

  /** Its need is gone (or seen): out of what is shown, which goes with the last of it. */
  private gone(ref: string) {
    this.queue = this.queue.filter((w) => w.ref !== ref)
    for (const [id, l] of this.live) {
      if (!l.of.delete(ref) || l.of.size) continue
      this.live.delete(id)
      this.o.notifier.remove(id)
    }
  }

  private click(id: string) {
    const of = [...(this.live.get(id)?.of.values() ?? [])]
    this.live.delete(id)
    if (of.length > 1) return this.o.open({ at: 'board', kind: of.filter((w) => reviews(w.place)).length > of.length / 2 ? 'review' : 'build' })
    const place = of[0]?.place
    if (!place) return this.o.open({ at: 'board', kind: 'build' })
    if (place.at !== 'card') return this.o.open(place)
    // Settled meanwhile: just the card.
    const t = this.tile(place.name)
    this.o.open({ ...place, go: Boolean(t && !underWay(t) && (cardNeedsYou(t, this.good) || readyToLook(t))) })
  }
}

const nameOf = (t: TaskSummary) => displayText(t.title) || t.title
const reviews = (p: NoticePlace) => p.at === 'pr' || ('kind' in p && p.kind === 'review')
