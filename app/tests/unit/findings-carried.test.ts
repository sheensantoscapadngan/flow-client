// Findings found again under a new key, decided before, and early findings while the reviews run (design.md
// section 19): what the Decisions tab's Reviews section says of them.
import { describe, expect, it } from 'vitest'
import { buildFindings, EARLY_LINE, REVIEWING_LINE } from '../../src/shared/rungate'
import { reviewsLabelFor } from '../../src/shared/ledger'
import { ASKED_AGAIN, decidedBeforeFold, decidedBeforeLabel, EARLIER_CHANGED, earlierChoice, earlierLine, earlierReadLine, earlierWhyLine } from '../../src/shared/earlier'
import type { TaskStatus } from '../../src/shared/types'

const finding = (key: string, over: Record<string, unknown> = {}) =>
  ({ key, id: key.split('@')[0], severity: 'high', title: key, confirmation_verdict: 'valid', ...over })
const build = (over: Record<string, unknown> = {}): TaskStatus => ({
  running: [{ lock: 'run', command: 'run', pid: 1 }],
  stages: [{ name: 'review-bugs', status: 'running' }],
  findings: { open: [finding('BUG-1@a'), finding('IMP-2@b', { severity: 'medium' })], blocking: [], early: true },
  ...over
}) as unknown as TaskStatus

describe('early findings: shown and decidable while the reviews run, needing nobody', () => {
  it('lists the checked rows, early, with their own line', () => {
    const b = buildFindings(build())
    expect(b.early).toBe(true)
    expect(b.open.map((f) => f.key)).toEqual(['BUG-1@a', 'IMP-2@b'])
    expect(b.line).toBe(EARLY_LINE)
  })

  it('counts none of them in the label, and says the reviews still run', () => {
    const b = buildFindings(build())
    expect(reviewsLabelFor(build(), b.open, new Set(), 0, Boolean(b.line), b.early)).toBe('Reviews · still running')
    expect(reviewsLabelFor(build(), b.open, new Set(), 0, Boolean(b.line), b.early)).not.toMatch(/need|look at/)
  })

  it('is not early once the run ended, whatever an old status said', () => {
    const b = buildFindings(build({ running: [] }))
    expect(b.early).toBe(false)
    expect(b.line).toBeNull()
  })

  it('says only "Reviewing" while nothing checked is there yet', () => {
    const b = buildFindings(build({ findings: { open: [finding('BUG-1@a', { confirmation_verdict: 'unconfirmed' })], early: true } }))
    expect(b.open).toEqual([])
    expect(b.line).toBe(REVIEWING_LINE)
  })
})

describe('a finding found again under a new key', () => {
  it('lists the ones settled by an earlier decision apart', () => {
    const carried = [{ key: 'BUG-1@c', id: 'BUG-1', severity: 'high', title: 'Shoppers see the wrong total',
      earlier: { key: 'BUG-1@a', choice: 'drop' as const, unchanged: true } }]
    const b = buildFindings(build({ running: [], findings: { open: [], carried } }))
    expect(b.carried.map((f) => f.key)).toEqual(['BUG-1@c'])
    expect(decidedBeforeFold(1)).toBe('Found again, decided before · 1')
    expect(decidedBeforeLabel(carried[0].earlier)).toBe('Decided before: Drop')
  })

  it('says what was decided before on one asked again, in the words a walkthrough choice uses', () => {
    expect(earlierLine({ choice: 'drop', note: 'only admins see it.' })).toBe('You answered this before as: Drop, only admins see it.')
    expect(earlierLine({ choice: 'defer' })).toBe('You answered this before as: Later.')
    expect(earlierChoice({ choice: 'fix', made: true })).toBe('Fix it (made)')
  })

  it('says why it is asked again: the code changed, or what it read then when it reads too differently', () => {
    expect(earlierReadLine({ why: 'changed', read: 'Totals skip archived orders' })).toBeNull()
    expect(earlierReadLine({})).toBeNull()
    expect(earlierReadLine({ why: 'reworded', read: 'Totals skip archived orders' })).toBe('It read then: Totals skip archived orders')
  })

  it('says the code changed only when it did, and "Reworded since you decided it" when only the words did', () => {
    expect(earlierWhyLine({ why: 'changed', unchanged: false })).toBe(EARLIER_CHANGED)
    expect(earlierWhyLine({ why: 'reworded', unchanged: true, read: 'Totals skip archived orders' }))
      .toBe('Reworded since you decided it. It read then: Totals skip archived orders')
    expect(earlierWhyLine({ why: 'reworded', unchanged: true })).toBe('Reworded since you decided it.')
    // An older engine with no `why`: the code line only when it says the code changed.
    expect(earlierWhyLine({ unchanged: false })).toBe(EARLIER_CHANGED)
    expect(earlierWhyLine({ unchanged: true })).toBeNull()
    // Asked again (tier c) is never a carried row's "Decided before".
    expect(ASKED_AGAIN).toBe('Asked again')
    expect(decidedBeforeLabel({ choice: 'drop' })).not.toContain(ASKED_AGAIN)
  })
})
