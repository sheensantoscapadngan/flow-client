import { describe, expect, it } from 'vitest'
import { addedLabel, cannotRun, drafts, failedIds, keptLine, mockLine, msLabel, resultLabel, staleLine, testedLine, testRows, testsLine } from '../../src/shared/tests'
import { toEvidence } from '../../src/shared/record'
import type { TaskStatus } from '../../src/shared/types'

type TestView = NonNullable<TaskStatus['test']>

// As status.test reads (bin/flow test_view, lib/flowscenarios.py).
const view = (over: Partial<TestView> = {}): TestView => ({
  scenarios: [
    { id: 'T1', name: 'Export as owner', result: 'pass', ran_at: '2026-12-12T09:44:00', screenshots: ['t1.png'], video: 't1.webm',
      steps: [{ name: 'Open Members', ms: 420 }, { name: 'Choose Export' }],
      checks: [{ what: 'The export is queued', result: 'pass' }], mocks: [{ service: 'email', method: 'POST', path: '/v1/messages', status: 202 }],
      proves: ['A1'], decisions: ['plan:Q1'] },
    { id: 'T2', name: 'Storage is down', result: 'untestable', note: 'No storage mock', expected: 'The page says it failed', screenshots: [], video: null },
    { id: 'H1', name: 'Emoji names', result: 'fail', note: 'Refused', added_by: 'you', screenshots: [], video: null,
      checks: [{ what: 'It is accepted', result: 'fail', actual: 'Names can only contain letters' }] }
  ],
  added: {
    scenarios: [
      { id: 'H1', status: 'kept', name: 'Emoji names', asked: 'a name with an emoji should be accepted' },
      { id: 'H2', status: 'kept', name: 'One member', steps: ['Open Members'], checks: [{ what: 'One row' }], proves: ['A1'] },
      { id: 'H3', status: 'draft', name: 'Not kept yet', steps: ['x'], checks: [{ what: 'y' }] }
    ],
    checks: [
      { id: 'T1+1', status: 'kept', of: 'T1', what: 'No request goes to payments' },
      { id: 'T1+2', status: 'draft', of: 'T1', what: 'Waiting' }
    ]
  },
  ...over
} as TestView)

describe('testRows', () => {
  it('lists the pass, then kept cases not run yet, with the checks the person added', () => {
    const rows = testRows(view())
    expect(rows.map((r) => [r.id, r.result, r.added])).toEqual([['T1', 'pass', false], ['T2', 'untestable', false], ['H1', 'fail', true], ['H2', 'not-run', true]])
    const t1 = rows[0]
    expect(t1.steps).toEqual([{ text: 'Open Members', ms: 420 }, { text: 'Choose Export', ms: null }])
    expect(t1.checks.map((c) => [c.what, c.result, c.added])).toEqual([['The export is queued', 'pass', false], ['No request goes to payments', 'not-run', true]])
    expect(t1.shots).toEqual(['t1.png'])
    expect(t1.video).toBe('t1.webm')
    expect(t1.proves).toEqual(['A1'])
    expect(t1.decisions).toEqual(['plan:Q1'])
    expect(rows[1].why).toBe('No storage mock')
    expect(rows[1].checks).toEqual([{ what: 'The page says it failed', result: 'untestable', actual: null, added: false }])
    expect(rows[2].asked).toBe('a name with an emoji should be accepted')
    expect(rows[3].checks).toEqual([{ what: 'One row', result: 'not-run', actual: null, added: true }])
  })

  it('a running pass shows the scenarios it runs as running until their progress says', () => {
    const rows = testRows(view({ running: { only: ['H1', 'T2'], progress: { T2: 'pass' } } }))
    expect(rows.map((r) => [r.id, r.result])).toEqual([['T1', 'pass'], ['T2', 'pass'], ['H1', 'running'], ['H2', 'not-run']])
    expect(rows[2].why).toBeNull()
    expect(testRows(view({ running: { only: null, progress: {} } })).every((r) => r.result === 'running')).toBe(true)
  })

  it('a test Flow wrote itself to show a behaviour is Flow\'s, not the person\'s, and keeps its own words out', () => {
    const flowView = view({
      scenarios: [...view().scenarios, { id: 'H4', name: 'Search box, in the app', result: 'pass', added_by: 'flow', screenshots: [], video: null }],
      added: {
        scenarios: [...view().added!.scenarios,
          { id: 'H4', status: 'kept', name: 'Search box, in the app', asked: 'Show in the running app that this works: the search box', added_by: 'flow' },
          { id: 'H5', status: 'kept', name: 'Results page, in the app', added_by: 'flow' }],
        checks: [...view().added!.checks, { id: 'T1+3', status: 'kept', of: 'T1', what: 'The heading names the search', added_by: 'flow' }]
      }
    })
    const rows = testRows(flowView)
    const by = Object.fromEntries(rows.map((r) => [r.id, r.addedBy]))
    expect(by).toEqual({ T1: null, T2: null, H1: 'you', H4: 'flow', H2: 'you', H5: 'flow' })
    expect(rows.find((r) => r.id === 'H4')!.asked).toBeNull()
    expect(rows.find((r) => r.id === 'H1')!.asked).toBe('a name with an emoji should be accepted')
    expect(rows[0].checks.find((c) => c.what === 'The heading names the search')).toMatchObject({ added: true, flow: true })
    expect(addedLabel('flow')).toBe('Written by Flow')
    expect(addedLabel('you')).toBe('Added by you')
  })

  it('no test view, no rows', () => {
    expect(testRows(null)).toEqual([])
    expect(testsLine(undefined)).toBe('Not tested yet')
  })
})

