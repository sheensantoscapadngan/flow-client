// A built change back in Planning, on the demo data (FLOW_APP_DEMO_PLANNING names the cards, comma-separated): its plan
// needs approving again, and the findings its reviews left stay on its Decisions tab, decidable as in any stage, beside
// the walkthrough's risks; a risk answered Fix it first is a fix to make, which the card's stop then says is not made
// yet (bin/flow sync_risk_fixes). The engine's status shape, laid over the card's own; all of it invented demo data.
import { decideStatus, type DecideCard } from './fixtures-decide'
import type { Finding, TaskStatus } from '../shared/types'

export const demoPlanningCards = (): Set<string> =>
  new Set((process.env.FLOW_APP_DEMO_PLANNING ?? '').split(',').map((s) => s.trim()).filter(Boolean))

/** What the reviews found on the export before the plan changed: one serious, one not. */
export const PLANNING_FINDINGS: Finding[] = [
  { key: 'SEC-4@2c7e91', id: 'SEC-4', review: 'review-security', severity: 'high', title: 'The export link works for anyone who has it',
    context: 'An admin can export the members list as a CSV file, which downloads from a link.',
    failure_scenario: 'Someone forwards the link to /exports/42; whoever opens it downloads every member’s name and email.',
    problem: 'The download route checks the link’s token only, not who is signed in.', fix: 'Check the person is a signed-in admin of the organization before sending the file.',
    file: 'api/members/export.ts', line: 41, confirmation_verdict: 'valid', kind: 'defect', thread: false, pending_fix: false },
  { key: 'UX-2@5d0a13', id: 'UX-2', review: 'review-usability', severity: 'medium', title: 'The export button gives no sign it started',
    context: 'The members page has an Export button above the list.',
    failure_scenario: 'An admin clicks Export on a large organization and nothing changes for a minute, so they click again.',
    problem: 'The button stays as it was while the file is made.', fix: 'Show “Preparing your file…” on the button until the download starts.',
    file: 'web/members/ExportButton.tsx', line: 12, confirmation_verdict: 'valid', kind: 'judgment', thread: false, pending_fix: false }
]

/** The card's status with its plan changed since approval: Planning, the plan to approve again, its findings kept. */
export function planningStatus(c: DecideCard & { riskFixes?: string[] }, s: TaskStatus): TaskStatus {
  const base: TaskStatus = {
    ...s, phase: 'planning',
    plan: s.plan ? { ...s.plan, approved: false, ready: true } : s.plan,
    next: { action: 'approve', why: 'plan.md needs your approval (`flow approve`), or more work in `flow plan`' },
    findings: { open: PLANNING_FINDINGS, blocking: [PLANNING_FINDINGS[0].key], error: null },
    needs_you: (s.needs_you ?? []).filter((n) => n.code !== 'high_findings' && n.code !== 'fixes_pending')
  }
  const out = decideStatus(c, base, false)
  const risks = c.riskFixes ?? []
  if (!risks.length) return out
  // A risk answered Fix it first waits to be made with the findings' fixes, as the engine's stop says.
  const stops = out.needs_you ?? []
  const pending = stops.find((n) => n.code === 'fixes_pending')
  return { ...out, needs_you: pending ? stops.map((n) => n === pending ? { ...n, detail: [n.detail, ...risks].filter(Boolean).join(', ') } : n)
    : [...stops, { code: 'fixes_pending', title: 'Fixes you decided are not made yet', detail: risks.join(', '), action: 'discuss' }] }
}
