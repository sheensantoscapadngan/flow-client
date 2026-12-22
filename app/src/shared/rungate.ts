// Whether a card's tab shows what it holds, or waits for the run still writing it (design.md "Progress, not
// machinery"). A review writes Behaviour and How it's built from its walkthrough and test pass, which it
// keeps only at its end, and its findings arrive as raw candidates from a dozen reviews (several naming the same
// problem) until confirm-findings checks them against the code and folds the repeats. Half of that is not worth
// reading, so the tab says what Flow is doing instead. Once a round has finished, the next one keeps it in view with
// one slim line.
import { ledgerSummary } from './ledger'
import { active, toWorking, type Working } from './progress'
import { runs } from './running'
import type { Finding, TaskStatus } from './types'
import { claimedFindings } from './page'

/** The parts that can wait: a review's record tabs, and a build's findings (inside its Decisions). */
export type GateTab = 'behaviour' | 'decisions' | 'built' | 'findings'

export type Gate =
  | { state: 'open' }
  /** Nothing finished yet to show: the tab waits, saying what Flow is doing. */
  | { state: 'waiting'; working: Working | null }
  /** A later round runs, or a review runs again: what finished before stays, under a slim line. */
  | { state: 'updating'; working: Working | null; again: 'followup' | 'review' }

const OPEN: Gate = { state: 'open' }

type Status = Pick<TaskStatus, 'running' | 'working' | 'findings' | 'stages' | 'followup' | 'comments'> & Partial<Pick<TaskStatus, 'run'>>

/** Review candidates nothing has checked against the code yet (bin/flow cached_findings: "unconfirmed"). A review
 * card's status only counts them (`unchecked`); a build's, and an older engine's, sends them among the open ones. */
export function unconfirmed(s: Pick<TaskStatus, 'findings'>): boolean {
  return Boolean(s.findings?.unchecked) || (s.findings?.open ?? []).some((f) => f.confirmation_verdict === 'unconfirmed')
}

/** The run's progress, when it is this command's and still going. */
function workingOf(s: Pick<TaskStatus, 'working'>, command: string): Working | null {
  const w = toWorking(s.working)
  return w && w.command === command && active(w) ? w : null
}

/** Whether the reviews themselves are still writing their reports. */
function reviewsRunning(s: Pick<TaskStatus, 'stages'>, w: Working | null): boolean {
  return w?.phase === 'reviews' || (s.stages ?? []).some((st) => /^review-/.test(st.name) && st.status === 'running')
}

/** A round of this review that finished before: comments went up, or a follow-up round was kept. */
function finishedBefore(s: Pick<TaskStatus, 'followup' | 'comments'>): boolean {
  return Boolean(s.followup?.rounds?.length || s.comments?.posted?.length || s.comments?.drafts?.some((d) => d.posted))
}

/** A build's run is going: `flow run`, or `flow approve` or `flow next` gone on to it. Their lock names the command
 * the person ran; the run's progress says `run` whichever started it. */
function buildRunning(s: Pick<TaskStatus, 'running' | 'working'>): boolean {
  const commands = new Set(runs(s).map((r) => r.command))
  return ['run', 'next', 'approve'].some((c) => commands.has(c)) || Boolean(workingOf(s, 'run'))
}

export interface BuildFindings {
  /** The open findings the confirmation checked against the code, and a merge check's its confirmation did not get to
   * (`verified: unchecked`: listed with the "Not checked against the code" mark, holding nothing up). */
  open: Finding[]
  /** Candidates waiting for the check: listed nowhere, counted nowhere. */
  unchecked: number
  /** The one muted line in their place, or null. */
  line: string | null
  /** The reviews or the fix rounds still run (bin/flow findings_early): the rows shown are early, need nobody yet and
   * count nowhere. */
  early: boolean
  /** Found again under a new key and settled by an earlier decision, the code there unchanged: listed apart. */
  carried: NonNullable<NonNullable<TaskStatus['findings']>['carried']>
  /** Decided by the person other than with a fix (Drop, Note, Later), not on the Behaviour page: listed, folded,
   * saying what was decided. A fix made is the record's, so not here. */
  decided: Finding[]
}

export const REVIEWING_LINE = 'Reviewing. Findings show here once Flow has checked them against the code.'
export const UNCHECKED_LINE = "Some of what the reviews found isn't checked against the code yet. It shows here once Flow checks it."
export const EARLY_LINE = 'The reviews are still running. You can decide what shows here now, but none of it needs you until they finish.'

/** A build's findings as its Decisions tab lists them: a review's raw candidates, several naming the same
 * problem and some wrong, are not shown or counted until confirm-findings has checked them and folded the repeats.
 * While the reviews or the fix rounds still run, what was checked shows, early. */
export function buildFindings(s: Pick<TaskStatus, 'running' | 'working' | 'findings' | 'stages'>): BuildFindings {
  // One place per item: a finding a seen failure also shows is the Behaviour page's broken row, decided there.
  const claimed = claimedFindings(s)
  const all = (s.findings?.open ?? []).filter((f) => !claimed.has(f.key))
  const open = all.filter((f) => f.confirmation_verdict !== 'unconfirmed')
  const unchecked = all.length - open.length
  const running = buildRunning(s)
  const early = Boolean(s.findings?.early) && running
  const reviewing = running && (unchecked > 0 || reviewsRunning(s, workingOf(s, 'run')))
  const line = early && open.length ? EARLY_LINE : reviewing ? REVIEWING_LINE : unchecked ? UNCHECKED_LINE : null
  return { open, unchecked, line, early, carried: s.findings?.carried ?? [], decided: (s.findings?.decided ?? []).filter((f) => !claimed.has(f.key) && !f.decided?.made) }
}

/** Whether `tab` waits for the run, and how. */
export function runGate(s: Status, kind: 'build' | 'review', tab: GateTab): Gate {
  const commands = new Set(runs(s).map((r) => r.command))
  if (kind === 'build') {
    // A build's plan, behaviours and evidence are the approved plan and the live test pass: fine to show as they come.
    // Its findings are raw until the run checks them (before the fixes step): while nothing checked is there to show
    // (no checked finding, nothing an earlier round did), the tab waits; otherwise it lists only what was checked,
    // with one line for the rest (buildFindings).
    if (tab !== 'findings' || !buildRunning(s) || !unconfirmed(s)) return OPEN
    if (buildFindings(s).open.length || ledgerSummary(s.run?.loop?.ledger ?? []).rows.length) return OPEN
    return { state: 'waiting', working: workingOf(s, 'run') }
  }
  if (tab === 'findings') return OPEN
  // A follow-up round reviews the author's new commits and adds them to the walkthrough: the last round stays.
  if (commands.has('followup')) return { state: 'updating', working: null, again: 'followup' }
  if (!commands.has('review')) return OPEN
  const w = workingOf(s, 'review')
  // Decisions open once the findings are checked (the walkthrough may still be writing); the rest at the run's end.
  if (tab === 'decisions' && !reviewsRunning(s, w) && !unconfirmed(s)) return OPEN
  // What an earlier review confirmed is never hidden by a review running again: it stays listed and decidable under
  // the slim line, and what this run finds joins it once checked.
  const listed = tab === 'decisions' && (s.findings?.open ?? []).some((f) => f.confirmation_verdict !== 'unconfirmed')
  return finishedBefore(s) || listed ? { state: 'updating', working: w, again: 'review' } : { state: 'waiting', working: w }
}
