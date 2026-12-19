// A click shows its result at once and never waits for Flow (renderer/src/intent.ts, shared/intent.ts): the overlay is
// laid in the same tick, an older value never takes it away before the engine applied it, the engine's `applied` ids
// reconcile it, a failure rolls it back with its reason and Try again, a saved request says what it waits for, and a
// request no longer needed is dropped and said once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IntentAnswer, IntentBody } from '../../src/shared/intent'
import { caughtUp, runningEntries, savedLine, withPending, withSaved } from '../../src/shared/intent'
import type { TaskStatus } from '../../src/shared/types'

type Answer = (body: IntentBody) => Promise<IntentAnswer>
let answer: Answer
let sent: IntentBody[]
let status: TaskStatus

beforeEach(() => {
  sent = []
  status = { phase: 'ready_to_test', findings: { open: [{ key: 'k1', id: 'F1', severity: 'high', title: 'A' }] } } as TaskStatus
  answer = async (b) => ({ id: b.id, state: 'done' })
  ;(globalThis as { window?: unknown }).window = {
    flow: {
      task: async () => structuredClone(status),
      intent: (_card: string, b: IntentBody) => (sent.push(b), answer(b)),
      cancelIntent: async () => ({ ok: true }),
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
  return { ...mod, taskStatus }
}
const decided = (s: TaskStatus) => ({ ...s, findings: { ...s.findings!, open: [] } })
const flush = () => new Promise((r) => setTimeout(r, 0))

describe('a click on a card', () => {
  it('shows its result in the same tick, before anything is sent back', async () => {
    const { runIntent, taskStatus, intentsOf } = await load()
    answer = () => new Promise(() => {})
    const v = runIntent('shop', 'decide', { key: 'k1', decision: 'drop', note: '' }, { target: 'k1', status: decided })
    expect(taskStatus.get('shop').value?.findings?.open).toEqual([])
    expect(v.phase).toBe('pending')
    expect(intentsOf('shop').map((x) => x.target)).toEqual(['k1'])
  })

  it('keeps its result over an older value until the engine applied it', async () => {
    const { runIntent, taskStatus } = await load()
    let done: (a: IntentAnswer) => void = () => {}
    answer = (b) => new Promise((r) => (done = (a) => r({ ...a, id: b.id })))
    const v = runIntent('shop', 'decide', { key: 'k1', decision: 'drop' }, { status: decided })
    // A poll from before the engine wrote it: the overlay stays on top.
    taskStatus.seed('shop', structuredClone(status))
    expect(taskStatus.get('shop').value?.findings?.open).toEqual([])
    // The engine lists it applied: what it says shows, and the overlay is gone.
    taskStatus.seed('shop', { ...decided(status), applied: [v.id] })
    expect(taskStatus.overlays('shop')).toEqual([])
    done({ id: v.id, state: 'done' })
  })

  it('rolls back on a failure and says why in plain words, with Try again sending it once more', async () => {
    const { runIntent, taskStatus, intentsOf } = await load()
    answer = async (b) => ({ id: b.id, state: 'failed', reason: { code: 'failed.worktree_gone' } })
    const toast = vi.fn()
    runIntent('shop', 'decide', { key: 'k1', decision: 'drop' }, { status: decided }, toast)
    await flush()
    expect(taskStatus.get('shop').value?.findings?.open).toHaveLength(1)
    const [v] = intentsOf('shop')
    expect(v.phase).toBe('failed')
    expect(v.line).toBe('The change’s folder is gone. Reopen the card first.')
    expect(toast).toHaveBeenCalledWith('The change’s folder is gone. Reopen the card first.', 'error', expect.objectContaining({ label: 'Try again' }))
    // Flow answered it failed: asked anew, under a new id.
    answer = () => new Promise(() => {})
    v.retry()
    expect(sent).toHaveLength(2)
    expect(sent[1].id).not.toBe(sent[0].id)
    expect(taskStatus.get('shop').value?.findings?.open).toEqual([])
  })

  it('sends one Flow never got under the same id, so it cannot be done twice', async () => {
    const { runIntent, intentsOf } = await load()
    answer = async (b) => ({ id: b.id, state: 'failed', reason: { code: 'failed.offline' } })
    runIntent('shop', 'stop.dismiss', { code: 'no_stack' }, { line: true })
    await flush()
    const [v] = intentsOf('shop')
    expect(v.line).toBe('Couldn’t reach Flow. Try again.')
    answer = () => new Promise(() => {})
    v.retry()
    expect(sent[1].id).toBe(sent[0].id)
  })

  it('says what a saved request waits for, and shows it saved on the card until the owner lists it', async () => {
    const { runIntent, taskStatus, intentsOf } = await load()
    answer = async (b) => ({ id: b.id, state: 'saved', waits: { res: 'app', what: { code: 'running.review.test' }, eta_s: 360 } })
    runIntent('shop', 'test.again', { scenarios: ['T1'] }, { line: true })
    await flush()
    const [v] = intentsOf('shop')
    expect(v.phase).toBe('saved')
    expect(v.line).toBe('Testing it again · Saved: starts when the review’s test pass finishes (about 6 min).')
    expect(taskStatus.get('shop').value?.intents?.map((i) => i.state)).toEqual(['saved'])
  })

  it('drops a request no longer needed and says why once', async () => {
    const { runIntent, taskStatus } = await load()
    answer = async (b) => ({ id: b.id, state: 'not_needed', reason: { code: 'not_needed.test_ran' } })
    const toast = vi.fn()
    runIntent('shop', 'go_ahead', { thread: 'step:T1' }, {}, toast)
    expect(runningEntries(taskStatus.get('shop').value)).toHaveLength(1)
    await flush()
    expect(runningEntries(taskStatus.get('shop').value)).toHaveLength(0)
    expect(toast).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledWith('Not needed any more: the test pass already ran it.', 'info')
  })

  it('shows the work it starts as running at once, until the engine lists it', async () => {
    const { runIntent, taskStatus, intentsOf } = await load()
    answer = async (b) => ({ id: b.id, state: 'started' })
    const v = runIntent('shop', 'start.test')
    expect(runningEntries(taskStatus.get('shop').value).map((e) => [e.what?.code, e.pending])).toEqual([['running.test', true]])
    await flush()
    expect(intentsOf('shop')[0].phase).toBe('started')
    taskStatus.seed('shop', { ...status, entries: [{ id: 'w-1', what: { code: 'running.test' }, intent: v.id }] })
    expect(intentsOf('shop')).toEqual([])
    expect(runningEntries(taskStatus.get('shop').value).map((e) => e.id)).toEqual(['w-1'])
  })

  // Settled against the engine's own status, never the one the click laid over it: the click's pending entry must
  // not make an engine without an owner look like one, nor its saved line hide the owner's listing.
  it('settles a start on an engine without an owner once a run shows', async () => {
    const { runIntent, taskStatus, intentsOf } = await load()
    answer = async (b) => ({ id: b.id, state: 'started' })
    runIntent('shop', 'start.test')
    await flush()
    expect(intentsOf('shop')[0].phase).toBe('started')
    taskStatus.seed('shop', { ...status, running: [{ lock: 'test', command: 'test', pid: 7 }] } as TaskStatus)
    expect(intentsOf('shop')).toEqual([])
  })

  it('lets go of a saved request once the owner lists it started', async () => {
    const { runIntent, taskStatus, intentsOf } = await load()
    answer = async (b) => ({ id: b.id, state: 'saved', waits: { res: 'app' } })
    const v = runIntent('shop', 'test.again', { scenarios: ['T1'] }, { line: true })
    await flush()
    taskStatus.seed('shop', { ...status, entries: [], intents: [{ id: v.id, kind: 'test.again', state: 'running' }] })
    expect(intentsOf('shop')).toEqual([])
    expect(taskStatus.overlays('shop')).toEqual([])
  })

  // An overlay converges: on a status that already holds what it adds, it changes nothing, so an engine that answers
  // without `rev` or `applied` shows the added item once (not the click's copy beside Flow's own).
  it('shows an added item once after the engine lists it', async () => {
    const { runIntent, taskStatus, intentsOf } = await load()
    const note = { where: 'description' as const, body: 'Links expire after 7 days.' }
    status = { ...status, pr_additions: [{ id: 'N1', ...note, at: null }] }
    const add = (s: TaskStatus) => (s.pr_additions ?? []).some((a) => a.body === note.body) ? s
      : { ...s, pr_additions: [...(s.pr_additions ?? []), { id: 'pending', ...note, at: null }] }
    runIntent('shop', 'pr.addition', note, { status: add })
    await flush(); await flush()
    expect(taskStatus.get('shop').value?.pr_additions?.map((a) => a.id)).toEqual(['N1'])
    expect(intentsOf('shop')).toEqual([])
    expect(taskStatus.overlays('shop')).toEqual([])
  })
})

describe('the shapes', () => {
  const s = { phase: 'ready_to_test' } as TaskStatus
  it('lists a pending entry once the engine has its own', () => {
    const p = withPending(s, 'start.run', 'c-1')
    expect(runningEntries(p)).toHaveLength(1)
    expect(runningEntries({ ...p, entries: [...p.entries!, { id: 'w-9', intent: 'c-1', what: { code: 'running.run' } }] }).map((e) => e.id)).toEqual(['w-9'])
  })
  it('lists the person’s work before Flow’s own', () => {
    expect(runningEntries({ entries: [{ id: 'a', by: 'flow' }, { id: 'b', by: 'you' }] } as TaskStatus).map((e) => e.id)).toEqual(['b', 'a'])
  })
  it('knows when the engine caught up', () => {
    expect(caughtUp({ applied: ['c-1'] } as TaskStatus, 'c-1', 'done')).toBe(true)
    expect(caughtUp({ rev: 5 } as TaskStatus, 'c-1', 'done', { rev: 5 })).toBe(true)
    expect(caughtUp({ rev: 4 } as TaskStatus, 'c-1', 'done', { rev: 5 })).toBe(false)
    expect(caughtUp(withSaved(s, 'test.again', 'c-2', null, {}), 'c-2', 'saved')).toBe(false)
    expect(caughtUp({ intents: [{ id: 'c-2', kind: 'test.again', state: 'saved' }] } as TaskStatus, 'c-2', 'saved')).toBe(true)
  })
  it('words a saved request by what it is and what it waits for', () => {
    expect(savedLine('go_ahead', { res: 'conversation:thread-step-T2', what: { code: 'running.thread' } }))
      .toBe('Setting it up · Saved: sends when Flow’s reply in the thread ends.')
  })
})
