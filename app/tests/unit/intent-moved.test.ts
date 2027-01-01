// A failed or refused request's line is about the card as it was when it failed (renderer/src/intent.ts movedOn,
// shared/intent.ts cardMark and movedSince). It stays, with Try again and Dismiss, while that is still the card; once
// the card has moved since (work started on it by any route, what held it up changed, or it is at another step), the
// line is gone for good: never hidden while the work runs and shown again on the card the work left behind.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IntentAnswer, IntentBody } from '../../src/shared/intent'
import { cardMark, INTENT_KINDS, movedSince, SAME_WORK, sameWork } from '../../src/shared/intent'
import { GAVE_UP_MS } from '../../src/shared/starting'
import type { TaskStatus } from '../../src/shared/types'

let answer: (body: IntentBody) => Promise<IntentAnswer>
let sent: IntentBody[]
let status: TaskStatus

/** The stop that holds a plan whose review asks two things before the build; it goes as the last answer lands and
 * Flow revises the plan. */
const ASKS = { code: 'plan_revise', title: 'The plan review asked for changes', action: 'plan', findings: ['P1', 'P2'] }
/** One more stop that holds the card. */
const EDITED = { code: 'plan_changed', title: 'The plan was edited', action: 'plan' }
/** What the engine counts as open (shared/open.ts): never where the card is. */
const counted = (pr: number) => ({ items: [], counts: { blocks: { pr } } }) as unknown as TaskStatus['open']
/** How many of the card's next reads fail. */
let unread = 0

beforeEach(() => {
  sent = []
  unread = 0
  status = { phase: 'planning', rev: 1, next: { action: 'approve', why: '' }, needs_you: [ASKS], entries: [], intents: [] } as unknown as TaskStatus
  answer = async (b) => ({ id: b.id, state: 'failed', reason: { code: 'ask.plan_answers', fields: { n: 2 } } })
  ;(globalThis as { window?: unknown }).window = {
    flow: {
      task: async () => {
        if (unread-- > 0) throw new Error('Flow did not answer.')
        return structuredClone(status)
      },
      intent: (_card: string, b: IntentBody) => (sent.push(b), answer(b)),
      cancelIntent: async (_card: string, id: string) => ({ ok: true, value: { id, state: 'cancelled' } }),
      stopEntry: async () => ({ ok: true }),
      onCaughtUp: () => () => {}
    }
  }
})

afterEach(async () => {
  const { clearIntents } = await import('../../src/renderer/src/intent')
  const { taskStatus } = await import('../../src/renderer/src/resources')
  clearIntents()
  taskStatus.clear()
  vi.useRealTimers()
})

const load = async () => {
  const mod = await import('../../src/renderer/src/intent')
  const { taskStatus } = await import('../../src/renderer/src/resources')
  taskStatus.seed('shop', structuredClone(status))
  /** The engine's status moves on to `s`, and the card reads it. */
  const reads = (s: Partial<TaskStatus>) => taskStatus.seed('shop', structuredClone((status = { ...status, rev: (status.rev ?? 0) + 1, ...s } as TaskStatus)))
  /** The line the Next panel shows for the card's starts, or null. */
  const line = () => mod.startsOf(mod.intentsOf('shop')).start
  return { ...mod, taskStatus, reads, line }
}
/** The answer, and the read of the card that follows it. */
const settled = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0))
}

const building = { running: [{ lock: 'run', command: 'run', pid: 41 }], entries: [{ id: 'w-41', pid: 41, what: { code: 'running.run' }, by: 'flow' }],
  working: { command: 'run', step: 1, of: 3, label: 'Building', command_started: '2027-01-01T10:00:00+00:00', pid: 41, state: 'running' } }
const built = { running: [], entries: [], working: { ...building.working, step: 3, state: 'done' } }

