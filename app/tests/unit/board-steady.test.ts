// The boards never lose a tile for a poll (shared/steady.ts, design.md "Never blank"): a card whose status could not
// be read keeps its last tile, marked; another machine that does not answer keeps its known cards, marked offline.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ServiceSource } from '../../src/main/service'
import { Homes } from '../../src/main/homes'
import type { DataSource } from '../../src/main/datasource'
import { boardMemory, CARRY_MS, tileRead, tilesListed, tileUnread } from '../../src/shared/steady'
import type { TaskSummary } from '../../src/shared/types'

const TOKEN = 'test-token'
let server: Server
let svc: ServiceSource
let broken = false
let listed = true
let building = false
let reviewReads = 0

const card = { name: 'orders', kind: 'build', branch: 'orders', worktree: '/w/orders', title: 'List orders', phase: 'building',
  running: ['run'], needs_you: [], stages: [{ name: 'plan', status: 'done' }, { name: 'implement', status: 'running' }], progress: { done: 1, total: 2 } }

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return void res.writeHead(401).end('{}')
    if (req.url === '/api/tasks') {
      const tasks = building
        ? [{ ...card, phase: undefined, building: true }, { name: 'review-shop', kind: 'review', branch: 'shop', title: 'Shop export', building: true, phase: 'reviewing', running: [] }]
        : !listed ? [] : broken
          ? [{ name: 'orders', kind: 'build', branch: 'orders', worktree: '/w/orders', title: 'List orders', error: 'flow status timed out' }]
          : [card]
      return void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ tasks }))
    }
    if (req.url?.startsWith('/api/tasks/review-shop')) reviewReads++
    res.writeHead(404).end('{"error":"no such endpoint"}')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  svc = new ServiceSource('/nonexistent/flow')
  ;(svc as unknown as { ep: unknown }).ep = { port: (server.address() as AddressInfo).port, token: TOKEN }
})

afterAll(() => server.close())

describe('board tiles', () => {
  it('keeps the last tile of a card whose status could not be read, marked, and drops a card no longer listed', async () => {
    const good = await svc.tasks()
    expect(good).toMatchObject([{ name: 'orders', phase: 'building', running: true }])
    broken = true
    const kept = await svc.tasks()
    expect(kept).toMatchObject([{ name: 'orders', title: 'List orders', phase: 'building', running: true, stale: 'carried' }])
    broken = false
    listed = false
    expect(await svc.tasks()).toEqual([])
    listed = true
  })

  it('never waits on a card whose first status is still being built: its last tile, else the listing\'s, and no read of it', async () => {
    await svc.tasks()
    building = true
    const tiles = await svc.tasks()
    building = false
    expect(tiles).toMatchObject([{ name: 'orders', phase: 'building', running: true }, { name: 'review-shop', kind: 'review', phase: 'reviewing' }])
    expect(tiles[0].stale).toBeUndefined()
    expect(reviewReads).toBe(0)
  })

  it('stops showing a carried tile as it was after a minute, keeping it in its column and saying so', () => {
    const mem = boardMemory()
    const t = { name: 'orders', kind: 'build', phase: 'building', running: true, title: 'List orders' } as TaskSummary
    tileRead(mem, t)
    expect(tileUnread(mem, 'orders', 1000)).toMatchObject({ stale: 'carried', running: true })
    expect(tileUnread(mem, 'orders', 1000 + CARRY_MS)).toMatchObject({ stale: 'unread', running: false, phase: 'building' })
    expect(tileUnread(mem, 'never-read', 1000)).toBeNull()
    tilesListed(mem, new Set())
    expect(tileUnread(mem, 'orders', 2000)).toBeNull()
  })

  it("keeps another machine's known cards, marked offline, when it does not answer", async () => {
    const local = { kind: 'service', tasks: async () => [] } as unknown as DataSource
    let down = false
    const remote = { kind: 'service', tasks: async () => {
      if (down) throw new Error('build-box did not answer.')
      return [{ name: 'export-csv', kind: 'build', title: 'Export members', phase: 'building', running: true } as TaskSummary]
    } } as unknown as DataSource
    const homes = new Homes(local)
    homes.set('build-box', remote)
    expect((await homes.tasks()).tasks).toMatchObject([{ key: 'build-box:export-csv', machine: 'build-box' }])
    down = true
    const { tasks, unreachable } = await homes.tasks()
    expect(unreachable).toMatchObject([{ machine: 'build-box' }])
    expect(tasks).toMatchObject([{ key: 'build-box:export-csv', title: 'Export members', offline: true, running: false }])
  })
})
