import { describe, expect, it } from 'vitest'
import { addedChecks, testRows } from '../../src/shared/tests'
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
  })

  it('no test view, no rows', () => {
    expect(testRows(null)).toEqual([])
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
  })
  it('a failure the person accepted says so, and is not one of the failed ones to run again', () => {
    const rows = testRows(view({ scenarios: [
      { id: 'T1', name: 'Sign in', result: 'fail', accepted: 'drop', screenshots: [], video: null },
      { id: 'T2', name: 'Order total', result: 'fail', screenshots: [], video: null },
      { id: 'T3', name: 'Refund', result: 'pass', accepted: 'note', screenshots: [], video: null }
    ], added: { scenarios: [], checks: [] } }))
    expect(rows.map((r) => r.accepted)).toEqual(['drop', null, null])
  })
  it('the evidence of a kept test says it is from an earlier commit, and a fresh one does not', () => {
    expect(toEvidence({ id: 'test:T1', kind: 'test', fresh: false, kept })?.kept).toEqual({ why: 'only the docs changed.', commit: '1a2b3c4d5e6f' })
    expect(toEvidence({ id: 'test:T1', kind: 'test', fresh: true, kept })).not.toHaveProperty('kept')
  })
})

describe('a check the person added, once a run reported it', () => {
  const kept = { id: 'T1+1', of: 'T1', what: 'No request is sent', status: 'kept' as const }
  const draft = { id: 'T1+2', of: 'T1', what: 'The total shows', status: 'draft' as const }
  const test = (checks: { what: string; added?: string; result?: string }[]) =>
    ({ scenarios: [{ id: 'T1', checks }], added: { scenarios: [], checks: [kept, draft] } }) as unknown as TaskStatus['test']

  it('is reported when the run copied its id back, whatever words the run used', () => {
    const t = test([{ what: 'The form sent nothing to /orders/42', added: 'T1+1', result: 'pass' }])
    expect(addedChecks(t, 'T1')).toEqual({ drafts: [draft], kept: [] })
  })

  it('is reported in the same words from a run that did not copy the id, and waits otherwise', () => {
    expect(addedChecks(test([{ what: '  no request  is sent ', result: 'pass' }]), 'T1').kept).toEqual([])
    expect(addedChecks(test([{ what: 'Nothing was sent to the server', result: 'pass' }]), 'T1').kept).toEqual([kept])
    expect(addedChecks(test([{ what: 'The total shows', added: 'T1+9' }]), 'T1').kept).toEqual([kept])
    expect(addedChecks(test([]), 'T2')).toEqual({ drafts: [], kept: [] })
  })
})
