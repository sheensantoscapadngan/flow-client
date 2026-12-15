import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { autoProveOf, autoProveSays, autoSoonTitle, proofRun, rowRun, rowSlot, runLine, type AutoProve } from '@shared/autoprove'
import { nextView } from '@shared/stages'
import type { TestRow } from '@shared/tests'
import type { TaskStatus } from '@shared/types'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))
const auto = (state: string, over: Partial<AutoProve> = {}): AutoProve =>
  ({ state, settle: 1800, changed: '2026-12-14T09:42:00', due: '2026-12-14T10:12:00', behaviours: ['A1', 'A3', 'A4'], scenarios: ['T1'], doing: [], ...over }) as AutoProve
// "Empty name, v1" (T1) shows A1, A3 and A4; T2 shows A2 alone.
const rows = [{ id: 'A1', scenarios: ['T1'] }, { id: 'A2', scenarios: ['T2'] }, { id: 'A3', scenarios: ['T1'] }, { id: 'A4', scenarios: ['T1', 'T3'] }]
const test = (id: string, result: TestRow['result'], why: string | null = null, fresh = true) => ({ id, result, why, fresh }) as TestRow

describe('a test run on the Evidence rows', () => {
  it('spins on the row clicked alone; the rows the same test proves say the run rechecks them', () => {
    // The bug: Prove it on A1 reran T1, and every row T1 proves showed "Testing it again…".
    const run = proofRun(null, { ids: ['T1'], behaviour: 'A1' }, null)
    expect(rows.map((r) => rowRun(run, r.id, r.scenarios))).toEqual(['clicked', null, 'also', 'also'])
    // No line at the top for a click: its row says it.
    expect(runLine(run, rows)).toBeNull()
    // Once the engine reports the run, the same.
    const seen = proofRun({ only: ['T1'], progress: {} }, { ids: ['T1'], behaviour: 'A1' }, null)
    expect(rowRun(seen, 'A3', ['T1'])).toBe('also')
  })

  it('says a whole pass once at the top, with how far it got, and spins on no row', () => {
    const run = proofRun({ only: null, progress: { T1: 'pass' } }, { ids: null, behaviour: null }, null)
    expect(rows.map((r) => rowRun(run, r.id, r.scenarios))).toEqual([null, null, null, null])
    // A1 and A3 are done (T1 reported); A4 waits on T3 too.
    expect(runLine(run, rows)).toBe('Testing all behaviours again (2 of 4 done).')
    // A run from elsewhere (By test, a terminal) of some scenarios: how many behaviours it rechecks.
    expect(runLine(proofRun({ only: ['T2'], progress: {} }, null, null), rows)).toBe('Testing 1 behaviour again (0 of 1 done).')
  })

  it("says Flow's own run at the top, and on the rows it set out to prove", () => {
    const a = auto('testing', { behaviours: ['A1', 'A3'] })
    const run = proofRun({ only: ['T1'], progress: { T1: 'running' } }, null, a)
    expect(rows.map((r) => rowRun(run, r.id, r.scenarios))).toEqual(['auto', null, 'auto', 'also'])
    expect(runLine(run, rows)).toBe("Flow is testing 2 behaviours that aren't proven yet (0 of 2 done).")
    expect(runLine(proofRun({ only: ['T1'], progress: { T1: 'pass' } }, null, a), rows)).toBe("Flow is testing 2 behaviours that aren't proven yet (2 of 2 done).")
    // A plain pass for a behaviour with no scenario yet: no count to give.
    expect(runLine(proofRun({ only: null, progress: {} }, null, auto('testing', { behaviours: ['A9'], scenarios: null })), rows))
      .toBe("Flow is testing 1 behaviour that isn't proven yet.")
  })

  it('has no run when nothing tests the card', () => {
    expect(proofRun(null, null, null)).toBeNull()
    expect(proofRun(null, null, auto('waiting'))).toBeNull()
    expect(rowRun(null, 'A1', ['T1'])).toBeNull()
  })
})