describe('lines', () => {
  it('says the tests now and one pass in a line', () => {
    expect(testsLine(view())).toBe("Tested 3 cases: 1 passed, 1 failed, 1 couldn't be tested")
    expect(testedLine({ cases: 8, pass: 7, fail: 0, untestable: 1, needs_you: 0 })).toBe("Tested 8 cases: 7 passed, 1 couldn't be tested")
    expect(testedLine({ cases: 1, again: true, pass: 0, fail: 1, untestable: 0, needs_you: 0 })).toBe('Tested 1 case again: 1 failed')
    expect(testedLine({ cases: 2, pass: 1, fail: 0, untestable: 0, needs_you: 1 })).toBe('Tested 2 cases: 1 passed, 1 needs a step from you')
    expect(failedIds(testRows(view()))).toEqual(['H1'])
    expect(drafts(view()).map((d) => d.id)).toEqual(['H3', 'T1+2'])
  })

  it('timings and mock requests', () => {
    expect(msLabel(420)).toBe('420 ms')
    expect(msLabel(3600)).toBe('3.6 s')
    expect(msLabel(12400)).toBe('12 s')
    expect(msLabel(null)).toBeNull()
    expect(mockLine({ service: 'email', method: 'POST', path: '/v1/messages', status: 202 })).toBe('email · POST /v1/messages · 202')
    expect(mockLine({ method: 'GET', path: '/x' })).toBe('GET /x')
  })

  it('says plainly when the app cannot run here, unless a library suite runs the cases', () => {
    expect(cannotRun(view({ skipped_code: 'no_stack' }), 'build')).toMatch(/^This can't run here yet/)
    expect(cannotRun(view({ skipped_code: 'no_stack' }), 'review')).toMatch(/^This PR's app can't run here yet/)
    expect(cannotRun(view({ skipped_code: 'no_stack', suite_only: true }), 'build')).toBeNull()
    expect(cannotRun(view(), 'build')).toBeNull()
  })
})


describe('results kept from an earlier commit', () => {
  const kept = { why: 'only the docs changed.', commit: '1a2b3c4d5e6f' }
  it('a kept row keeps why and the commit it ran on, and counts as current when the engine says it rests on it', () => {
    const rows = testRows(view({ scenarios: [
      { id: 'T1', name: 'Sign in', result: 'pass', fresh: false, kept, screenshots: [], video: null },
      { id: 'T2', name: 'Order total', result: 'pass', fresh: false, screenshots: [], video: null },
      { id: 'T3', name: 'Refund', result: 'pass', fresh: true, kept, screenshots: [], video: null },
      { id: 'T4', name: 'Invoice', result: 'pass', fresh: true, older: true, kept, screenshots: [], video: null }
    ] }))
    expect(rows[0].kept).toEqual(kept)
    // A result that is fresh again (rerun since) is no longer kept; one kept and current on older code still is.
    expect(rows[2].kept).toBeUndefined()
    expect(rows[3]).toMatchObject({ fresh: true, older: true, kept })
    expect(keptLine({ why: null, commit: null })).toBe('Not tested again · ran on an earlier commit')
  })
  it('out of date is one line for the list, naming only what rests on what changed', () => {
    const row = (title: string, fresh: boolean, older = false) => ({ title, fresh, older })
    expect(staleLine([row('Sign in', true), row('Order total', true, true)])).toBeNull()
    expect(staleLine([row('Sign in', true, true), row('Order total', false), row('Refund', true, true), row('Invoice', false), row('Export', true)]))
      .toBe('The code changed since 4 results; 2 of them rest on what changed: ‘Order total’ and ‘Invoice’')
    expect(staleLine([row('Order total', false)])).toBe('The code changed since 1 result; it rests on what changed: ‘Order total’')
    expect(staleLine([row('A', false), row('B', false), row('C', false), row('D', false)]))
      .toBe('The code changed since 4 results; all of them rest on what changed: ‘A’, ‘B’ and 2 more')
    expect(staleLine([{ title: 'Sign in', fresh: false, running: true }])).toBeNull()
    // The list already says the code changed (Test everything again's line): only what rests on it, never twice.
    expect(staleLine([row('Order total', false), row('Sign in', true, true)], 'result', true)).toBe('1 result rests on what changed: ‘Order total’')
    expect(staleLine([row('A', false), row('B', false)], 'result', true)).toBe('2 results rest on what changed: ‘A’ and ‘B’')
  })
  it('a failure the person accepted says so, and is not one of the failed ones to run again', () => {
    const rows = testRows(view({ scenarios: [
      { id: 'T1', name: 'Sign in', result: 'fail', accepted: 'drop', screenshots: [], video: null },
      { id: 'T2', name: 'Order total', result: 'fail', screenshots: [], video: null },
      { id: 'T3', name: 'Refund', result: 'pass', accepted: 'note', screenshots: [], video: null }
    ], added: { scenarios: [], checks: [] } }))
    expect(rows.map((r) => r.accepted)).toEqual(['drop', null, null])
    expect(resultLabel(rows[0])).toBe('Failed · you accepted it')
    expect(resultLabel(rows[1])).toBe('Failed')
    expect(failedIds(rows)).toEqual(['T2'])
    expect(testsLine(view({ scenarios: [
      { id: 'T1', name: 'Sign in', result: 'fail', accepted: 'drop', screenshots: [], video: null },
      { id: 'T2', name: 'Order total', result: 'pass', screenshots: [], video: null }
    ], added: { scenarios: [], checks: [] } }))).toBe('Tested 2 cases: 1 passed, 1 failed as you accepted')
  })
  it('the evidence of a kept test says it is from an earlier commit, and a fresh one does not', () => {
    expect(toEvidence({ id: 'test:T1', kind: 'test', fresh: false, kept })?.kept).toEqual({ why: 'only the docs changed.', commit: '1a2b3c4d5e6f' })
    expect(toEvidence({ id: 'test:T1', kind: 'test', fresh: true, kept })).not.toHaveProperty('kept')
  })
  it('a pass that kept some says so in its line', () => {
    expect(testedLine({ cases: 3, again: true, pass: 3, fail: 0, untestable: 0, needs_you: 0, kept: 56 }))
      .toBe("Tested 3 cases again: 3 passed; 56 others kept from earlier, as the changes don't reach them")
    expect(testedLine({ cases: 1, again: true, pass: 0, fail: 1, untestable: 0, needs_you: 0, kept: 1 }))
      .toBe("Tested 1 case again: 1 failed; 1 other kept from earlier, as the changes don't reach it")
  })
})
