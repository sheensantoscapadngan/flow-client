// What a machine's page says of its line (src/shared/line.ts; design.md section 55): how many changes it works on at
// a time, how many it works on now and how many wait, and who goes next; an answer that is not a line is no control.
import { describe, expect, it } from 'vitest'
import { canStep, isLimit, LINE_MAX, LINE_MIN, lineNext, lineNow, notSaved, stepLimit, toLine, type LineCard, type MachineLine } from '@shared/line'

const card = (name: string, title = name, kind: LineCard['kind'] = 'build'): LineCard => ({ name, title, kind })
const l = (over: Partial<MachineLine> = {}): MachineLine => ({ limit: 3, working: [], waiting: [], ...over })

describe("the engine's answer", () => {
  it('is read as it is given: the number, who works, and who waits in the order they go', () => {
    expect(toLine({ limit: 3, working: [{ name: 'order-export', title: 'Order export', kind: 'build' }],
      waiting: [{ name: 'review-search', title: 'Search filters', kind: 'review' }, { name: 'coupon-codes', title: 'Coupon codes', kind: 'build' }] }))
      .toEqual({ limit: 3, working: [card('order-export', 'Order export')],
        waiting: [card('review-search', 'Search filters', 'review'), card('coupon-codes', 'Coupon codes')] })
  })

  it("reads a machine's report too, which names the cards by folder only", () => {
    expect(toLine({ limit: 2, working: ['order-export'], waiting: ['coupon-codes'] }))
      .toEqual({ limit: 2, working: [card('order-export')], waiting: [card('coupon-codes')] })
  })

  it('is no line when the answer is missing or odd, so an older Flow shows no control', () => {
    for (const odd of [null, undefined, '', 'no such endpoint', 3, [], {}, { working: [], waiting: [] }, { limit: '3' }, { limit: 0 }, { limit: -1 },
      { limit: 2.5 }, { limit: true }, { limit: Number.NaN }])
      expect(toLine(odd)).toBeNull()
  })

  it('keeps the number when the rest is odd, and leaves out a card it cannot read', () => {
    expect(toLine({ limit: 4 })).toEqual(l({ limit: 4 }))
    expect(toLine({ limit: 4, working: 'order-export', waiting: null })).toEqual(l({ limit: 4 }))
    expect(toLine({ limit: 1, working: [null, 7, '', {}, { title: 'No name' }, { name: 'order-export' }, { name: 'review-search', title: '', kind: 'other' }] }))
      .toEqual(l({ limit: 1, working: [card('order-export'), card('review-search')] }))
  })

  it('shows a number set past the most as it is', () => {
    expect(toLine({ limit: 20, working: [], waiting: [] })?.limit).toBe(20)
  })
})

describe('changing the number', () => {
  it('goes one step at a time, from 1 to 12', () => {
    expect([LINE_MIN, LINE_MAX]).toEqual([1, 12])
    expect(stepLimit(3, 1)).toBe(4)
    expect(stepLimit(3, -1)).toBe(2)
    expect(stepLimit(1, -1)).toBe(1)
    expect(stepLimit(12, 1)).toBe(12)
    // One set past the most by hand comes back within it on the first step down.
    expect(stepLimit(20, -1)).toBe(12)
  })

  it('has nothing to do at either end', () => {
    expect([canStep(1, -1), canStep(1, 1), canStep(12, 1), canStep(12, -1), canStep(20, 1), canStep(20, -1)]).toEqual([false, true, false, true, false, true])
  })

  it('sends only a whole number from 1 to 12', () => {
    expect([1, 3, 12].every(isLimit)).toBe(true)
    expect([0, 13, 2.5, -1, Number.NaN, '3', true, null, undefined].some(isLimit)).toBe(false)
  })
})

describe('what is there now', () => {
  it('is one quiet line: how many it works on, and how many wait', () => {
    expect(lineNow(l())).toBe('Nothing running now')
    expect(lineNow(l({ working: [card('a')] }))).toBe('Working on 1 now')
    expect(lineNow(l({ working: [card('a'), card('b')], waiting: [card('c')] }))).toBe('Working on 2 now · 1 waiting')
    expect(lineNow(l({ working: [card('a'), card('b'), card('c')], waiting: [card('d'), card('e')] }))).toBe('Working on 3 now · 2 waiting')
    // A turn just came free: the first one waiting starts by itself in a moment.
    expect(lineNow(l({ waiting: [card('c')] }))).toBe('Nothing running now · 1 waiting')
  })

  it('names who goes next by title, in order, and counts the rest', () => {
    expect(lineNext(l())).toBeNull()
    expect(lineNext(l({ waiting: [card('coupon-codes', 'Coupon codes')] }))).toBe('Next: Coupon codes')
    expect(lineNext(l({ waiting: [card('coupon-codes', 'Coupon codes'), card('review-search', 'Search filters', 'review')] })))
      .toBe('Next: Coupon codes, then Search filters')
    expect(lineNext(l({ waiting: [card('a', 'Coupon codes'), card('b', 'Search filters'), card('c'), card('d')] })))
      .toBe('Next: Coupon codes, then Search filters and 2 more')
  })
})

describe('a number that was not kept', () => {
  it('says why when Flow said, and to try again when it did not', () => {
    expect(notSaved("build-box's Flow cannot change this yet. Update Flow there.")).toBe("That was not saved: build-box's Flow cannot change this yet. Update Flow there.")
    expect([notSaved(), notSaved(null), notSaved('  ')]).toEqual(Array(3).fill('That was not saved. Try again.'))
  })
})
