// What a test run going on shows on the Evidence list, and what each behaviour's row offers when none is. A test runs
// only when the person asks for it (design.md section 18): Flow never starts one by itself, so a behaviour whose test
// ran on older code says Out of date, with Test again. A click on Test again spins on that row alone: the other rows
// the same test proves say quietly that this run rechecks them too, and a whole pass is one line at the top of the
// list, never a spinner on every row. Where Flow could not prove a behaviour, the row says what the person can do
// instead: a test Flow couldn't run is theirs to try (Your step), with Try again for Flow to have another go, never a
// dead end.
import { blockerOf, triedBlocker } from './step'
import type { TestRow } from './tests'
import { active, toWorking } from './progress'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

// ------------------------------------------------------------------------------------------------ the run going on

/** A test run going on, as the Evidence rows see it. */
export interface ProofRun {
  /** The scenarios it runs; null for a whole pass. */
  only: string[] | null
  /** The behaviour whose Test again (or Try again) started it here. */
  clicked: string | null
  /** The results each scenario has so far. */
  progress: Record<string, string>
}

interface TestRunView { only: string[] | null; progress: Record<string, string> }

/**
 * The run going on: one started here (`local`: the scenarios it asked for and the behaviour clicked, before and while
 * the engine reports it), or one the engine reports from elsewhere (a terminal, By test, Test everything again). Null
 * when nothing tests the card.
 */
export function proofRun(running: TestRunView | null | undefined, local: { ids: string[] | null; behaviour: string | null } | null,
  working?: unknown): ProofRun | null {
  const progress = thisPass(running?.progress ?? {}, working)
  if (local) return { only: running ? running.only : local.ids, clicked: local.behaviour, progress }
  if (running) return { only: running.only, clicked: null, progress }
  return null
}

/** What a behaviour's row shows of the run: `clicked` (its own Test again, a spinner), `also` (the run reruns a test it
 * rests on, quietly), or null (a whole pass, said once at the top; or not in it). */
export type RowRun = 'clicked' | 'also' | null

export function rowRun(run: ProofRun | null, behaviour: string, scenarios: string[]): RowRun {
  if (!run) return null
  if (run.clicked === behaviour) return 'clicked'
  if (!run.only) return null
  return scenarios.some((id) => run.only!.includes(id)) ? 'also' : null
}

const RESULTS = new Set(['pass', 'fail', 'needs-you', 'untestable'])

/**
 * The results this pass has so far. The test file's progress can still hold an earlier pass's results while a new one
 * sets up (a retest reuses it), which read as "4 of 4 done" before anything ran; the step's own progress (status
 * `working`, its scenarios) says what this pass has: nothing while it sets up, then each scenario's result as it comes
 * in, "running" for the one it tries. Without it (an older engine, a pass not under a command's progress), the file's.
 */
export function thisPass(progress: Record<string, string>, working: unknown): Record<string, string> {
  const w = toWorking(working)
  const d = w && active(w) ? w.detail : null
  if (!d || d.unit !== 'scenarios') return progress
  if (d.now === 'setup') return {}
  return Object.fromEntries(d.items.flatMap((i) => (RESULTS.has(i.state) ? [[i.id, i.state]] : i.state === 'trying' ? [[i.id, 'running']] : [])))
}

/** Whether a behaviour's scenarios in the run have all reported. */
const finished = (run: ProofRun, ids: string[]) => ids.every((id) => typeof run.progress[id] === 'string' && run.progress[id] !== 'running')

/** Whether a run going on tests this behaviour again now: its own click, or a run with one of its tests still to
 * report (a whole pass included). A Behaviour row says "Retesting now" after its out-of-date line. */
export function rowTesting(run: ProofRun | null, behaviour: string, scenarios: string[]): boolean {
  if (!run) return false
  if (rowRun(run, behaviour, scenarios) === 'clicked') return true
  const mine = run.only ? scenarios.filter((id) => run.only!.includes(id)) : scenarios
  return mine.length > 0 && !finished(run, mine)
}

/**
 * The one line at the top of the list while a run goes on that was not a click on one row: "Testing all behaviours
 * again (3 of 7 done)", "Testing 2 behaviours again (1 of 2 done)". Null for a click (its row says it) or with no run.
 */
export function runLine(run: ProofRun | null, rows: { id: string; scenarios: string[] }[]): string | null {
  if (!run || run.clicked) return null
  const inRun = (r: { scenarios: string[] }) => (run.only ? r.scenarios.filter((id) => run.only!.includes(id)) : r.scenarios)
  const counted = rows.filter((r) => inRun(r).length > 0)
  const done = counted.filter((r) => finished(run, inRun(r))).length
  const count = counted.length ? ` (${done} of ${counted.length} done)` : ''
  if (!run.only) return `Testing all behaviours again${count}.`
  return counted.length ? `Testing ${plural(counted.length, 'behaviour')} again${count}.` : 'Testing again.'
}

// ------------------------------------------------------------------------------------------------ the row's slot

/** What a behaviour's row offers when no run is going on. */
export type RowSlot =
  /** A step only the person can do: it opens Your step. */
  | { kind: 'needs-you'; text: string }
  /** Flow ran its test and could not: the person tries it (it opens Your step), or Flow tries again (Try again). */
  | { kind: 'try-it'; text: string }
  /** Test again (or Prove it, where nothing was tested yet): the person's click is what runs it. */
  | { kind: 'prove' }

const lowerFirst = (s: string) => s.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())
const sentence = (s: string) => s.trim().replace(/[.\s]+$/, '')

/**
 * The row's slot. `state` is the behaviour's evidence state; `scenarios` the tests that show it, with `tests` the card's
 * test rows (shared/tests.ts testRows); `rerun` whether a test can show it at all (its out of date proof is not only a
 * code check or CI). Null when there is nothing to offer (proven, or only a code check to redo).
 */
export function rowSlot(o: { state: 'proven' | 'stale' | 'fails' | 'unproven'; scenarios: string[]; tests: TestRow[]; rerun: boolean }): RowSlot | null {
  if (o.state === 'proven') return null
  const mine = o.tests.filter((t) => o.scenarios.includes(t.id) && t.fresh)
  // A step only the person can do says why Flow couldn't, in one plain line (shared/step.ts), never Flow's own
  // working notes.
  const step = mine.find((t) => t.result === 'needs-you')
  if (step) {
    const why = sentence(blockerOf(step.why).why)
    return { kind: 'needs-you', text: `Needs you: ${/^Flow\b/.test(why) ? why : lowerFirst(why)}.` }
  }
  // A test Flow couldn't run is the person's to try, in one plain line of why (shared/step.ts), its note behind Your
  // step's Details; unless the person chose to leave it untested.
  const tried = mine.find((t) => t.result === 'untestable' && t.by !== 'you')
  if (tried) {
    const why = sentence(triedBlocker(tried.why).why)
    return { kind: 'try-it', text: `Needs you to try it: ${/^Flow\b/.test(why) ? why : lowerFirst(why)}.` }
  }
  if (o.state !== 'fails' && !o.rerun) return null
  return { kind: 'prove' }
}
