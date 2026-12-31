// The service client against a stand-in of flow home's /api/, shaped like lib/flowapi.py answers.
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ServiceSource } from '../../src/main/service'
import type { StreamLine } from '@shared/types'

const TOKEN = 'test-token'
let server: Server
let svc: ServiceSource
const seen: { method: string; url: string; body: unknown; auth?: string }[] = []
let reviewStarted = false
const reviewStatus = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'review', 'status', '7-author-pushed.json'), 'utf8'))

const body = (req: IncomingMessage) =>
  new Promise<unknown>((resolve) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => resolve(raw ? JSON.parse(raw) : null))
  })

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const b = await body(req)
    seen.push({ method: req.method!, url: req.url!, body: b, auth: req.headers.authorization })
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return res.writeHead(401).end('{"error":"token"}')
    const json = (o: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(o))
    if (req.url === '/api/tasks')
      return json({ tasks: [
        { name: 'a', kind: 'build', branch: 'a', worktree: '/w/a', title: 'Do a', phase: 'needs_you', running: [], needs_you: ['high_findings'],
          pr: { url: null, number: null, title: null, state: null, source: null, checked: 1, head_sha: null },
          stages: [{ name: 'plan', status: 'done' }, { name: 'implement', status: 'pending' }], progress: { done: 1, total: 2 } },
        // flow says "reviewing" after the author pushed; the app reads the full status to place it.
        { name: 'r', kind: 'review', branch: 'feature', worktree: '/w/r', title: 'Fix average', phase: 'reviewing', running: [],
          pr: reviewStatus.pr, progress: { done: 3, total: 15 } },
        // An older Flow lists a follow-up round's folder apart and answers its status as the review's own.
        { name: 'r-since-abc', kind: 'review', branch: 'feature', worktree: '/w/r', title: 'Fix average', phase: 'reviewing', running: [] },
        { name: 'x', kind: 'other', branch: 'x', title: 'Not a card' },
        ...(reviewStarted ? [{ name: 'review-31', kind: 'review', worktree: '/w/app-worktrees/review-31', title: 'PR 31' }] : [])
      ] })
    if (req.url === '/api/tasks/r' || req.url === '/api/tasks/r-since-abc') return json(reviewStatus)
    if (req.url?.startsWith('/api/reviews/waiting'))
      return json({ repos: [
        { repo: '/w/app', error: null, prs: [{ url: 'https://github.com/acme/app/pull/31', number: 31, title: 'Cache the pricing table',
          author: 'devon', updated: '2026-12-11T09:00:00Z', draft: false, branch: 'pricing' }] },
        { repo: '/w/api', error: 'gh: not logged in', prs: [] }
      ] })
    // New review's start on a machine whose Flow is being updated: it waits for the update, then is handed over.
    if (req.url === '/api/reviews/inbox/acme/app/40/start') {
      if (req.method === 'POST') return res.writeHead(202, { 'Content-Type': 'application/json' }).end('{"starting": "acme/app#40"}')
      const polls = seen.filter((x) => x.method === 'GET' && x.url === req.url).length
      return json(polls === 1 ? { running: true, error: null, waits: { machine: 'build-box', to: '0.5.8' } }
        : polls === 2 ? { running: true, error: null } : { running: false, error: null, machine: 'build-box' })
    }
    if (req.url === '/api/reviews') {
      reviewStarted = true
      return res.writeHead(202, { 'Content-Type': 'application/json' }).end(JSON.stringify({ started: 'review', worktree: '/w/app-worktrees/review-31' }))
    }
    if (req.url === '/api/tasks/r/record/draft')
      return json({ proposals: [{ id: 'p1', kind: 'decision', question: 'Q', chosen: 'C', why: '', quote: 'C it is', turn: 2,
        from: { conversation: 'discuss-s1', turn: 2, quote: 'C it is' } }], from_turn: 2, conversation: 'discuss-s1' })
    if (req.url === '/api/tasks/r/retest')
      return res.writeHead(202, { 'Content-Type': 'application/json' }).end(JSON.stringify((b as { scenarios?: string[] })?.scenarios
        ? { queued: { all: false, scenarios: (b as { scenarios: string[] }).scenarios } } : { started: 'test', pid: 9, scenarios: null }))
    if (req.url === '/api/tasks/r/retest/cancel') return json({ queued: { all: false, scenarios: [] } })
    if (req.url?.startsWith('/api/tasks/r/')) return json({ ok: true })
    if (req.url === '/api/tasks/a/decisions') return json({ key: 'BUG-1@x', decision: 'drop' })
    if (req.url === '/api/tasks/a/stops/verify_failed/dismiss')
      return res.writeHead(400).end('{"error":"verify_failed is not a stop you can set aside (only no_stack)"}')
    if (req.url === '/api/tasks/a/diff')
      return json({ base: 'main', files: [{ path: 'x.js', patch: 'diff --git a/x.js b/x.js\n+1\n' }, { path: 'gen.lock', patch: null, skim: true }] })
    if (req.url === '/api/tasks/a/events?after=3') return json({ events: [{ seq: 4, at: 'now', type: 'stage' }], last: 4 })
    if (req.url === '/api/machine/storage') return json({ trim: (b as { trim?: boolean } | null)?.trim ?? true, limit: 20e9, checked: null, cleaned: null, using: null })
    if (req.url === '/api/machine/line') return json({ limit: (b as { limit?: number } | null)?.limit ?? 3, working: [{ name: 'a', title: 'Do a', kind: 'build' }], waiting: [] })
    if (req.url === '/api/machine/repair') return json({ kind: 'repair', session: 's1', backup: '20261213-093000-fix', lines: [{ type: 'flow', event: 'backup', backup: '20261213-093000-fix' }] })
    if (req.url === '/api/machine/repair/undo') return json({ restored: '20261213-093000-fix' })
    if (req.url === '/api/machine/repair/stop') return json({ stopped: false })
    if (req.url === '/api/tasks/a/actions/merge-check') return res.writeHead(202, { 'Content-Type': 'application/json' }).end('{"started": "merge-check"}')
    if (req.url === '/api/tasks/a/fix')
      return res.writeHead(200, { 'Content-Type': 'application/x-ndjson' }).end(JSON.stringify({ type: 'flow', event: 'exit', code: 0, step: 'next' }) + '\n')
    if (req.url === '/api/cards') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
      res.write(JSON.stringify({ type: 'flow', event: 'card_created', branch: 'b' }) + '\n')
      res.write(JSON.stringify({ type: 'flow', event: 'turn_start', text: 'Do b' }) + '\n{"type": "flow", "ev')
      setTimeout(() => res.end('ent": "card_ready", "task": "b"}\n'), 10)
      return
    }
    res.writeHead(404).end('{"error":"no such endpoint"}')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  svc = new ServiceSource('/nonexistent/flow')
  ;(svc as unknown as { ep: unknown }).ep = { port: (server.address() as AddressInfo).port, token: TOKEN }
})

