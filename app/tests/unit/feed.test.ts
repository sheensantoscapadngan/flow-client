// Push from flow home: the contract's lines (shared/feed.ts), ServiceSource.feed over a stand-in GET /api/feed, and
// the main process's Feed (main/feed.ts) on fake timers: one stream per machine, routed by card key, debounced
// resubscribes, reconnects, and the fallback to polling.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectBackoff, FeedMissing, ServiceSource } from '../../src/main/service'
import { Feed, FeedHolds, OLD_RETRY_MS, type FeedSource } from '../../src/main/feed'
import { zonedSource } from '../../src/main/machinetime'
import { Homes } from '../../src/main/homes'
import type { DataSource } from '../../src/main/datasource'
import {
  BEAT_DEAD_MS, BOARD_KEY, DEATHS_WINDOW_MS, feedPath, mergeSections, RESUBSCRIBE_MS, toFeedLine,
  type CardPush, type FeedLine, type FeedState
} from '@shared/feed'

describe('feed lines', () => {
  it('reads each line of the contract and skips anything else', () => {
    expect(toFeedLine({ type: 'hello', revs: { 'shop-orders': 412, bad: 'x' }, api: 22, board: 7 }))
      .toEqual({ type: 'hello', revs: { 'shop-orders': 412 }, api: 22, board: 7 })
    expect(toFeedLine({ type: 'card', card: 'shop-orders', rev: 413, sections: { entries: [] } }))
      .toEqual({ type: 'card', card: 'shop-orders', rev: 413, sections: { entries: [] } })
    expect(toFeedLine({ type: 'stale', card: 'shop-orders', rev: 414, what: ['status', 'pictures', 'address'] }))
      .toEqual({ type: 'stale', card: 'shop-orders', rev: 414, what: ['status', 'address'] })
    expect(toFeedLine({ type: 'board', rev: 88 })).toEqual({ type: 'board', rev: 88 })
    expect(toFeedLine({ type: 'beat' })).toEqual({ type: 'beat' })
    expect(toFeedLine({ type: 'hello', revs: {} })).toBeNull()
    expect(toFeedLine({ type: 'card', card: 'shop-orders', rev: '413', sections: {} })).toBeNull()
    expect(toFeedLine({ type: 'weather', rev: 1 })).toBeNull()
    expect(toFeedLine([1, 2])).toBeNull()
    expect(toFeedLine(null)).toBeNull()
  })

  it('names the same set of cards with the same path', () => {
    expect(feedPath(['shop-orders', 'acme-cart', 'shop-orders'], true)).toBe('/api/feed?cards=acme-cart,shop-orders&board=1')
    expect(feedPath(['acme cart'], false)).toBe('/api/feed?cards=acme%20cart')
    expect(feedPath([], true)).toBe('/api/feed?board=1')
    expect(feedPath([], false)).toBe('/api/feed')
  })
})

describe('mergeSections', () => {
  it('replaces each section the line carries, and lays its head over the title and the stage reached', () => {
    const prev = { task: { name: 'shop', title: 'Shop export' }, reached: { stage: 'planning' }, entries: [{ id: 'e1' }], phase: 'planning' }
    const next = mergeSections(prev, { entries: [], head: { title: 'Shop export, renamed', reached: { stage: 'building' } } })
    expect(next).toEqual({ task: { name: 'shop', title: 'Shop export, renamed' }, reached: { stage: 'building' }, entries: [], phase: 'planning' })
    expect(prev.task.title).toBe('Shop export')
    expect(mergeSections(prev, { head: {} })).toEqual(prev)
  })
})