describe('a refused start on a card that then moves on', () => {
  it('says why it was refused, with Try again and Dismiss, for as long as the card is as it was', async () => {
    const { runIntent, reads, line, intentsOf } = await load()
    runIntent('shop', 'start.approve', {}, { line: true })
    await settled()
    expect(line()).toMatchObject({ action: 'approve', late: true })
    expect(line()?.error).toBeTruthy()
    // The card read again, and again with something beside the point (a chat's reply, a title): still the card.
    reads({})
    reads({ entries: [{ id: 'c-1', what: { code: 'running.discuss' }, by: 'flow' }], threads: { k1: 2 } })
    reads({ entries: [] })
    expect(intentsOf('shop').map((v) => v.phase)).toEqual(['failed'])
    expect(line()).toMatchObject({ action: 'approve', late: true })
  })

  it('is gone for good once the person answered, Flow revised the plan and built: never back on the built card', async () => {
    const { runIntent, reads, line, intentsOf } = await load()
    runIntent('shop', 'start.approve', {}, { line: true })
    await settled()
    expect(line()?.error).toBeTruthy()
    // The person answers what the plan review asked: nothing holds the build any more.
    reads({ needs_you: [] })
    expect(intentsOf('shop')).toEqual([])
    // Flow builds, and the card comes to rest built.
    reads({ phase: 'building', next: { action: 'run', why: '', state: 'running' }, ...building })
    expect(line()).toBeNull()
    reads({ phase: 'ready_to_test', next: { action: 'test', why: '' }, ...built })
    expect(line()).toBeNull()
    expect(intentsOf('shop')).toEqual([])
  })

  it('is gone once work starts on the card by another route, and stays gone when the card is idle again where it was', async () => {
    const { runIntent, reads, line, intentsOf } = await load()
    runIntent('shop', 'start.approve', {}, { line: true })
    await settled()
    // The same card, started from somewhere else (a terminal, another window, Flow's own due work).
    reads(building)
    expect(intentsOf('shop')).toEqual([])
    // It stopped; the card is where it was, and says so itself.
    reads({ running: [], entries: [], working: { ...building.working, state: 'stopped' } })
    reads({ working: null })
    expect(line()).toBeNull()
  })

  it('is gone when the work ran and ended while the card was not being read', async () => {
    const { runIntent, reads, line } = await load()
    runIntent('shop', 'start.approve', {}, { line: true })
    await settled()
    expect(line()).not.toBeNull()
    // Nothing runs now, at the same step: only the progress the command left says it ran since.
    reads(built)
    expect(line()).toBeNull()
  })

  it('is gone when a request for work is saved on the card since', async () => {
    const { runIntent, reads, line } = await load()
    runIntent('shop', 'start.approve', {}, { line: true })
    await settled()
    reads({ intents: [{ id: 'c-elsewhere', kind: 'start.approve', state: 'saved', waits: { res: 'turn' } }] })
    expect(line()).toBeNull()
  })

  it('is gone when the card is at another step', async () => {
    const { runIntent, reads, line } = await load()
    runIntent('shop', 'start.approve', {}, { line: true })
    await settled()
    reads({ phase: 'approved', next: { action: 'run', why: '' } })
    expect(line()).toBeNull()
  })

  it('keeps a failure that is still true through work that was already running when it failed', async () => {
    status = { ...status, phase: 'ready_to_test', next: { action: 'test', why: '' }, ...building } as unknown as TaskStatus
    const { runIntent, reads, line, intentsOf } = await load()
    answer = async (b) => ({ id: b.id, state: 'failed', reason: { code: 'failed.push_refused', fields: { why: 'signin', forge: 'github' } } })
    runIntent('shop', 'start.pr-now', {}, { line: true })
    await settled()
    reads({ working: { ...building.working, step: 2 } })
    expect(intentsOf('shop').map((v) => v.phase)).toEqual(['failed'])
    expect(line()).toMatchObject({ action: 'pr-now', late: true })
  })

  it('never judges it on a status the engine is still building again, which can be from before it failed', async () => {
    const { runIntent, reads, line } = await load()
    runIntent('shop', 'start.approve', {}, { line: true })
    await settled()
    reads({ stale: true, phase: 'approved', needs_you: [] })
    expect(line()).not.toBeNull()
    // What runs is the owner's live word on every status, that one included.
    reads({ stale: true, ...building })
    expect(line()).toBeNull()
  })

  it('takes the card as it was from a read made after the failure, never from one made before the click', async () => {
    const { runIntent, line, taskStatus } = await load()
    // The engine is ahead of what the app last read (an answer given a moment before the click).
    status = { ...status, rev: 2, needs_you: [ASKS, EDITED] } as unknown as TaskStatus
    runIntent('shop', 'start.approve', {}, { line: true })
    await settled()
    expect(taskStatus.base('shop')?.rev).toBe(2)
    expect(line()).not.toBeNull()
  })

  it('takes it from the next read that comes back good when the read after the failure fails, and the line stays meanwhile', async () => {
    const { runIntent, reads, line, taskStatus } = await load()
    // The engine is one stop ahead of what the app last read, and cannot be read just after it refused.
    status = { ...status, rev: 2, needs_you: [ASKS, EDITED] } as unknown as TaskStatus
    unread = 1
    runIntent('shop', 'start.approve', {}, { line: true })
    await settled()
    expect(taskStatus.base('shop')?.rev).toBe(1)
    expect(line()).not.toBeNull()
    // The next good read shows the card as it was when it refused: nothing on it has changed since.
    await taskStatus.refresh('shop')
    expect(taskStatus.base('shop')?.rev).toBe(2)
    expect(line()).not.toBeNull()
    reads({})
    expect(line()).not.toBeNull()
    // Only what happens after that read is a move.
    reads({ needs_you: [EDITED] })
    expect(line()).toBeNull()
  })
})

