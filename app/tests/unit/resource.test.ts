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

  it('holds a click\'s value against polls and pushes until the engine confirms its intent', async () => {
    vi.useFakeTimers()
    let engine = { done: false, n: 1 }
    const r = createResource<{ done: boolean; n: number }>({ load: async () => ({ ...engine }), active: always })
    r.want('k', { every: 1000, arg: undefined })
    await flush()
    r.seed('k', { done: true, n: 1 }, { intent: 'i1' })
    expect(r.get('k')).toMatchObject({ value: { done: true }, pending: ['i1'], changed: null })
    // The engine has not applied it yet: a poll and a push say otherwise, and neither is shown.
    await vi.advanceTimersByTimeAsync(1100)
    r.seed('k', { done: false, n: 2 })
    expect(r.get('k').value).toEqual({ done: true, n: 1 })
    // Confirmed: the engine's latest shows.
    engine = { done: true, n: 3 }
    await r.refresh('k')
    expect(r.get('k').value).toEqual({ done: true, n: 1 })
    r.confirm('k', 'i1')
    expect(r.get('k')).toMatchObject({ value: { done: true, n: 3 }, pending: [] })
  })

  it('takes the engine\'s answer to the click as its confirmation', () => {
    const r = createResource<{ done: boolean }>({ load: async () => ({ done: false }) })
    r.seed('k', { done: false })
    r.seed('k', { done: true }, { intent: 'i2' })
    r.seed('k', { done: false })
    expect(r.get('k').value).toEqual({ done: true })
    r.seed('k', { done: true }, { confirms: 'i2' })
    expect(r.get('k')).toMatchObject({ value: { done: true }, pending: [] })
  })

  it('takes a value that says it carries the intent as its confirmation', () => {
    const r = createResource<{ done: boolean; applied: string[] }>({ load: async () => ({ done: false, applied: [] }), confirmed: (v) => v.applied })
    r.seed('k', { done: false, applied: [] })
    r.seed('k', { done: true, applied: [] }, { intent: 'i3' })
    r.seed('k', { done: false, applied: [] })
    expect(r.get('k').value?.done).toBe(true)
    r.seed('k', { done: true, applied: ['i3'] })
    expect(r.get('k')).toMatchObject({ value: { done: true, applied: ['i3'] }, pending: [] })
  })

  it('lets go of a click\'s value when its hold runs out, showing what the engine says', async () => {
    vi.useFakeTimers()
    const r = createResource<{ done: boolean }>({ load: async () => ({ done: false }), active: always, holdMs: 5000 })
    r.want('k', { every: 1000, arg: undefined })
    await flush()
    r.seed('k', { done: true }, { intent: 'i4' })
    await vi.advanceTimersByTimeAsync(4000)
    expect(r.get('k').value).toEqual({ done: true })
    await vi.advanceTimersByTimeAsync(1100)
    expect(r.get('k')).toMatchObject({ value: { done: false }, pending: [] })
  })
})
