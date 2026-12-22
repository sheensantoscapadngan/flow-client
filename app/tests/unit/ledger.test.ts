// The Decisions tab's Reviews section (design.md section 19, shared/ledger.ts): its label says what needs the person,
// never the totals; inside the fold, each finding is counted once across rounds, with what happened to it
// last, and the candidates the check threw out are left out of "found".
import { describe, expect, it } from 'vitest'
import { LEDGER_FOLD, ledgerSummary, ledgerTotals, reviewsLabelFor, screenedLine } from '../../src/shared/ledger'
import { buildLeft } from '../../src/shared/findings'
import type { LedgerEntry, TaskStatus } from '../../src/shared/types'

const entry = (key: string, round: number, decision: string, title = key): LedgerEntry =>
  ({ key, round, decision, reason: '', id: key.split('@')[0], title, severity: 'medium', review: 'security' })
const row = (key: string, more: { pending_fix?: boolean } = {}) => ({ key, ...more })
/** The label a build card's Reviews section shows for these rows, the serious ones among them `blocking` (the
 * engine's `findings.blocking`, of the open ones), from an older engine's status (no open list): "needs you" is the
 * shared count of what is left there (shared/findings.ts buildLeft). */
const reviewsLabel = (open: ReturnType<typeof row>[], serious: Set<string>, checking: boolean) => {
  const blocking = new Set(open.map((f) => f.key).filter((k) => serious.has(k)))
  const s = { findings: { open, blocking: [...blocking] } } as unknown as TaskStatus
  return reviewsLabelFor(s, open, blocking, buildLeft(s, null).findings, checking)
}

describe('a finding reworded in a later round under a new key (the engine fold, `same`)', () => {
  it('is one row, with what happened to it last, at the first one’s place, and counts once', () => {
    const s = ledgerSummary([
      entry('SEC-1@aaa111', 1, 'deferred', 'Orders list leaks other shops'),
      entry('IMP-2@bbb222', 1, 'applied'),
      { ...entry('SEC-4@ddd444', 2, 'applied', 'The orders list shows orders of other shops'), same: 'SEC-1@aaa111' }
    ])
    expect(s.rows.map((e) => [e.key, e.decision])).toEqual([['SEC-4@ddd444', 'applied'], ['IMP-2@bbb222', 'applied']])
    expect(ledgerTotals(s)).toBe('2 found by the reviews in all, 2 fixed by Flow.')
  })

  it('a reworded one screened later never counts as one more set aside', () => {
    const s = ledgerSummary([
      entry('SEC-1@aaa111', 1, 'applied'),
      { ...entry('SEC-4@ddd444', 2, 'screened'), same: 'SEC-1@aaa111' }
    ])
    expect(s.rows).toHaveLength(1)
    expect(s.screened).toBe(0)
  })
})

describe('the review rounds count, inside the fold', () => {
  it('counts a finding seen in several rounds once, with what happened to it last', () => {
    const s = ledgerSummary([
      entry('SEC-1@aaa111', 1, 'deferred', 'Orders list leaks other shops'),
      entry('IMP-2@bbb222', 1, 'applied'),
      entry('SEC-1@aaa111', 2, 'applied', 'Orders list leaks other shops'),
      entry('IMP-3@ccc333', 2, 'rejected')
    ])
    expect(s.rows.map((e) => [e.key, e.round, e.decision])).toEqual([
      ['SEC-1@aaa111', 2, 'applied'], ['IMP-2@bbb222', 1, 'applied'], ['IMP-3@ccc333', 2, 'rejected']])
    expect(s.fixed).toBe(2)
    expect(ledgerTotals(s)).toBe('3 found by the reviews in all, 2 fixed by Flow.')
  })

  it('leaves out the ones the check threw out, and counts those only ever thrown out, once each', () => {
    const s = ledgerSummary([
      entry('IMP-1@aaa111', 1, 'screened'),
      entry('IMP-1@aaa111', 2, 'screened'),
      entry('CDX-4@ddd444', 1, 'screened'),
      // Thrown out once, confirmed in a later round: a finding, not a number.
      entry('SEC-2@eee555', 1, 'screened'),
      entry('SEC-2@eee555', 2, 'out_of_scope'),
      entry('IMP-5@fff666', 2, 'applied')
    ])
    expect(s.rows.map((e) => e.key)).toEqual(['SEC-2@eee555', 'IMP-5@fff666'])
    expect(s.rows.some((e) => e.decision === 'screened')).toBe(false)
    expect(s).toMatchObject({ fixed: 1, screened: 2 })
    expect(ledgerTotals(s)).toBe('2 found by the reviews in all, 1 fixed by Flow.')
  })

  it('keeps the last word that was not a throw-out when a later round throws the same one out', () => {
    const s = ledgerSummary([entry('IMP-1@aaa111', 1, 'applied'), entry('IMP-1@aaa111', 2, 'screened')])
    expect(s.rows.map((e) => e.decision)).toEqual(['applied'])
    expect(s).toMatchObject({ fixed: 1, screened: 0 })
  })

  it('words the fold without the big number, and the thrown-out ones in plain words', () => {
    expect(LEDGER_FOLD).toBe('What happened to the rest')
    expect(LEDGER_FOLD).not.toMatch(/\d/)
    expect(screenedLine(1)).toBe('1 more was raised and set aside: it did not hold up against the code.')
    expect(screenedLine(4)).toBe('4 more were raised and set aside: they did not hold up against the code.')
    expect(screenedLine(4)).not.toMatch(/screened/i)
  })
})

describe('the section label leads with what needs the person', () => {
  const serious = new Set(['SEC-1@a', 'SEC-2@b', 'BUG-3@c', 'BUG-4@d'])
  it('says how many need you, the Needs you rows, and how many more to look at; never the totals', () => {
    const open = [row('SEC-1@a'), row('SEC-2@b'), row('BUG-3@c'), row('BUG-4@d'), row('IMP-5@e')]
    expect(reviewsLabel(open, serious, false)).toBe('Reviews · 4 need you, 1 more to look at')
    expect(reviewsLabel(open.slice(0, 1), serious, false)).toBe('Reviews · 1 needs you')
    expect(reviewsLabel([row('IMP-5@e'), row('IMP-6@f')], serious, false)).toBe('Reviews · 2 to look at')
    expect(reviewsLabel(open, serious, false)).not.toMatch(/found|fixed/)
  })

  it('counts nothing decided: a fix waiting to be made needs nothing more', () => {
    const open = [row('SEC-1@a', { pending_fix: true }), row('BUG-3@c'), row('IMP-5@e', { pending_fix: true })]
    expect(reviewsLabel(open, serious, false)).toBe('Reviews · 1 needs you')
    expect(reviewsLabel([row('SEC-1@a', { pending_fix: true })], serious, false)).toBe('Reviews · nothing needs you')
  })

  it('says nothing needs you when so, but not while the reviews still run or their findings wait for the check', () => {
    expect(reviewsLabel([], serious, false)).toBe('Reviews · nothing needs you')
    expect(reviewsLabel([], serious, true)).toBe('Reviews')
    expect(reviewsLabel([row('BUG-3@c')], serious, true)).toBe('Reviews · 1 needs you')
  })
})
