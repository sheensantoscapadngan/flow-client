// What Flow's own review-fix rounds did with each finding, as the Decisions tab's Reviews section counts it (design.md
// section 19). The engine's ledger (bin/flow run_autofix, status `run.loop.ledger`) has one entry per finding per round,
// keyed across rounds by `key` (bin/flow finding_key), and keeps the candidates the confirmation threw out as
// "screened". A finding is counted once, with what happened to it last; one that only ever was screened is not a
// finding, only a number. The section's label says what needs the person; the totals stay inside the fold.
import type { Finding, LedgerEntry } from './types'

export interface LedgerSummary {
  /** One per finding, in the order first seen, each its latest entry that was not screened. */
  rows: LedgerEntry[]
  /** How many of them Flow fixed. */
  fixed: number
  /** Raised by a review and set aside when checked against the code, never confirmed in any round. */
  screened: number
}

export const LEDGER_FIXED = new Set(['applied', 'fixed'])

export function ledgerSummary(ledger: LedgerEntry[]): LedgerSummary {
  const latest = new Map<string, LedgerEntry>()
  const thrownOut = new Set<string>()
  for (const e of ledger) {
    if (e.decision === 'screened') thrownOut.add(e.key)
    else latest.set(e.key, e)
  }
  const rows = [...latest.values()]
  return {
    rows,
    fixed: rows.filter((e) => LEDGER_FIXED.has(e.decision)).length,
    screened: [...thrownOut].filter((k) => !latest.has(k)).length
  }
}

/**
 * The section's label: what needs the person, never the totals, which only weigh on them. "Needs you" is
 * the rows' own split: a serious finding (status `findings.blocking`, the row's Needs you chip) not decided yet; the
 * other undecided rows are "to look at". A row whose decision is saved or whose fix waits needs nothing. `checking`:
 * the reviews still run or their candidates wait for the check (shared/rungate.ts buildFindings), so "nothing needs
 * you" would speak too soon and the label says only "Reviews".
 */
export function reviewsLabel(open: Pick<Finding, 'key' | 'pending_fix' | 'queued'>[], blocking: ReadonlySet<string>, checking: boolean): string {
  const undecided = open.filter((f) => !f.pending_fix && !f.queued)
  const need = undecided.filter((f) => blocking.has(f.key)).length
  const more = undecided.length - need
  const needs = `${need} need${need === 1 ? 's' : ''} you`
  if (need && more) return `Reviews · ${needs}, ${more} more to look at`
  if (need) return `Reviews · ${needs}`
  if (more) return `Reviews · ${more} to look at`
  return checking ? 'Reviews' : 'Reviews · nothing needs you'
}

/** The fold under the rows, closed: no number, which is the big one. */
export const LEDGER_FOLD = 'What happened to the rest'

/** Inside the fold, once open: the totals, each finding counted once. */
export const ledgerTotals = (s: Pick<LedgerSummary, 'rows' | 'fixed'>): string =>
  `${s.rows.length} found by the reviews in all, ${s.fixed} fixed by Flow.`

/** Under the list of what happened to each: the ones the check set aside, as a number. */
export const screenedLine = (n: number): string =>
  n === 1 ? '1 more was raised and set aside: it did not hold up against the code.'
    : `${n} more were raised and set aside: they did not hold up against the code.`