// A refusal nothing else on the card says: Open the PR now, refused by the forge until the person signs in again. Work
// that is not the pull request being opened, a note that holds nothing, and what is counted as open never end it.
describe('a refusal that is still true', () => {
  const at = '2027-01-01T10:00:00+00:00'
  const progress = (command: string, pid: number, state = 'running') => ({ command, step: 1, of: 2, label: 'Working', command_started: at, pid, state })
  const command = (name: string, code: string, pid: number) => ({ running: [{ lock: name, command: name, pid }], entries: [{ id: `w-${pid}`, pid, command: name, what: { code }, by: 'flow' }],
    working: progress(name, pid) })
  const quiet = { running: [], entries: [], intents: [], working: null, drafting: null, needs_you: [], open: undefined }
  const stays: [string, Partial<TaskStatus>][] = [
    ['Flow writes the walkthrough', command('doc', 'running.doc', 61) as Partial<TaskStatus>],
    ['Flow checks a merge', command('merge-check', 'running.merge_check', 62) as Partial<TaskStatus>],
    ['Flow checks the edits made in a chat', { entries: [{ id: 'c-63', what: { code: 'running.chat' }, by: 'flow' }, { id: 'w-63', pid: 63, what: { code: 'running.fixes.check' }, by: 'flow' }] }],
    ['the person replays a test', { entries: [{ id: 'w-64', pid: 64, what: { code: 'running.replay' }, by: 'you', intent: 'c-64', kind: 'replay.start' }], intents: [{ id: 'c-64', kind: 'replay.start', state: 'running' }] }],
    ['a stop that holds nothing appears', { needs_you: [{ code: 'replay_broke', title: 'A replay no longer matches', action: 'test', blocks: false }] }],
    ['a decision opens', { open: counted(1), threads: { d1: 1 } }],
    ['comments are drafted', { drafting: progress('comments', 65) }],
    ['a test pass runs', command('test', 'running.test', 66) as Partial<TaskStatus>],
    ['Flow’s own upkeep runs', { entries: [{ id: 'w-67', pid: 67, command: 'upkeep', what: { code: 'running.other' }, by: 'flow' }] }]
  ]

  it.each(stays)('stays when %s, and when that is over', async (_what, since) => {
    status = { phase: 'ready_to_test', rev: 1, next: { action: 'finish', why: '' }, needs_you: [], entries: [], intents: [] } as unknown as TaskStatus
    const { runIntent, reads, line, intentsOf } = await load()
    answer = async (b) => ({ id: b.id, state: 'failed', reason: { code: 'failed.push_refused', fields: { why: 'signin', forge: 'github' } } })
    runIntent('shop', 'start.pr-now', {}, { line: true })
    await settled()
    reads(since)
    expect(intentsOf('shop').map((v) => v.phase)).toEqual(['failed'])
    // What that work leaves behind (its progress, ended) is not the pull request being opened either.
    reads({ running: [], entries: [], intents: [], ...(since.working ? { working: { ...(since.working as object), state: 'done' } } : {}) })
    reads(quiet)
    expect(line()).toMatchObject({ action: 'pr-now', late: true })
    expect(line()?.error).toBeTruthy()
    // The pull request being opened, by either of its buttons or from anywhere else, ends it.
    reads(command('pr', 'running.pr', 70) as Partial<TaskStatus>)
    expect(line()).toBeNull()
  })
})

