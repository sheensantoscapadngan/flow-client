// What a view shows of something it asks Flow for (design.md "Never blank"): one entry per key (a card's name), shared
// by every view that shows it and kept when they unmount, so a tab switch or a card opened again shows what was last
// read at once and reads again quietly. A failed read keeps the last good value and counts the failure; an answer
// equal to the one shown keeps the shown object, so nothing re-renders for it; a `version` change (what makes the value
// worth reading again) reads at once and shows the old value until the new one lands. One poll per key, at the
// shortest cadence any view asks for (shared/poll.ts: never two at once, slower while reads fail or are slow, paused
// while the window is hidden). Pure: no React, so it is tested in node (resource.test.ts); the renderer's hook is
// renderer/src/resource.ts.
//
// Where values come from is the caller's. A poll is one source. A push source (Flow telling the app a card changed)
// delivers a value with `seed(key, value)` or asks for a read with `refresh(key)`, at any time, and while its
// subscription is live it sets the key's poll with `live(key, every)`: off (null) or a long fallback. `settle` (the
// steady rules) runs on every value that comes in, whatever brought it.
//
// A click shows its result at once: `seed(key, value, { intent })` shows an optimistic value tagged with the click's
// intent id. Values that come in meanwhile (a poll, a push, another answer) are kept but not shown until the engine
// confirms that intent (`confirm`, a seed that `confirms` it, or a value `confirmed` says carries it), or until its
// hold runs out; then the latest of them shows. Nothing is undone in between.
import { startPoll, windowShown, type Poll } from './poll'

export interface ResourceState<T> {
  /** What is shown: the last good value (kept across unmounts and failed reads), or a click's optimistic one while
   * its intent is pending; undefined until there is one. */
  value: T | undefined
  /** The last read's failure, as the load said it (the view says it in plain words), or null after a good read. */
  error: string | null
  /** Failed reads in a row. */
  failures: number
  /** When a value last came in good (ms). Moved in place on an answer equal to the one shown, so an idle view does
   * not re-render for it. */
  at: number | null
  /** When a value from elsewhere (a read, a push) last changed what is shown, after a first one (ms): "Updated just
   * now". The person's own clicks never set it. */
  changed: number | null
  /** Nothing to show yet and a read under way. */
  loading: boolean
  /** The intents of clicks whose optimistic value shows, not confirmed yet. */
  pending: string[]
}

export interface ResourceOptions<T, A = void> {
  load: (key: string, arg: A) => Promise<T>
  /** What is shown, from what was shown and what came in (shared/steady.ts). `since` is the entry's own, for rules
   * with a time limit (when a part started failing). Default: what came in. */
  settle?: (prev: T | undefined, next: T, now: number, since: Record<string, number>) => T
  /** Whether two values show the same (default: equal as JSON), to keep the shown object. */
  same?: (a: T, b: T) => boolean
  /** The click intents a value from the engine says it has applied (a push or a read that carries them). */
  confirmed?: (value: T) => string[]
  /** How long an optimistic value holds without its confirmation (ms, default HOLD_MS). */
  holdMs?: number
  /** Keys kept while nothing uses them, the least recently used dropped first; a key in use is never dropped. */
  max?: number
  /** Whether a poll's tick runs (default: while the window is shown). */
  active?: () => boolean
  /** The clock (tests). */
  now?: () => number
}

export interface Want<A = void> {
  /** Read again this long after each read ends (ms), or null: read when asked, and when `version` moves. */
  every: number | null
  arg: A
  /** What makes the value worth reading again: a new one reads at once, the old value shown until it lands. */
  version?: string
}

export interface SeedOptions {
  /** An optimistic value, the result of the click with this intent id: shown at once and held until confirmed. */
  intent?: string
  /** How long this one holds without its confirmation (ms). */
  holdMs?: number
  /** The engine's answer to the click with this intent id (its confirmation), shown as the value. */
  confirms?: string
  /** The answer to the person's own action: shown without "Updated just now". */
  own?: boolean
}

export interface Resource<T, A = void> {
  get(key: string): ResourceState<T>
  /** Told whenever the key's state changes; for useSyncExternalStore. */
  listen(key: string, l: () => void): () => void
  /** A view that shows the key, and how often it wants it read. Reads at once when there is nothing yet, when the
   * version moved, or when this starts the key's poll. Returns its release. */
  want(key: string, w: Want<A>): { release(): void; update(w: Want<A>): void }
  /** Reads now; one read at a time per key (a call during a read makes one more right after it). */
  refresh(key: string): Promise<void>
  /** A value that came another way: an action's answer that is the whole view, a push from Flow, or a click's
   * optimistic result (`intent`). Settled like a read's answer. */
  seed(key: string, value: T, o?: SeedOptions): void
  /** The engine applied the click with this intent: its optimistic value stops holding back what came in. */
  confirm(key: string, intent: string): void
  /** A live push subscription for the key: while it holds, the key's poll runs at `every` (null: no poll, a long
   * cadence: a fallback) whatever its views want. Returns its release. */
  live(key: string, every: number | null): () => void
  /** Forgets every key (tests). */
  clear(): void
}

