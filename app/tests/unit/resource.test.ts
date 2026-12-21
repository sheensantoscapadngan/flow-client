// The shared resource store (shared/resource.ts, design.md "Never blank"): what a view shows is kept per key across
// unmounts and failed reads, read once for every view that shows it, and kept as the same object while nothing changed.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createResource, staleness } from '../../src/shared/resource'

const flush = () => vi.advanceTimersByTimeAsync(0)
const always = () => true


describe('resource store', () => {
  afterEach(() => vi.useRealTimers())

  it('keeps the last good value when a read fails, and counts the failures', async () => {
    vi.useFakeTimers()
    let fail = false
    const r = createResource<{ n: number }>({ load: async () => { if (fail) throw new Error('gh: no network'); return { n: 1 } }, active: always })
    r.want('a', { every: null, arg: undefined })
    await flush()
    expect(r.get('a').value).toEqual({ n: 1 })
    fail = true
    await r.refresh('a')
    await r.refresh('a')
    expect(r.get('a')).toMatchObject({ value: { n: 1 }, error: 'gh: no network', failures: 2 })
    fail = false
    await r.refresh('a')
    expect(r.get('a')).toMatchObject({ value: { n: 1 }, error: null, failures: 0 })
  })

  it('reads once and polls once for two views of the same key', async () => {
    vi.useFakeTimers()
    let inFlight = 0
    let most = 0
    let calls = 0
    const r = createResource<number>({
      load: () => {
        calls++
        inFlight++
        most = Math.max(most, inFlight)
        return new Promise((done) => setTimeout(() => (inFlight--, done(calls)), 100))
      },
      active: always
    })
    const a = r.want('card', { every: 1000, arg: undefined })
    const b = r.want('card', { every: 1000, arg: undefined })
    void r.refresh('card')
    await vi.advanceTimersByTimeAsync(150)
    // The first read, and the one asked for during it, right after.
    await vi.advanceTimersByTimeAsync(150)
    expect(calls).toBe(2)
    await vi.advanceTimersByTimeAsync(5000)
    // One poll: every second after a read ends, not two polls' worth.
    expect(calls).toBeLessThanOrEqual(2 + 5)
    expect(most).toBe(1)
    a.release()
    b.release()
    const after = calls
    await vi.advanceTimersByTimeAsync(5000)
    expect(calls).toBe(after)
  })

  it('polls at the shortest cadence any view wants, and slows when that view goes', async () => {
    vi.useFakeTimers()
    let calls = 0
    const r = createResource<number>({ load: async () => ++calls, active: always })
    const slow = r.want('k', { every: 10_000, arg: undefined })
    await flush()
    expect(calls).toBe(1)
    const fast = r.want('k', { every: 1000, arg: undefined })
    await vi.advanceTimersByTimeAsync(3100)
    expect(calls).toBe(4)
    fast.release()
    await vi.advanceTimersByTimeAsync(5000)
    expect(calls).toBe(4)
    slow.release()
  })

  it('keeps the value after the last view goes, and shows it at once to the next one while it reads again', async () => {
    vi.useFakeTimers()
    let n = 0
    const r = createResource<number>({ load: () => new Promise((done) => setTimeout(() => done(++n), 500)), active: always })
    const a = r.want('k', { every: 1500, arg: undefined })
    await vi.advanceTimersByTimeAsync(600)
    expect(r.get('k').value).toBe(1)
    a.release()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(n).toBe(1)
    r.want('k', { every: 1500, arg: undefined })
    // Shown before the new read lands.
    expect(r.get('k')).toMatchObject({ value: 1, loading: false })
    await vi.advanceTimersByTimeAsync(600)
    expect(r.get('k').value).toBe(2)
  })

  it('reads again for a view that wants it fresh, showing what it holds until the answer lands, and once with a read under way', async () => {
    vi.useFakeTimers()
    let n = 0
    const r = createResource<number>({ load: () => new Promise((done) => setTimeout(() => done(++n), 2000)), active: always })
    // Held for the session (as App holds Settings' reads), read once.
    const held = r.want('k', { every: null, arg: undefined })
    // A page opened while that first read is under way reads nothing more.
    r.want('k', { every: null, arg: undefined, fresh: true }).release()
    await vi.advanceTimersByTimeAsync(2100)
    expect(n).toBe(1)
    // Opened again later: what was read shows at once, and a read goes out behind it.
    const page = r.want('k', { every: null, arg: undefined, fresh: true })
    expect(r.get('k')).toMatchObject({ value: 1, loading: false })
    await vi.advanceTimersByTimeAsync(1000)
    expect(r.get('k').value).toBe(1)
    await vi.advanceTimersByTimeAsync(1100)
    expect(r.get('k').value).toBe(2)
    // A view that doesn't ask for it fresh reads nothing.
    page.release()
    r.want('k', { every: null, arg: undefined }).release()
    await vi.advanceTimersByTimeAsync(3000)
    expect(n).toBe(2)
    held.release()
  })

  it("drops a read that was out when the person's own action answered: the action's answer is the newer one", async () => {
    vi.useFakeTimers()
    let stored = 'thorough'
    const r = createResource<string>({ load: () => { const now = stored; return new Promise((done) => setTimeout(() => done(now), 1000)) }, active: always })
    r.seed('k', 'thorough')
    // Opened again: a read goes out behind what is shown, and the person picks Quick before it lands.
    r.want('k', { every: null, arg: undefined, fresh: true })
    await vi.advanceTimersByTimeAsync(300)
    stored = 'quick'
    r.seed('k', 'quick', { own: true })
    await vi.advanceTimersByTimeAsync(1000)
    expect(r.get('k').value).toBe('quick')
    // A read after it is taken as usual.
    stored = 'standard'
    void r.refresh('k')
    await vi.advanceTimersByTimeAsync(1000)
    expect(r.get('k').value).toBe('standard')
  })

  it('reads again when the version moves, showing the old value until the new one lands', async () => {
    vi.useFakeTimers()
    const seen: string[] = []
    const r = createResource<string, string>({
      load: (_k, arg) => new Promise((done) => setTimeout(() => (seen.push(arg), done(`read ${arg}`)), 300)),
      active: always
    })
    const w = r.want('k', { every: null, arg: 'v1', version: 'v1' })
    await vi.advanceTimersByTimeAsync(400)
    expect(r.get('k').value).toBe('read v1')
    // Another view with the same version reads nothing.
    r.want('k', { every: null, arg: 'v1', version: 'v1' }).release()
    await vi.advanceTimersByTimeAsync(400)
    expect(seen).toEqual(['v1'])
    w.update({ every: null, arg: 'v2', version: 'v2' })
    await vi.advanceTimersByTimeAsync(100)
    expect(r.get('k').value).toBe('read v1')
    await vi.advanceTimersByTimeAsync(300)
    expect(r.get('k').value).toBe('read v2')
    expect(seen).toEqual(['v1', 'v2'])
  })

  it('keeps the shown object when an answer is the same, and tells no one', async () => {
    vi.useFakeTimers()
    let v = { list: [1, 2] }
    const r = createResource<{ list: number[] }>({ load: async () => JSON.parse(JSON.stringify(v)), active: always })
    r.want('k', { every: null, arg: undefined })
    await flush()
    const first = r.get('k').value
    const state = r.get('k')
    let told = 0
    r.listen('k', () => told++)
    await r.refresh('k')
    expect(r.get('k').value).toBe(first)
    expect(r.get('k')).toBe(state)
    expect(told).toBe(0)
    v = { list: [1, 2, 3] }
    await r.refresh('k')
    expect(r.get('k').value).toEqual({ list: [1, 2, 3] })
    expect(r.get('k').changed).not.toBeNull()
    expect(told).toBe(1)
  })

  it("never shows one key's value for another", async () => {
    vi.useFakeTimers()
    const r = createResource<string>({ load: async (k) => `card ${k}`, active: always })
    r.want('a', { every: null, arg: undefined })
    await flush()
    expect(r.get('b').value).toBeUndefined()
    r.want('b', { every: null, arg: undefined })
    await flush()
    expect(r.get('a').value).toBe('card a')
    expect(r.get('b').value).toBe('card b')
  })

  it('drops the least recently used keys nothing shows, and never one in use', async () => {
    vi.useFakeTimers()
    const r = createResource<string>({ load: async (k) => k, max: 2, active: always })
    const held = r.want('held', { every: null, arg: undefined })
    await flush()
    for (const k of ['x', 'y', 'z']) {
      r.want(k, { every: null, arg: undefined }).release()
      await flush()
    }
    expect(r.get('held').value).toBe('held')
    expect(r.get('x').value).toBeUndefined()
    expect(r.get('z').value).toBe('z')
    held.release()
  })

  it('shows a seeded value at once, as the same object when it equals the shown one', async () => {
    vi.useFakeTimers()
    const r = createResource<{ n: number }>({ load: async () => ({ n: 1 }), active: always })
    r.seed('k', { n: 5 })
    expect(r.get('k')).toMatchObject({ value: { n: 5 }, error: null })
    const shown = r.get('k').value
    r.seed('k', { n: 5 })
    expect(r.get('k').value).toBe(shown)
  })

  it('settles a pushed or seeded value as it settles a read', () => {
    const r = createResource<{ n: number; broken?: boolean }>({
      load: async () => ({ n: 0 }),
      settle: (prev, next) => (next.broken && prev ? prev : next)
    })
    r.seed('k', { n: 1 })
    r.seed('k', { n: 0, broken: true })
    expect(r.get('k').value).toEqual({ n: 1 })
  })

  it('settles what is shown from what was shown, with its own memory of when a part started failing', async () => {
    vi.useFakeTimers()
    let next = { a: 1, broken: false }
    let t = 1000
    const r = createResource<{ a: number; broken: boolean }>({
      load: async () => next,
      now: () => t,
      settle: (prev, n, at, since) => {
        if (!n.broken || !prev) return (delete since.a, n)
        since.a ??= at
        return at - since.a < 60_000 ? prev : n
      },
      active: always
    })
    r.want('k', { every: null, arg: undefined })
    await flush()
    next = { a: 0, broken: true }
    t = 2000
    await r.refresh('k')
    expect(r.get('k').value).toEqual({ a: 1, broken: false })
    t = 70_000
    await r.refresh('k')
    expect(r.get('k').value).toEqual({ a: 0, broken: true })
  })

  it('says it could not read only after two failures, or a failure long after the last good read', () => {
    const base = { value: 1, error: 'down', failures: 1, at: 0, changed: null, loading: false, pending: [] }
    expect(staleness({ ...base, error: null, failures: 0 }, 1500, 100_000)).toBe(false)
    expect(staleness(base, 1500, 1000)).toBe(false)
    expect(staleness({ ...base, failures: 2 }, 1500, 1000)).toBe(true)
    expect(staleness(base, 1500, 5000)).toBe(true)
  })
})

