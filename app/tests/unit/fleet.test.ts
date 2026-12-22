import { describe, expect, it } from 'vitest'
import {
  attention, boardMachines, cardEngine, cardShort, LOCAL, localStatus, machineIdOf, onMachine, remoteStatus, runsOn, updateToUse, workOn
} from '../../src/shared/fleet'
import { runsNow } from '../../src/shared/running'
import { slotsLine, type MachineEntry } from '../../src/shared/machines'
import type { TaskSummary } from '../../src/shared/types'

const GB = 2 ** 30
const m = (over: Partial<MachineEntry> = {}): MachineEntry => ({
  id: 'inference-2', host: 'inference-2', name: 'inference-2', this: false, source: 'added', reachable: true, latency_ms: 30,
  error: null, doctor: { ok: true, failing: [] },
  capacity: { cpus: 16, slots: [{ repo: 'app', in_use: 2, total: 6 }], memory: { total: 64 * GB, available: 36 * GB }, load: [1, 1, 1] },
  ...over
})
const here = m({ id: 'local', host: null, name: 'tess-mbp', this: true, source: 'this' })
const t = (name: string, over: Partial<TaskSummary> = {}): TaskSummary => ({
  name, kind: 'build', pr: null, title: name, branch: name, worktree: '', phase: 'planning' as TaskSummary['phase'], needsYou: 0,
  running: false, progress: 0, ...over
})

describe('what runs where', () => {
  it('a card with no machine runs on this Mac; another by its id, host or name', () => {
    expect(runsOn(t('a'), here)).toBe(true)
    expect(runsOn(t('a'), m())).toBe(false)
    expect(runsOn(t('a', { machine: 'inference-2' }), m())).toBe(true)
    expect(runsOn(t('a', { machine: 'gpu.example' }), m({ id: 'gpu', host: 'gpu.example', name: 'gpu' }))).toBe(true)
    expect(runsOn(t('a', { machine: 'inference-2' }), here)).toBe(false)
    expect(machineIdOf(t('a'), [here, m()])).toBe(LOCAL)
    expect(machineIdOf(t('a', { machine: 'gpu.example' }), [m({ id: 'gpu', host: 'gpu.example' })])).toBe('gpu')
    // A machine the list no longer has keeps the name the card gives.
    expect(machineIdOf(t('a', { machine: 'old-box' }), [here])).toBe('old-box')
  })

  it("a machine's work: its unfinished changes and reviews, a finished one while Flow still runs for it, and how many run now", () => {
    const tasks = [
      t('org-name', { title: 'Org name required', machine: 'inference-2', running: true }),
      t('pr-123', { kind: 'review', title: 'Fix login', machine: 'inference-2', pr: { url: 'u', number: 123, title: null, state: 'open' } }),
      t('merged', { machine: 'inference-2', done: { finished: '2026-12-01' } as TaskSummary['done'] }),
      t('cleaning', { machine: 'inference-2', running: true, done: { finished: '2026-12-01' } as TaskSummary['done'] }),
      t('local-one')
    ]
    const w = workOn(m(), tasks)
    expect(w.builds.map((x) => x.name)).toEqual(['org-name', 'cleaning'])
    expect(w.reviews.map(cardShort)).toEqual(['PR #123'])
    expect(w.running).toBe(2)
    expect(workOn(here, tasks).builds.map((x) => x.name)).toEqual(['local-one'])
    expect(workOn(here, undefined)).toEqual({ builds: [], reviews: [], running: 0 })
    expect(cardShort(t('x', { title: '' }))).toBe('x')
  })

  it('what runs on a machine is counted once, from its cards: its page, its row and their marks never disagree', () => {
    // Copies of the app in use (slots) say nothing of what runs: one left running with no card on the machine, one kept
    // by a card waiting for the person, all of them in use with nothing running, or none with two cards running.
    const machines = [m({ capacity: { slots: [{ repo: 'app', in_use: 1, total: 3 }] } }), m(), m({ capacity: { slots: [{ repo: 'app', in_use: 6, total: 6 }] } }),
      m({ capacity: { slots: [{ repo: 'app', in_use: 0, total: 6 }] } })]
    const boards: TaskSummary[][] = [
      [],
      [t('waits', { machine: 'inference-2' })],
      [t('a', { machine: 'inference-2', running: true }), t('b', { kind: 'review', machine: 'inference-2', running: true }), t('c', { machine: 'inference-2' })],
      // A finished card Flow still runs something for is there until it ends; a card on another machine is not.
      [t('gone', { machine: 'inference-2', running: true, done: { finished: '2026-12-01' } as TaskSummary['done'] }), t('there', { machine: 'mini', running: true })]
    ]
    for (const machine of machines) {
      for (const tasks of boards) {
        const work = workOn(machine, tasks)
        const cards = [...work.builds, ...work.reviews]
        // The marks on the cards listed, and the words beside them, count the same cards.
        const said = Number(/^(\d+) running/.exec(slotsLine(machine.capacity, work.running))?.[1])
        expect(said).toBe(cards.filter(runsNow).length)
        // No cards here is nothing running, whatever copies of the app are up.
        if (!cards.length) expect(said).toBe(0)
      }
    }
  })
})

