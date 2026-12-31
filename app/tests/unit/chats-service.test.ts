// The chats' routes (design.md section 37) through the service client, against a stand-in of flow home: a card's extra
// chat is the session chat:<id> under the card, a repository chat the session `repo` under /api/chats, and an engine
// without the routes answers null so the app hides them.
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ServiceSource } from '../../src/main/service'
import type { StreamLine } from '@shared/types'
import { OLD_CHANGE } from '@shared/chatchanges'

const TOKEN = 't'
let server: Server
let svc: ServiceSource
let old = false
const seen: { method: string; url: string; body: unknown }[] = []
const CHAT = { id: 'c2', title: 'Will it time out?', created: '2026-12-15T09:00:00Z', updated: null, turns: 0, closed: false, running: false, edits: true }
const REPO_CHAT = { id: 'rc-1a2b3c', title: 'PDF invoices', repos: [{ name: 'app', repo: '/src/app', github: 'acme/app' }], created: '2026-12-15T09:00:00Z',
  updated: null, turns: 1, running: false, closed: false, cards: [], proposal: null }

/** A chat as a Flow that keeps a list of changes gives it: one started, one offered. */
const LISTED = {
  ...REPO_CHAT, id: 'rc-9z8y7x', turns: 3, cards: [{ task: 'invoice-pdfs', title: 'Invoice PDFs', change: 'ch1' }], proposal: { title: 'Export orders as CSV', notes: 'An export.' },
  changes: [
    { id: 'ch1', title: 'Invoice PDFs', line: 'Each invoice can be downloaded as a PDF.', notes: 'n', repos: ['acme/app'], state: 'started', draft: false, row: true, waits: null, card: { task: 'invoice-pdfs', title: 'Invoice PDFs' }, failed: null },
    { id: 'ch2', title: 'Export orders as CSV', line: 'People download their orders as a CSV file.', notes: 'An export.', repos: ['acme/app'], state: 'offered', draft: false, row: true, waits: null, card: null, failed: null }
  ],
  asked: null, drafting: false
}

const PULL = { number: 42, url: 'https://github.com/acme/app/pull/42', title: 'Refund an order', state: 'open', head: 'feature/refunds', base: 'main', fork: false }

const body = (req: IncomingMessage) => new Promise<unknown>((ok) => {
  let raw = ''
  req.on('data', (c) => (raw += c))
  req.on('end', () => {
    try {
      ok(raw ? JSON.parse(raw) : null)
    } catch {
      ok(raw) // a file's bytes
    }
  })
})

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const b = await body(req)
    seen.push({ method: req.method!, url: req.url!, body: b })
    const json = (o: unknown, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(o))
    if (old) return res.writeHead(404).end('{"error":"no such endpoint"}')
    const u = req.url!
    if (u === '/api/tasks/a/chats' && req.method === 'GET') return json({ chats: [CHAT] })
    if (u === '/api/tasks/a/chats') return json(CHAT, 201)
    if (u === '/api/tasks/a/chats/c2') return json({ chat: CHAT, lines: [{ type: 'flow', event: 'turn_start', text: 'hi' }] })
    if (u === '/api/tasks/a/chats/c2/turn' || u === '/api/chats/rc-1a2b3c/turn' || u === '/api/chats/rc-1a2b3c/build') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
      if (u.endsWith('/build')) res.write(JSON.stringify({ type: 'flow', event: 'card_created', branch: 'pdf' }) + '\n' + JSON.stringify({ type: 'flow', event: 'card_ready', task: 'pdf' }) + '\n')
      else res.write(JSON.stringify({ type: 'flow', event: 'proposal', title: 'PDF', notes: 'n' }) + '\n' + JSON.stringify({ type: 'flow', event: 'result' }) + '\n')
      return res.end()
    }
    if (u === '/api/tasks/a/chats/c2/close') return json({ ...CHAT, closed: true })
    if (u === '/api/tasks/a/chats/c2/rename') return json({ ...CHAT, title: (b as { title: string }).title })
    // A chat on a Flow that keeps a list of changes (design.md section 37, "Several changes from one chat").
    if (u === '/api/chats/rc-9z8y7x/build') {
      const asked = (b as { changes?: { id: string }[] }).changes ?? []
      if (!asked.length) return json({ error: 'changes lists 1 to 12 changes to start, each {id, title, notes}', reason: 'bad_request' }, 400)
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
      const say = (o: object) => res.write(JSON.stringify({ type: 'flow', chat: 'rc-9z8y7x', ...o }) + '\n')
      for (const c of asked) say({ event: 'change_starting', change: c.id })
      if (asked[0].id === 'ch9') {
        say({ event: 'change_failed', change: 'ch9', error: 'acme/app has no branch release-9 to start from.', reason: 'no_base', snapshot: LISTED })
        say({ event: 'exit', code: 1, failed: ['ch9'], error: 'acme/app has no branch release-9 to start from.', reason: 'no_base', snapshot: LISTED })
        return res.end()
      }
      say({ event: 'change_card', change: 'ch1', task: 'invoice-pdfs', title: 'Invoice PDFs', snapshot: LISTED })
      say({ event: 'change_failed', change: 'ch2', error: 'acme/api is no longer on this machine.', reason: 'bad_repo', snapshot: LISTED })
      say({ event: 'card_ready', change: 'ch1', task: 'invoice-pdfs' })
      say({ event: 'exit', code: 1, failed: ['ch2'], error: 'acme/api is no longer on this machine.', reason: 'bad_repo', snapshot: LISTED })
      return res.end()
    }
    if (u === '/api/chats/rc-9z8y7x/brief') return json({ changes: LISTED.changes.slice(1), all_started: false, cards: LISTED.cards, title: 'Export orders as CSV', notes: 'An export.' })
    if (u === '/api/chats/rc-9z8y7x/changes/ch2/dismiss') return json({ ...LISTED, changes: [LISTED.changes[0], { ...LISTED.changes[1], state: 'aside', row: false }] })
    if (u === '/api/chats/rc-9z8y7x/changes/ch1/dismiss') return json({ error: 'this change has already started', reason: 'already_started' }, 409)
    if (u === '/api/chats' && req.method === 'GET') return json({ chats: [REPO_CHAT] })
    if (u === '/api/chats') return json(REPO_CHAT, 201)
    if (u === '/api/chats/rc-1a2b3c') return req.method === 'DELETE' ? json({ deleted: 'rc-1a2b3c' }) : json({ chat: REPO_CHAT, lines: [] })
    if (u === '/api/chats/rc-1a2b3c/brief') return json({ title: 'PDF invoices', notes: 'One button per row.' })
    if (u === '/api/chats/rc-1a2b3c/proposal/dismiss') return json(REPO_CHAT)
    if (u === '/api/chats/rc-1a2b3c/attachments') return json({ id: 'f1', name: 'shot.png', kind: 'image', size: 3 })
    if (u === `/api/chats/pull?pr=${encodeURIComponent('acme/app#42')}`) return json({ repo: 'acme/app', number: 42, pr: PULL, error: null })
    if (u === '/api/chats/rc-1a2b3c/newer') return json({ newer: [{ github: 'acme/app', name: 'app', branch: null, pr: 42 }] })
    if (u === '/api/chats/rc-1a2b3c/repos') return json({ ...REPO_CHAT, repos: [{ ...REPO_CHAT.repos[0], branch: null, pr: PULL }] })
    return res.writeHead(404).end('{"error":"no such endpoint"}')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  svc = new ServiceSource('/nonexistent/flow')
  ;(svc as unknown as { ep: unknown }).ep = { port: (server.address() as AddressInfo).port, token: TOKEN }
})