describe('a failure the card’s owner lists', () => {
  it('stays on the status that lists it failed, and goes once that work is started again from anywhere', async () => {
    const { runIntent, reads, line } = await load()
    answer = async (b) => ({ id: b.id, state: 'started', rev: 2 })
    const v = runIntent('shop', 'start.pr-now', {}, { line: true })
    await settled()
    const failed = { id: v.id, kind: 'start.pr-now', state: 'failed' as const, reason: { code: 'failed.push_refused', fields: { why: 'signin', forge: 'github' } } }
    reads({ intents: [failed] })
    reads({ intents: [failed] })
    expect(line()).toMatchObject({ action: 'pr-now', late: true })
    reads({ intents: [failed], running: [{ lock: 'pr', command: 'pr', pid: 52 }], entries: [{ id: 'w-52', pid: 52, what: { code: 'running.pr' } }] })
    expect(line()).toBeNull()
    reads({ running: [], entries: [] })
    expect(line()).toBeNull()
  })
})

describe('a start that never showed', () => {
  it('says it didn’t start until work starts on the card some other way', async () => {
    vi.useFakeTimers()
    const { runIntent, reads, line } = await load()
    answer = async (b) => ({ id: b.id, state: 'started' })
    runIntent('shop', 'start.run', {}, { line: true })
    await vi.advanceTimersByTimeAsync(GAVE_UP_MS + 10)
    expect(line()).toMatchObject({ action: 'run', late: true })
    reads({})
    expect(line()).not.toBeNull()
    reads(building)
    expect(line()).toBeNull()
    reads(built)
    expect(line()).toBeNull()
  })
})

describe('a new click for work on the card', () => {
  it('takes the place of the card’s failed ones at once, so Dismiss on it never uncovers an older failure', async () => {
    const { runIntent, intentsOf, line } = await load()
    runIntent('shop', 'start.approve', {}, { line: true })
    await settled()
    answer = async (b) => ({ id: b.id, state: 'failed', reason: { code: 'failed.worktree_gone' } })
    runIntent('shop', 'start.test', {}, { line: true })
    expect(intentsOf('shop').map((v) => [v.kind, v.phase])).toEqual([['start.test', 'pending']])
    await settled()
    expect(line()).toMatchObject({ action: 'test', late: true })
    intentsOf('shop')[0].dismiss()
    expect(line()).toBeNull()
  })

  it('leaves a row’s own failure to its row', async () => {
    const { runIntent, intentsOf, reads } = await load()
    answer = async (b) => ({ id: b.id, state: 'failed', reason: { code: 'failed.worktree_gone' } })
    runIntent('shop', 'test.again', { scenarios: ['T1'] }, { target: 'T1', line: true })
    await settled()
    answer = () => new Promise(() => {})
    runIntent('shop', 'start.test', {}, { line: true })
    reads(building)
    expect(intentsOf('shop').filter((v) => v.target === 'T1').map((v) => v.phase)).toEqual(['failed'])
  })
})