describe('status', () => {
  it('another machine: not reachable, needs setup, N to fix, ready', () => {
    expect(remoteStatus(m({ reachable: false, capacity: null }))).toEqual({ words: 'Not reachable', tone: 'neutral', attention: true })
    // One that answers is reachable, whatever is wrong with its Flow.
    expect(remoteStatus(m({ capacity: null, flow_problem: 'missing', error: 'flow is not installed there; run `flow machine add inference-2`' })))
      .toEqual({ words: 'Needs setup', tone: 'needs', attention: true })
    expect(remoteStatus(m({ capacity: null, flow_problem: 'failed', error: 'flow did not answer there: boom' })))
      .toEqual({ words: 'Flow isn’t answering', tone: 'failed', attention: true })
    expect(remoteStatus(m({ doctor: { ok: false, failing: ['signin.codex'] } }))).toMatchObject({ words: 'Needs setup', attention: true })
    expect(remoteStatus(m({ doctor: { ok: false, failing: ['docker.running', 'signin.codex'] } }))).toEqual({ words: '2 to fix', tone: 'failed', attention: true })
    expect(remoteStatus(m())).toEqual({ words: 'Ready', tone: 'ready', attention: false })
  })

  it('this Mac: setup first, then its checks; to look at never needs the person', () => {
    expect(localStatus([], false)).toMatchObject({ words: 'Needs setup', attention: true })
    expect(localStatus([{ level: 'fail' }, { level: 'warn' }], true)).toEqual({ words: '1 to fix', tone: 'failed', attention: true })
    expect(localStatus([{ level: 'fail', required: false }], true).attention).toBe(false)
    expect(localStatus([{ level: 'warn' }, { level: 'warn' }, { level: 'ok' }], true)).toEqual({ words: '2 to look at', tone: 'needs', attention: false })
    // Flow linked to another copy holds work here back, as the Runs on menu says: to fix on the list too.
    expect(localStatus([{ level: 'warn', required: true, id: 'install.link' }, { level: 'ok' }], true))
      .toEqual({ words: '1 to fix', tone: 'failed', attention: true })
    expect(localStatus([{ level: 'ok' }], true).words).toBe('Ready')
    expect(localStatus([], true)).toMatchObject({ words: 'Not checked', attention: false })
    expect(localStatus([], true, here).words).toBe('Ready')
  })

  it("the sidebar's badge counts the machines that need the person, red when one has something to fix", () => {
    expect(attention([remoteStatus(m())])).toBeNull()
    expect(attention([remoteStatus(m({ reachable: false, capacity: null })), localStatus([], false)])).toEqual({ count: 2, tone: 'needs' })
    expect(attention([remoteStatus(m({ doctor: { ok: false, failing: ['docker.running'] } }))])).toEqual({ count: 1, tone: 'failed' })
  })
})

describe("the boards' machine filter", () => {
  const tasks = [t('a'), t('b', { machine: 'inference-2' }), t('c', { machine: 'inference-2' }), t('d', { machine: 'old-box' })]
  it('this Mac first, then each machine known, then one only a card names, with counts', () => {
    expect(boardMachines(tasks, [here, m(), m({ id: 'mini', host: 'mini', name: 'mini' })])).toEqual([
      { id: 'local', name: 'This Mac', this: true, count: 1 },
      { id: 'inference-2', name: 'inference-2', this: false, count: 2 },
      { id: 'mini', name: 'mini', this: false, count: 0 },
      { id: 'old-box', name: 'old-box', this: false, count: 1 }
    ])
    // A flow without the machine routes lists none: this Mac is still there.
    expect(boardMachines([t('a')], [])).toEqual([{ id: 'local', name: 'This Mac', this: true, count: 1 }])
  })
  it('narrows the cards to one machine, or keeps them all', () => {
    expect(onMachine(tasks, 'inference-2', [here, m()]).map((x) => x.name)).toEqual(['b', 'c'])
    expect(onMachine(tasks, LOCAL, [here, m()]).map((x) => x.name)).toEqual(['a'])
    expect(onMachine(tasks, null, []).length).toBe(4)
  })
})

describe('what the Flow a card runs on can do', () => {
  const old = m({ flow: { commit: 'abc', api: 16 } })
  const now = { ...here, flow: { commit: 'def', api: 19 } }
  it('offers the new features only where its Flow has them, and names the machine to update', () => {
    const there = cardEngine('inference-2', [now, old])
    for (const f of ['changeWhatItDoes', 'settleConflict', 'fixWithFlow'] as const) {
      expect(there.has(f)).toBe(false)
      expect(cardEngine(null, [now, old]).has(f)).toBe(true)
    }
    expect(updateToUse(there.machine)).toBe('Update Flow on inference-2 to use this.')
    // A sign-in done for a test's step: an older Flow refuses it, so its step takes only a pasted key.
    expect(cardEngine(null, [{ ...here, flow: { commit: 'def', api: 29 } }]).has('signedInStep')).toBe(false)
    expect(cardEngine(null, [{ ...here, flow: { commit: 'def', api: 30 } }]).has('signedInStep')).toBe(true)
    expect(cardEngine(null, [now]).machine).toBe('this Mac')
  })

  it('a level not known offers everything, as before', () => {
    expect(cardEngine('inference-2', undefined).has('fixWithFlow')).toBe(true)
    expect(cardEngine('inference-2', [m({ flow: null })]).has('changeWhatItDoes')).toBe(true)
    expect(cardEngine('gone', [now]).machine).toBe('gone')
  })
})