describe('the transport is the caller\'s', () => {
  afterEach(() => vi.useRealTimers())

  it('takes a pushed value or a pushed ask to read at any time, settling each as a read', async () => {
    vi.useFakeTimers()
    let reads = 0
    const r = createResource<{ n: number; broken?: boolean }>({
      load: async () => (reads++, { n: 10 }),
      settle: (prev, next) => (next.broken && prev ? prev : next),
      active: always
    })
    r.want('k', { every: null, arg: undefined })
    await flush()
    r.seed('k', { n: 11 })
    expect(r.get('k').value).toEqual({ n: 11 })
    // A pushed value is a change from elsewhere: "Updated just now".
    expect(r.get('k').changed).not.toBeNull()
    r.seed('k', { n: 0, broken: true })
    expect(r.get('k').value).toEqual({ n: 11 })
    await r.refresh('k')
    expect(reads).toBe(2)
    expect(r.get('k').value).toEqual({ n: 10 })
  })

  it('turns a key\'s poll off, or into a long fallback, while a push subscription is live', async () => {
    vi.useFakeTimers()
    let reads = 0
    const r = createResource<number>({ load: async () => ++reads, active: always })
    r.want('k', { every: 1000, arg: undefined })
    await vi.advanceTimersByTimeAsync(3100)
    expect(reads).toBe(4)
    const off = r.live('k', null)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(reads).toBe(4)
    off()
    await vi.advanceTimersByTimeAsync(1100)
    expect(reads).toBe(5)
    const slow = r.live('k', 30_000)
    await vi.advanceTimersByTimeAsync(29_000)
    expect(reads).toBe(5)
    await vi.advanceTimersByTimeAsync(2000)
    expect(reads).toBe(6)
    slow()
  })
})

