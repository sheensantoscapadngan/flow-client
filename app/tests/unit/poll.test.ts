// Load and polling (design.md "Load and polling"): a poll never runs twice at once and slows down when calls fail
// or are slow; doctor runs once for everyone who asks together; failing requests share one reconnect.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { nextWait, startPoll } from '../../src/shared/poll'
import { cachedFlight } from '../../src/main/doctor'
import { connectBackoff, ServiceSource } from '../../src/main/service'
import { FLOW_BUSY, offlineLine } from '../../src/shared/errors'

const later = () => new Promise<void>((r) => setTimeout(r, 0))

describe('poll', () => {
  afterEach(() => vi.useRealTimers())

  it('waits `every` after a quick good run, twice what a slow run took, and doubles after each failure, up to max', () => {
    expect(nextWait(2000, 60_000, 100, 0)).toBe(2000)
    expect(nextWait(2000, 60_000, 5000, 0)).toBe(10_000)
    expect(nextWait(2000, 60_000, 100, 1)).toBe(4000)
    expect(nextWait(2000, 60_000, 100, 3)).toBe(16_000)
    expect(nextWait(2000, 60_000, 100, 10)).toBe(60_000)
  })

  it('never starts a run while one is in flight, however many ticks pass', async () => {
    vi.useFakeTimers()
    let running = 0
    let most = 0
    let calls = 0
    const ends: (() => void)[] = []
    const poll = startPoll(() => {
      calls++
      running++
      most = Math.max(most, running)
      return new Promise<void>((r) => ends.push(() => (running--, r())))
    }, { every: 1000 })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(calls).toBe(1)
    poll.now()
    poll.now()
    expect(calls).toBe(1)
    ends.shift()!()
    // The asks made while it ran become one run right after it.
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toBe(2)
    expect(most).toBe(1)
    poll.stop()
  })

  it('backs off while runs fail and comes back to `every` once one works', async () => {
    vi.useFakeTimers()
    const at: number[] = []
    let fail = true
    const poll = startPoll(async () => {
      at.push(Date.now())
      if (fail) throw new Error('down')
    }, { every: 1000, max: 8000 })
    await vi.advanceTimersByTimeAsync(1 + 2000 + 4000 + 8000)
    const gaps = at.slice(1).map((t, i) => t - at[i])
    expect(gaps).toEqual([2000, 4000, 8000])
    fail = false
    await vi.advanceTimersByTimeAsync(8000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(at[at.length - 1] - at[at.length - 2]).toBe(1000)
    poll.stop()
  })

  it('skips ticks while not active, and stops for good', async () => {
    vi.useFakeTimers()
    let calls = 0
    let shown = false
    const poll = startPoll(async () => void calls++, { every: 1000, active: () => shown, immediate: false })
    await vi.advanceTimersByTimeAsync(5000)
    expect(calls).toBe(0)
    shown = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(calls).toBe(1)
    poll.stop()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls).toBe(1)
  })
})

describe('doctor, asked by many', () => {
  it('runs once for callers at the same time and answers from that run for maxAge', async () => {
    let t = 0
    const flight = cachedFlight<number>(30_000, () => t)
    let runs = 0
    let end: (v: number) => void = () => {}
    const run = () => new Promise<number>((r) => ((runs++), (end = r)))
    const asks = Array.from({ length: 8 }, () => flight.get('/engine', run))
    end(7)
    expect(await Promise.all(asks)).toEqual(Array(8).fill(7))
    expect(runs).toBe(1)
    t = 29_000
    expect(await flight.get('/engine', run)).toBe(7)
    expect(runs).toBe(1)
    t = 31_000
    const again = flight.get('/engine', run)
    end(8)
    expect(await again).toBe(8)
    expect(runs).toBe(2)
  })

  it('runs again now when asked fresh or after forget, and an older run in flight is not kept', async () => {
    const flight = cachedFlight<string>(30_000)
    const ends: ((v: string) => void)[] = []
    const run = () => new Promise<string>((r) => ends.push(r))
    const old = flight.get('/e', run)
    const fresh = flight.get('/e', run, true)
    expect(ends.length).toBe(2)
    ends[1]('new')
    ends[0]('old')
    expect(await old).toBe('old')
    expect(await fresh).toBe('new')
    expect(await flight.get('/e', run)).toBe('new')
    flight.forget()
    void flight.get('/e', run)
    expect(ends.length).toBe(3)
  })
})

describe('reconnecting', () => {
  let server: Server
  let port = 0
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.headers.authorization !== 'Bearer t') return res.writeHead(401).end('{}')
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(req.url === '/api/tasks' ? '{"tasks": []}' : '{"version": "v"}')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    port = (server.address() as AddressInfo).port
  })
  afterAll(() => new Promise<void>((r) => server.close(() => r())))

  it('backs off 2 s, doubling, to 30 s', () => {
    expect([0, 1, 2, 3, 5, 9].map(connectBackoff)).toEqual([0, 2000, 4000, 8000, 30_000, 30_000])
  })

  it('every request that fails together waits on one connect', async () => {
    let connects = 0
    const svc = new ServiceSource('/nonexistent/flow', async () => {
      connects++
      await later()
      return { port, token: 't' }
    })
    // The service went away: the endpoint it had answers nothing.
    ;(svc as unknown as { ep: unknown }).ep = { port: 9, token: 't' }
    const lists = await Promise.all(Array.from({ length: 10 }, () => svc.tasks()))
    expect(lists.every((l) => Array.isArray(l) && l.length === 0)).toBe(true)
    expect(connects).toBe(1)
  })

  it('after a failed flow home start, asks fail at once until the backoff ends, then one tries again', async () => {
    // A stand-in flow that counts its `home start` runs and fails them.
    const dir = mkdtempSync(join(tmpdir(), 'flow-connect-'))
    const flow = join(dir, 'flow')
    const runs = join(dir, 'runs')
    writeFileSync(flow, `import sys\nopen(${JSON.stringify(runs)}, 'a').write('x')\nsys.stderr.write('port taken')\nsys.exit(1)\n`)
    const starts = () => (existsSync(runs) ? readFileSync(runs, 'utf8').length : 0)
    let now = 1_000_000
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      const svc = new ServiceSource(flow)
      const tries = await Promise.allSettled(Array.from({ length: 6 }, () => svc.connect()))
      expect(tries.every((t) => t.status === 'rejected')).toBe(true)
      expect(starts()).toBe(1)
      await expect(svc.connect()).rejects.toThrow('flow home did not start: port taken')
      expect(starts()).toBe(1)
      now += 2001
      await expect(svc.connect()).rejects.toThrow()
      expect(starts()).toBe(2)
      now += 2001
      await expect(svc.connect()).rejects.toThrow()
      expect(starts()).toBe(2) // the second failure waits 4 s
    } finally {
      spy.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a card says Flow is busy when the service runs but does not answer in time', () => {
    expect(offlineLine(FLOW_BUSY, 'review')).toBe(`${FLOW_BUSY} This is the review as it last was; its actions wait until Flow answers.`)
    expect(offlineLine("Can't reach Flow.", 'change')).toMatch(/^Can't reach Flow\. This is the change as it last was/)
  })
})
