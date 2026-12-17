// A card's end-to-end tests as a person reads them (design.md section 19, Evidence "By test"): each scenario in one
// line - its name, Passed / Failed / Couldn't be tested and why, when it ran - opening to its steps, its checks each
// with a result, its video and screenshots, the requests it made to mocks, its timings, and what it proves. The cases
// the person added in plain words (status test.added, lib/flowscenarios.py) sit among them, marked "Added by you",
// and the tests Flow wrote itself to show a behaviour working, kept in the same file, "Written by Flow" (`added_by`);
// a case not run yet says so. Activity's line for a pass ("Tested 8 cases: 7 passed, 1 couldn't be tested")
// comes from here too.
import type { Scenario, TaskStatus } from './types'

export interface ScenarioCheck {
  what: string
  result?: string
  actual?: string
}

/** A request the scenario made to one of the slot's mocks (`flow stack mocks`). */
export interface ScenarioMock {
  service?: string
  method?: string
  path?: string
  status?: number
}

/** A case the person added (H1), or a check they added to a scenario (T2+1, with `of` and `what`). */
export interface AddedCase {
  id: string
  status: 'draft' | 'kept'
  name?: string
  via?: string
  steps?: string[]
  checks?: { what: string }[]
  proves?: string[]
  decisions?: string[]
  /** The person's own words. */
  asked?: string
  corrections?: string[]
  created?: string
  kept?: string
  of?: string
  what?: string
  /** Who added it: the person ("you"), or Flow writing a test itself to show a behaviour working ("flow"). An older
   * Flow leaves it out: the person's. */
  added_by?: 'you' | 'flow'
}

export interface AddedCases {
  scenarios: AddedCase[]
  checks: AddedCase[]
}

/** A pass running now: the scenarios it runs (null: all) and the results its progress file has so far. */
export interface TestRun {
  only: string[] | null
  progress: Record<string, string>
  /** The behaviours a `flow test --show` is showing working, from while it writes their tests. */
  show?: string[] | null
}

/** What one pass ran, on its stage event (bin/flow tested_counts). */
export interface TestedCounts {
  cases: number
  again?: boolean
  pass: number
  fail: number
  untestable: number
  needs_you: number
  /** A pass that reran only what the changes could affect: how many results it kept from earlier passes. */
  kept?: number
}

/** A result kept from an earlier pass by one that reran only what the changes could affect (bin/flow test_view):
 * why the changes don't reach it, and the commit it ran on. */
export interface KeptResult {
  why: string | null
  commit: string | null
}

/** A kept result in a line: "Not tested again: only the docs changed · ran on commit 1a2b3c4". */
export function keptLine(k: KeptResult): string {
  return [`Not tested again${k.why ? `: ${k.why.replace(/[.\s]+$/, '')}` : ''}`, k.commit ? `ran on commit ${k.commit.slice(0, 7)}` : 'ran on an earlier commit'].join(' · ')
}

/** What a test's line adds when its result is from older code: " · out of date", or, kept by a pass that reran only
 * what the changes could affect, " · not tested again: … · ran on commit 1a2b3c4". Empty while fresh or running. */
export function staleNote(r: Pick<TestRow, 'fresh' | 'kept' | 'result'>): string {
  if (r.fresh || r.result === 'running') return ''
  return r.kept ? ` · ${keptLine(r.kept).replace(/^./, (c) => c.toLowerCase())}` : ' · out of date'
}

export type CaseOp = { op: 'draft'; words: string; check_of?: string; correct?: string } | { op: 'keep' | 'remove'; id: string }
export interface CaseResult {
  draft?: AddedCase
  kept?: AddedCase
  removed?: AddedCase
}

export type TestResult = 'pass' | 'fail' | 'untestable' | 'needs-you' | 'not-run' | 'running'

export const RESULT_LABEL: Record<TestResult, string> = {
  pass: 'Passed',
  fail: 'Failed',
  untestable: "Couldn't be tested",
  'needs-you': 'Needs a step from you',
  'not-run': 'Not run yet',
  running: 'Running'
}