/** How long a click's optimistic value holds without the engine confirming it. */
export const HOLD_MS = 15_000

interface Entry<T, A> {
  state: ResourceState<T>
  listeners: Set<() => void>
  wants: Set<{ w: Want<A> }>
  lives: Set<{ every: number | null }>
  poll: Poll | null
  every: number | null | undefined
  arg: A | undefined
  version: string | undefined
  /** The version the shown value was read at. */
  shownVersion: string | undefined
  flight: Promise<void> | null
  again: boolean
  since: Record<string, number>
  /** The latest value from the engine, settled (what shows unless a click's optimistic value holds). */
  real: T | undefined
  /** Pending intents, each with its hold's timer. */
  intents: Map<string, ReturnType<typeof setTimeout>>
}

const EMPTY: ResourceState<never> = { value: undefined, error: null, failures: 0, at: null, changed: null, loading: false, pending: [] }

const jsonSame = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

export function createResource<T, A = void>(opts: ResourceOptions<T, A>): Resource<T, A> {
  const entries = new Map<string, Entry<T, A>>()
  const now = opts.now ?? Date.now
  const same = opts.same ?? jsonSame
  const max = opts.max ?? 50

  const entry = (key: string): Entry<T, A> => {
    let e = entries.get(key)
    if (e) {
      // Most recently used last.
      entries.delete(key)
      entries.set(key, e)
      return e
    }
    e = { state: EMPTY as ResourceState<T>, listeners: new Set(), wants: new Set(), lives: new Set(), poll: null,
      every: undefined, arg: undefined, version: undefined, shownVersion: undefined, flight: null, again: false, since: {},
      real: undefined, intents: new Map() }
    entries.set(key, e)
    evict()
    return e
  }
  const inUse = (e: Entry<T, A>) =>
    e.wants.size > 0 || e.listeners.size > 0 || e.lives.size > 0 || e.flight !== null || e.intents.size > 0
  function evict() {
    let over = entries.size - max
    for (const [k, e] of entries) {
      if (over <= 0) break
      if (inUse(e)) continue
      entries.delete(k)
      over--
    }
  }
  const set = (e: Entry<T, A>, next: ResourceState<T>) => {
    if (next === e.state) return
    e.state = next
    e.listeners.forEach((l) => l())
  }

  async function once(key: string, e: Entry<T, A>) {
    const version = e.version
    if (e.state.value === undefined && !e.state.loading) set(e, { ...e.state, loading: true })
    let next: T
    try {
      next = await opts.load(key, e.arg as A)
    } catch (err) {
      const why = String((err as Error)?.message ?? err)
      set(e, { ...e.state, error: why, failures: e.state.failures + 1, loading: false })
      throw err
    }
    e.shownVersion = version
    accept(e, next, false)
  }

  /** Shows `value` (already settled), kept as the same object when it shows the same as what is shown. */
  function show(e: Entry<T, A>, value: T, own: boolean) {
    const t = now()
    const prev = e.state.value
    const unchanged = prev !== undefined && same(prev, value)
    const pending = [...e.intents.keys()]
    if (unchanged && !e.state.error && !e.state.loading && e.state.failures === 0 && jsonSame(pending, e.state.pending)) {
      // Nothing to show differently: no new state, so nothing re-renders.
      e.state.at = t
      return
    }
    set(e, {
      value: unchanged ? prev : value, error: null, failures: 0, at: t, loading: false, pending,
      changed: prev !== undefined && !unchanged && !own ? t : e.state.changed
    })
  }

  /** A value from the engine, whatever brought it (a read, an action's answer, a push): settled against the engine's
   * last one, and shown unless a click's optimistic value holds. */
  function accept(e: Entry<T, A>, next: T, own: boolean) {
    const base = e.real !== undefined ? e.real : e.state.value
    const settled = opts.settle ? opts.settle(base, next, now(), e.since) : next
    e.real = settled
    for (const id of opts.confirmed?.(next) ?? []) drop(e, id)
    if (e.intents.size) {
      // Held back behind the click's value; a good answer still clears the error.
      if (e.state.error || e.state.failures || e.state.loading) set(e, { ...e.state, error: null, failures: 0, loading: false, at: now() })
      return
    }
    show(e, settled, own)
  }

  /** An intent no longer holds (confirmed, or its hold ran out): with none left, the engine's latest shows. */
  function drop(e: Entry<T, A>, id: string) {
    const timer = e.intents.get(id)
    if (timer === undefined) return
    clearTimeout(timer)
    e.intents.delete(id)
    if (e.intents.size) return set(e, { ...e.state, pending: [...e.intents.keys()] })
    if (e.real !== undefined) show(e, e.real, true)
    else set(e, { ...e.state, pending: [] })
    evict()
  }

  function optimistic(e: Entry<T, A>, value: T, intent: string, holdMs: number) {
    const settled = opts.settle ? opts.settle(e.state.value, value, now(), e.since) : value
    const was = e.intents.get(intent)
    if (was !== undefined) clearTimeout(was)
    e.intents.set(intent, setTimeout(() => drop(e, intent), holdMs))
    show(e, settled, true)
  }

  function run(key: string, e: Entry<T, A>): Promise<void> {
    if (e.flight) {
      e.again = true
      return e.flight
    }
    e.flight = (async () => {
      let failed: unknown = null
      do {
        e.again = false
        try {
          await once(key, e)
          failed = null
        } catch (err) {
          failed = err ?? new Error('failed')
        }
      } while (e.again)
      if (failed) throw failed
    })().finally(() => {
      e.flight = null
      evict()
    })
    return e.flight
  }

  /** The key's poll: a live push subscription's cadence while one holds, else the shortest its views want. A new poll
   * reads at once only when asked to. */
  function repoll(key: string, e: Entry<T, A>, immediate: boolean) {
    const least = (xs: (number | null)[]) => xs.reduce<number | null>((m, x) => (x == null ? m : m == null ? x : Math.min(m, x)), null)
    const every = e.lives.size ? least([...e.lives].map((l) => l.every)) : least([...e.wants].map((x) => x.w.every))
    if (every === e.every && (e.poll || every == null)) return
    e.poll?.stop()
    e.poll = null
    e.every = every
    if (every != null) e.poll = startPoll(() => run(key, e), { every, active: opts.active ?? windowShown, immediate })
  }

  return {
    get: (key) => entries.get(key)?.state ?? (EMPTY as ResourceState<T>),
    listen(key, l) {
      const e = entry(key)
      e.listeners.add(l)
      return () => {
        e.listeners.delete(l)
        evict()
      }
    },
    want(key, w) {
      const e = entry(key)
      const mine = { w }
      e.wants.add(mine)
      e.arg = w.arg
      const moved = w.version !== undefined && w.version !== e.version
      if (w.version !== undefined) e.version = w.version
      const polling = e.poll !== null
      // A new poll reads at once (its first tick); otherwise read now when there is nothing to show or it moved.
      const first = e.state.value === undefined && !e.flight
      repoll(key, e, !polling)
      if (!(e.poll && !polling) && (first || (moved && e.shownVersion !== e.version))) void run(key, e).catch(() => {})
      return {
        update(next) {
          if (!e.wants.has(mine)) return
          const was = mine.w
          mine.w = next
          e.arg = next.arg
          if (next.version !== undefined && next.version !== e.version) {
            e.version = next.version
            void run(key, e).catch(() => {})
          }
          if (next.every !== was.every) repoll(key, e, false)
        },
        release() {
          if (!e.wants.delete(mine)) return
          repoll(key, e, false)
          evict()
        }
      }
    },
    refresh: (key) => run(key, entry(key)).catch(() => {}),
    seed(key, value, o) {
      const e = entry(key)
      if (o?.intent) return optimistic(e, value, o.intent, o.holdMs ?? opts.holdMs ?? HOLD_MS)
      // The engine's answer to a click: its intent is done, and the answer shows in place of the click's value.
      const timer = o?.confirms ? e.intents.get(o.confirms) : undefined
      if (timer !== undefined) (clearTimeout(timer), e.intents.delete(o!.confirms!))
      accept(e, value, Boolean(o?.own || o?.confirms))
    },
    confirm: (key, intent) => {
      const e = entries.get(key)
      if (e) drop(e, intent)
    },
    live(key, every) {
      const e = entry(key)
      const mine = { every }
      e.lives.add(mine)
      repoll(key, e, false)
      return () => {
        if (!e.lives.delete(mine)) return
        repoll(key, e, false)
        evict()
      }
    },
    clear() {
      for (const e of entries.values()) {
        e.poll?.stop()
        e.intents.forEach((t) => clearTimeout(t))
      }
      entries.clear()
    }
  }
}

/** Whether the view says, in its quiet freshness line, that it could not read just now: after two failures in a row,
 * or a failure with nothing good for three of its cadences. One slow or failed read says nothing. */
export function staleness(s: ResourceState<unknown>, every: number | null, at: number): boolean {
  if (!s.error) return false
  return s.failures >= 2 || (every != null && s.at != null && at - s.at > 3 * every)
}
