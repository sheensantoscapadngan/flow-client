import { describe, expect, it } from 'vitest'
import {
  ASK_MS,
  fullLabel,
  fullLine,
  fullState,
  fullStateLine,
  lastStep,
  mayRunCode,
  outcomeOf,
  pendingAsks,
  retestQueueOf,
  retestState,
  runCovers
} from '@shared/retest'
import type { TaskStatus } from '@shared/types'

type Test = NonNullable<TaskStatus['test']>
const test = (more: Partial<Test> = {}): Pick<TaskStatus, 'test'> => ({
  test: {
    status: 'done', skipped: null, failed: [], report: null,
    scenarios: [{ id: 'T1', result: 'pass' }, { id: 'T2', result: 'fail' }, { id: 'H1', result: 'pass' }] as Test['scenarios'],
    ...more
  }
})

describe('what waits and what runs', () => {
  it('reads the queue the engine keeps, and nothing when nothing waits', () => {
    expect(retestQueueOf(test({ retest_queue: { all: false, scenarios: ['T2'] } }))).toEqual({ all: false, scenarios: ['T2'] })
    expect(retestQueueOf(test({ retest_queue: { all: true, scenarios: ['T2'] } }))).toEqual({ all: true, scenarios: [] })
    expect(retestQueueOf(test({ retest_queue: { all: false, scenarios: [] } }))).toBeNull()
    expect(retestQueueOf(test())).toBeNull()
    expect(retestQueueOf(null)).toBeNull()
  })

  it('says what the run going on reruns: some tests, every one, or none', () => {
    expect(runCovers(test({ running: { only: ['T2'], progress: {} } }))).toEqual(new Set(['T2']))
    expect(runCovers(test({ running: { only: null, progress: {} } }))).toBe('all')
    expect(runCovers(test())).toBeNull()
  })
})

describe('an item tested again', () => {
  it('is testing while its run goes on and its result is not in yet', () => {
    const s = test({ running: { only: ['T2'], progress: {} } })
    expect(retestState(s, ['T2'])).toBe('testing')
    expect(retestState(s, ['T1'])).toBeNull()
    // Its result landed: it says nothing more, and the row shows the result.
    expect(retestState(test({ running: { only: ['T2'], progress: { T2: 'pass' } } }), ['T2'])).toBeNull()
    // A behaviour with two tests is testing while one of them runs.
    expect(retestState(s, ['T1', 'T2'])).toBe('testing')
  })

  it('waits its turn while it is in the queue, or behind Test everything again', () => {
    const busy = { running: { only: ['T1'], progress: {} } }
    expect(retestState(test({ ...busy, retest_queue: { all: false, scenarios: ['T2'] } }), ['T2'])).toBe('queued')
    expect(retestState(test({ ...busy, retest_queue: { all: true, scenarios: [] } }), ['H1'])).toBe('queued')
    expect(retestState(test({ ...busy, retest_queue: { all: false, scenarios: ['T2'] } }), ['H1'])).toBeNull()
  })

  it('counts an ask the status does not show yet: queued behind a run, else starting', () => {
    const asked = [{ ids: ['T2'], at: Date.now() }]
    expect(retestState(test({ running: { only: ['T1'], progress: {} } }), ['T2'], asked)).toBe('queued')
    expect(retestState(test(), ['T2'], asked)).toBe('testing')
    expect(retestState(test(), ['T1'], asked)).toBeNull()
    expect(retestState(test(), ['T1'], [{ ids: null, at: Date.now() }])).toBe('testing')
  })

  it('has nothing to say about an item with no tests', () => {
    expect(retestState(test({ running: { only: null, progress: {} } }), [])).toBeNull()
  })
})