describe('a click shows its result at once', () => {
  afterEach(() => vi.useRealTimers())
  type V = { done: boolean; n: number; applied?: string[]; rev?: number }

  it('lays a click over every value that comes in until the engine applies it', async () => {
    vi.useFakeTimers()
    let engine: V = { done: false, n: 1 }
    const r = createResource<V>({ load: async () => ({ ...engine }), active: always, confirmed: (v) => v.applied ?? [] })
    r.want('k', { every: 1000, arg: undefined })
    await flush()
    r.overlay('k', 'i1', (v) => ({ ...v, done: true }))
    // In the same tick: no await between the click and what shows.
    expect(r.get('k')).toMatchObject({ value: { done: true, n: 1 }, pending: ['i1'], changed: null })
    // The engine has not applied it yet: a poll and a push move the base, and the overlay stays on top of each.
    engine = { done: false, n: 2 }
    await vi.advanceTimersByTimeAsync(1100)
    expect(r.get('k').value).toEqual({ done: true, n: 2 })
    r.seed('k', { done: false, n: 3 })
    expect(r.get('k').value).toEqual({ done: true, n: 3 })
    // Applied: the engine's value shows as it is.
    r.seed('k', { done: true, n: 4, applied: ['i1'] })
    expect(r.get('k')).toMatchObject({ value: { done: true, n: 4 }, pending: [] })
    expect(r.overlays('k')).toEqual([])
  })

  it('rolls a click back when its overlay is dropped', () => {
    const r = createResource<V>({ load: async () => ({ done: false, n: 1 }) })
    r.seed('k', { done: false, n: 1 })
    const before = r.get('k').value
    r.overlay('k', 'i2', (v) => ({ ...v, done: true }))
    expect(r.get('k').value?.done).toBe(true)
    r.drop('k', 'i2')
    expect(r.get('k')).toMatchObject({ value: { done: false, n: 1 }, pending: [] })
    // The same value as before the click: the same object, so nothing re-renders for the round trip.
    expect(r.get('k').value).toBe(before)
  })

  it('lays overlays in the order they were made, and one made again keeps its place', () => {
    const r = createResource<{ log: string[] }>({ load: async () => ({ log: [] }) })
    r.seed('k', { log: [] })
    r.overlay('k', 'a', (v) => ({ log: [...v.log, 'a'] }))
    r.overlay('k', 'b', (v) => ({ log: [...v.log, 'b'] }))
    r.overlay('k', 'a', (v) => ({ log: [...v.log, 'a2'] }))
    expect(r.get('k').value).toEqual({ log: ['a2', 'b'] })
    expect(r.overlays('k')).toEqual(['a', 'b'])
  })

  it('skips an overlay that no longer fits the value, never the value', () => {
    const r = createResource<V>({ load: async () => ({ done: false, n: 1 }) })
    r.seed('k', { done: false, n: 1 })
    r.overlay('k', 'bad', () => {
      throw new Error('row gone')
    })
    r.overlay('k', 'good', (v) => ({ ...v, n: 9 }))
    expect(r.get('k').value).toEqual({ done: false, n: 9 })
  })

  it('ignores a value older than the revision it holds', () => {
    const r = createResource<V>({ load: async () => ({ done: false, n: 0 }), revOf: (v) => v.rev })
    r.seed('k', { done: false, n: 1, rev: 5 })
    r.seed('k', { done: true, n: 2 }, { rev: 7 })
    // A read that started before the push and answered after it: older, so not shown.
    r.seed('k', { done: false, n: 3, rev: 6 })
    expect(r.get('k').value).toEqual({ done: true, n: 2 })
    // The same revision is shown: the rest of a card's status moves without the owner's rev.
    r.seed('k', { done: true, n: 4, rev: 7 })
    expect(r.get('k').value).toMatchObject({ n: 4 })
  })

  it('lets go of a click\'s overlay when its hold runs out, showing what the engine says', async () => {
    vi.useFakeTimers()
    const r = createResource<V>({ load: async () => ({ done: false, n: 1 }), active: always, holdMs: 5000 })
    r.want('k', { every: 1000, arg: undefined })
    await flush()
    r.overlay('k', 'i4', (v) => ({ ...v, done: true }))
    await vi.advanceTimersByTimeAsync(4000)
    expect(r.get('k').value).toMatchObject({ done: true })
    await vi.advanceTimersByTimeAsync(1100)
    expect(r.get('k')).toMatchObject({ value: { done: false }, pending: [] })
  })

  it('keeps an answered click over a read that started before the answer, and lets go on one that started after', async () => {
    let truth: V = { done: false, n: 0 }
    const lands: (() => void)[] = []
    const r = createResource<V>({ load: () => { const v = { ...truth }; return new Promise((done) => lands.push(() => done(v))) } })
    r.seed('k', { ...truth })
    const shown: boolean[] = []
    r.listen('k', () => shown.push(r.get('k').value!.done))
    r.overlay('k', 'i5', (v) => ({ ...v, done: true }))
    // A poll goes out, then the engine applies the click and answers it: the poll took its value before that.
    void r.refresh('k')
    truth = { done: true, n: 1 }
    void r.answered('k', 'i5')
    lands.shift()!()
    await new Promise((x) => setTimeout(x, 0))
    expect(r.base('k')).toEqual({ done: false, n: 0 })
    expect(r.get('k').value).toMatchObject({ done: true })
    expect(r.overlays('k')).toEqual(['i5'])
    // The read made for the answer started after it: it includes the click.
    lands.shift()!()
    await new Promise((x) => setTimeout(x, 0))
    expect(r.overlays('k')).toEqual([])
    expect(r.get('k').value).toEqual({ done: true, n: 1 })
    expect(shown.every(Boolean)).toBe(true)
  })

  it('takes no overlay off on a value the engine marks as behind, whatever it lists', async () => {
    type B = V & { behind?: boolean; applied?: string[] }
    let next: B = { done: false, n: 0, behind: true, applied: ['i6'] }
    const r = createResource<B>({ load: async () => ({ ...next }), confirmed: (v) => v.applied ?? [], behind: (v) => Boolean(v.behind) })
    r.seed('k', { done: false, n: 0 })
    r.overlay('k', 'i6', (v) => ({ ...v, done: true }))
    await r.answered('k', 'i6')
    expect(r.overlays('k')).toEqual(['i6'])
    expect(r.get('k').value).toMatchObject({ done: true })
    next = { done: true, n: 1, applied: ['i6'] }
    await r.refresh('k')
    expect(r.overlays('k')).toEqual([])
  })

  it('keeps a later click over an earlier one still on its way: answers come back in any order', async () => {
    let truth = { n: 0 }
    const r = createResource<{ n: number }>({ load: async () => ({ ...truth }) })
    r.seed('k', { n: 0 })
    r.overlay('k', 'first', () => ({ n: 1 }))
    r.overlay('k', 'second', () => ({ n: 2 }))
    truth = { n: 2 }
    await r.answered('k', 'second')
    // The value includes the second click, and the first is not answered yet: laid alone it would show 1 over 2.
    expect(r.get('k').value).toEqual({ n: 2 })
    expect(r.overlays('k')).toEqual(['first', 'second'])
    await r.answered('k', 'first')
    expect(r.overlays('k')).toEqual([])
    expect(r.get('k').value).toEqual({ n: 2 })
  })
})
