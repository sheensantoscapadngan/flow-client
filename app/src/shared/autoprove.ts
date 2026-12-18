// Behaviours proven by Flow itself (design.md section 18, lib/flowautoprove.py), and what a test run going on shows on
// the Evidence list. A click on Prove it spins on that row alone: the other rows the same test proves say quietly
// that this run rechecks them too, and a whole pass is one line at the top of the list, never a spinner on every row.
// Where Flow could not prove a behaviour, the row says what the person can do instead: a test Flow couldn't run is
// theirs to try (Your step), with Try again for Flow to have another go, never a dead end. Where Flow will test it by
// itself, the row says nothing: its state chip is quiet, with that in its tooltip (design.md section 30).
import { blockerOf, triedBlocker } from './step'
import type { TestRow } from './tests'
import { active, toWorking } from './progress'

export type AutoProveState = 'testing' | 'idle' | 'tried' | 'waiting' | 'held' | 'due'

/** The service's `test.auto`: what Flow tests by itself on this card, and when. */
export interface AutoProve {
  state: AutoProveState
  /** The settle window, in seconds. */
  settle: number
  changed: string | null
  due: string | null
  /** The behaviours it tests (or is testing). */
  behaviours: string[]
  /** The scenarios it reruns; null for a whole pass (one of them has no scenario yet). */
  scenarios: string[] | null
  /** The steps a test left for the person that Flow does itself instead (a slot reset, a throwaway account): they are
   * not asked of the person (shared/step.ts). */
  doing: string[]
}

const STATES: AutoProveState[] = ['testing', 'idle', 'tried', 'waiting', 'held', 'due']
const strs = (x: unknown): string[] => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : [])

/** The card's automatic proof, or null where Flow does not prove the card by itself (a review, an older engine, a card
 * not built yet or with no way to run tests): the rows then keep Prove it. */
export function autoProveOf(s: object): AutoProve | null {
  const t = (s as { test?: unknown }).test
  const a = t && typeof t === 'object' ? (t as { auto?: unknown }).auto : null
  if (!a || typeof a !== 'object') return null
  const o = a as Record<string, unknown>
  if (!STATES.includes(o.state as AutoProveState)) return null
  return {
    state: o.state as AutoProveState,
    settle: typeof o.settle === 'number' && o.settle >= 0 ? o.settle : 1800,
    changed: typeof o.changed === 'string' ? o.changed : null,
    due: typeof o.due === 'string' ? o.due : null,
    behaviours: strs(o.behaviours),
    scenarios: o.scenarios === null ? null : strs(o.scenarios),
    doing: strs(o.doing)
  }
}

/** Flow's own test is still to come for these behaviours. */
export const autoPending = (a: AutoProve | null): boolean => Boolean(a && ['waiting', 'held', 'due'].includes(a.state) && a.behaviours.length)

/** The tooltip of the state chip of a behaviour Flow will test by itself: the chip stays quiet (nothing is asked of the
 * person), and when or how Flow does it is not theirs to follow. */
export const autoSoonTitle = (state: 'stale' | 'unproven'): string =>
  state === 'stale' ? 'The code changed after this was proven. Flow tests it again by itself.' : 'Nothing proves this yet. Flow tests it by itself.'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** What Flow is testing by itself, for the Next panel while it runs: "Flow is testing 3 behaviours that aren't proven
 * yet." Null when it is not testing: what it will do later is not said. */
export function autoProveSays(a: AutoProve | null): string | null {
  if (!a || !a.behaviours.length || a.state !== 'testing') return null
  const n = a.behaviours.length
  return `Flow is testing ${plural(n, 'behaviour')} that ${n === 1 ? "isn't" : "aren't"} proven yet.`
}

// ------------------------------------------------------------------------------------------------ the run going on

/** A test run going on, as the Evidence rows see it. */
export interface ProofRun {
  /** The scenarios it runs; null for a whole pass. */
  only: string[] | null
  /** The behaviour whose Prove it (or Try again) started it here. */
  clicked: string | null
  /** The behaviours Flow set out to prove when it started the run by itself. */
  auto: string[] | null
  /** The results each scenario has so far. */
  progress: Record<string, string>
}

interface TestRunView { only: string[] | null; progress: Record<string, string> }

/**
 * The run going on: Flow's own (the service says it is testing), one started here (`local`: the scenarios it asked
 * for and the behaviour clicked, before and while the engine reports it), or one the engine reports from elsewhere
 * (a terminal, By test). Null when nothing tests the card.
 */
export function proofRun(running: TestRunView | null | undefined, local: { ids: string[] | null; behaviour: string | null } | null, auto: AutoProve | null,
  working?: unknown): ProofRun | null {
  const progress = thisPass(running?.progress ?? {}, working)
  if (auto?.state === 'testing') return { only: running ? running.only : auto.scenarios, clicked: null, auto: auto.behaviours, progress }
  if (local) return { only: running ? running.only : local.ids, clicked: local.behaviour, auto: null, progress }
  if (running) return { only: running.only, clicked: null, auto: null, progress }
  return null
}

/** What a behaviour's row shows of the run: `clicked` (its own Prove it, a spinner), `auto` (Flow is testing it),
 * `also` (the run reruns a test it rests on, quietly), or null (a whole pass, said once at the top; or not in it). */