afterAll(() => server.close())

describe("a card's chats", () => {
  it('lists, makes, renames and closes them under the card', async () => {
    expect(await svc.chats('a')).toEqual([CHAT])
    expect((await svc.chatNew('a', 'Side question')).id).toBe('c2')
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/tasks/a/chats', body: { title: 'Side question' } })
    expect((await svc.chatSet('a', 'c2', 'rename', 'Timeouts')).title).toBe('Timeouts')
    expect((await svc.chatSet('a', 'c2', 'close')).closed).toBe(true)
  })

  it('reads and talks in one as the session chat:<id>', async () => {
    expect(await svc.transcript('a', 'chat:c2')).toEqual([{ type: 'flow', event: 'turn_start', text: 'hi' }])
    const lines: StreamLine[] = []
    await svc.turn('a', 'chat:c2', 'hello', [], (l) => lines.push(l))
    expect(seen.at(-1)).toMatchObject({ url: '/api/tasks/a/chats/c2/turn', body: { message: 'hello' } })
    expect(lines.map((l) => l.event)).toEqual(['proposal', 'result'])
  })
})

describe('chats about a repository', () => {
  it('lists, starts, drafts, dismisses and deletes', async () => {
    expect((await svc.repoChats())?.map((c) => c.id)).toEqual(['rc-1a2b3c'])
    expect((await svc.repoChatNew([{ repo: '/src/app' }])).repos[0].github).toBe('acme/app')
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/chats', body: { repos: [{ repo: '/src/app' }] } })
    // An older Flow answers its one draft ({title, notes}): the sheet is given it as a list of one.
    expect(await svc.repoChatBrief('rc-1a2b3c')).toMatchObject({ changes: [{ id: OLD_CHANGE, title: 'PDF invoices', notes: 'One button per row.', draft: true }], allStarted: false, cards: [] })
    expect(seen.at(-1)).toMatchObject({ url: '/api/chats/rc-1a2b3c/brief', body: { changes: true } })
    expect((await svc.repoChatDismiss('rc-1a2b3c')).proposal).toBeNull()
    expect(await svc.repoChatSet('rc-1a2b3c', 'delete')).toBeNull()
    expect(seen.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/chats/rc-1a2b3c' })
  })

  it('talks as the session repo, keeps files with the chat, and builds the card from it', async () => {
    await svc.turn('rc-1a2b3c', 'repo', 'hi', [], () => {})
    expect(seen.at(-1)?.url).toBe('/api/chats/rc-1a2b3c/turn')
    const a = await svc.repoChatUpload('rc-1a2b3c', { name: 'shot.png', type: 'image/png', bytes: new Uint8Array([1, 2, 3]) })
    expect(a).toEqual({ id: 'f1', name: 'shot.png', kind: 'image', size: 3 })
    const lines: StreamLine[] = []
    // An older Flow's one proposal is started with its words, as it always was.
    expect(await svc.repoChatBuild('rc-1a2b3c', { changes: [{ id: OLD_CHANGE, title: 'PDF invoices', notes: 'n' }], bases: {}, base: 'next' }, (l) => lines.push(l))).toBe('pdf')
    expect(seen.at(-1)).toMatchObject({ url: '/api/chats/rc-1a2b3c/build', body: { title: 'PDF invoices', notes: 'n', base: 'next' } })
    expect(lines.map((l) => l.event)).toEqual(['card_created', 'card_ready'])
  })

  it('starts several changes in one request, and reads what Flow says of each', async () => {
    const lines: StreamLine[] = []
    const start = { changes: [{ id: 'ch1', title: 'Invoice PDFs', notes: 'n', repos: ['acme/app'] }, { id: 'ch2', title: 'Export orders as CSV', notes: 'An export.' }], bases: { 'acme/app': 'release-2' }, base: 'release-2' }
    // The first card made is the answer, though another change got none.
    expect(await svc.repoChatBuild('rc-9z8y7x', start, (l) => lines.push(l))).toBe('invoice-pdfs')
    expect(seen.at(-1)).toMatchObject({ url: '/api/chats/rc-9z8y7x/build', body: { changes: start.changes, bases: { 'acme/app': 'release-2' } } })
    expect(seen.at(-1)?.body).not.toHaveProperty('base')
    expect(lines.map((l) => [l.event, l.change ?? null])).toEqual([['change_starting', 'ch1'], ['change_starting', 'ch2'], ['change_card', 'ch1'], ['change_failed', 'ch2'], ['card_ready', 'ch1'], ['exit', null]])
    // The chat a line carries is left out: the window reads the chat itself.
    expect(lines.some((l) => 'snapshot' in l)).toBe(false)
    // No card at all: it fails with the first reason, in Flow's words.
    await expect(svc.repoChatBuild('rc-9z8y7x', { changes: [{ id: 'ch9', title: 'Audit log', notes: 'n' }], bases: {} }, () => {})).rejects.toThrow('acme/app has no branch release-9 to start from.')
    // Refused whole, before anything started.
    await expect(svc.repoChatBuild('rc-9z8y7x', { changes: [], bases: {} }, () => {})).rejects.toThrow(/changes lists 1 to 12 changes to start/i)
  })

  it('asks what Build this at the top offers, and sets one change aside', async () => {
    const offer = await svc.repoChatBrief('rc-9z8y7x')
    expect(offer).toMatchObject({ changes: [{ id: 'ch2', title: 'Export orders as CSV', state: 'offered' }], allStarted: false, cards: [{ task: 'invoice-pdfs', title: 'Invoice PDFs' }] })
    const chat = await svc.repoChatDismiss('rc-9z8y7x', 'ch2')
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/chats/rc-9z8y7x/changes/ch2/dismiss' })
    expect(chat.changes?.map((c) => [c.id, c.state, c.row])).toEqual([['ch1', 'started', true], ['ch2', 'aside', false]])
    expect(chat.cards).toEqual([{ task: 'invoice-pdfs', title: 'Invoice PDFs', change: 'ch1' }])
    await expect(svc.repoChatDismiss('rc-9z8y7x', 'ch1')).rejects.toThrow(/already started/)
  })

  it('reads a pull request, and says which have new commits', async () => {
    expect((await svc.repoChatPull('acme/app#42'))?.pr).toMatchObject({ number: 42, title: 'Refund an order', head: 'feature/refunds' })
    expect((await svc.repoChatNewer('rc-1a2b3c')).map((n) => n.what)).toEqual(['acme/app #42'])
    expect((await svc.repoChatAddRepos('rc-1a2b3c', [{ github: 'acme/app', pr: 42 }])).repos[0].pr?.number).toBe(42)
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/chats/rc-1a2b3c/repos', body: { repos: [{ github: 'acme/app', pr: 42 }] } })
  })

  it('never starts a chat about something else on a flow that leaves the pull request out', async () => {
    // This stand-in's POST /api/chats answers as one from before: no `pr` on its repositories.
    await expect(svc.repoChatNew([{ github: 'acme/app', pr: 42 }])).rejects.toThrow(/can't read a pull request in a chat yet. Update Flow/)
    expect(seen.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/chats/rc-1a2b3c' })
    old = true
    try {
      expect(await svc.repoChatPull('acme/app#42')).toBeNull()
      expect(await svc.repoChatNewer('rc-1a2b3c')).toEqual([])
    } finally {
      old = false
    }
  })

  it('answers null from a flow without chats, so the app hides them', async () => {
    old = true
    try {
      expect(await svc.repoChats()).toBeNull()
      expect(await svc.chats('a')).toBeNull()
    } finally {
      old = false
    }
  })
})
