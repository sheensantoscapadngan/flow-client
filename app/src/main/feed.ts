// Push from flow home (shared/feed.ts): one long-lived GET /api/feed per machine, for the cards the windows show there
// and, while a board is open, that machine's board. The windows watch by card key (`name` on this Mac,
// `<machine>:<name>` elsewhere, homes.ts) or BOARD_KEY; a change in what a machine's windows watch reopens its stream
// after a short quiet time, so a burst of cards mounting is one reopen, and a machine nothing is watched on has no
// stream. Each `card` and `stale` line goes out under its card's key, each `board` line under BOARD_KEY.
//
// Whether a machine's feed delivers is its FeedState: `connecting` until its first `hello`, healthy from then on.
// A stream that ends, fails, or goes quiet for BEAT_DEAD_MS (the engine beats every 10 s) is opened again after a
// growing wait (connectBackoff); DEATHS_UNHEALTHY of them within DEATHS_WINDOW_MS make the machine `dying` until a
// `hello` comes again. A Flow without the route (404), or a source without `feed` (the demo data), is `old`: it is
// asked again only every OLD_RETRY_MS, since Flow there may have been updated. While a machine is not healthy its views
// poll at their usual cadences.
import { cardKey, parseKey } from './homes'
import { connectBackoff, FeedMissing } from './service'
import type { DataSource } from './datasource'
import {
  BEAT_DEAD_MS, BOARD_KEY, DEATHS_UNHEALTHY, DEATHS_WINDOW_MS, RESUBSCRIBE_MS,
  type CardPush, type FeedLine, type FeedState
} from '../shared/feed'

/** How long a machine whose Flow has no feed waits before it is asked again. */
export const OLD_RETRY_MS = 5 * 60_000

export type FeedSource = Pick<DataSource, 'feed'>

export interface FeedOptions {
  /** A machine's source (null: this Mac); null when there is none for it (not one of the machines). */
  source: (machine: string | null) => Promise<FeedSource | null>
  /** The other machines: a watched board is pushed from each of them and from this Mac. */
  machines: () => string[]
}

interface Slot {
  machine: string | null
  /** Card name -> how many watch it. */
  names: Map<string, number>
  state: FeedState
  /** Bumped by every open and close: a line or an end from an earlier stream is ignored. */
  gen: number
  stream: { ctrl: AbortController; path: string } | null
  resub: ReturnType<typeof setTimeout> | null
  watchdog: ReturnType<typeof setTimeout> | null
  /** The next try after a death, or the next probe of an `old` Flow. */
  retry: ReturnType<typeof setTimeout> | null
  failures: number
  deaths: number[]
}

const id = (machine: string | null) => machine ?? ''

export class Feed {
  private slots = new Map<string, Slot>()
  private boards = 0
  private pushes = new Set<(p: CardPush) => void>()
  private states = new Set<(s: FeedState) => void>()
  private disposed = false
  /** The machines as machinesChanged last saw them. */
  private listed: Set<string>

  constructor(private opts: FeedOptions) {
    this.listed = new Set(opts.machines())
  }

  /** Each `card`, `stale` and `board` line, under its key. Returns the unsubscribe. */
  onPush(cb: (p: CardPush) => void): () => void {
    this.pushes.add(cb)
    return () => this.pushes.delete(cb)
  }

  /** A machine's feed state, when it changes. Returns the unsubscribe. */
  onState(cb: (s: FeedState) => void): () => void {
    this.states.add(cb)
    return () => this.states.delete(cb)
  }

  /** The machine's feed state now. */
  state(machine: string | null): FeedState {
    return this.slots.get(id(machine))?.state ?? { machine, healthy: false, why: 'connecting' }
  }

