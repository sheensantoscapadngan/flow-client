// A Behaviour row's out-of-date proof said once (lib/flowrecord.py older_code), "Retesting now" while a run tests it
// again, and a decision conflict settled by a newer decision (lib/flowrecord.py settled_conflicts).
import { describe, expect, it } from 'vitest'
import { proofRun, rowTesting } from '@shared/autoprove'
import { conflictLine, decisionsModel, olderCode, settledLine, toRecord } from '@shared/record'

describe('a row whose proof ran on older code', () => {
  it('says it in one line, each piece once, from an older engine’s sentence per piece too', () => {
    const one = 'The test “Export members” is out of date: the code changed after it ran.'
    const many = ['The test “Export members” holds.', ...[1, 2, 3, 1, 2].map((i) => `The test “Export ${i}” is out of date: the code changed after it ran.`)].join(' ')
    expect(olderCode(many)).toBe('The test “Export members” holds. 3 checks ran on older code.')
    expect(olderCode(one)).toBe(one)
    expect(olderCode('8 checks ran on older code.')).toBe('8 checks ran on older code.')
    // As the record reads it.
    const r = toRecord({ behaviours: [{ id: 'A1', statement: 'Admins export members', status: 'built', why_not: many, why_not_refs: ['test:T1'] }] })!
    expect(r.behaviours[0].whyNot?.text).toBe('The test “Export members” holds. 3 checks ran on older code.')
  })

  it('is being retested while a run has one of its tests still to report', () => {
    expect(rowTesting(null, 'A1', ['T1'])).toBe(false)
    // A whole pass, T1 not reported yet: retesting; reported: no longer.
    expect(rowTesting(proofRun({ only: null, progress: {} }, null, null), 'A1', ['T1'])).toBe(true)
    expect(rowTesting(proofRun({ only: null, progress: { T1: 'pass' } }, null, null), 'A1', ['T1'])).toBe(false)
    // A run of other tests does not retest it; a click on its own Prove it does.
    expect(rowTesting(proofRun({ only: ['T2'], progress: {} }, null, null), 'A1', ['T1'])).toBe(false)
    expect(rowTesting(proofRun(null, { ids: ['T1'], behaviour: 'A1' }, null), 'A1', ['T1'])).toBe(true)
  })
})

describe('a conflict a newer decision settles', () => {
  // A risk answered "Fix it first" went against a deviation; a newer decision answered the same question the other way
  // and took its place (the engine marks the risk's answer superseded and says what it settled).
  const r = toRecord({
    decisions: [
      { id: 'deviation:1', question: 'Kept empty exports as files', chosen: 'deviated', status: 'current', source: 'deviation', about: [] },
      { id: 'rec:1', question: 'Risk: an empty export reads as an error', chosen: 'Fix it first', options: ['Fix it first', 'Accept it'], status: 'superseded',
        superseded_by: 'rec:2', source: 'recorded', conflicts: ['deviation:1'], at: '2026-12-17T09:00:00' },
      { id: 'rec:2', question: 'Should an empty export show an error?', chosen: 'No, it shows an empty file', status: 'current', source: 'recorded',
        supersedes: 'rec:1', settled: [{ decision: 'rec:1', with: 'deviation:1' }], at: '2026-12-18T09:00:00' }
    ]
  })!

  it('leaves no conflict standing, and the newer decision says it settled it', () => {
    const m = decisionsModel(r)
    expect(m.current.flatMap((e) => e.conflicts)).toEqual([])
    const newer = m.current.find((e) => e.d.id === 'rec:2')!
    expect(newer.was.map((d) => d.id)).toEqual(['rec:1'])
    expect(newer.settles.map(settledLine)).toEqual(['Settles a conflict: it replaces ‘Fix it first’, which went against ‘Kept empty exports as files’.'])
  })

  it('drops a conflict whose other side a newer decision replaced, even with no supersedes link back', () => {
    const other = toRecord({
      decisions: [
        { id: 'rec:1', question: 'Empty export?', chosen: 'An error', status: 'current', source: 'recorded', conflicts: ['deviation:1'] },
        { id: 'deviation:1', question: 'Kept empty exports as files', chosen: 'deviated', status: 'superseded', superseded_by: 'rec:3', source: 'deviation' },
        { id: 'rec:3', question: 'Keep empty exports?', chosen: 'No', status: 'current', source: 'recorded', supersedes: 'plan:Q1' }
      ]
    })!
    expect(decisionsModel(other).current.find((e) => e.d.id === 'rec:1')!.conflicts).toEqual([])
  })

  it('names a deviation by what it did, never “deviated”', () => {
    const d = toRecord({ decisions: [{ id: 'deviation:1', question: 'Kept empty exports as files', chosen: 'deviated', status: 'current', source: 'deviation' }] })!.decisions[0]
    expect(conflictLine(d)).toBe('Conflicts with ‘Kept empty exports as files’')
  })
})
