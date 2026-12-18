// Findings a later check worded anew, on the demo data (design.md section 19, "Decided once"): the cards
// FLOW_APP_DEMO_CARRIED names show, beside their serious finding (its plain title, the review's words kept), one the
// code changed under since it was decided (open, "You answered this before as", Keep that decision) and two found again
// and settled by what was decided before (listed apart); the changed one was also found by an older review and a
// failing test, and the walkthrough restates it as a risk (design.md "Answered once"). With `globalThis.__flowDemoEarly` set (an e2e test), the
// build is still in its reviews: the findings show early, need nobody and raise no stop. All invented demo data.
import type { Finding, TaskStatus } from '../shared/types'

export const demoCarriedCards = (): Set<string> =>
  new Set((process.env.FLOW_APP_DEMO_CARRIED ?? '').split(',').map((s) => s.trim()).filter(Boolean))

const early = () => Boolean((globalThis as { __flowDemoEarly?: boolean }).__flowDemoEarly)

/** The serious finding's plain title: what the confirmation wrote for the review's terse one. */
export const PLAIN_TITLE = 'Accounts with one order see an average of 0'

/** Decided before as Drop; the code it points at changed since, so it is asked again. */
export const ASKED_AGAIN: Finding = {
  key: 'IMP-3@51c0de', id: 'IMP-3', review: 'review-impact', severity: 'medium',
  title: "The monthly report's average no longer matches the dashboard's",
  review_title: 'report.js still calls average() with the old rounding flag',
  failure_scenario: 'An account with orders of 2.25 and 2.26 sees 2.26 on the dashboard and 2.25 on the monthly report.',
  problem: 'The report passes its own rounding flag to the average.', fix: 'Let the report use the same rounding as the dashboard.',
  file: 'report.js', line: 18, confirmation_verdict: 'valid', kind: 'judgment', thread: false, pending_fix: false,
  // Folded here from other sources (bin/flow fold_sources, fold_choices): said once on this row, never asked apart.
  also: [{ found_in: 'stale', review: 'review-robustness', key: 'ROB-5@a9e2f4', title: 'Report and dashboard round differently' },
    { found_in: 'test', key: 'TEST-3', scenario: 'S3', name: 'Monthly report matches the dashboard' }],
  choices: [{ id: 'risk:R2', kind: 'risk', title: 'The monthly report can disagree with the dashboard' }],
  earlier: { key: 'IMP-3@a9e2f4', point: 'D2', choice: 'drop', note: 'Finance reads the dashboard, not the monthly report', reason: 'Finance reads the dashboard, not the monthly report', unchanged: false,
    tier: 'earlier', why: 'changed', read: "The monthly report's average differs from the dashboard's" }
}

/** Decided before as Note; the code is the same, only the review words it too differently to carry silently: asked
 * again, saying it was reworded, never that the code changed. */
export const REWORDED: Finding = {
  key: 'UX-4@3be1a7', id: 'UX-4', review: 'review-usability', severity: 'low',
  title: 'The export button gives no sign that it worked',
  review_title: 'export click has no success feedback',
  failure_scenario: 'An admin clicks Export and sees nothing change until the email arrives.',
  problem: 'Nothing on the page says the export started.', fix: 'Show a short note that the export is on its way.',
  file: 'export.js', line: 12, confirmation_verdict: 'valid', kind: 'judgment', thread: false, pending_fix: false,
  earlier: { key: 'UX-4@90c2d1', point: 'D4', choice: 'note', note: 'The email is the confirmation', reason: 'The email is the confirmation', unchanged: true,
    tier: 'earlier', why: 'reworded', read: 'Clicking Export shows nothing until the email comes' }
}

/** Found again under new keys and settled by what was decided before, the code there unchanged. */
export const CARRIED: NonNullable<NonNullable<TaskStatus['findings']>['carried']> = [
  { key: 'ROB-2@7d4410', id: 'ROB-2', review: 'review-robustness', severity: 'medium', title: 'A list of a million orders makes the dashboard wait',
    review_title: 'average() reduces the whole array on the request thread', file: 'calc.js', line: 4,
    earlier: { key: 'ROB-2@0f19a3', point: 'D1', choice: 'defer', note: 'Next sprint, with paging', unchanged: true, tier: 'carried' } },
  { key: 'UX-1@c2e8b0', id: 'UX-1', review: 'review-usability', severity: 'low', title: 'New accounts see a dash where the average goes',
    review_title: 'empty-state renders "—" for avg', file: 'dashboard.js', line: 31,
    earlier: { key: 'UX-1@66ab1d', point: 'D3', choice: 'note', note: 'A dash is what the design asks for', unchanged: true, tier: 'carried' } }
]

/** The status laid over for a card FLOW_APP_DEMO_CARRIED names (before fixtures-decide.ts applies its decisions). */
export function carriedOver(name: string, s: TaskStatus): TaskStatus {
  if (!demoCarriedCards().has(name) || !s.findings) return s
  const open = [...s.findings.open.map((f) => (f.id === 'BUG-1' ? { ...f, title: PLAIN_TITLE, review_title: f.review_title ?? f.title } : f)), ASKED_AGAIN, REWORDED]
  if (!early()) return { ...s, findings: { ...s.findings, open, carried: CARRIED } }
  // Still in its reviews: the run holds the card, and what shows is early.
  return {
    ...s, running: [...(s.running ?? []), { lock: 'run', command: 'run', pid: 1 }],
    findings: { ...s.findings, open, carried: CARRIED, blocking: [], early: true },
    needs_you: (s.needs_you ?? []).filter((n) => n.code !== 'high_findings')
  }
}