describe('ServiceSource.feed', () => {
  const TOKEN = 'test-token'
  let server: Server
  let svc: ServiceSource
  const seen: { method: string; url: string; auth?: string }[] = []
  let answer: (req: IncomingMessage, res: ServerResponse) => void = () => {}

  beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization })
      answer(req, res)
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    svc = new ServiceSource('/nonexistent/flow')
    ;(svc as unknown as { ep: unknown }).ep = { port: (server.address() as AddressInfo).port, token: TOKEN }
  })
  afterAll(() => server.close())
  beforeEach(() => void (seen.length = 0))

  it('reads lines split across chunks, skipping what is not the contract, until the stream ends', async () => {
    answer = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
      const text = '{"type":"hello","revs":{"shop-orders":1},"api":22}\n{"type":"ca' +
        'rd","card":"shop-orders","rev":2,"sections":{"working":{"step":"tests"}}}\nnot json\n{"type":"weather"}\n' +
        '{"type":"beat"}\n{"type":"board","rev":5}'
      // A byte at a time where it hurts: inside a line and across its newline.
      const parts = [text.slice(0, 30), text.slice(30, 61), text.slice(61, 62), text.slice(62)]
      let i = 0
      const next = () => (i < parts.length ? res.write(parts[i++], () => setImmediate(next)) : res.end())
      next()
    }
    const lines: FeedLine[] = []
    await svc.feed(['shop-orders', 'acme-cart'], true, (l) => lines.push(l), new AbortController().signal)
    expect(seen).toEqual([{ method: 'GET', url: '/api/feed?cards=acme-cart,shop-orders&board=1', auth: `Bearer ${TOKEN}` }])
    expect(lines).toEqual([
      { type: 'hello', revs: { 'shop-orders': 1 }, api: 22 },
      { type: 'card', card: 'shop-orders', rev: 2, sections: { working: { step: 'tests' } } },
      { type: 'beat' },
      { type: 'board', rev: 5 }
    ])
  })

  it('tells an older Flow (404) apart from a failure', async () => {
    answer = (_req, res) => void res.writeHead(404).end('{"error":"no such endpoint"}')
    const old = await svc.feed(['shop-orders'], false, () => {}, new AbortController().signal).catch((e) => e)
    expect(old).toBeInstanceOf(FeedMissing)
    answer = (_req, res) => void res.writeHead(500).end('{"error":"boom"}')
    const failed = await svc.feed(['shop-orders'], false, () => {}, new AbortController().signal).catch((e) => e)
    expect(failed).toBeInstanceOf(Error)
    expect(failed).not.toBeInstanceOf(FeedMissing)
  })

  it('ends when its signal aborts, and a machine\'s zoned source passes it through', async () => {
    answer = (_req, res) => {
      res.writeHead(200)
      res.write('{"type":"hello","revs":{},"api":22}\n')
    }
    const ctrl = new AbortController()
    const lines: FeedLine[] = []
    const zoned = zonedSource(svc, async () => null)
    const done = zoned.feed(['shop-orders'], false, (l) => {
      lines.push(l)
      ctrl.abort()
    }, ctrl.signal)
    await expect(done).rejects.toThrow()
    expect(lines).toEqual([{ type: 'hello', revs: {}, api: 22 }])
  })
})

interface Call {
  machine: string | null
  cards: string[]
  board: boolean
  signal: AbortSignal
  line: (l: unknown) => void
  end: () => void
  fail: (e: Error) => void
}

/** A source per machine whose feed the test drives: each call is kept, its lines sent and its end chosen by the test. */
function fakeFleet(machines: string[] = []) {
  const calls: Call[] = []
  const sources = new Map<string, FeedSource | null>()
  const make = (machine: string | null): FeedSource => ({
    feed: (cards, board, onLine, signal) => new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')))
      calls.push({ machine, cards, board, signal, line: (l) => { const x = toFeedLine(l); if (x) onLine(x) }, end: resolve, fail: reject })
    })
  })
  sources.set('', make(null))
  for (const m of machines) sources.set(m, make(m))
  const list = [...machines]
  const feed = new Feed({ source: async (m) => (sources.has(m ?? '') ? sources.get(m ?? '')! : null), machines: () => list })
  const pushes: CardPush[] = []
  const states: FeedState[] = []
  feed.onPush((p) => pushes.push(p))
  feed.onState((s) => states.push(s))
  const open = () => calls.filter((c) => !c.signal.aborted)
  return { feed, calls, open, pushes, states, sources, list, make }
}