  /** Watches a card key, or the boards (BOARD_KEY); the same key watched twice needs two unwatch. Answers the
   * machine's feed state now (this Mac's for the boards). */
  watch(key: string): FeedState {
    if (key === BOARD_KEY) {
      if (this.boards++ === 0) for (const m of this.everyMachine()) this.changed(this.slot(m))
      return this.state(null)
    }
    const { machine, name } = parseKey(key)
    const s = this.slot(machine)
    const n = s.names.get(name) ?? 0
    s.names.set(name, n + 1)
    if (n === 0) this.changed(s)
    return s.state
  }

  unwatch(key: string): void {
    if (key === BOARD_KEY) {
      if (this.boards === 0) return
      if (--this.boards === 0) for (const s of this.slots.values()) this.changed(s)
      return
    }
    const { machine, name } = parseKey(key)
    const s = this.slots.get(id(machine))
    const n = s?.names.get(name) ?? 0
    if (!s || n === 0) return
    if (n > 1) return void s.names.set(name, n - 1)
    s.names.delete(name)
    this.changed(s)
  }

  /** The machines were added or removed (Homes.onMachines): the boards' streams follow, and a machine that came back
   * is asked at once rather than after an `old` wait. */
  machinesChanged(): void {
    const now = new Set(this.opts.machines())
    for (const m of now) {
      const s = this.slot(m)
      if (!this.listed.has(m) && s.state.why === 'old') this.clear(s, 'retry')
      this.changed(s)
    }
    for (const s of this.slots.values()) if (s.machine && !now.has(s.machine)) this.changed(s)
    this.listed = now
  }

  /** Closes every stream; nothing is pushed after. */
  dispose(): void {
    this.disposed = true
    for (const s of this.slots.values()) {
      this.close(s)
      this.clear(s, 'resub')
      this.clear(s, 'retry')
    }
    this.pushes.clear()
    this.states.clear()
  }

  private everyMachine(): (string | null)[] {
    return [null, ...this.opts.machines()]
  }

  private slot(machine: string | null): Slot {
    let s = this.slots.get(id(machine))
    if (!s) {
      s = { machine, names: new Map(), state: { machine, healthy: false, why: 'connecting' }, gen: 0, stream: null,
        resub: null, watchdog: null, retry: null, failures: 0, deaths: [] }
      this.slots.set(id(machine), s)
    }
    return s
  }

  /** What the machine's stream should ask for now, or null for no stream. */
  private wanted(s: Slot): { cards: string[]; board: boolean; path: string } | null {
    const board = this.boards > 0 && (s.machine === null || this.opts.machines().includes(s.machine))
    const cards = [...s.names.keys()].sort()
    if (!board && !cards.length) return null
    return { cards, board, path: `${cards.join(',')}|${board ? 1 : 0}` }
  }

  private clear(s: Slot, which: 'resub' | 'watchdog' | 'retry') {
    const t = s[which]
    if (t) clearTimeout(t)
    s[which] = null
  }

  private later(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
    const t = setTimeout(fn, ms)
    ;(t as { unref?: () => void }).unref?.()
    return t
  }

  private setState(s: Slot, next: Omit<FeedState, 'machine'>) {
    if (s.state.healthy === next.healthy && s.state.why === next.why) return
    s.state = { machine: s.machine, ...next }
    for (const cb of this.states) cb(s.state)
  }

  /** What is watched changed: settle it after RESUBSCRIBE_MS of quiet. */
  private changed(s: Slot) {
    if (this.disposed) return
    this.clear(s, 'resub')
    s.resub = this.later(() => {
      s.resub = null
      this.settle(s)
    }, RESUBSCRIBE_MS)
  }

  private settle(s: Slot) {
    const want = this.wanted(s)
    if (!want) {
      this.close(s)
      // Healthy says the stream delivers; with none, the next watch waits for its hello again.
      if (s.state.healthy) this.setState(s, { healthy: false, why: 'connecting' })
      return
    }
    // A wait after a death or an `old` answer opens with what is watched by then.
    if (s.retry) return
    if (s.stream?.path === want.path) return
    void this.open(s)
  }

