import { describe, expect, it } from 'vitest'
import { cannotRun, drafts, failedIds, mockLine, msLabel, testedLine, testedSeqs, testRows, testsLine, withTested } from '../../src/shared/tests'
import type { FlowEvent, TaskStatus } from '../../src/shared/types'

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

describe('Activity', () => {
  const events = [
    { seq: 4, at: '', type: 'stage', stage: 'test', status: 'done', was: 'running', tested: { cases: 8, pass: 7, fail: 0, untestable: 1, needs_you: 0 } },
    { seq: 5, at: '', type: 'stage', stage: 'test', status: 'done', was: 'running' },
    { seq: 6, at: '', type: 'stage', stage: 'build', status: 'done', was: 'running' }
  ] as FlowEvent[]

  it("says what each pass ran instead of 'End-to-end test done', and those rows open the list", () => {
    const items = [{ seq: 4, text: 'End-to-end test done' }, { seq: 5, text: 'End-to-end test done' }, { seq: 6, text: 'Built' }]
    expect(withTested(items, events).map((i) => i.text)).toEqual(["Tested 8 cases: 7 passed, 1 couldn't be tested", 'End-to-end test done', 'Built'])
    expect([...testedSeqs(events)]).toEqual([4])
  })
})
