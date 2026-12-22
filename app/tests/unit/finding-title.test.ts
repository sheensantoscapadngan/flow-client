// A finding row's title and the line it opens with make one point, said once (shared/findings.ts sameAsTitle), and a
// finding merged from repeats shows where else they were found (otherPlaces, from bin/flow fold_findings `merged`).
import { describe, expect, it } from 'vitest'
import { otherPlaces, sameAsTitle } from '../../src/shared/findings'

describe('sameAsTitle', () => {
  it('reads the same sentence as the title once, whatever its case, end punctuation, or closing check', () => {
    expect(sameAsTitle('A shopper loses the coupon on a zero total', 'A shopper loses the coupon on a zero total.')).toBe(true)
    expect(sameAsTitle('Guests can no longer archive shared boards: intended?', 'guests can no longer archive shared boards.')).toBe(true)
    expect(sameAsTitle('Coupons drop on a zero total (BUG-1)', 'Coupons drop on a zero total')).toBe(true)
  })

  it('keeps a line that says more than the title', () => {
    expect(sameAsTitle('Coupons drop on a zero total', 'A shopper whose cart total is zero loses the coupon they typed.')).toBe(false)
    expect(sameAsTitle('Coupons drop on a zero total', null)).toBe(false)
  })
})

describe('otherPlaces', () => {
  it('lists each other place a repeat was found, once, and not the finding\'s own', () => {
    const f = {
      file: 'src/coupon-v2.tsx', line: 12, merged: [
        { id: 'BUG-1', key: 'BUG-1@aaaaaa', file: 'src/coupon-v1.tsx', line: 40 },
        { id: 'UX-1', key: 'UX-1@bbbbbb', file: 'src/coupon-v2.tsx', line: 12 },
        { id: 'ROB-1', key: 'ROB-1@cccccc', file: 'src/coupon-v1.tsx', line: 40 },
        { id: 'WRT-1', key: 'WRT-1@dddddd', file: 'docs/coupons.md', line: null },
        { id: 'QUA-1', key: 'QUA-1@eeeeee', file: null, line: null }
      ]
    }
    expect(otherPlaces(f)).toEqual([{ file: 'src/coupon-v1.tsx', line: 40, link: null }, { file: 'docs/coupons.md', line: null, link: null }])
    expect(otherPlaces({ file: 'src/a.ts', line: 1 })).toEqual([])
  })
})
