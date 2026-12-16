// A slide-over sheet's width (shared/sheet.ts): half the window for a sheet one reads, kept between its own minimum
// and what the card beside it needs, and the width the person dragged it to read back safely.
import { describe, expect, it } from 'vitest'
import { defaultSheetWidth, PAGE_MIN, readSheetRatio, SHEET_MIN, SHEET_NARROW, sheetWidth } from '../../src/shared/sheet'

describe('defaultSheetWidth', () => {
  it('opens a sheet one reads (the plan) at half the window, and one beside the page narrow', () => {
    expect(defaultSheetWidth(1158, true)).toBe(579)
    expect(defaultSheetWidth(1600, true)).toBe(800)
    expect(defaultSheetWidth(1158, false)).toBe(SHEET_NARROW)
  })
})

describe('sheetWidth', () => {
  it('keeps a width that fits as it is', () => {
    expect(sheetWidth(579, 1158)).toBe(579)
    expect(sheetWidth(700.4, 1440)).toBe(700)
  })

  it('never goes under its minimum', () => {
    expect(sheetWidth(120, 1440)).toBe(SHEET_MIN)
    expect(sheetWidth(-50, 1440)).toBe(SHEET_MIN)
  })

  it('always leaves the card beside it a usable width', () => {
    expect(sheetWidth(1400, 1440)).toBe(1440 - PAGE_MIN)
    expect(sheetWidth(2000, 1158)).toBe(1158 - PAGE_MIN)
  })

  it('in a window too narrow for both, keeps its minimum, and never runs past the window', () => {
    expect(sheetWidth(579, 700)).toBe(SHEET_MIN)
    expect(sheetWidth(579, 360)).toBe(360)
  })

  it('falls back to the narrow width for a width that is not a number', () => {
    expect(sheetWidth(NaN, 1440)).toBe(SHEET_NARROW)
  })
})

describe('readSheetRatio', () => {
  it('reads back a share of the window', () => {
    expect(readSheetRatio('0.62')).toBe(0.62)
  })

  it('has nothing for no value, or one that is not a share of the window', () => {
    for (const raw of [null, undefined, '', 'wide', '0', '1', '1.5', '-0.2', 'NaN']) expect(readSheetRatio(raw)).toBeNull()
  })
})
