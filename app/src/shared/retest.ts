// Test again (design.md section 19, "Test again, whenever you like"): the person reruns one test, the tests behind one
// behaviour, or every test on the card, whenever they like, on the code as it is. It is never refused while the card is
// busy: what is asked then waits in the card's queue and starts by itself once the card is free (lib/flowapi.py retest,
// queue_next). Each item says it is being tested again, or that it waits its turn (with Cancel), and updates by itself
// when its result lands. Test everything again says, quietly, when the code changed since the last full test.
import type { TaskStatus } from './types'

/** What waits to run again on the card: every test (`all`), or these. */
export interface RetestQueue {
  all: boolean
  scenarios: string[]
}

/** The engine's answer to Test again (POST /api/tasks/<id>/retest). */
export type RetestAnswer =
  | { started: string; scenarios?: string[] | null }
  | { queued: RetestQueue }
  | { running: string[] | null }

/** What happened to a Test again: it started, it waits its turn, or the run going on already does it. */
export type RetestOutcome = 'started' | 'queued' | 'running'

export const outcomeOf = (a: RetestAnswer): RetestOutcome => ('started' in a ? 'started' : 'queued' in a ? 'queued' : 'running')

/** A Test again asked here that the card's status does not show yet: these tests (null: every one), and when. */
export interface RetestAsk {
  ids: string[] | null
  at: number
}

/** How long an ask waits to show in the card's status before it is dropped (it was refused, or ran between polls). */
export const ASK_MS = 20_000

const strs = (x: unknown): string[] => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : [])

/** The card's waiting Test again (status `test.retest_queue`), or null when nothing waits. */
export function retestQueueOf(s: Pick<TaskStatus, 'test'> | null | undefined): RetestQueue | null {
  const q = s?.test?.retest_queue
  if (!q || typeof q !== 'object') return null
  const out = { all: q.all === true, scenarios: q.all === true ? [] : strs(q.scenarios) }
  return out.all || out.scenarios.length ? out : null
}

/** What the test run going on reruns: these scenarios, every one ('all'), or null when none runs. A run that has not
 * said yet (Show it working writing its tests) reruns nothing known. */
export function runCovers(s: Pick<TaskStatus, 'test'> | null | undefined): Set<string> | 'all' | null {
  const run = s?.test?.running
  if (!run) return null
  if (run.only === null || run.only === undefined) return 'all'
  return new Set(run.only)
}

/** An item's Test again: being tested again now, waiting its turn, or neither. */
export type RetestState = 'testing' | 'queued' | null

/**
 * Where Test again on these tests stands: `testing` while the run going on reruns any of them and one has no result
 * yet; `queued` while they wait (in the card's queue, behind Test everything again, or asked here and not in the
 * status yet); else null. No tests: null.
 */
export function retestState(s: Pick<TaskStatus, 'test'> | null | undefined, ids: string[], asked: RetestAsk[] = []): RetestState {
  if (!ids.length) return null
  const covers = runCovers(s)
  const progress = s?.test?.running?.progress ?? {}
  const inRun = covers === 'all' ? ids : covers ? ids.filter((id) => covers.has(id)) : []
  if (inRun.some((id) => !progress[id] || progress[id] === 'running')) return 'testing'
  const q = retestQueueOf(s)
  if (q?.all || ids.some((id) => q?.scenarios.includes(id))) return 'queued'
  if (asked.some((a) => !a.ids || ids.some((id) => a.ids!.includes(id)))) return covers ? 'queued' : 'testing'
  return null
}

/** Test everything again: being done now (a run of every test), waiting its turn, or neither. */
export function fullState(s: Pick<TaskStatus, 'test'> | null | undefined, asked: RetestAsk[] = []): RetestState {
  if (runCovers(s) === 'all') return 'testing'
  if (retestQueueOf(s)?.all) return 'queued'
  if (asked.some((a) => !a.ids)) return s?.test?.running ? 'queued' : 'testing'
  return null
}

/**
 * The asks still to show in the card's status: an ask leaves once the status has it (its tests run or wait), or after
 * ASK_MS. `now` for tests.
 */
export function pendingAsks(s: Pick<TaskStatus, 'test'> | null | undefined, asked: RetestAsk[], now = Date.now()): RetestAsk[] {
  const covers = runCovers(s)
  const q = retestQueueOf(s)
  const seen = (a: RetestAsk) => a.ids
    ? a.ids.every((id) => covers === 'all' || covers?.has(id) || q?.all || q?.scenarios.includes(id))
    : covers === 'all' || Boolean(q?.all)
  return asked.filter((a) => !seen(a) && now - a.at < ASK_MS)
}

/**
 * The quiet line beside Test everything again: "The code changed since the last full test", when it did. An engine
 * that does not say when the last full test ran (no `test.full`) falls back on the pass being out of date. Null before
 * anything was tested, and while every test runs again.
 */
export function fullLine(s: Pick<TaskStatus, 'test'> | null | undefined): string | null {
  const t = s?.test
  if (!t || !t.scenarios?.length || runCovers(s) === 'all') return null
  const changed = t.full ? !t.full.fresh : t.status === 'stale'
  return changed ? 'The code changed since the last full test' : null
}

/** The button's words: Test everything again, once anything was tested; before that, Run every test. */
export const fullLabel = (s: Pick<TaskStatus, 'test'> | null | undefined): string =>
  s?.test?.scenarios?.some((x) => x.result) ? 'Test everything again' : 'Run every test'

/** What a queued retest says on its item, and on the whole card. */
export const QUEUED_TITLE = 'Flow runs it once what is running on this card ends'

/** "Testing everything again once the run going on ends." and the like, for the Evidence header and the Next panel. */
export function fullStateLine(state: RetestState): string | null {
  if (state === 'testing') return 'Testing everything again…'
  if (state === 'queued') return 'Testing everything again once what is running ends.'
  return null
}

/**
 * Whether the Next panel's button is the last step, where a last Test everything again makes sense: opening the pull
 * request, merging it, or posting a review.
 */
export function lastStep(a: { kind: string; action?: string } | null | undefined): boolean {
  if (!a) return false
  if (a.kind === 'merge') return true
  return a.kind === 'action' && ['pr', 'finish', 'post'].includes(a.action ?? '')
}

/**
 * Whether Flow may run this card's code (its tests, its app) when the person asks: the app's one hook for it, as the
 * engine's `may_run_code` (lib/flowapi.py) is the engine's, both by the engine's own rule (lib/flowtrust.py, status
 * `run_code`). A build card's code is the person's own. A review card runs someone else's pull request: only when its
 * author is trusted, or once the person chose Run their code, which is what is offered in a test button's place until
 * then. An engine that says nothing of it (an older one) lets every card.
 */
export function mayRunCode(s: Pick<TaskStatus, 'run_code'> | null | undefined): boolean {
  return s?.run_code?.allowed !== false
}
