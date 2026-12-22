// Deciding a build card's findings on the demo data, as the engine does it (design.md section 19, "Deciding never
// blocks"): each button records the choice only; a fix waits ("Fix pending") until every serious finding is decided,
// then the status says `fixes_due` and the app starts the fixes. A decision made while Flow is busy (an e2e test sets
// `globalThis.__flowDemoBusy`: a discussion runs on the card) is recorded at once all the same: deciding never waits for
// other work (design.md section 43). FLOW_APP_DEMO_FINDINGS names the cards
// that wait on three serious findings rather than one. All of it is invented demo data.
import { settleStops } from '../shared/logic'
import type { DecisionChoice, Finding, TaskStatus } from '../shared/types'

export interface DecideCard {
  /** `from`: decided in the finding's own conversation (threadFinding), not on its row. */
  decided: { subject: string; choice: DecisionChoice; reason: string; from?: 'thread' }[]
  /** The fixes the demo's Fix it stream has made. */
  made?: Set<string>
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

/** Records one decision as `flow decide` would, busy or not; says whether the fixes are due. */
export function demoDecide(c: DecideCard, s: TaskStatus | null, subject: string, choice: DecisionChoice, reason: string, extra: boolean, from?: 'thread') {
  c.decided.push({ subject, choice, reason, ...(from ? { from } : {}) })
  return { finding: subject, choice, fixes_due: s ? Boolean(decideStatus(c, s, extra).findings?.fixes_due) : false }
}

/** Whether every serious finding is settled: decided other than fix, or fixed. */
export function allSettled(c: DecideCard, s: TaskStatus, extra: boolean): boolean {
  return !(decideStatus(c, s, extra).findings?.blocking ?? []).length
}

/** The snapshot's findings and stops after the person's decisions, as the engine's status says them. */
export function decideStatus(c: DecideCard, s: TaskStatus, extra: boolean): TaskStatus {
  const running = busy() ? [...(s.running ?? []), { lock: 'discuss', command: 'discuss', pid: 1 }] : s.running
  if (!s.findings) return { ...s, running }
  const last = latest(c)
  const made = c.made ?? new Set<string>()
  const pending = (k: string) => last.get(k)?.choice === 'fix' && !made.has(k)
  const settled = (k: string) => last.has(k) && !pending(k)
  const all = [...s.findings.open, ...(extra ? MORE_FINDINGS : [])]
  // Decided other than with a fix, or a fix made: listed apart, with what was chosen (bin/flow decided_views).
  const decided = all.flatMap((f) => {
    const d = last.get(f.key)
    const isMade = d?.choice === 'fix' && made.has(f.key)
    return d && (d.choice === 'drop' || d.choice === 'note' || d.choice === 'defer' || isMade)
      ? [{ ...f, pending_fix: false, decided: { choice: d.choice as 'drop' | 'note' | 'defer' | 'fix', reason: d.reason.trim() || null, ...(isMade ? { made: true } : {}) },
          ...(d.from ? { decided_in: d.from } : {}) }] : []
  })
  const open = all.filter((f) => !settled(f.key)).map((f) => {
    const note = pending(f.key) ? last.get(f.key)!.reason.trim() : ''
    const how = note ? { text: note, from: 'you' as const } : f.agreed_fix ? { text: f.agreed_fix, from: 'thread' as const } : undefined
    const from = pending(f.key) ? last.get(f.key)!.from : undefined
    return { ...f, pending_fix: pending(f.key), ...(note ? { fix_note: note } : {}), ...(how ? { fix_how: how } : {}), ...(from ? { decided_in: from } : {}) }
  })
  const blocking = [...(s.findings.blocking ?? []), ...(extra ? MORE_FINDINGS.map((f) => f.key) : [])].filter((k) => !settled(k))
  const waiting = open.filter((f) => f.pending_fix)
  const stops = (s.needs_you ?? []).filter((n) => n.code !== 'high_findings' && n.code !== 'fixes_pending')
  if (blocking.length) stops.unshift({ code: 'high_findings', title: 'High-severity findings need a decision', detail: blocking.join(', '), keys: blocking, action: 'discuss' })
  if (waiting.length) stops.push({ code: 'fixes_pending', title: 'Fixes you decided are not made yet', detail: waiting.map((f) => f.key).join(', '), action: 'discuss' })
  return settleStops({ ...s, running, needs_you: stops,
    findings: { ...s.findings, open, decided, blocking, fixes_due: waiting.length > 0 && blocking.every(pending) } })
}

/** A finding decided in its own thread on the demo data, as the thread agent's call records it (bin/flow
 * finding_decided): "Drop it, <reason>" and "Fix it" decide it, as its row's Drop and Fix it would; a question, or
 * anything else, decides nothing. */
export function threadFinding(s: TaskStatus, key: string, message: string): { choice: 'fix' | 'drop'; chosen: string; reason: string } | null {
  if (!s.findings?.open.some((f) => f.key === key)) return null
  const said = message.trim()
  const m = said.endsWith('?') ? null : /^(?:ok,?\s*)?(drop it|fix it)\b[,.:]?\s*(.*)$/i.exec(said)
  if (!m) return null
  const drop = /^drop/i.test(m[1])
  return { choice: drop ? 'drop' : 'fix', chosen: drop ? 'Drop' : 'Fix it', reason: drop ? m[2].replace(/\.$/, '') : '' }
}
