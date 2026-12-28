// A click shows its result at once and never waits for Flow (renderer/src/intent.ts, shared/intent.ts): the overlay is
// laid in the same tick, an older value never takes it away before the engine applied it, the engine's `applied` ids
// reconcile it, a failure rolls it back with its reason and Try again, a saved request says what it waits for, and a
// request no longer needed is dropped and said once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IntentAnswer, IntentBody } from '../../src/shared/intent'
import { caughtUp, ownerSays, shownRequests, runningEntries, savedLine, savedOf, withPending, withSaved } from '../../src/shared/intent'
import type { TaskStatus } from '../../src/shared/types'

type Answer = (body: IntentBody) => Promise<IntentAnswer>
let answer: Answer
let sent: IntentBody[]
let status: TaskStatus
let cancelled: string[]
let stopped: string[]
let cancelAnswer: (id: string) => IntentAnswer

beforeEach(() => {
  sent = []
  cancelled = []
  stopped = []
  cancelAnswer = (id) => ({ id, state: 'cancelled' })
  status = { phase: 'ready_to_test', findings: { open: [{ key: 'k1', id: 'F1', severity: 'high', title: 'A' }] } } as TaskStatus
  answer = async (b) => ({ id: b.id, state: 'done' })
  ;(globalThis as { window?: unknown }).window = {
    flow: {
      task: async () => structuredClone(status),
      intent: (_card: string, b: IntentBody) => (sent.push(b), answer(b)),
      cancelIntent: async (_card: string, id: string) => (cancelled.push(id), { ok: true, value: cancelAnswer(id) }),
      stopEntry: async (_card: string, entry: string) => (stopped.push(entry), { ok: true }),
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

  it.each(['started', 'saved'] as const)('keeps a %s request on its row while the status that lists its run is being built again', async (state) => {
    const { runIntent, taskStatus, intentsOf } = await load()
    answer = async (b) => ({ id: b.id, state })
    const v = runIntent('shop', 'test.again', {}, { line: true })
    await flush()
    const running = { ...status, entries: [{ id: 'w-1', what: { code: 'running.test' }, intent: v.id }], intents: [{ id: v.id, kind: 'test.again' as const, state: 'running' as const }] }
    // What runs is said as it is now; the rest of this status can be from before the run began.
    taskStatus.seed('shop', { ...running, stale: true })
    expect(intentsOf('shop').map((x) => x.phase)).toEqual(['started'])
    expect(runningEntries(taskStatus.get('shop').value).map((e) => e.id)).toEqual(['w-1'])
    taskStatus.seed('shop', running)
    expect(intentsOf('shop')).toEqual([])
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

// The card's owner has the last word on every request (shared/intent.ts ownerSays): whatever the app had it as, a
// request the owner lists failed shows failed, with its reason in plain words and Try again, and nothing of it spins.
describe('a request the owner has ended', () => {
  const refused = { code: 'failed.push_refused', fields: { why: 'signin', forge: 'github' } }
  const SIGN_IN = 'GitHub refused the push: sign in to GitHub again for this repository’s organization, then try again.'

  it('shows a start that failed before its work ever showed as failed, with why and Try again, and nothing spinning', async () => {
    const { runIntent, taskStatus, intentsOf, startsOf } = await load()
    answer = async (b) => ({ id: b.id, state: 'started', rev: 3, entry: `r-${b.id}` })
    const v = runIntent('shop', 'start.pr-now', {}, { line: true })
    await flush()
    expect(startsOf(intentsOf('shop')).busy).toBe('pr-now')
    // Its command failed within seconds: the owner lists it failed; no entry of it was ever seen.
    taskStatus.seed('shop', { ...status, rev: 5, entries: [], applied: [], intents: [{ id: v.id, kind: 'start.pr-now', state: 'failed', reason: refused }] })
    const [x] = intentsOf('shop')
    expect(x.phase).toBe('failed')
    expect(x.line).toBe(SIGN_IN)
    const st = startsOf(intentsOf('shop'))
    expect(st.busy).toBeNull()
    expect(st.start).toMatchObject({ action: 'pr-now', late: true, error: SIGN_IN })
    expect(runningEntries(taskStatus.get('shop').value)).toEqual([])
  })

  it('keeps its starting line while only the owner’s place for it shows (no work of its own yet)', async () => {
    const { runIntent, taskStatus, intentsOf } = await load()
    answer = async (b) => ({ id: b.id, state: 'started', rev: 3 })
    const v = runIntent('shop', 'start.pr-now', {}, { line: true })
    await flush()
    taskStatus.seed('shop', { ...status, rev: 3, entries: [{ id: `r-${v.id}`, intent: v.id, reserve: true, what: { code: 'running.pr' } }], intents: [{ id: v.id, kind: 'start.pr-now', state: 'running' }] })
    expect(intentsOf('shop').map((x) => x.phase)).toEqual(['started'])
  })

  it('says a generic failure of a start by what did not happen', async () => {
    const { runIntent, taskStatus, intentsOf } = await load()
    answer = async (b) => ({ id: b.id, state: 'started', rev: 3 })
    const v = runIntent('shop', 'start.pr-now', {}, { line: true })
    await flush()
    taskStatus.seed('shop', { ...status, rev: 4, entries: [], intents: [{ id: v.id, kind: 'start.pr-now', state: 'failed', reason: { code: 'failed.engine' } }] })
    expect(intentsOf('shop')[0].line).toBe("Couldn't open the pull request. Try again.")
  })

  it('follows a saved request that starts, and says its failure once', async () => {
    const { runIntent, taskStatus, intentsOf } = await load()
    answer = async (b) => ({ id: b.id, state: 'saved', rev: 2, waits: { res: 'conversation:pr', what: { code: 'running.pr' } } })
    const v = runIntent('shop', 'start.pr-now', {}, { line: true })
    await flush()
    taskStatus.seed('shop', { ...status, rev: 3, entries: [], intents: [{ id: v.id, kind: 'start.pr-now', state: 'running' }] })
    expect(intentsOf('shop')).toEqual([])
    taskStatus.seed('shop', { ...status, rev: 4, entries: [], intents: [{ id: v.id, kind: 'start.pr-now', state: 'failed', reason: refused }] })
    expect(intentsOf('shop').map((x) => [x.phase, x.line])).toEqual([['failed', SIGN_IN]])
  })

  it('leaves a generic failure after its work showed to the card, which shows the run that stopped', async () => {
    const { runIntent, taskStatus, intentsOf } = await load()
    answer = async (b) => ({ id: b.id, state: 'started', rev: 3 })
    const v = runIntent('shop', 'start.test', {}, { line: true })
    await flush()
    taskStatus.seed('shop', { ...status, rev: 4, entries: [{ id: 'w-1', intent: v.id, what: { code: 'running.test' } }], intents: [{ id: v.id, kind: 'start.test', state: 'running' }] })
    expect(intentsOf('shop')).toEqual([])
    taskStatus.seed('shop', { ...status, rev: 5, entries: [], intents: [{ id: v.id, kind: 'start.test', state: 'failed', reason: { code: 'failed.engine' } }] })
    expect(intentsOf('shop')).toEqual([])
  })

  it('lets go of one the owner no longer lists past the revision it answered with (taken back elsewhere)', async () => {
    const { runIntent, taskStatus, intentsOf } = await load()
    answer = async (b) => ({ id: b.id, state: 'started', rev: 3 })
    runIntent('shop', 'start.pr-now', {}, { line: true })
    await flush()
    taskStatus.seed('shop', { ...status, rev: 2, entries: [], intents: [] })
    expect(intentsOf('shop')).toHaveLength(1)
    taskStatus.seed('shop', { ...status, rev: 4, entries: [], intents: [] })
    expect(intentsOf('shop')).toEqual([])
    expect(taskStatus.overlays('shop')).toEqual([])
  })

  it('settles every kind the same way, a record or a go-ahead as much as a start', async () => {
    const { runIntent, taskStatus, intentsOf } = await load()
    answer = async (b) => ({ id: b.id, state: 'started', rev: 1 })
    const v = runIntent('shop', 'go_ahead', { thread: 'step:T1' }, { line: true })
    await flush()
    taskStatus.seed('shop', { ...status, rev: 2, entries: [], intents: [{ id: v.id, kind: 'go_ahead', state: 'failed', reason: { code: 'failed.worktree_gone' } }] })
    expect(intentsOf('shop').map((x) => x.line)).toEqual(['The change’s folder is gone. Reopen the card first.'])
  })
})

describe('the same press again', () => {
  it('joins the request on its way: one request sent, one row', async () => {
    const { runIntent, taskStatus, intentsOf } = await load()
    answer = () => new Promise(() => {})
    const a = runIntent('shop', 'start.pr-now', {}, { line: true })
    const b = runIntent('shop', 'start.pr-now', {}, { line: true })
    expect(b.id).toBe(a.id)
    expect(sent).toHaveLength(1)
    expect(intentsOf('shop')).toHaveLength(1)
    expect(runningEntries(taskStatus.get('shop').value)).toHaveLength(1)
  })

  it('sends a new one once the first failed (Try again is a new request)', async () => {
    const { runIntent } = await load()
    answer = async (b) => ({ id: b.id, state: 'failed', reason: { code: 'failed.engine' } })
    runIntent('shop', 'start.pr-now', {}, { line: true })
    await flush()
    runIntent('shop', 'start.pr-now', {}, { line: true })
    expect(sent).toHaveLength(2)
  })

  it('joins a saved one too, and never two different requests', async () => {
    const { runIntent, intentsOf } = await load()
    answer = async (b) => ({ id: b.id, state: 'saved', waits: { res: 'app' } })
    runIntent('shop', 'test.again', { scenarios: ['T1'] }, { line: true })
    await flush()
    runIntent('shop', 'test.again', { scenarios: ['T1'] }, { line: true })
    runIntent('shop', 'test.again', { scenarios: ['T2'] }, { line: true })
    expect(sent.map((b) => b.args.scenarios)).toEqual([['T1'], ['T2']])
    expect(intentsOf('shop')).toHaveLength(2)
  })
})

describe('Cancel on a request on its way', () => {
  it('before Flow answered: gone at once, and taken back once the answer comes', async () => {
    const { runIntent, taskStatus, intentsOf, startsOf } = await load()
    let reply: (a: IntentAnswer) => void = () => {}
    answer = (b) => new Promise((r) => (reply = (a) => r({ ...a, id: b.id })))
    const v = runIntent('shop', 'start.pr-now', {}, { line: true })
    const st = startsOf(intentsOf('shop'))
    expect(st.start?.cancel).toBeTypeOf('function')
    st.start!.cancel!()
    expect(intentsOf('shop')).toEqual([])
    expect(runningEntries(taskStatus.get('shop').value)).toEqual([])
    reply({ id: v.id, state: 'started', rev: 2 })
    await flush(); await flush()
    expect(cancelled).toEqual([v.id])
  })

  it('once started: gone at once, the owner takes it back or stops its work', async () => {
    const { runIntent, taskStatus, intentsOf } = await load()
    answer = async (b) => ({ id: b.id, state: 'started', rev: 2, entry: `r-${b.id}` })
    const v = runIntent('shop', 'start.pr-now', {}, { line: true })
    await flush()
    // The owner keeps its place while it starts: listed as a reservation of the request.
    taskStatus.seed('shop', { ...status, rev: 2, entries: [{ id: `r-${v.id}`, intent: v.id, reserve: true, what: { code: 'running.pr' } }], intents: [{ id: v.id, kind: 'start.pr-now', state: 'running' }] })
    v.cancel()
    expect(intentsOf('shop')).toEqual([])
    expect(runningEntries(taskStatus.get('shop').value)).toEqual([])
    await flush(); await flush()
    expect(cancelled).toEqual([v.id])
    expect(stopped).toEqual([])
  })

  it('stops the entry itself on an owner that answers it still runs without stopping it', async () => {
    const { runIntent } = await load()
    answer = async (b) => ({ id: b.id, state: 'started', rev: 2, entry: `r-${b.id}` })
    cancelAnswer = (id) => ({ id, state: 'started', entry: `r-${id}` })
    const v = runIntent('shop', 'start.pr-now', {}, { line: true })
    await flush()
    v.cancel()
    await flush(); await flush()
    expect(stopped).toEqual([`r-${v.id}`])
  })

  it('takes back a request the card lists that this window did not make', async () => {
    const { cancelRequest, taskStatus } = await load()
    taskStatus.seed('shop', { ...status, rev: 2, entries: [{ id: 'r-c-other', intent: 'c-other', reserve: true, what: { code: 'running.pr' } }], intents: [] })
    expect(runningEntries(taskStatus.get('shop').value)).toHaveLength(1)
    cancelRequest('shop', 'c-other')
    expect(runningEntries(taskStatus.get('shop').value)).toEqual([])
    await flush()
    expect(cancelled).toEqual(['c-other'])
  })
})

describe('the shapes', () => {
  const s = { phase: 'ready_to_test' } as TaskStatus
  it('lists a pending entry once the engine has its own', () => {
    const p = withPending(s, 'start.run', 'c-1')
    expect(runningEntries(p)).toHaveLength(1)
    expect(runningEntries({ ...p, entries: [...p.entries!, { id: 'w-9', intent: 'c-1', what: { code: 'running.run' } }] }).map((e) => e.id)).toEqual(['w-9'])
  })
  it('never lists a saved request’s place in line as running', () => {
    expect(runningEntries({ entries: [{ id: 'r-c-3', intent: 'c-3', reserve: true, waits: { res: 'app' } }, { id: 'r-c-4', intent: 'c-4', reserve: true }] } as TaskStatus)
      .map((e) => e.id)).toEqual(['r-c-4'])
  })
  it('reads what the owner says of a request', () => {
    expect(ownerSays({ applied: ['c-1'], intents: [] } as unknown as TaskStatus, 'c-1')).toEqual({ state: 'done', reason: null })
    expect(ownerSays({ intents: [{ id: 'c-1', kind: 'start.pr', state: 'failed', reason: { code: 'failed.engine' } }] } as unknown as TaskStatus, 'c-1')?.state).toBe('failed')
    expect(ownerSays({ rev: 4, intents: [] } as unknown as TaskStatus, 'c-1', 3)).toEqual({ state: 'gone', reason: null })
    expect(ownerSays({ rev: 2, intents: [] } as unknown as TaskStatus, 'c-1', 3)).toBeNull()
    expect(ownerSays({ rev: 4, intents: [], entries: [{ id: 'w-1', intent: 'c-1' }] } as unknown as TaskStatus, 'c-1', 3)).toBeNull()
    expect(ownerSays({ rev: 4 } as unknown as TaskStatus, 'c-1', 3)).toBeNull()
  })
  it('finds the saved request of a kind, for what offers that action to say so with Cancel', () => {
    const s = { intents: [{ id: 'c-1', kind: 'start.run-code', state: 'saved', waits: { res: 'code', what: { code: 'running.followup' } } },
      { id: 'c-2', kind: 'start.run-code', state: 'failed' }, { id: 'c-3', kind: 'test.again', state: 'saved' }] } as unknown as TaskStatus
    expect(savedOf(s, 'start.run-code')?.id).toBe('c-1')
    expect(savedLine('start.run-code', savedOf(s, 'start.run-code')!.waits)).toBe('Starting their code · Saved: starts when the review of the new commits finishes.')
    expect(savedOf(s, 'start.followup')).toBeNull()
    expect(savedOf({ intents: [{ id: 'c-2', kind: 'start.run-code', state: 'running' }] } as unknown as TaskStatus, 'start.run-code')).toBeNull()
    expect(savedOf(undefined, 'start.run-code')).toBeNull()
  })
  it('lists the person’s work before Flow’s own', () => {
    expect(runningEntries({ entries: [{ id: 'a', by: 'flow' }, { id: 'b', by: 'you' }] } as TaskStatus).map((e) => e.id)).toEqual(['b', 'a'])
  })
  it('knows when the engine caught up', () => {
    expect(caughtUp({ applied: ['c-1'] } as TaskStatus, 'c-1', 'started')).toBe(true)
    // A status the engine is building again shows no request for sure, whatever it lists.
    expect(caughtUp({ applied: ['c-1'], stale: true } as TaskStatus, 'c-1', 'started')).toBe(false)
    expect(shownRequests({ applied: ['c-1'], stale: true } as TaskStatus)).toEqual([])
    expect(shownRequests({} as TaskStatus)).toEqual([])
    expect(caughtUp(withSaved(s, 'test.again', 'c-2', null, {}), 'c-2', 'saved')).toBe(false)
    expect(caughtUp({ intents: [{ id: 'c-2', kind: 'test.again', state: 'saved' }] } as TaskStatus, 'c-2', 'saved')).toBe(true)
  })
  it('words a saved request by what it is and what it waits for', () => {
    expect(savedLine('go_ahead', { res: 'conversation:thread-step-T2', what: { code: 'running.thread' } }))
      .toBe('Setting it up · Saved: sends when Flow’s reply in the thread ends.')
  })
})