export interface TestRow {
  id: string
  name: string
  result: TestResult
  /** Why it failed or could not be tested, in a line. */
  why: string | null
  ranAt: string | null
  /** False once the code it ran on changed. */
  fresh: boolean
  /** Kept from an earlier commit by a pass that reran only what the changes could affect (not fresh). */
  kept?: KeptResult | null
  /** Kept on the card in scenarios.added.json (the person can take it off): theirs, or one Flow wrote itself. */
  added: boolean
  /** Who added it ("you", or "flow" for a test Flow wrote itself to show a behaviour working); null for the pass's own. */
  addedBy: 'you' | 'flow' | null
  /** The person's words it was drafted from (none for Flow's own). */
  asked: string | null
  via: string | null
  did: string | null
  steps: { text: string; ms: number | null }[]
  /** `flow`: a check Flow added itself to show a behaviour on this test. */
  checks: { what: string; result: TestResult; actual: string | null; added: boolean; flow?: boolean }[]
  mocks: ScenarioMock[]
  shots: string[]
  video: string | null
  proves: string[]
  decisions: string[]
  /** "you": the person settled it (`flow test --mark`); on a test Flow couldn't run (`untestable`), they chose to
   * leave it untested, so it is not asked of them again. */
  by?: string | null
}

type TestView = NonNullable<TaskStatus['test']>

const RESULTS = new Set<TestResult>(['pass', 'fail', 'untestable', 'needs-you'])
const asResult = (r: unknown): TestResult => (RESULTS.has(r as TestResult) ? (r as TestResult) : 'not-run')

/** Every scenario of the card, the test pass's first and then the cases added and not run yet, as rows. */
export function testRows(test: TestView | null | undefined): TestRow[] {
  if (!test) return []
  const added = test.added ?? { scenarios: [], checks: [] }
  const kept = added.scenarios.filter((c) => c.status === 'kept')
  const run = test.running ?? null
  const rows = (test.scenarios ?? []).map((sc) => {
    const own = added.scenarios.find((c) => c.id === sc.id)
    return fromScenario(sc, own ? addedBy(own) : sc.added_by === 'flow' ? 'flow' : sc.added_by === 'you' ? 'you' : null, own)
  })
  for (const c of kept) if (!rows.some((r) => r.id === c.id)) rows.push(fromAdded(c))
  for (const r of rows) {
    // The checks the person added to it and kept, not yet reported with it.
    for (const c of added.checks.filter((x) => x.status === 'kept' && x.of === r.id))
      if (!r.checks.some((x) => x.what.toLowerCase() === (c.what ?? '').toLowerCase())) r.checks.push({ what: c.what ?? '', result: 'not-run', actual: null, added: true, ...(addedBy(c) === 'flow' ? { flow: true } : {}) })
    if (run && (!run.only || run.only.includes(r.id))) {
      const so = run.progress[r.id]
      r.result = so ? asResult(so) : 'running'
      if (!so) r.why = null
    }
  }
  return rows
}

/** Who added a case: Flow, when the engine says so; else the person (an older Flow said nothing). */
export const addedBy = (c: AddedCase): 'you' | 'flow' => (c.added_by === 'flow' ? 'flow' : 'you')

/** The chip on a test someone added: "Added by you", or "Written by Flow" on a test Flow wrote itself. */
export const addedLabel = (by: 'you' | 'flow'): string => (by === 'flow' ? 'Written by Flow' : 'Added by you')

function fromScenario(sc: Scenario, by: 'you' | 'flow' | null, own?: AddedCase): TestRow {
  const result = asResult(sc.result)
  const steps = (sc.steps ?? []).map((s) => ({ text: s.name, ms: typeof s.ms === 'number' ? s.ms : null }))
  const checks = (sc.checks ?? []).filter((c) => c && c.what).map((c) => ({ what: c.what, result: asResult(c.result), actual: c.actual ?? null, added: false }))
  return {
    id: sc.id,
    name: sc.name || sc.id,
    result,
    why: result === 'fail' || result === 'untestable' || result === 'needs-you' ? sc.note || sc.actual || null : null,
    ranAt: sc.ran_at ?? null,
    fresh: sc.fresh !== false,
    ...(sc.kept && sc.fresh === false ? { kept: { why: sc.kept.why ?? null, commit: sc.kept.commit ?? null } } : {}),
    added: by !== null,
    addedBy: by,
    // Flow's own test was asked in Flow's words, not the person's.
    asked: by === 'flow' ? null : own?.asked ?? null,
    via: sc.via ?? null,
    did: sc.did ?? null,
    // A scenario with no steps of its own says what was done in one.
    steps: steps.length ? steps : (own?.steps ?? []).map((text) => ({ text, ms: null })),
    // A report from before checks: what it expected is its one check.
    checks: checks.length ? checks : sc.expected ? [{ what: sc.expected, result, actual: sc.actual ?? null, added: false }] : [],
    mocks: sc.mocks ?? [],
    shots: sc.screenshots ?? [],
    video: sc.video ?? null,
    proves: sc.proves ?? own?.proves ?? [],
    decisions: sc.decisions ?? own?.decisions ?? [],
    by: sc.by ?? null
  }
}

