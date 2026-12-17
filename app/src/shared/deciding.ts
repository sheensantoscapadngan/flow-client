// Deciding a build card's findings (design.md section 19, "Deciding never blocks"): each button only records the
// choice, the fixes start by themselves once every finding that needs the person is decided and one is a fix (one pass
// for all of them), and a decision made while Flow is busy is saved and applied when that work ends.
import type { DecisionChoice, Finding, TaskStatus } from './types'

/** What `flow decide` answered (bin/flow cmd_decide): saved for later, and whether the fixes are due now. */
export interface DecideOutcome {
  /** Flow was busy on the change: saved, and applied when its current work ends. */
  queued: boolean
  /** Every finding that needs the person is decided and a fix waits: start the fixes. */
  fixesDue: boolean
  /** An engine older than this: its Fix it records nothing until the fixes are made, so they start at once. */
  older: boolean
}

export function decideOutcome(value: unknown): DecideOutcome {
  const v = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  return { queued: v.queued === true, fixesDue: v.fixes_due === true, older: !('fixes_due' in v) }
}

/** The toast for a decision saved while Flow is busy. */
export const QUEUED_LINE = 'Saved. Flow applies it when its current work ends.'

/** Whether the fixes should start after a decision: due now, or Fix it on an engine that decides nothing more. */
export const startFixesAfter = (o: DecideOutcome, choice: DecisionChoice): boolean =>
  !o.queued && (o.fixesDue || (o.older && choice === 'fix'))

/** The fixes decided and not made yet. */
export const fixesWaiting = (s: Pick<TaskStatus, 'findings'>): number =>
  (s.findings?.open ?? []).filter((f) => f.pending_fix).length

type Offer = { kind: string } | null
/**
 * Whether the findings list offers Make the fixes now: only when the card's notice offers no way to make them, so one
 * button for it shows at a time. `notice` is null when the card shows no notice (an ended card).
 */
export const fixNowOnList = (notice: { primary: Offer; secondary: Offer } | null): boolean =>
  !notice || ![notice.primary, notice.secondary].some((a) => a?.kind === 'fix')

/** Decisions saved while Flow is busy that it has not applied yet. */
export const queuedDecisions = (s: Pick<TaskStatus, 'findings'>): number =>
  s.findings?.queued?.length ?? (s.findings?.open ?? []).filter((f) => f.queued).length

/**
 * Whether the fixes this window was waiting to start can start now: a decision it saved while Flow was busy has been
 * applied, or Flow was busy when they became due, and now nothing runs on the card. Due or not, the wait then ends.
 */
export function waitOver(s: Pick<TaskStatus, 'findings' | 'running'>): boolean {
  return !(s.running ?? []).length && queuedDecisions(s) === 0
}

const CHOICE_WORDS: Record<NonNullable<Finding['queued']>, string> = { fix: 'Fix it', drop: 'Drop', note: 'Note', defer: 'Later' }

/** A finding's row while its decision waits for Flow: "Saved: Drop. Flow applies it when its current work ends." */
export const queuedRowLine = (choice: NonNullable<Finding['queued']>): string =>
  `Saved: ${CHOICE_WORDS[choice]}. Flow applies it when its current work ends.`

/** How a finding's fix will be made, as its row says it, with where the line came from; null when nothing says. */
export function fixHow(f: Pick<Finding, 'pending_fix' | 'fix_note' | 'fix_how' | 'agreed_fix' | 'thread'>):
  { text: string; from: 'you' | 'thread' } | null {
  if (f.fix_how?.text) return f.fix_how
  // An engine older than fix_how: the person's line, as before.
  if (f.pending_fix && f.fix_note) return { text: f.fix_note, from: 'you' }
  if (f.agreed_fix) return { text: f.agreed_fix, from: 'thread' }
  return null
}

/** The line under "How it will be fixed" saying where the words came from. */
export const fixHowSource = (from: 'you' | 'thread'): string =>
  from === 'thread' ? 'As agreed in the thread below.' : 'Your line on how to fix it.'

/** The high-severity stop's sentence: how many need a decision, and, once some fixes wait, that they start after. */
export function findingsStopSays(left: number, waiting: number): string {
  const head = `${left === 1 ? 'A serious finding needs' : `${left} serious findings need`} your decision.`
  return waiting ? `${head} Flow makes the ${waiting === 1 ? 'fix' : `${waiting} fixes`} you chose once ${left === 1 ? 'it is' : 'they are'} decided.` : head
}

/** What the person typed on a finding's row before it was saved: kept across a refresh and a failed save. */
const drafts = new Map<string, { choice: 'fix' | 'drop' | 'note' | 'defer'; reason: string }>()
export const rowDraft = {
  get: (id: string) => drafts.get(id) ?? null,
  set: (id: string, d: { choice: 'fix' | 'drop' | 'note' | 'defer'; reason: string } | null) => (d ? drafts.set(id, d) : drafts.delete(id)),
  clear: () => drafts.clear()
}