describe("what a row offers where Prove it was", () => {
  const base = { id: 'A1', state: 'unproven' as const, scenarios: ['T1'], tests: [] as TestRow[], rerun: true, auto: auto('waiting') }

  it('offers nothing where Flow tests it by itself, and says nothing of when (design.md section 30)', () => {
    expect(rowSlot(base)).toEqual({ kind: 'auto' })
    expect(rowSlot({ ...base, auto: auto('held') })).toEqual({ kind: 'auto' })
    expect(rowSlot({ ...base, auto: auto('due') })).toEqual({ kind: 'auto' })
    // Its chip's tooltip is the one place it is said, with no window and no countdown.
    expect(autoSoonTitle('unproven')).toBe('Nothing proves this yet. Flow tests it by itself.')
    expect(autoSoonTitle('stale')).not.toMatch(/quiet|minute|\bin \d/)
  })

  it("hands a test Flow couldn't run to the person, in plain words, and Needs you for a step only the person can do", () => {
    // Never a dead end (2026-12-14): the person tries it, or Flow has another go (Try again, beside it).
    const tried = auto('tried')
    expect(rowSlot({ ...base, tests: [test('T1', 'untestable', 'The export email goes to a real inbox.')], auto: tried }))
      .toEqual({ kind: 'try-it', text: 'Needs you to try it: Flow can’t reach a real inbox to read the email.' })
    // The card the user met: no code, file path or dev-server talk on the row; the note stays whole behind Details.
    const real = 'Signed-out v2 routes are v1-only for everyone (LEGACY_ONLY_ROUTES in web/src/routes/legacy.ts), and preview mode returns before the API call… the slot\'s Vite dev server was cold-compiling the v2 graph (nginx 504s).'
    const slot = rowSlot({ ...base, tests: [test('T1', 'untestable', real)], auto: tried })
    expect(slot).toEqual({ kind: 'try-it', text: 'Needs you to try it: signed-out v2 routes are v1-only for everyone, and preview mode returns before the API call.' })
    expect(JSON.stringify(slot)).not.toMatch(/couldn't test|LEGACY_ONLY|\.ts\b|Vite|nginx|504|compil/)
    expect(rowSlot({ ...base, tests: [test('T1', 'untestable', 'flow stack reset failed: ECONNREFUSED on port 5173')], auto: tried }))
      .toEqual({ kind: 'try-it', text: 'Needs you to try it: Flow had no way to run it here.' })
    // Flow is about to test it again by itself: nothing asked yet.
    expect(rowSlot({ ...base, tests: [test('T1', 'untestable', 'x')] })).toEqual({ kind: 'auto' })
    // The person chose to leave it untested: not asked again.
    expect(rowSlot({ ...base, tests: [{ ...test('T1', 'untestable', 'x'), by: 'you' }], auto: tried })).toEqual({ kind: 'retry' })
    // Why Flow couldn't, in one plain line, never Flow's own working notes.
    expect(rowSlot({ ...base, tests: [test('T1', 'needs-you', 'Sign in with the emailed code')] }))
      .toEqual({ kind: 'needs-you', text: 'Needs you: Flow can’t reach a real inbox to read the email.' })
    expect(rowSlot({ ...base, tests: [test('T1', 'needs-you', 'Enter the code sent to your phone.')] }))
      .toEqual({ kind: 'needs-you', text: 'Needs you: this needs a code from your phone.' })
    // A step Flow does itself is not the person's: the row says when Flow tests it.
    const reset = test('T1', 'needs-you', 'The slot was set up by pass 1; to rerun it for real, run flow stack reset, then sign up.')
    expect(rowSlot({ ...base, tests: [reset], auto: auto('due', { doing: ['T1'] }) })).toEqual({ kind: 'auto' })
    // Tried by Flow on this code and still waiting: the person's now, and it says so.
    expect(rowSlot({ ...base, tests: [reset], auto: auto('tried') }))
      .toEqual({ kind: 'needs-you', text: 'Needs you: Flow tried this step itself and couldn’t finish it.' })
    // A result from older code does not speak for this code.
    expect(rowSlot({ ...base, tests: [test('T1', 'untestable', 'x', false)] })?.kind).toBe('auto')
  })

  it('keeps Try again only where Flow already tried, and Prove it where Flow does not prove by itself', () => {
    expect(rowSlot({ ...base, state: 'fails' })).toEqual({ kind: 'retry' })
    expect(rowSlot({ ...base, auto: auto('tried') })).toEqual({ kind: 'retry' })
    expect(rowSlot({ ...base, auto: auto('idle', { behaviours: [] }) })).toEqual({ kind: 'retry' })
    // An older engine, a review card: the button as before.
    expect(rowSlot({ ...base, auto: null })).toEqual({ kind: 'prove' })
    expect(rowSlot({ ...base, state: 'proven' })).toBeNull()
    // Only a code check to redo: Check again's, not a test's.
    expect(rowSlot({ ...base, rerun: false })).toBeNull()
  })
})

describe("the service's test.auto and the Next panel", () => {
  it('reads test.auto, and nothing where Flow does not prove by itself', () => {
    expect(autoProveOf({ test: { auto: { state: 'waiting', settle: 60, changed: null, due: null, behaviours: ['A1'], scenarios: null } } }))
      .toEqual({ state: 'waiting', settle: 60, changed: null, due: null, behaviours: ['A1'], scenarios: null, doing: [] })
    expect(autoProveOf({ test: { auto: { state: 'testing', behaviours: ['A1'], scenarios: ['T1'], doing: ['T1'] } } })?.doing).toEqual(['T1'])
    expect(autoProveOf({ test: { auto: { state: 'later' } } })).toBeNull()
    expect(autoProveOf({ test: {} })).toBeNull()
    expect(autoProveOf({})).toBeNull()
  })

  it('says what Flow is testing while it tests, and nothing about what it will do later', () => {
    expect(autoProveSays(auto('testing'))).toBe("Flow is testing 3 behaviours that aren't proven yet.")
    expect(autoProveSays(auto('waiting'))).toBeNull()
    expect(autoProveSays(auto('held'))).toBeNull()
    expect(autoProveSays(auto('tried'))).toBeNull()
  })

  it('while Flow tests by itself: what it tests, and nothing needed from you', () => {
    const s = { ...status('6-ready-to-test'), running: [{ lock: 'run', command: 'test', pid: 4 }], next: { action: 'finish', why: '', state: 'running' } } as TaskStatus
    const v = nextView(s, { canStop: true, autoProve: auto('testing') })
    expect(v.state).toBe('running')
    expect(v.says).toBe("Flow is testing 3 behaviours that aren't proven yet. Nothing needed from you.")
    expect(v.primary).toBeNull()
  })

  it('never asks the person to prove what Flow tests by itself', () => {
    const s = status('6-ready-to-test')
    const unproven = [{ id: 'A1', title: 'Export', why: null, fails: false }]
    expect(nextView(s, { canProve: true, unproven }).secondary).toMatchObject({ kind: 'prove' })
    const v = nextView(s, { canProve: true, unproven, autoProve: auto('waiting') })
    expect(v.secondary).toBeNull()
    expect(v.primary?.kind).not.toBe('prove')
    // No note about what Flow will do later, and no "isn't proven" note either: nothing is asked of the person.
    expect(v.notes.map((n) => n.text).join(' ')).not.toMatch(/proven|quiet|Flow tests/)
  })
})
