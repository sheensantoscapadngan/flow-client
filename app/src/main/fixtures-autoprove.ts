// The demo's stand-in for behaviours Flow proves by itself (lib/flowautoprove.py's `test.auto`, shared/autoprove.ts).
// Off unless a switch names demo cards (comma-separated):
// - FLOW_APP_DEMO_STALE_TESTS: the test "An owner exports the members" (T1) ran on older code, so the four behaviours
//   it proves are out of date and share it (a click on one row's Prove it reruns the test the others rest on too).
// - FLOW_APP_DEMO_AUTOPROVE: the same, and Flow tests what is not proven by itself once FLOW_DOC_SETTLE_SECONDS
//   (default 1800) have passed since the app started; the failed-export test (T2) could not be tested, with its reason.
import type { TaskStatus } from '../shared/types'

const started = Date.now()
const tried = new Set<string>()
const autoOf = new Map<string, object>()

const cards = (v: string | undefined) => new Set((v ?? '').split(',').map((x) => x.trim()).filter(Boolean))
const local = (ms: number) => {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
function settle(): number {
  const n = Number(process.env.FLOW_DOC_SETTLE_SECONDS)
  return process.env.FLOW_DOC_SETTLE_SECONDS && Number.isFinite(n) && n >= 0 ? n : 1800
}

const STALE = 'T1'
const UNTESTABLE = 'T2'
const WHY = 'The failed export is told by email, and this stack has no inbox Flow can read'

type Ev = Record<string, unknown>
type Rec = { behaviours?: Ev[]; evidence?: Ev[]; summary?: unknown }

/**
 * A demo card's status with T1 out of date (until a run proves it again, `proved`) and, with automatic proof on, T2
 * not testable and `test.auto` as `flow home` gives it. Once the window has passed, `start` runs the stand-in test
 * pass, once; `busy` says a test pass holds the card now.
 */
export function autoProveDemo(name: string, s: TaskStatus, proved: Set<string> | undefined, busy: boolean, start: (only: string[]) => void): TaskStatus {
  const auto = cards(process.env.FLOW_APP_DEMO_AUTOPROVE).has(name)
  if (!auto && !cards(process.env.FLOW_APP_DEMO_STALE_TESTS).has(name)) return s
  const rec = (s as { record?: Rec }).record
  if (!rec?.evidence || !s.test) return s
  const stale = !proved?.has(STALE)
  const untestable = auto && !proved?.has(UNTESTABLE)
  const evidence = rec.evidence.map((e) =>
    e.scenario === STALE && stale ? { ...e, fresh: false }
      : e.scenario === UNTESTABLE && untestable ? { ...e, fresh: true, result: 'unsure', raw_result: 'untestable', observed: WHY }
      : e)
  const scenarios = s.test.scenarios.map((sc) =>
    sc.id === STALE && stale ? { ...sc, fresh: false }
      : sc.id === UNTESTABLE && untestable ? { ...sc, fresh: true, result: 'untestable', note: WHY }
      : sc)
  // The file's counts no longer hold: left out, the app counts for itself.
  const { summary: _summary, ...base } = rec
  let out = { ...s, record: { ...base, evidence }, test: { ...s.test, scenarios } } as TaskStatus
  if (!auto) return out
  // What Flow tests by itself: each behaviour a stale test shows, those tests again.
  const staleIds = new Set(evidence.filter((e) => e.kind === 'test' && e.fresh === false).map((e) => `${e.id}`))
  // And each criterion nothing shows yet (the engine's pass would add a test for it; here it stays unproven).
  const targets = (rec.behaviours ?? []).filter((b) => !(b.shows as unknown[] | undefined)?.length
    && (((b.evidence as string[] | undefined) ?? []).some((id) => staleIds.has(id)) || (b.kind === 'criterion' && !(b.evidence as string[] | undefined)?.length)))
  const only = [...new Set(evidence.filter((e) => staleIds.has(`${e.id}`)).map((e) => `${e.scenario}`))]
  const window = settle()
  const due = started + window * 1000
  const view = { settle: window, changed: local(started), due: local(due), behaviours: targets.map((b) => `${b.id}`), scenarios: only }
  let state: string
  if (tried.has(name)) state = busy ? 'testing' : 'idle'
  else if (!view.behaviours.length) state = 'idle'
  else if (Date.now() < due) state = 'waiting'
  else if (busy) state = 'held'
  else {
    tried.add(name)
    start(only)
    state = 'testing'
  }
  // While it runs, the behaviours it set out to prove (they are proven one by one as it goes).
  if (state === 'testing' && !autoOf.has(name)) autoOf.set(name, view)
  const shown = state === 'testing' ? autoOf.get(name)! : view
  out = { ...out, test: { ...out.test!, auto: { ...shown, state } } } as TaskStatus
  return out
}
