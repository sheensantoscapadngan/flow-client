import { describe, expect, it } from 'vitest'
import { openDisagreements, seamDecided, seamsUnchecked, toSeams } from '../../src/shared/multi'
import { checkMark, DEVIATIONS_ASIDE, GLANCE_ASIDE, NOT_CHECKED, NOT_CONFIRMED, verifiedOf } from '../../src/shared/verified'

describe('how an item is known (verified)', () => {
  it('reads what the engine set, and nothing it did not', () => {
    expect(['confirmed', 'observed', 'unchecked', 'plan', 'valid', undefined, 3].map((v) => verifiedOf({ verified: v })))
      .toEqual(['confirmed', 'observed', 'unchecked', 'plan', null, null, null])
    expect(verifiedOf(null)).toBeNull()
  })

  it('marks only what nothing checked, in the same words everywhere', () => {
    expect(checkMark({ verified: 'unchecked' })).toBe(NOT_CHECKED)
    expect(NOT_CHECKED).toBe('Not checked against the code')
    expect(checkMark({ verified: 'unchecked', confirmation_verdict: 'unsure' })).toBe(NOT_CONFIRMED)
    expect(checkMark({ verified: 'confirmed', confirmation_verdict: 'valid' })).toBeNull()
    expect(checkMark({ verified: 'observed' })).toBeNull()
    // A plan review finding about the plan's own text has no claim about the code to check.
    expect(checkMark({ verified: 'plan' })).toBeNull()
    // An older engine said nothing: no mark rather than a wrong one.
    expect(checkMark({ confirmation_verdict: 'valid' })).toBeNull()
  })

  it("labels the build's own account and a PR's glance as not checked", () => {
    expect(DEVIATIONS_ASIDE).toMatch(/^As the build reported it, not checked against the code$/)
    expect(GLANCE_ASIDE).toMatch(/Not checked against the code$/)
  })
})

describe('seams between repositories, through their finding', () => {
  const raw = [
    { sides: ['api/orders.ts:4'], what: 'the order id', ok: true, verified: 'unchecked' },
    { sides: ['api/orders.ts:9', 'web:src/list.ts:2'], what: 'the status names', ok: false, finding: 'XR-1', title: 'The web list knows only two statuses', verified: 'confirmed' },
    { sides: ['api/orders.ts:12', 'web:src/list.ts:8'], what: 'the page size', ok: false, finding: 'XR-2', title: 'The pages differ', verified: 'confirmed', decided: 'drop' }
  ]

  it('keeps how each is known and what the person decided', () => {
    const s = toSeams(raw)
    expect(s.map((x) => [x.verified, x.decided])).toEqual([['unchecked', null], ['confirmed', null], ['confirmed', 'drop']])
    expect(s.map(seamDecided)).toEqual([null, null, 'You dropped it'])
  })

  it('counts only the disagreements still open, and says when any rests on the review alone', () => {
    const s = toSeams(raw)
    expect(openDisagreements(s)).toBe(1)
    expect(seamsUnchecked(s)).toBe(true)
    expect(seamsUnchecked(toSeams(raw.slice(1)))).toBe(false)
  })
})
