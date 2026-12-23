// A repository chat reading a chosen branch (design.md sections 37 and 38, "Reading a branch"): the branch kept per
// repository on the chat, the request that names it, the list the picker shows (a typed name nobody listed included),
// what a pick means (the branch checked out is the checkout as it is), and the service routes, which answer null
// from an engine that cannot read a branch, so the app hides the picker.
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ServiceSource } from '../../src/main/service'
import { branchChoices, chatBranchPick, chatRepoRequest, repoChipLabel, toChatBranches, toRepoChat, unpickedBranch } from '../../src/shared/chats'

const LIST = {
  repo: 'acme/shop', default_branch: 'main', checked_out: 'my-work', via: 'git', error: null,
  branches: [
    { name: 'feature/refunds', committed_at: '2026-12-16T10:00:00Z', default: false, local: false, remote: true },
    { name: 'main', committed_at: '2026-12-15T10:00:00Z', default: true, local: true, remote: true },
    { name: 'my-work', committed_at: '2026-12-14T10:00:00Z', default: false, local: true, remote: false }
  ]
}

describe('a chat reading a chosen branch', () => {
  it('keeps the branch per repository, and knows the engine reads branches', () => {
    const c = toRepoChat({ id: 'rc-1', repos: [{ name: 'shop', repo: '/src/shop', github: 'acme/shop', branch: 'feature/refunds' }, { name: 'api', github: 'acme/api', branch: null }] })
    expect(c?.repos.map((r) => r.branch)).toEqual(['feature/refunds', null])
    expect(c?.branches).toBe(true)
    expect(c && repoChipLabel(c.repos[0])).toBe('acme/shop · feature/refunds')
    expect(c && repoChipLabel(c.repos[1])).toBe('acme/api')
    expect(toRepoChat({ id: 'rc-2', repos: [] })?.branches).toBe(false)
  })

  it('names the branch in the request only when one is picked', () => {
    expect(chatRepoRequest([{ path: '/src/shop', github: 'acme/shop', branch: 'feature/refunds' }, { path: null, github: 'acme/api', branch: null }, { path: null, github: 'acme/web' }]))
      .toEqual([{ repo: '/src/shop', branch: 'feature/refunds' }, { github: 'acme/api' }, { github: 'acme/web' }])
  })

  it('lists the default first, then as the engine sorted them', () => {
    const b = toChatBranches(LIST)
    expect(b.default).toBe('main')
    expect(b.current).toBe('my-work')
    expect(b.branches.map((x) => x.name)).toEqual(['main', 'feature/refunds', 'my-work'])
    expect(b.branches[2]).toEqual({ name: 'my-work', at: '2026-12-14T10:00:00Z', local: true, remote: false })
    expect(toChatBranches(null)).toEqual({ default: null, current: null, branches: [], error: null })
    expect(toChatBranches({ branches: [{ name: 'x' }, { nope: 1 }], error: 'could not fetch: offline' })).toMatchObject({ branches: [{ name: 'x', remote: true }], error: 'could not fetch: offline' })
  })

  it('narrows by what is typed, and offers a branch name nobody listed', () => {
    const b = toChatBranches(LIST)
    expect(branchChoices(b, 'REFUND')).toEqual({ items: [b.branches[1]], typed: 'REFUND' })
    expect(branchChoices(b, 'feature/refunds').typed).toBeNull()
    expect(branchChoices(b, 'release/1.2')).toEqual({ items: [], typed: 'release/1.2' })
    expect(branchChoices(b, 'not a..branch').typed).toBeNull()
    expect(branchChoices(b, '').items).toHaveLength(3)
    expect(branchChoices(null, 'hotfix/x')).toEqual({ items: [], typed: 'hotfix/x' })
  })

  it('reads the checkout as it is when the branch it is on is picked', () => {
    const b = toChatBranches(LIST)
    expect(unpickedBranch(b)).toBe('my-work')
    expect(chatBranchPick(b, 'my-work')).toBeNull()
    // The default branch, when the checkout is on another, is read from Flow's own copy.
    expect(chatBranchPick(b, 'main')).toBe('main')
    expect(chatBranchPick(b, 'feature/refunds')).toBe('feature/refunds')
    const cloned = toChatBranches({ ...LIST, checked_out: null })
    expect(unpickedBranch(cloned)).toBe('main')
    expect(chatBranchPick(cloned, 'main')).toBeNull()
  })
})

// ------------------------------------------------------------------------------------------------ the routes

let server: Server
let svc: ServiceSource
let engine: 'new' | 'old' | 'older' = 'new'
const seen: { method: string; url: string; body: unknown }[] = []
const CHAT = { id: 'rc-1a2b3c', title: 'Refunds', repos: [{ name: 'shop', repo: '/src/shop', github: 'acme/shop', branch: 'release/1.2' }],
  created: '2026-12-15T09:00:00Z', updated: null, turns: 1, running: false, closed: false, cards: [], proposal: null }

const body = (req: IncomingMessage) => new Promise<unknown>((ok) => {
  let raw = ''
  req.on('data', (c) => (raw += c))
  req.on('end', () => ok(raw ? JSON.parse(raw) : null))
})

beforeAll(async () => {
  server = createServer(async (req, res) => {
    seen.push({ method: req.method!, url: req.url!, body: await body(req) })
    const json = (o: unknown, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(o))
    // An engine from before: GET /api/chats/<id> takes "branches" for a chat's id; older still, no chats at all.
    if (engine === 'old' && req.url!.startsWith('/api/chats/branches')) return json({ error: 'no chat branches', reason: 'no_chat' }, 404)
    if (engine === 'older') return json({ error: 'no such endpoint' }, 404)
    if (req.url === '/api/chats/branches?repo=%2Fsrc%2Fshop&now=1') return json(LIST)
    if (req.url === '/api/chats/branches?repo=acme%2Fbroken&now=1') return json({ error: 'could not list the branches of acme/broken' }, 502)
    if (req.url === '/api/chats/rc-1a2b3c/branch') return json(CHAT)
    return json({ error: 'no such endpoint' }, 404)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  svc = new ServiceSource('/nonexistent/flow')
  ;(svc as unknown as { ep: unknown }).ep = { port: (server.address() as AddressInfo).port, token: 't' }
})

afterAll(() => new Promise<void>((r) => server.close(() => r())))

describe('the branch routes', () => {
  it('lists a repository\'s branches, and changes the one a chat reads', async () => {
    engine = 'new'
    expect((await svc.repoChatBranches('/src/shop'))?.branches.map((b) => b.name)).toEqual(['main', 'feature/refunds', 'my-work'])
    const c = await svc.repoChatSetBranch('rc-1a2b3c', { repo: '/src/shop', branch: 'release/1.2' })
    expect(c.repos[0].branch).toBe('release/1.2')
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/chats/rc-1a2b3c/branch', body: { repo: '/src/shop', branch: 'release/1.2' } })
    await svc.repoChatSetBranch('rc-1a2b3c', { repo: '/src/shop' })
    expect(seen.at(-1)?.body).toEqual({ repo: '/src/shop', branch: null })
    await expect(svc.repoChatBranches('acme/broken')).rejects.toThrow(/could not list/i)
  })

  it('answers null from an engine that cannot read a branch, so no picker shows', async () => {
    engine = 'old'
    expect(await svc.repoChatBranches('/src/shop')).toBeNull()
    engine = 'older'
    expect(await svc.repoChatBranches('/src/shop')).toBeNull()
    engine = 'new'
  })
})