afterAll(() => server.close())

describe('service client', () => {
  it('reads the board from flow\'s summaries: build and review cards, with their PR', async () => {
    const tasks = await svc.tasks()
    expect(tasks).toMatchObject([
      { name: 'a', kind: 'build', pr: null, title: 'Do a', branch: 'a', worktree: '/w/a', phase: 'needs_you', needsYou: 1, running: false, progress: 0.5 },
      { name: 'review-feature', kind: 'review', pr: { url: 'https://github.com/acme/app/pull/7', number: 7, title: 'Fix average', state: 'open' },
        title: 'Fix average', phase: 'round', needsYou: 0, running: false }
    ])
    expect(tasks).toHaveLength(2)
    expect(seen.at(-1)!.auth).toBe(`Bearer ${TOKEN}`)
  })
  it('sends Repair with Claude to the machine\'s own routes, never a card\'s', async () => {
    expect(await svc.transcript('@repair', 'repair')).toEqual([{ type: 'flow', event: 'backup', backup: '20261213-093000-fix' }])
    expect(seen.at(-1)).toMatchObject({ method: 'GET', url: '/api/machine/repair' })
    await svc.stopTurn('@repair', 'repair')
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/machine/repair/stop' })
    expect(await svc.repairUndo('@repair')).toEqual({ restored: '20261213-093000-fix' })
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/machine/repair/undo' })
  })
  it('reads and changes what a machine keeps of Docker\'s storage', async () => {
    expect(await svc.storage(null)).toMatchObject({ trim: true, limit: 20e9 })
    expect(seen.at(-1)).toMatchObject({ method: 'GET', url: '/api/machine/storage' })
    expect(await svc.setStorage(null, { trim: false })).toMatchObject({ trim: false })
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/machine/storage', body: { trim: false } })
  })
  it('reads and changes how many changes a machine works on at a time', async () => {
    expect(await svc.line(null)).toEqual({ limit: 3, working: [{ name: 'a', title: 'Do a', kind: 'build' }], waiting: [] })
    expect(seen.at(-1)).toMatchObject({ method: 'GET', url: '/api/machine/line' })
    expect(await svc.setLine(null, 5)).toMatchObject({ limit: 5 })
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/machine/line', body: { limit: 5 } })
  })
  it('starts Check the merge as flow merge-check', async () => {
    await svc.action('a', 'merge-check')
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/tasks/a/actions/merge-check', body: {} })
  })
  it('sends Fix it with the person\'s line on how to fix it, and none when it is blank or nothing names a finding', async () => {
    await svc.fix('a', 'BUG-1@x', () => {}, { note: '  keep the old flag working ' })
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/tasks/a/fix', body: { key: 'BUG-1@x', note: 'keep the old flag working' } })
    await svc.fix('a', 'BUG-1@x', () => {}, { note: '  ' })
    expect(seen.at(-1)!.body).toEqual({ key: 'BUG-1@x' })
    // Make the fixes: every fix decided, with the notes each already has.
    await svc.fix('a', null, () => {}, { note: 'ignored' })
    expect(seen.at(-1)!.body).toEqual({})
  })
  it('posts a decision with the finding key', async () => {
    await svc.decide('a', 'BUG-1@x', 'drop', 'callers check first')
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/tasks/a/decisions', body: { key: 'BUG-1@x', decision: 'drop', note: 'callers check first' } })
  })
  it('sets a stop aside, says when the engine is older than the route, and passes a refusal on', async () => {
    expect(await svc.dismissStop('r', 'no_stack')).toBe(true)
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/tasks/r/stops/no_stack/dismiss' })
    // This stand-in has no route for card a: an older engine's "no such endpoint".
    expect(await svc.dismissStop('a', 'no_stack')).toBe(false)
    await expect(svc.dismissStop('a', 'verify_failed')).rejects.toThrow(/not a stop you can set aside/)
  })
  it('drafts the record from a conversation, and says null on an engine older than the route', async () => {
    const d = await svc.draftRecord('r', { session: 'discuss', hint: 'make it C' })
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/tasks/r/record/draft', body: { session: 'discuss', hint: 'make it C' } })
    expect(d).toMatchObject({ fromTurn: 2, proposals: [{ kind: 'decision', chosen: 'C', from: { turn: 2 } }] })
    // This stand-in has no draft route for card a: an older engine's "no such endpoint", so the app shows its form.
    expect(await svc.draftRecord('a', { session: 'discuss' })).toBeNull()
  })
  it('asks for Test again on some tests or every one, cancels a waiting one, and says null on an older engine', async () => {
    expect(await svc.retest('r', ['T2'])).toEqual({ queued: { all: false, scenarios: ['T2'] } })
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/tasks/r/retest', body: { scenarios: ['T2'] } })
    expect(await svc.retest('r', null)).toMatchObject({ started: 'test', scenarios: null })
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/tasks/r/retest', body: {} })
    expect(await svc.retestCancel('r', null)).toEqual({ all: false, scenarios: [] })
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/tasks/r/retest/cancel', body: {} })
    // This stand-in has no retest route for card a: an older engine, so the app starts the run itself.
    expect(await svc.retest('a', ['T2'])).toBeNull()
  })
  it('sends triage decisions one at a time and as a batch', async () => {
    await svc.decide('r', 'CDX-1@c1', 'ask', 'on purpose?')
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/tasks/r/decisions', body: { key: 'CDX-1@c1', decision: 'ask', note: 'on purpose?' } })
    await svc.decideBatch('r', [{ key: 'SEC-1@cd', decision: 'comment' }, { key: 'ROB-1@e7', decision: 'drop' }])
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/tasks/r/decisions',
      body: { batch: [{ key: 'SEC-1@cd', decision: 'comment' }, { key: 'ROB-1@e7', decision: 'drop' }] } })
  })
  it('edits a draft, drafts and posts the comments, runs the follow-up', async () => {
    await svc.editDraft('r', 2, 'Is half even intended?')
    expect(seen.at(-1)).toMatchObject({ method: 'PUT', url: '/api/tasks/r/comments/2', body: { body: 'Is half even intended?' } })
    await svc.action('r', 'draft')
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/tasks/r/actions/draft-comments' })
    await svc.action('r', 'post')
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/tasks/r/actions/post-comments' })
    // flow posts every draft: holding one back is refused before anything goes up.
    const before = seen.length
    await expect(svc.action('r', 'post', { hold: [3] })).rejects.toThrow('cannot hold a draft back')
    expect(seen.length).toBe(before)
    await svc.refreshPr('r')
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/tasks/r/pr/refresh' })
    await svc.action('r', 'followup')
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/api/tasks/r/actions/followup' })
  })
  it('lists the PRs waiting on you across the known repositories, and starts a review', async () => {
    const prs = await svc.reviewsWaiting(['/w/app', '/w/api'])
    expect(prs).toEqual([{ url: 'https://github.com/acme/app/pull/31', number: 31, title: 'Cache the pricing table', author: 'devon',
      repo: 'acme/app', repoPath: '/w/app', updatedAt: '2026-12-11T09:00:00Z', draft: false }])
    expect(seen.at(-1)!.url).toBe('/api/reviews/waiting?repo=%2Fw%2Fapp&repo=%2Fw%2Fapi')
    // 202 with the worktree; the task is found by it once flow review has made it.
    expect(await svc.createReview({ repo: '/w/app', pr: 'https://github.com/acme/app/pull/31' })).toBe('review-31')
    expect(seen.find((x) => x.url === '/api/reviews')).toMatchObject({ method: 'POST', body: { repo: '/w/app', pr: 'https://github.com/acme/app/pull/31' } })
  })
  it('says, while New review\'s start waits for its machine\'s Flow update, which machine, until it no longer waits', async () => {
    const heard: (string | null)[] = []
    expect(await svc.inboxStart('acme/app#40', 'build-box', undefined, true, (m) => heard.push(m))).toEqual({ card: null })
    expect(heard).toEqual(['build-box', null])
  }, 10_000)
  it('hands on flow diff --json file by file, a generated file without its patch', async () => {
    const d = await svc.diff('a')
    expect(d).toEqual([{ path: 'x.js', patch: 'diff --git a/x.js b/x.js\n+1\n' }, { path: 'gen.lock', patch: null, skim: true }])
  })
  it('reads events after a seq', async () => {
    expect((await svc.events('a', 3)).map((e) => e.seq)).toEqual([4])
  })
  it('streams a new card, split lines and all, and returns the task flow reports', async () => {
    const lines: StreamLine[] = []
    const task = await svc.createCard({ repo: '/r', description: 'Do b' }, (l) => lines.push(l))
    expect(task).toBe('b')
    expect(lines.map((l) => l.event)).toEqual(['card_created', 'turn_start', 'card_ready'])
  })
  it('says what flow said when it refuses, as a sentence', async () => {
    // An endpoint this flow does not have: the app says the copy is too old, never the JSON.
    await expect(svc.task('missing')).rejects.toThrow('This copy of Flow is too old for that. Update Flow, then try again.')
  })
})