  private close(s: Slot) {
    s.gen++
    s.stream?.ctrl.abort()
    s.stream = null
    this.clear(s, 'watchdog')
  }

  private arm(s: Slot, gen: number) {
    this.clear(s, 'watchdog')
    s.watchdog = this.later(() => {
      s.watchdog = null
      if (s.gen === gen) this.died(s)
    }, BEAT_DEAD_MS)
  }

  private async open(s: Slot) {
    const want = this.wanted(s)
    this.close(s)
    if (!want || this.disposed) return
    const gen = s.gen
    const ctrl = new AbortController()
    s.stream = { ctrl, path: want.path }
    // Counted from the start: a source or a connection that never answers is a dead stream too.
    this.arm(s, gen)
    let src: FeedSource | null
    try {
      src = await this.opts.source(s.machine)
    } catch {
      if (s.gen === gen) this.died(s)
      return
    }
    if (s.gen !== gen) return
    if (!src?.feed) return this.old(s)
    src.feed(want.cards, want.board, (l) => s.gen === gen && this.line(s, gen, l), ctrl.signal).then(
      () => s.gen === gen && this.died(s),
      (e: unknown) => s.gen === gen && (e instanceof FeedMissing ? this.old(s) : this.died(s))
    )
  }

  private line(s: Slot, gen: number, l: FeedLine) {
    this.arm(s, gen)
    switch (l.type) {
      case 'hello':
        s.failures = 0
        s.deaths = []
        this.setState(s, { healthy: true })
        return
      case 'card':
      case 'stale':
        return this.push({ key: cardKey(s.machine, l.card), machine: s.machine, line: l })
      case 'board':
        return this.push({ key: BOARD_KEY, machine: s.machine, line: l })
      case 'beat':
        return
    }
  }

  private push(p: CardPush) {
    for (const cb of this.pushes) cb(p)
  }

  /** The stream ended, failed or went quiet: open it again after a growing wait. */
  private died(s: Slot) {
    this.close(s)
    const now = Date.now()
    s.deaths = [...s.deaths.filter((t) => now - t < DEATHS_WINDOW_MS), now]
    s.failures++
    if (s.deaths.length >= DEATHS_UNHEALTHY) this.setState(s, { healthy: false, why: 'dying' })
    this.retryIn(s, connectBackoff(s.failures))
  }

  /** A Flow older than push: its views poll; asked again after OLD_RETRY_MS. */
  private old(s: Slot) {
    this.close(s)
    this.setState(s, { healthy: false, why: 'old' })
    this.retryIn(s, OLD_RETRY_MS)
  }

  private retryIn(s: Slot, ms: number) {
    this.clear(s, 'retry')
    if (this.disposed) return
    s.retry = this.later(() => {
      s.retry = null
      if (this.wanted(s)) void this.open(s)
    }, ms)
  }
}

/** Who holds which watches (a window, by its webContents id), so a window that closes or reloads lets go of its own. */
export class FeedHolds {
  private held = new Map<number, Map<string, number>>()

  constructor(private feed: Pick<Feed, 'watch' | 'unwatch'>) {}

  watch(owner: number, key: string): FeedState {
    const mine = this.held.get(owner) ?? new Map<string, number>()
    this.held.set(owner, mine)
    mine.set(key, (mine.get(key) ?? 0) + 1)
    return this.feed.watch(key)
  }

  unwatch(owner: number, key: string): void {
    const mine = this.held.get(owner)
    const n = mine?.get(key) ?? 0
    if (!mine || n === 0) return
    if (n > 1) mine.set(key, n - 1)
    else mine.delete(key)
    this.feed.unwatch(key)
  }

  /** Lets go of everything `owner` watches. */
  release(owner: number): void {
    const mine = this.held.get(owner)
    this.held.delete(owner)
    for (const [key, n] of mine ?? []) for (let i = 0; i < n; i++) this.feed.unwatch(key)
  }
}
