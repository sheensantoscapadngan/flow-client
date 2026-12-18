// What Flow's own review-fix rounds did with each finding, as the Decisions tab's Reviews section counts it (design.md
// section 19). The engine's ledger (bin/flow run_autofix, status `run.loop.ledger`) has one entry per finding per round,
// keyed across rounds by `key` (bin/flow finding_key), and keeps the candidates the confirmation threw out as
// "screened". A finding is counted once, with what happened to it last; one that only ever was screened is not a
// finding, only a number. The section's label says what needs the person; the totals stay inside the fold.
import { findingSplit, openOf } from './open'
import type { Finding, LedgerEntry, TaskStatus } from './types'

export interface LedgerSummary {
  /** One per finding, in the order first seen, each its latest entry that was not screened. */
  rows: LedgerEntry[]
  /** How many of them Flow fixed. */
  fixed: number
  /** Raised by a review and set aside when checked against the code, never confirmed in any round. */
  screened: number
}

export const LEDGER_FIXED = new Set(['applied', 'fixed'])

/**
 * One per finding, the latest entry of each. A finding a later round reworded under a new key (`same`: the engine's
 * fold, bin/flow ledger_same) is the finding it repeats: one row, with what happened to it last, at the first's place.
 */
export function ledgerSummary(ledger: LedgerEntry[]): LedgerSummary {
  const latest = new Map<string, LedgerEntry>()
  const thrownOut = new Set<string>()
  const same = new Map(ledger.filter((e) => e.same && e.same !== e.key).map((e) => [e.key, e.same!] as const))
  const lead = (k: string) => same.get(k) ?? k
  for (const e of ledger) {
    if (e.decision === 'screened') thrownOut.add(lead(e.key))
    else {
      const k = lead(e.key)
      const was = latest.get(k)
      if (!was || e.round >= was.round) latest.set(k, e)
    }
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
 * you" would speak too soon and the label says only "Reviews". `early`: the reviews or the fix rounds still run
 * (shared/rungate.ts buildFindings), so what shows needs nobody yet and nothing is counted.
 */
export function reviewsLabel(open: Pick<Finding, 'key' | 'pending_fix' | 'queued'>[], blocking: ReadonlySet<string>, checking: boolean, early = false): string {
  const undecided = open.filter((f) => !f.pending_fix && !f.queued)
  const need = undecided.filter((f) => blocking.has(f.key)).length
  return reviewsLabelOf({ need, more: undecided.length - need }, checking, early)
}

/** The label from the card's open list's split (shared/open.ts findingSplit): the same numbers the tab and the chat
 * say. */
export function reviewsLabelOf({ need, more }: { need: number; more: number }, checking: boolean, early = false): string {
  if (early) return 'Reviews · still running'
  const needs = `${need} need${need === 1 ? 's' : ''} you`
  if (need && more) return `Reviews · ${needs}, ${more} more to look at`
  if (need) return `Reviews · ${needs}`
  if (more) return `Reviews · ${more} to look at`
  return checking ? 'Reviews' : 'Reviews · nothing needs you'
}

/** The section's label on a card: from the card's open list when the engine sends one (bin/flow open_items), else
 * from the rows as an older engine's status has them. */
export function reviewsLabelFor(s: Pick<TaskStatus, 'open'>, open: Pick<Finding, 'key' | 'pending_fix' | 'queued'>[], blocking: ReadonlySet<string>, checking: boolean, early = false): string {
  const o = openOf(s)
  return o ? reviewsLabelOf(findingSplit(o), checking, early) : reviewsLabel(open, blocking, checking, early)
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