describe('Stop that failed', () => {
  it('is over once nothing is left to stop', async () => {
    status = { ...status, ...building, entries: [{ id: 'w-41', pid: 41, what: { code: 'running.run' }, by: 'you' }] } as unknown as TaskStatus
    const { stopWork, reads, line } = await load()
    answer = async (b) => ({ id: b.id, state: 'failed', reason: { code: 'failed.engine' } })
    stopWork('shop', null, null)
    await settled()
    expect(line()).toMatchObject({ action: 'stop', late: true })
    reads({ working: { ...building.working, step: 2 } })
    expect(line()).not.toBeNull()
    reads(built)
    expect(line()).toBeNull()
  })
})

describe('the card as a failed request found it', () => {
  const s = { phase: 'ready_to_test', next: { action: 'test', why: '' }, needs_you: [{ code: 'no_stack', title: '', action: 'test' }], entries: [], intents: [] } as unknown as TaskStatus
  const was = cardMark(s, sameWork('start.test'))

  it('has not moved on the same card read again, whatever else the status carries', () => {
    expect(movedSince(was, { ...s, rev: 7, applied: ['c-1'], threads: { k1: 1 } } as TaskStatus, true)).toBe(false)
  })

  it('has moved when work shows that was not there: a run, an entry, a request, or the progress a command left', () => {
    expect(movedSince(was, { ...s, running: [{ lock: 'test', command: 'test', pid: 7 }] }, true)).toBe(true)
    expect(movedSince(was, { ...s, entries: [{ id: 'w-7', what: { code: 'running.test' } }] }, true)).toBe(true)
    expect(movedSince(was, { ...s, intents: [{ id: 'c-2', kind: 'test.again', state: 'saved' }] }, true)).toBe(true)
    expect(movedSince(was, { ...s, working: { command: 'test', step: 2, of: 2, command_started: '2027-01-01T10:00:00+00:00', state: 'done' } }, true)).toBe(true)
  })

  it('never counts a chat’s reply, a click’s own entry, a place kept in line, or a request that is over', () => {
    expect(movedSince(was, { ...s, running: [{ lock: 'discuss', command: 'discuss', pid: 8 }], entries: [{ id: 'c-8', what: { code: 'running.discuss' } }] }, true)).toBe(false)
    expect(movedSince(was, { ...s, entries: [{ id: 'pending-c-3', pending: true, what: { code: 'running.test' } }, { id: 'r-c-3', reserve: true, what: { code: 'running.test' } }] }, true)).toBe(false)
    expect(movedSince(was, { ...s, intents: [{ id: 'c-4', kind: 'start.test', state: 'failed' }, { id: 'c-5', kind: 'decide', state: 'running' }] }, true)).toBe(false)
  })

  it('counts a reply as work for the request that asks for one', () => {
    const fix = cardMark(s, sameWork('fix.make'))
    expect(movedSince(fix, { ...s, entries: [{ id: 'c-9', what: { code: 'running.chat' } }] }, true)).toBe(true)
  })

  it('never counts work that is not what the request asked for', () => {
    expect(movedSince(was, { ...s, running: [{ lock: 'doc', command: 'doc', pid: 9 }], entries: [{ id: 'w-9', what: { code: 'running.doc' } }] }, true)).toBe(false)
    expect(movedSince(was, { ...s, intents: [{ id: 'c-6', kind: 'start.merge-check', state: 'running' }, { id: 'c-7', kind: 'replay.start', state: 'saved' }] }, true)).toBe(false)
    expect(movedSince(was, { ...s, working: { command: 'doc', step: 1, of: 2, pid: 9, state: 'done' }, drafting: { command: 'comments', step: 1, of: 2, pid: 10, state: 'running' } }, true)).toBe(false)
  })

  it('takes the actions that do the same work as one', () => {
    const started = (command: string) => ({ ...s, running: [{ lock: command, command, pid: 11 }] })
    // Build: the plan review then the build, or the build.
    expect(movedSince(cardMark(s, sameWork('start.approve')), started('run'), true)).toBe(true)
    expect(movedSince(cardMark(s, sameWork('start.run')), started('approve'), true)).toBe(true)
    // Open the pull request, and Open the PR now.
    expect(movedSince(cardMark(s, sameWork('start.pr-now')), started('pr'), true)).toBe(true)
    expect(movedSince(cardMark(s, sameWork('start.pr')), { ...s, intents: [{ id: 'c-8', kind: 'start.pr-now', state: 'saved' }] }, true)).toBe(true)
    // A test pass, and Run their code (a review that tests).
    expect(movedSince(cardMark(s, sameWork('start.run-code')), started('test'), true)).toBe(true)
    expect(movedSince(cardMark(s, sameWork('start.test')), { ...s, intents: [{ id: 'c-9', kind: 'start.run-code', state: 'running' }] }, true)).toBe(true)
    expect(movedSince(cardMark(s, sameWork('test.again')), started('test'), true)).toBe(true)
    // The base branch brought in, pushed, undone or accepted.
    expect(movedSince(cardMark(s, sameWork('start.update-base-push')), started('update-base'), true)).toBe(true)
    // Not a turn in the plan's conversation for Keep the plan, nor a draft for a post.
    expect(movedSince(cardMark(s, sameWork('start.keep-plan')), started('plan'), true)).toBe(false)
    expect(movedSince(cardMark(s, sameWork('start.post-comments')), started('comments'), true)).toBe(false)
    expect(movedSince(cardMark(s, sameWork('start.post-comments')), { ...s, entries: [{ id: 'w-12', what: { code: 'running.post' } }] }, true)).toBe(true)
  })

  it('names the work of every kind of start, and of nothing that is only a record', () => {
    const starts = INTENT_KINDS.filter((k) => k.startsWith('start.'))
    expect(starts.length).toBeGreaterThan(20)
    expect(starts.filter((k) => !(k.slice('start.'.length) in SAME_WORK))).toEqual([])
    for (const k of starts) expect(sameWork(k)).toContain(k.slice('start.'.length))
    expect(sameWork('decide')).toEqual([])
    expect(sameWork('stop')).toEqual([])
  })

  it('has moved when the card is at another step or another stop, for the card’s own request only', () => {
    expect(movedSince(was, { ...s, phase: 'discussing' }, true)).toBe(true)
    expect(movedSince(was, { ...s, next: { action: 'finish', why: '' } }, true)).toBe(true)
    expect(movedSince(was, { ...s, needs_you: [] }, true)).toBe(true)
    expect(movedSince(was, { ...s, needs_you: [] }, false)).toBe(false)
  })

  it('has not moved when a stop that holds nothing comes or goes, or what is counted as open changes', () => {
    const note = { code: 'replay_broke', title: '', action: 'test', blocks: false }
    expect(movedSince(was, { ...s, needs_you: [...s.needs_you!, note] }, true)).toBe(false)
    expect(movedSince(cardMark({ ...s, needs_you: [...s.needs_you!, note] }, sameWork('start.test')), s, true)).toBe(false)
    expect(movedSince(was, { ...s, open: counted(3) } as TaskStatus, true)).toBe(false)
  })

  it('has moved when a stop that holds the card is about something else', () => {
    const serious = (keys: string[]) => ({ ...s, needs_you: [{ code: 'serious_findings', title: '', action: 'discuss', keys }] })
    const held = cardMark(serious(['k1', 'k2']), sameWork('start.finish'))
    expect(movedSince(held, serious(['k2', 'k1']), true)).toBe(false)
    expect(movedSince(held, serious(['k2']), true)).toBe(true)
  })
})
