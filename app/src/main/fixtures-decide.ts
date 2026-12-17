// Deciding a build card's findings on the demo data, as the engine does it (design.md section 19, "Deciding never
// blocks"): each button records the choice only; a fix waits ("Fix pending") until every serious finding is decided,
// then the status says `fixes_due` and the app starts the fixes; a decision made while Flow is busy (an e2e test sets
// `globalThis.__flowDemoBusy`) is saved (`queued`) and applied once it is not. FLOW_APP_DEMO_FINDINGS names the cards
// that wait on three serious findings rather than one. All of it is invented demo data.
import { settleStops } from '../shared/logic'
import type { DecisionChoice, Finding, TaskStatus } from '../shared/types'

type Choice = 'fix' | 'drop' | 'note' | 'defer'

export interface DecideCard {
  decided: { subject: string; choice: DecisionChoice; reason: string }[]
  /** The fixes the demo's Fix it stream has made. */
  made?: Set<string>
  /** Decisions saved while the demo is busy. */
  queue?: { subject: string; choice: Choice; reason: string }[]
}

export const demoFindingsCards = (): Set<string> =>
  new Set((process.env.FLOW_APP_DEMO_FINDINGS ?? '').split(',').map((s) => s.trim()).filter(Boolean))

/** Two more serious findings, one with a thread that settled how to fix it. */
export const MORE_FINDINGS: Finding[] = [
  { key: 'BUG-2@4d1e07', id: 'BUG-2', review: 'review-bugs', severity: 'high', title: 'Rounding drops the last digit',
    failure_scenario: 'An average of 2.25 and 2.26 shows as 2.2 on the report.', problem: 'The result is cut to one decimal place.',
    fix: 'Round to two decimal places.', file: 'calc.js', line: 6, confirmation_verdict: 'valid', kind: 'defect', thread: true,
    agreed_fix: 'Keep two decimals and round half up', pending_fix: false },
  { key: 'SEC-1@9a3c51', id: 'SEC-1', review: 'review-security', severity: 'high', title: 'The averages page skips the sign-in check',
    failure_scenario: "Anyone with the link to /reports/42 can read a team's averages without signing in.",
    problem: 'The route is registered before the sign-in middleware.', fix: 'Register the route after the sign-in check.',
    file: 'routes.js', line: 14, confirmation_verdict: 'valid', kind: 'defect', thread: false, pending_fix: false }
]

const busy = () => Boolean((globalThis as { __flowDemoBusy?: boolean }).__flowDemoBusy)

/** The newest decision on each finding. */
const latest = (c: DecideCard) => new Map(c.decided.map((d) => [d.subject, d]))

/** Records one decision as `flow decide` would: saved while busy, else written; says whether the fixes are due. */
export function demoDecide(c: DecideCard, s: TaskStatus | null, subject: string, choice: DecisionChoice, reason: string, extra: boolean) {
  // A save that fails (an e2e test sets `globalThis.__flowDemoDecideFails`): the row keeps what was typed.
  if ((globalThis as { __flowDemoDecideFails?: boolean }).__flowDemoDecideFails) throw new Error('Flow could not reach the change to save it.')
  if (busy()) {
    c.queue = [...(c.queue ?? []).filter((q) => q.subject !== subject), { subject, choice: choice as Choice, reason }]
    return { finding: subject, choice, queued: true, fixes_due: false }
  }
  c.decided.push({ subject, choice, reason })
  return { finding: subject, choice, fixes_due: s ? Boolean(decideStatus(c, s, extra).findings?.fixes_due) : false }
}

/** Whether every serious finding is settled: decided other than fix, or fixed. */
export function allSettled(c: DecideCard, s: TaskStatus, extra: boolean): boolean {
  return !(decideStatus(c, s, extra).findings?.blocking ?? []).length
}

/** The snapshot's findings and stops after the person's decisions, as the engine's status says them. */
export function decideStatus(c: DecideCard, s: TaskStatus, extra: boolean): TaskStatus {
  // Flow's work ended: what was saved meanwhile is applied (bin/flow apply_queued_decisions).
  if (!busy() && c.queue?.length) {
    for (const q of c.queue) if (!c.made?.has(q.subject)) c.decided.push(q)
    c.queue = []
  }
  const running = busy() ? [...(s.running ?? []), { lock: 'discuss', command: 'discuss', pid: 1 }] : s.running
  if (!s.findings) return { ...s, running }
  const last = latest(c)
  const made = c.made ?? new Set<string>()
  const pending = (k: string) => last.get(k)?.choice === 'fix' && !made.has(k)
  const settled = (k: string) => last.has(k) && !pending(k)
  const queued = new Map((c.queue ?? []).map((q) => [q.subject, q.choice]))
  const open = [...s.findings.open, ...(extra ? MORE_FINDINGS : [])].filter((f) => !settled(f.key)).map((f) => {
    const note = pending(f.key) ? last.get(f.key)!.reason.trim() : ''
    const how = note ? { text: note, from: 'you' as const } : f.agreed_fix ? { text: f.agreed_fix, from: 'thread' as const } : undefined
    return { ...f, pending_fix: pending(f.key), ...(note ? { fix_note: note } : {}), ...(how ? { fix_how: how } : {}),
      ...(queued.has(f.key) ? { queued: queued.get(f.key) } : {}) }
  })
  const blocking = [...(s.findings.blocking ?? []), ...(extra ? MORE_FINDINGS.map((f) => f.key) : [])].filter((k) => !settled(k))
  const waiting = open.filter((f) => f.pending_fix)
  const stops = (s.needs_you ?? []).filter((n) => n.code !== 'high_findings' && n.code !== 'fixes_pending')
  if (blocking.length) stops.unshift({ code: 'high_findings', title: 'High-severity findings need a decision', detail: blocking.join(', '), keys: blocking, action: 'discuss' })
  if (waiting.length) stops.push({ code: 'fixes_pending', title: 'Fixes you decided are not made yet', detail: waiting.map((f) => f.key).join(', '), action: 'discuss' })
  return settleStops({ ...s, running, needs_you: stops,
    findings: { ...s.findings, open, blocking, queued: [...queued.keys()],
      fixes_due: waiting.length > 0 && !queued.size && blocking.every(pending) } })
}
