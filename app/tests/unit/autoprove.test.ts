import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { proofRun, rowRun, rowSlot, runLine } from '@shared/autoprove'
import { nextView } from '@shared/stages'
import type { TestRow } from '@shared/tests'
import type { TaskStatus } from '@shared/types'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))
// "Empty name, v1" (T1) shows A1, A3 and A4; T2 shows A2 alone.
const rows = [{ id: 'A1', scenarios: ['T1'] }, { id: 'A2', scenarios: ['T2'] }, { id: 'A3', scenarios: ['T1'] }, { id: 'A4', scenarios: ['T1', 'T3'] }]
const test = (id: string, result: TestRow['result'], why: string | null = null, fresh = true) => ({ id, result, why, fresh }) as TestRow

describe('a test run on the Evidence rows', () => {
  it('spins on the row clicked alone; the rows the same test proves say the run rechecks them', () => {
    // The bug: Prove it on A1 reran T1, and every row T1 proves showed "Testing it again…".
    const run = proofRun(null, { ids: ['T1'], behaviour: 'A1' })
    expect(rows.map((r) => rowRun(run, r.id, r.scenarios))).toEqual(['clicked', null, 'also', 'also'])
    // No line at the top for a click: its row says it.
    expect(runLine(run, rows)).toBeNull()
    // Once the engine reports the run, the same.
    const seen = proofRun({ only: ['T1'], progress: {} }, { ids: ['T1'], behaviour: 'A1' })
    expect(rowRun(seen, 'A3', ['T1'])).toBe('also')
  })

  it('says a whole pass once at the top, with how far it got, and spins on no row', () => {
    const run = proofRun({ only: null, progress: { T1: 'pass' } }, { ids: null, behaviour: null })
    expect(rows.map((r) => rowRun(run, r.id, r.scenarios))).toEqual([null, null, null, null])
    // A1 and A3 are done (T1 reported); A4 waits on T3 too.
    expect(runLine(run, rows)).toBe('Testing all behaviours again (2 of 4 done).')
    // A run from elsewhere (By test, a terminal) of some scenarios: how many behaviours it rechecks.
    expect(runLine(proofRun({ only: ['T2'], progress: {} }, null), rows)).toBe('Testing 1 behaviour again (0 of 1 done).')
  })

  it('has no run when nothing tests the card', () => {
    expect(proofRun(null, null)).toBeNull()
    expect(rowRun(null, 'A1', ['T1'])).toBeNull()
  })
})

describe('what a row offers', () => {
  const base = { state: 'unproven' as const, scenarios: ['T1'], tests: [] as TestRow[], rerun: true }

  it('offers Test again on a row whose test ran on older code: Flow never tests it again by itself', () => {
    expect(rowSlot({ ...base, state: 'stale', tests: [test('T1', 'pass', null, false)] })).toEqual({ kind: 'prove' })
    expect(rowSlot(base)).toEqual({ kind: 'prove' })
    expect(rowSlot({ ...base, state: 'fails' })).toEqual({ kind: 'prove' })
    // A result from older code does not speak for this code: Test again, not Needs you.
    expect(rowSlot({ ...base, state: 'stale', tests: [test('T1', 'untestable', 'x', false)] })).toEqual({ kind: 'prove' })
  })

  it("hands a test Flow couldn't run to the person, in plain words, and Needs you for a step only the person can do", () => {
    // Never a dead end (2026-12-14): the person tries it, or Flow has another go (Try again, beside it).
    expect(rowSlot({ ...base, tests: [test('T1', 'untestable', 'The export email goes to a real inbox.')] }))
      .toEqual({ kind: 'try-it', text: 'Needs you to try it: Flow can’t reach a real inbox to read the email.' })
    // No code, file path or dev-server talk on the row; the note stays whole behind Details.
    const real = 'Signed-out v2 routes are v1-only for everyone (LEGACY_ONLY_ROUTES in web/src/routes/legacy.ts), and preview mode returns before the API call… the slot\'s Vite dev server was cold-compiling the v2 graph (nginx 504s).'
    const slot = rowSlot({ ...base, tests: [test('T1', 'untestable', real)] })
    expect(slot).toEqual({ kind: 'try-it', text: 'Needs you to try it: signed-out v2 routes are v1-only for everyone, and preview mode returns before the API call.' })
    expect(JSON.stringify(slot)).not.toMatch(/couldn't test|LEGACY_ONLY|\.ts\b|Vite|nginx|504|compil/)
    expect(rowSlot({ ...base, tests: [test('T1', 'untestable', 'flow stack reset failed: ECONNREFUSED on port 5173')] }))
      .toEqual({ kind: 'try-it', text: 'Needs you to try it: Flow had no way to run it here.' })
    // The person chose to leave it untested: not asked again.
    expect(rowSlot({ ...base, tests: [{ ...test('T1', 'untestable', 'x'), by: 'you' }] })).toEqual({ kind: 'prove' })
    // Why Flow couldn't, in one plain line, never Flow's own working notes.
    expect(rowSlot({ ...base, tests: [test('T1', 'needs-you', 'Sign in with the emailed code')] }))
      .toEqual({ kind: 'needs-you', text: 'Needs you: Flow can’t reach a real inbox to read the email.' })
    expect(rowSlot({ ...base, tests: [test('T1', 'needs-you', 'Enter the code sent to your phone.')] }))
      .toEqual({ kind: 'needs-you', text: 'Needs you: this needs a code from your phone.' })
    // A step Flow can do itself is the person's to hand over (Let Flow do it): Flow does not do it unasked.
    const reset = test('T1', 'needs-you', 'The slot was set up by pass 1; to rerun it for real, run flow stack reset, then sign up.')
    expect(rowSlot({ ...base, tests: [reset] })).toEqual({ kind: 'needs-you', text: 'Needs you: Flow can do this step itself.' })
  })

  it('offers nothing where nothing is left to do', () => {
    expect(rowSlot({ ...base, state: 'proven' })).toBeNull()
    // Only a code check to redo: Check again's, not a test's.
    expect(rowSlot({ ...base, rerun: false })).toBeNull()
  })
})

describe('the Next panel', () => {
  it('offers Prove it for what is not proven, and says so', () => {
    const s = status('6-ready-to-test')
    const unproven = [{ id: 'A1', title: 'Export', why: null, fails: false }]
    expect(nextView(s, { canProve: true, unproven }).secondary).toMatchObject({ kind: 'prove' })
    expect(nextView(s, { canProve: true, unproven }).notes.map((n) => n.text).join(' ')).not.toMatch(/by itself|Flow tests/)
  })
})