function fromAdded(c: AddedCase): TestRow {
  return {
    id: c.id, name: c.name ?? c.id, result: 'not-run', why: null, ranAt: null, fresh: true, added: true, addedBy: addedBy(c),
    asked: addedBy(c) === 'flow' ? null : c.asked ?? null,
    via: c.via ?? null, did: null, steps: (c.steps ?? []).map((text) => ({ text, ms: null })),
    checks: (c.checks ?? []).map((x) => ({ what: x.what, result: 'not-run' as const, actual: null, added: true })),
    mocks: [], shots: [], video: null, proves: c.proves ?? [], decisions: c.decisions ?? []
  }
}

/** The drafts waiting for the person: cases and checks Claude wrote from their words, not kept yet. */
export function drafts(test: TestView | null | undefined): AddedCase[] {
  const a = test?.added
  return a ? [...a.scenarios, ...a.checks].filter((c) => c.status === 'draft') : []
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** "7 passed, 1 couldn't be tested", from counts by result. */
function parts(c: Pick<TestedCounts, 'pass' | 'fail' | 'untestable' | 'needs_you'>): string {
  return [c.pass && `${c.pass} passed`, c.fail && `${c.fail} failed`, c.untestable && `${c.untestable} couldn't be tested`,
    c.needs_you && `${c.needs_you} need${c.needs_you === 1 ? 's' : ''} a step from you`].filter(Boolean).join(', ')
}

/** One pass in Activity: "Tested 8 cases: 7 passed, 1 couldn't be tested"; a rerun, "Tested 1 case again: 1 failed". */
export function testedLine(c: TestedCounts): string {
  const what = `Tested ${plural(c.cases, 'case')}${c.again ? ' again' : ''}`
  const rest = parts(c)
  // A pass that reran only what the changes could affect: the others' results are kept from earlier.
  const kept = c.kept ? `; ${plural(c.kept, 'other')} kept from earlier, as the changes don't reach ${c.kept === 1 ? 'it' : 'them'}` : ''
  return `${rest ? `${what}: ${rest}` : what}${kept}`
}

/** The card's tests now, in a line ("Tested 8 cases: 7 passed, 1 couldn't be tested"), counting the latest result of
 * each; "Not tested yet" before any ran. */
export function testsLine(test: TestView | null | undefined): string {
  const rows = testRows(test).filter((r) => r.result !== 'not-run' && r.result !== 'running')
  if (!rows.length) return 'Not tested yet'
  const n = (r: TestResult) => rows.filter((x) => x.result === r).length
  return testedLine({ cases: rows.length, pass: n('pass'), fail: n('fail'), untestable: n('untestable'), needs_you: n('needs-you') })
}

export const failedIds = (rows: TestRow[]) => rows.filter((r) => r.result === 'fail').map((r) => r.id)

/** "420 ms", "3.6 s". */
export function msLabel(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms)) return null
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`
}

/** "POST /v1/charges · 201", and the mock's name when there is one. */
export function mockLine(m: ScenarioMock): string {
  const req = [m.method, m.path].filter(Boolean).join(' ')
  return [m.service, req, m.status ? String(m.status) : null].filter(Boolean).join(' · ')
}

/** Why the card's tests cannot run here, in plain words; null when they can. */
export function cannotRun(test: TestView | null | undefined, kind: 'build' | 'review'): string | null {
  if (test?.skipped_code === 'no_stack' && !test.suite_only)
    return kind === 'review'
      ? "This PR's app can't run here yet: its repository has no stack set up, so its cases wait until it has one."
      : "This can't run here yet: its repository has no stack set up, so its cases wait until it has one."
  return null
}