export type RowRun = 'clicked' | 'auto' | 'also' | null

export function rowRun(run: ProofRun | null, behaviour: string, scenarios: string[]): RowRun {
  if (!run) return null
  if (run.clicked === behaviour) return 'clicked'
  if (run.auto?.includes(behaviour)) return 'auto'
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

/** Whether a run going on tests this behaviour again now: its own click, Flow's run for it, or a run with one of its
 * tests still to report (a whole pass included). A Behaviour row says "Retesting now" after its out-of-date line. */
export function rowTesting(run: ProofRun | null, behaviour: string, scenarios: string[]): boolean {
  if (!run) return false
  const r = rowRun(run, behaviour, scenarios)
  if (r === 'clicked' || r === 'auto') return true
  const mine = run.only ? scenarios.filter((id) => run.only!.includes(id)) : scenarios
  return mine.length > 0 && !finished(run, mine)
}

/**
 * The one line at the top of the list while a run goes on that was not a click on one row: "Testing all behaviours
 * again (3 of 7 done)", "Flow is testing 3 behaviours that aren't proven yet (1 of 3 done)". Null for a click (its row
 * says it) or with no run.
 */
export function runLine(run: ProofRun | null, rows: { id: string; scenarios: string[] }[]): string | null {
  if (!run || run.clicked) return null
  const inRun = (r: { scenarios: string[] }) => (run.only ? r.scenarios.filter((id) => run.only!.includes(id)) : r.scenarios)
  const counted = run.auto ? rows.filter((r) => run.auto!.includes(r.id)) : rows.filter((r) => inRun(r).length > 0)
  const done = counted.filter((r) => inRun(r).length > 0 && finished(run, inRun(r))).length
  const count = counted.length && counted.some((r) => inRun(r).length) ? ` (${done} of ${counted.length} done)` : ''
  if (run.auto) {
    const n = run.auto.length
    return `Flow is testing ${plural(n, 'behaviour')} that ${n === 1 ? "isn't" : "aren't"} proven yet${count}.`
  }
  if (!run.only) return `Testing all behaviours again${count}.`
  return counted.length ? `Testing ${plural(counted.length, 'behaviour')} again${count}.` : 'Testing again.'
}

// ------------------------------------------------------------------------------------------------ the row's slot

/** What a behaviour's row offers where Prove it was, when no run is going on. */
export type RowSlot =
  /** A step only the person can do: it opens Your step. */
  | { kind: 'needs-you'; text: string }
  /** Flow ran its test and could not: the person tries it (it opens Your step), or Flow tries again (Try again). */
  | { kind: 'try-it'; text: string }
  /** Flow tests it by itself: nothing on the row, and its state chip quiet. */
  | { kind: 'auto' }
  /** Flow tried on this code: Try again, a quiet link. */
  | { kind: 'retry' }
  /** No automatic proof on this card: the Prove it button, as before. */
  | { kind: 'prove' }

const lowerFirst = (s: string) => s.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())
const sentence = (s: string) => s.trim().replace(/[.\s]+$/, '')

/**
 * The row's slot. `state` is the behaviour's evidence state; `scenarios` the tests that show it, with `tests` the card's
 * test rows (shared/tests.ts testRows); `rerun` whether a test can show it at all (its out of date proof is not only a
 * code check or CI). Null when there is nothing to offer (proven, or only a code check to redo).
 */
export function rowSlot(o: { id: string; state: 'proven' | 'stale' | 'fails' | 'unproven'; scenarios: string[]; tests: TestRow[]; rerun: boolean; auto: AutoProve | null }): RowSlot | null {
  if (o.state === 'proven') return null
  const mine = o.tests.filter((t) => o.scenarios.includes(t.id) && t.fresh)
  // A step Flow does itself is not the person's: the row says when Flow tests it, as for any other. The others say
  // why Flow couldn't, in one plain line (shared/step.ts), never Flow's own working notes.
  const step = mine.find((t) => t.result === 'needs-you' && !o.auto?.doing.includes(t.id))
  if (step) {
    const why = sentence(blockerOf(step.why, Boolean(o.auto)).why)
    return { kind: 'needs-you', text: `Needs you: ${/^Flow\b/.test(why) ? why : lowerFirst(why)}.` }
  }
  // A test Flow couldn't run is the person's to try, in one plain line of why (shared/step.ts), its note behind Your
  // step's Details; unless Flow is about to test it again by itself, or the person chose to leave it untested.
  const tried = mine.find((t) => t.result === 'untestable' && t.by !== 'you')
  if (tried && !(autoPending(o.auto) && o.auto!.behaviours.includes(o.id))) {
    const why = sentence(triedBlocker(tried.why).why)
    return { kind: 'try-it', text: `Needs you to try it: ${/^Flow\b/.test(why) ? why : lowerFirst(why)}.` }
  }
  if (o.state === 'fails') return o.auto ? { kind: 'retry' } : { kind: 'prove' }
  if (!o.rerun) return null
  if (!o.auto) return { kind: 'prove' }
  if (autoPending(o.auto) && o.auto.behaviours.includes(o.id)) return { kind: 'auto' }
  return { kind: 'retry' }
}
