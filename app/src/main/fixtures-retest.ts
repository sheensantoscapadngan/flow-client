// The demo's stand-in for Test again (lib/flowapi.py retest, retest_cancel, queue_next; shared/retest.ts): one test or
// every test run again on the code as it is, started at once when nothing holds the card, else waiting in the card's
// queue and started by itself once it is free. A retest of what already runs or waits is not added again, and Test
// everything again takes in the single ones waiting.
//
// FLOW_APP_DEMO_RETEST names demo cards (comma-separated) whose test "A failed export tells the admin" (T2) failed on
// its last run, as a flaky test does, and passes when it runs again; and whose code changed since the last full test.
import type { RetestAnswer, RetestQueue } from '../shared/retest'
import type { TaskStatus } from '../shared/types'

/** What the test run holding the card reruns: these scenarios, every one, or none running. */
export type Covers = Set<string> | 'all' | null

const cards = (v: string | undefined) => new Set((v ?? '').split(',').map((x) => x.trim()).filter(Boolean))
const FLAKY = 'T2'
const SAW = 'The export finished, but no email reached the admin: the mail stand-in was still starting.'
const started = Date.now()

export class DemoRetest {
  private queued = new Map<string, RetestQueue>()

  private of(name: string): RetestQueue {
    return this.queued.get(name) ?? { all: false, scenarios: [] }
  }

  private save(name: string, q: RetestQueue) {
    if (q.all || q.scenarios.length) this.queued.set(name, q)
    else this.queued.delete(name)
  }

  /** As POST /api/tasks/<id>/retest. `start` runs the tests now (null: every one); it throws when the engine would. */
  async ask(name: string, ids: string[] | null, busy: boolean, covers: Covers, start: (ids: string[] | null) => Promise<void>): Promise<RetestAnswer> {
    const q = this.of(name)
    if (covers === 'all' || (ids && covers && ids.every((id) => covers.has(id)))) return { running: ids }
    if (q.all || (ids && ids.every((id) => q.scenarios.includes(id)))) return { queued: q }
    if (!busy) {
      await start(ids)
      if (!ids) this.save(name, { all: false, scenarios: [] })
      return { started: 'test', scenarios: ids }
    }
    const next = ids ? { all: false, scenarios: [...q.scenarios, ...ids.filter((id) => !q.scenarios.includes(id))] } : { all: true, scenarios: [] }
    this.save(name, next)
    return { queued: next }
  }

  /** As POST /api/tasks/<id>/retest/cancel: these scenarios out of the queue, or every retest waiting. */
  cancel(name: string, ids: string[] | null): RetestQueue {
    const q = this.of(name)
    const next = ids ? { all: q.all, scenarios: q.scenarios.filter((id) => !ids.includes(id)) } : { all: false, scenarios: [] }
    this.save(name, next)
    return next
  }

  /** Stop ends what waits too. */
  clear(name: string) {
    this.queued.delete(name)
  }

  /** The card's status with what waits; once nothing holds the card, what waited starts (Test everything again
   * first). */
  over(name: string, s: TaskStatus, free: () => boolean, start: (ids: string[] | null) => void): TaskStatus {
    let q = this.of(name)
    if ((q.all || q.scenarios.length) && free()) {
      this.queued.delete(name)
      start(q.all ? null : q.scenarios)
      q = { all: false, scenarios: [] }
    }
    if (!q.all && !q.scenarios.length) return s
    return { ...s, test: { ...(s.test ?? { status: 'done', skipped: null, failed: [], report: null, scenarios: [] }), retest_queue: { all: q.all, scenarios: q.all ? [] : q.scenarios } } }
  }
}

type Ev = Record<string, unknown>

// FLOW_APP_DEMO_KEPT names demo cards whose last pass reran only what the changes could affect (bin/flow
// retest_scope): their first test kept its result from an earlier commit, with why, until it runs again.
const KEPT = 'T1'
const KEPT_WHY = 'The change is in the export email; this test only opens the Members page'
const KEPT_COMMIT = '1a2b3c4d5e6f'

/** FLOW_APP_DEMO_KEPT: T1's result is kept from an earlier commit until it runs again (`proved`). */
export function keptDemo(name: string, s: TaskStatus, proved: Set<string> | undefined): TaskStatus {
  if (!cards(process.env.FLOW_APP_DEMO_KEPT).has(name) || !s.test || proved?.has(KEPT)) return s
  const kept = { why: KEPT_WHY, commit: KEPT_COMMIT }
  const rec = (s as { record?: { evidence?: Ev[] } }).record
  const evidence = rec?.evidence?.map((e) => (e.scenario === KEPT ? { ...e, fresh: false, kept } : e))
  return {
    ...s,
    test: { ...s.test, scenarios: s.test.scenarios.map((sc) => (sc.id === KEPT ? { ...sc, fresh: false, kept } : sc)) },
    ...(rec ? { record: { ...rec, evidence } } : {})
  } as TaskStatus
}

/** FLOW_APP_DEMO_RETEST: T2 failed on its last run until it runs again (`proved`), and the code changed since the
 * last full test. */
export function retestDemo(name: string, s: TaskStatus, proved: Set<string> | undefined): TaskStatus {
  if (!cards(process.env.FLOW_APP_DEMO_RETEST).has(name) || !s.test) return s
  const full = { at: new Date(started - 2 * 3600_000).toISOString(), fresh: false }
  if (proved?.has(FLAKY)) return { ...s, test: { ...s.test, full } }
  const rec = (s as { record?: { evidence?: Ev[]; summary?: unknown } }).record
  const scenarios = s.test.scenarios.map((sc) => sc.id === FLAKY ? {
    ...sc, result: 'fail', fresh: true, note: SAW, actual: SAW,
    checks: (sc.checks ?? []).map((c, i) => (i === 0 ? { ...c, result: 'fail', actual: 'No email was sent' } : c))
  } : sc)
  const evidence = rec?.evidence?.map((e) => (e.scenario === FLAKY ? { ...e, result: 'fails', fresh: true, observed: SAW, saw_plain: SAW } : e))
  // The file's counts no longer hold: left out, the app counts for itself.
  const { summary: _summary, ...base } = rec ?? {}
  return {
    ...s,
    test: { ...s.test, scenarios: scenarios as typeof s.test.scenarios, failed: [FLAKY], full },
    ...(rec ? { record: { ...base, evidence } } : {})
  } as TaskStatus
}