const hello = { type: 'hello', revs: {}, api: 22 }

describe('Feed', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('keeps one stream per machine and sends each line under its card\'s key', async () => {
    const f = fakeFleet(['build-box'])
    expect(f.feed.watch('shop-orders')).toEqual({ machine: null, healthy: false, why: 'connecting' })
    f.feed.watch('build-box:shop-cart')
    f.feed.watch(BOARD_KEY)
    await vi.advanceTimersByTimeAsync(RESUBSCRIBE_MS)
    expect(f.calls.map(({ machine, cards, board }) => ({ machine, cards, board }))).toEqual([
      { machine: null, cards: ['shop-orders'], board: true },
      { machine: 'build-box', cards: ['shop-cart'], board: true }
    ])
    const [mine, theirs] = f.calls
    mine.line(hello)
    theirs.line(hello)
    expect(f.states).toEqual([{ machine: null, healthy: true }, { machine: 'build-box', healthy: true }])
    expect(f.feed.state('build-box')).toEqual({ machine: 'build-box', healthy: true })
    mine.line({ type: 'card', card: 'shop-orders', rev: 3, sections: { intents: [] } })
    theirs.line({ type: 'stale', card: 'shop-cart', rev: 9, what: ['status'] })
    theirs.line({ type: 'board', rev: 4 })
    theirs.line({ type: 'beat' })
    expect(f.pushes).toEqual([
      { key: 'shop-orders', machine: null, line: { type: 'card', card: 'shop-orders', rev: 3, sections: { intents: [] } } },
      { key: 'build-box:shop-cart', machine: 'build-box', line: { type: 'stale', card: 'shop-cart', rev: 9, what: ['status'] } },
      { key: BOARD_KEY, machine: 'build-box', line: { type: 'board', rev: 4 } }
    ])
    // A hello again (a reopen) changes nothing: states are sent only on change.
    mine.line(hello)
    expect(f.states).toHaveLength(2)
    f.feed.dispose()
  })

  it('counts watches: the stream closes when the last of them lets go', async () => {
    const f = fakeFleet()
    f.feed.watch('shop-orders')
    f.feed.watch('shop-orders')
    await vi.advanceTimersByTimeAsync(RESUBSCRIBE_MS)
    f.calls[0].line(hello)
    f.feed.unwatch('shop-orders')
    await vi.advanceTimersByTimeAsync(RESUBSCRIBE_MS * 5)
    expect(f.calls).toHaveLength(1)
    expect(f.open()).toHaveLength(1)
    f.feed.unwatch('shop-orders')
    await vi.advanceTimersByTimeAsync(RESUBSCRIBE_MS)
    expect(f.open()).toHaveLength(0)
    expect(f.calls).toHaveLength(1)
    // With no stream it no longer delivers: the next watch waits for a hello.
    expect(f.feed.state(null)).toEqual({ machine: null, healthy: false, why: 'connecting' })
    // An unwatch too many is ignored.
    f.feed.unwatch('shop-orders')
    f.feed.unwatch(BOARD_KEY)
    await vi.advanceTimersByTimeAsync(RESUBSCRIBE_MS)
    expect(f.calls).toHaveLength(1)
    f.feed.dispose()
  })

  it('reopens once for a burst of watches, with every name', async () => {
    const f = fakeFleet()
    for (const name of ['shop-orders', 'shop-cart', 'acme-login']) {
      f.feed.watch(name)
      await vi.advanceTimersByTimeAsync(RESUBSCRIBE_MS / 2)
    }
    expect(f.calls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(RESUBSCRIBE_MS)
    expect(f.calls.map((c) => c.cards)).toEqual([['acme-login', 'shop-cart', 'shop-orders']])
    f.feed.watch('shop-orders')
    f.feed.watch('acme-search')
    f.feed.unwatch('acme-login')
    await vi.advanceTimersByTimeAsync(RESUBSCRIBE_MS)
    expect(f.calls.map((c) => c.cards)).toEqual([['acme-login', 'shop-cart', 'shop-orders'], ['acme-search', 'shop-cart', 'shop-orders']])
    expect(f.calls[0].signal.aborted).toBe(true)
    expect(f.open()).toHaveLength(1)
    f.feed.dispose()
  })

  it('drops a stream whose beats stop and opens it again after a wait', async () => {
    const f = fakeFleet()
    f.feed.watch('shop-orders')
    await vi.advanceTimersByTimeAsync(RESUBSCRIBE_MS)
    f.calls[0].line(hello)
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(10_000)
      f.calls[0].line({ type: 'beat' })
    }
    expect(f.calls[0].signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(BEAT_DEAD_MS - 1)
    expect(f.calls[0].signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(f.calls[0].signal.aborted).toBe(true)
    // One death is not unhealthy yet.
    expect(f.feed.state(null).healthy).toBe(true)
    await vi.advanceTimersByTimeAsync(connectBackoff(1) - 1)
    expect(f.calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(f.calls).toHaveLength(2)
    expect(f.calls[1].cards).toEqual(['shop-orders'])
    f.feed.dispose()
  })

  it('is unhealthy after three deaths in the window, keeps trying, and is healthy again on hello', async () => {
    const f = fakeFleet()
    f.feed.watch('shop-orders')
    await vi.advanceTimersByTimeAsync(RESUBSCRIBE_MS)
    f.calls[0].line(hello)
    f.calls[0].end()
    await vi.advanceTimersByTimeAsync(connectBackoff(1))
    f.calls[1].fail(new Error('connection reset'))
    await vi.advanceTimersByTimeAsync(connectBackoff(2))
    expect(f.feed.state(null).healthy).toBe(true)
    f.calls[2].end()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.states.at(-1)).toEqual({ machine: null, healthy: false, why: 'dying' })
    await vi.advanceTimersByTimeAsync(connectBackoff(3))
    expect(f.calls).toHaveLength(4)
    f.calls[3].line(hello)
    expect(f.states).toEqual([
      { machine: null, healthy: true },
      { machine: null, healthy: false, why: 'dying' },
      { machine: null, healthy: true }
    ])
    // Deaths spread wider than the window never add up.
    for (let i = 4; i < 8; i++) {
      f.calls[i - 1].line(hello)
      await vi.advanceTimersByTimeAsync(DEATHS_WINDOW_MS / 2)
      f.calls[i - 1].line({ type: 'beat' })
      f.calls[i - 1].end()
      await vi.advanceTimersByTimeAsync(connectBackoff(1))
    }
    expect(f.feed.state(null).healthy).toBe(true)
    f.feed.dispose()
  })

  it('takes a 404 or a source without a feed as an older Flow and asks again only after a long wait', async () => {
    const f = fakeFleet(['build-box'])
    f.sources.set('build-box', {})
    f.feed.watch('shop-orders')
    f.feed.watch('build-box:shop-cart')
    // A machine that is not one of them (the demo data's) is the same.
    f.feed.watch('demo-box:shop-cart')
    await vi.advanceTimersByTimeAsync(RESUBSCRIBE_MS)
    expect(f.calls).toHaveLength(1)
    f.calls[0].fail(new FeedMissing('This copy of Flow is too old for that.'))
    await vi.advanceTimersByTimeAsync(0)
    expect(f.feed.state(null)).toEqual({ machine: null, healthy: false, why: 'old' })
    expect(f.feed.state('build-box')).toEqual({ machine: 'build-box', healthy: false, why: 'old' })
    expect(f.feed.state('demo-box')).toEqual({ machine: 'demo-box', healthy: false, why: 'old' })
    // More watches meanwhile ask nothing.
    f.feed.watch('shop-cart')
    await vi.advanceTimersByTimeAsync(OLD_RETRY_MS - 1)
    expect(f.calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(f.calls).toHaveLength(2)
    expect(f.calls[1].cards).toEqual(['shop-cart', 'shop-orders'])
    // Updated there since: the probe's hello makes it healthy.
    f.calls[1].line(hello)
    expect(f.feed.state(null)).toEqual({ machine: null, healthy: true })
    f.feed.dispose()
  })

  it('follows the machines for the boards, and asks a machine that came back at once', async () => {
    const f = fakeFleet()
    f.feed.watch(BOARD_KEY)
    f.feed.watch('build-box:shop-cart')
    await vi.advanceTimersByTimeAsync(RESUBSCRIBE_MS)
    expect(f.feed.state('build-box').why).toBe('old')
    expect(f.calls.map((c) => [c.machine, c.board])).toEqual([[null, true]])
    f.list.push('build-box')
    f.sources.set('build-box', f.make('build-box'))
    f.feed.machinesChanged()
    await vi.advanceTimersByTimeAsync(RESUBSCRIBE_MS)
    expect(f.calls.map(({ machine, cards, board }) => ({ machine, cards, board }))).toEqual([
      { machine: null, cards: [], board: true },
      { machine: 'build-box', cards: ['shop-cart'], board: true }
    ])
    f.feed.unwatch(BOARD_KEY)
    await vi.advanceTimersByTimeAsync(RESUBSCRIBE_MS)
    expect(f.open().map(({ machine, cards, board }) => ({ machine, cards, board }))).toEqual([
      { machine: 'build-box', cards: ['shop-cart'], board: false }
    ])
    f.feed.dispose()
  })

  it('closes everything on dispose and opens nothing after', async () => {
    const f = fakeFleet()
    f.feed.watch('shop-orders')
    await vi.advanceTimersByTimeAsync(RESUBSCRIBE_MS)
    f.feed.dispose()
    expect(f.open()).toHaveLength(0)
    f.feed.watch('shop-cart')
    await vi.advanceTimersByTimeAsync(OLD_RETRY_MS)
    expect(f.calls).toHaveLength(1)
  })
})

describe('FeedHolds', () => {
  it('lets go of what a window held when it closes or reloads', () => {
    const watched = new Map<string, number>()
    const feed = {
      watch: (k: string) => (watched.set(k, (watched.get(k) ?? 0) + 1), { machine: null, healthy: true }),
      unwatch: (k: string) => void watched.set(k, (watched.get(k) ?? 0) - 1)
    }
    const holds = new FeedHolds(feed)
    holds.watch(1, 'shop-orders')
    holds.watch(1, 'shop-orders')
    holds.watch(1, BOARD_KEY)
    holds.watch(2, 'shop-orders')
    holds.unwatch(2, 'shop-cart')
    expect(Object.fromEntries(watched)).toEqual({ 'shop-orders': 3, [BOARD_KEY]: 1 })
    holds.release(1)
    expect(Object.fromEntries(watched)).toEqual({ 'shop-orders': 1, [BOARD_KEY]: 0 })
    holds.release(1)
    holds.unwatch(2, 'shop-orders')
    holds.unwatch(2, 'shop-orders')
    expect(Object.fromEntries(watched)).toEqual({ 'shop-orders': 0, [BOARD_KEY]: 0 })
  })
})

describe('Homes for the feed', () => {
  it('gives each machine\'s source, null for one it does not know, and says when the machines change', async () => {
    const mine = { kind: 'service' } as DataSource
    const theirs = { kind: 'service' } as DataSource
    const homes = new Homes(async () => mine)
    let changes = 0
    const off = homes.onMachines(() => changes++)
    homes.set('build-box', theirs)
    expect(await homes.sourceOf(null)).toBe(mine)
    expect(await homes.sourceOf('build-box')).toBe(theirs)
    expect(await homes.sourceOf('demo-box')).toBeNull()
    homes.remove('build-box')
    expect(changes).toBe(2)
    off()
    homes.set('build-box', theirs)
    expect(changes).toBe(2)
  })
})