describe('every test again', () => {
  it('is testing during a run of every test, and waits while it is queued', () => {
    expect(fullState(test({ running: { only: null, progress: {} } }))).toBe('testing')
    expect(fullState(test({ running: { only: ['T1'], progress: {} }, retest_queue: { all: true, scenarios: [] } }))).toBe('queued')
    expect(fullState(test({ running: { only: ['T1'], progress: {} } }))).toBeNull()
    expect(fullState(test({ running: { only: ['T1'], progress: {} } }), [{ ids: null, at: Date.now() }])).toBe('queued')
    expect(fullState(test(), [{ ids: null, at: Date.now() }])).toBe('testing')
    expect(fullState(test(), [{ ids: ['T1'], at: Date.now() }])).toBeNull()
  })

  it('says so in words, for the header and the Next panel', () => {
    expect(fullStateLine('testing')).toBe('Testing everything again…')
    expect(fullStateLine('queued')).toBe('Testing everything again once what is running ends.')
    expect(fullStateLine(null)).toBeNull()
  })

  it('says when the code changed since the last full test, and only then', () => {
    expect(fullLine(test({ full: { at: '2026-12-15T09:00:00Z', fresh: false } }))).toBe('The code changed since the last full test')
    expect(fullLine(test({ full: { at: '2026-12-15T09:00:00Z', fresh: true } }))).toBeNull()
    // An engine that does not say when the last full test ran: the pass being out of date says it.
    expect(fullLine(test({ status: 'stale' }))).toBe('The code changed since the last full test')
    expect(fullLine(test({ status: 'done' }))).toBeNull()
    // Nothing tested yet, or every test running again now: nothing to say.
    expect(fullLine(test({ scenarios: [], status: 'stale' }))).toBeNull()
    expect(fullLine(test({ full: { at: null, fresh: false }, running: { only: null, progress: {} } }))).toBeNull()
  })

  it('reads Test everything again once anything was tested, Run every test before', () => {
    expect(fullLabel(test())).toBe('Test everything again')
    expect(fullLabel(test({ scenarios: [{ id: 'H1' }] as Test['scenarios'] }))).toBe('Run every test')
  })
})

describe('an ask until the status has it', () => {
  it('stays until its tests run or wait, then leaves; and leaves after a while regardless', () => {
    const now = 1_000_000
    const one = { ids: ['T2'], at: now }
    const all = { ids: null, at: now }
    expect(pendingAsks(test(), [one, all], now)).toEqual([one, all])
    expect(pendingAsks(test({ running: { only: ['T2'], progress: {} } }), [one, all], now)).toEqual([all])
    expect(pendingAsks(test({ running: { only: ['T1'], progress: {} }, retest_queue: { all: false, scenarios: ['T2'] } }), [one], now)).toEqual([])
    expect(pendingAsks(test({ running: { only: ['T1'], progress: {} }, retest_queue: { all: true, scenarios: [] } }), [one, all], now)).toEqual([])
    expect(pendingAsks(test({ running: { only: null, progress: {} } }), [one, all], now)).toEqual([])
    expect(pendingAsks(test(), [one], now + ASK_MS)).toEqual([])
  })
})

describe('the rest', () => {
  it('names what the engine answered', () => {
    expect(outcomeOf({ started: 'test', scenarios: ['T2'] })).toBe('started')
    expect(outcomeOf({ queued: { all: true, scenarios: [] } })).toBe('queued')
    expect(outcomeOf({ running: ['T2'] })).toBe('running')
  })

  it('offers a last Test everything again before opening the PR, merging, or posting a review', () => {
    expect(lastStep({ kind: 'action', action: 'pr' })).toBe(true)
    expect(lastStep({ kind: 'action', action: 'finish' })).toBe(true)
    expect(lastStep({ kind: 'merge' })).toBe(true)
    expect(lastStep({ kind: 'action', action: 'post' })).toBe(true)
    expect(lastStep({ kind: 'action', action: 'run' })).toBe(false)
    expect(lastStep({ kind: 'tab' })).toBe(false)
    expect(lastStep(null)).toBe(false)
  })

  it('lets every card run its code until a rule says otherwise', () => {
    expect(mayRunCode(null)).toBe(true)
  })
})
