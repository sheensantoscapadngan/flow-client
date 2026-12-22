// What the notifications go by, in the main process, so they come with every window hidden or closed (design.md
// "Notifications"). The boards are watched on the push stream the windows use (feed.ts, BOARD_KEY): a line on it means a
// tile changed, and the cards are listed once, unless a window listed them already. The engine looks over its cards for
// a watched board as it does for an open one, and starts nothing for it. A machine whose stream is down is asked every
// SLOW_MS instead. The review inbox is the one long request a window holds, taken over while no window does.
import { BOARD_KEY, type CardPush, type FeedState } from '../shared/feed'
import type { Inbox } from '../shared/inbox'
import type { TaskSummary } from '../shared/types'

/** Lines close together are one listing; a window that shows the boards has listed them by then. */
export const SOON_MS = 1_000
/** How often the cards are listed while some machine's stream is down, and while none is. */
export const SLOW_MS = 30_000
export const SAFE_MS = 5 * 60_000
/** A window's own inbox request answers within a minute; quiet longer, no window asks. */
export const INBOX_QUIET_MS = 75_000
const INBOX_WAIT_S = 50
const INBOX_RETRY_MS = [15_000, 60_000, 180_000]

export interface WatchOptions {
  feed: { watch(key: string): FeedState; unwatch(key: string): void; onPush(l: (p: CardPush) => void): () => void; onState(l: (s: FeedState) => void): () => void }
  /** Every machine's cards; throws while Flow can't be asked. */
  tasks: () => Promise<TaskSummary[]>
  /** The review inbox once it moves past `after`; null when this Flow has none. */
  inbox: (after: number | undefined, wait: number, signal: AbortSignal) => Promise<Inbox | null>
  /** The other machines. */
  machines: () => string[]
  listed: (tasks: TaskSummary[]) => void
  inboxRead: (inbox: Inbox) => void
  soon?: number
}

export class NoticeWatch {
  private on = false
  private health = new Map<string, boolean>()
  private offs: (() => void)[] = []
  private soon: ReturnType<typeof setTimeout> | null = null
  private slow: ReturnType<typeof setInterval> | null = null
  private listing = false
  private again = false
  /** When the newest listing was asked for: a line after it is not in it. */
  private at = 0
  private inboxAt = 0
  private seq: number | undefined
  private asking: AbortController | null = null
  private inboxTimer: ReturnType<typeof setTimeout> | null = null
  private failures = 0

  constructor(private o: WatchOptions) {}

  start() {
    if (this.on) return
    this.on = true
    this.offs = [
      this.o.feed.onPush((p) => p.line.type === 'board' && this.moved()),
      this.o.feed.onState((s) => {
        // Healthy again: what its stream did not say meanwhile.
        if (s.healthy && this.health.get(s.machine ?? '') === false) this.moved()
        this.health.set(s.machine ?? '', s.healthy)
      })
    ]
    const s = this.o.feed.watch(BOARD_KEY)
    this.health.set('', s.healthy)
    this.slow = setInterval(() => {
      const every = ['', ...this.o.machines()].every((m) => this.health.get(m)) ? SAFE_MS : SLOW_MS
      if (Date.now() - this.at >= every - 1000) void this.list()
    }, SLOW_MS)
    void this.list()
    this.askInbox(0)
  }

  stop() {
    if (!this.on) return
    this.on = false
    this.o.feed.unwatch(BOARD_KEY)
    this.offs.forEach((off) => off())
    if (this.soon) clearTimeout(this.soon)
    if (this.slow) clearInterval(this.slow)
    if (this.inboxTimer) clearTimeout(this.inboxTimer)
    this.soon = this.slow = this.inboxTimer = null
    this.asking?.abort()
    this.asking = null
    this.seq = undefined
    this.health.clear()
  }

  /** A window listed the cards, asked for at `asked`: as good as our own. */
  windowListed(tasks: TaskSummary[], asked: number) {
    if (!this.on) return
    this.at = Math.max(this.at, asked)
    this.o.listed(tasks)
  }

  /** A window read the inbox. */
  windowInbox(inbox: Inbox) {
    if (!this.on) return
    this.inboxAt = Date.now()
    this.seq = inbox.seq
    this.o.inboxRead(inbox)
  }

  /** The computer woke: listed now, not at the next line. */
  woke() {
    if (this.on) void this.list()
  }

  private moved() {
    const since = Date.now()
    this.soon ??= setTimeout(() => {
      this.soon = null
      if (this.at <= since) void this.list()
    }, this.o.soon ?? SOON_MS)
  }

  private async list() {
    if (this.listing) return void (this.again = true)
    this.listing = true
    try {
      do {
        this.again = false
        const asked = Date.now()
        const tasks = await this.o.tasks()
        if (!this.on) return
        this.at = Math.max(this.at, asked)
        this.o.listed(tasks)
      } while (this.again)
    } catch {
      // Flow isn't answering: asked again at the next line or the slow check. `at` stands, so that is soon.
    } finally {
      this.listing = false
    }
  }

  private askInbox(wait: number) {
    if (this.inboxTimer) clearTimeout(this.inboxTimer)
    this.inboxTimer = setTimeout(() => void this.readInbox(), wait)
  }

  private async readInbox() {
    this.inboxTimer = null
    if (!this.on) return
    const quiet = Date.now() - this.inboxAt
    if (this.inboxAt && quiet < INBOX_QUIET_MS) return this.askInbox(INBOX_QUIET_MS - quiet)
    const ctl = (this.asking = new AbortController())
    try {
      const inbox = await this.o.inbox(this.seq, INBOX_WAIT_S, ctl.signal)
      if (!this.on || this.asking !== ctl) return
      this.failures = 0
      if (!inbox) return this.askInbox(SAFE_MS)
      this.seq = inbox.seq
      this.o.inboxRead(inbox)
      // An answer at once (the first, or the demo data's) is not asked for again in the same breath.
      this.askInbox(1_000)
    } catch {
      if (this.on && this.asking === ctl) this.askInbox(INBOX_RETRY_MS[Math.min(this.failures++, INBOX_RETRY_MS.length - 1)])
    }
  }
}
