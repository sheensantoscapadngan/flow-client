// Whether a card's tab shows what it holds, or waits for the run still writing it (design.md "Progress, not
// machinery"). A review writes Behaviour, Evidence and How it's built from its walkthrough and test pass, which it
// keeps only at its end, and its findings arrive as raw candidates from a dozen reviews (several naming the same
// problem) until confirm-findings checks them against the code and folds the repeats. Half of that is not worth
// reading, so the tab says what Flow is doing instead. Once a round has finished, the next one keeps it in view with
// one slim line.
import { active, toWorking, type Working } from './progress'
import { runs } from './running'
import type { TaskStatus } from './types'

/** The parts that can wait: a review's four record tabs, and a build's findings (inside its Decisions). */
export type GateTab = 'behaviour' | 'decisions' | 'evidence' | 'built' | 'findings'

export type Gate =
  | { state: 'open' }
  /** Nothing finished yet to show: the tab waits, saying what Flow is doing. */
  | { state: 'waiting'; working: Working | null }
  /** A later round runs: the last round's content stays, under a slim line. */
  | { state: 'updating'; working: Working | null; again: 'followup' | 'review' }

const OPEN: Gate = { state: 'open' }

type Status = Pick<TaskStatus, 'running' | 'working' | 'findings' | 'stages' | 'followup' | 'comments'>

/** Review candidates nothing has checked against the code yet (bin/flow cached_findings: "unconfirmed"). */
export function unconfirmed(s: Pick<TaskStatus, 'findings'>): boolean {
  return (s.findings?.open ?? []).some((f) => f.confirmation_verdict === 'unconfirmed')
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

/** Whether `tab` waits for the run, and how. */
export function runGate(s: Status, kind: 'build' | 'review', tab: GateTab): Gate {
  const commands = new Set(runs(s).map((r) => r.command))
  if (kind === 'build') {
    // A build's plan, behaviours and evidence are the approved plan and the live test pass: fine to show as they come.
    // Its findings are raw until the run checks them (before the fixes step).
    if (tab !== 'findings' || !commands.has('run') || !unconfirmed(s)) return OPEN
    return { state: 'waiting', working: workingOf(s, 'run') }
  }
  if (tab === 'findings') return OPEN
  // A follow-up round reviews the author's new commits and adds them to the walkthrough: the last round stays.
  if (commands.has('followup')) return { state: 'updating', working: null, again: 'followup' }
  if (!commands.has('review')) return OPEN
  const w = workingOf(s, 'review')
  // Decisions open once the findings are checked (the walkthrough may still be writing); the rest at the run's end.
  if (tab === 'decisions' && !reviewsRunning(s, w) && !unconfirmed(s)) return OPEN
  return finishedBefore(s) ? { state: 'updating', working: w, again: 'review' } : { state: 'waiting', working: w }
}
