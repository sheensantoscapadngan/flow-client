// A slide-over sheet's width (shared/sheet.ts): half the window for a sheet one reads, kept between its own minimum
// and what the card beside it needs, and the width the person dragged it to read back safely.
import { describe, expect, it } from 'vitest'
import { defaultSheetWidth, PAGE_BESIDE_MIN, PAGE_MIN, readSheetRatio, sheetArea, SHEET_MIN, SHEET_NARROW, sheetWidth } from '../../src/shared/sheet'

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

describe('where a sheet sits', () => {
  it('takes the window when the card has it to itself', () => {
    expect(sheetArea(null, 1400)).toEqual({ right: 0, span: 1400, over: false })
  })

  // The guard for a row's pane covering the browser pane: the sheet sits on the card's column, its right edge where the
  // column ends, and sizes itself in the column, so it never reaches over what is beside the card.
  it('keeps to the card column beside the browser pane, never over it', () => {
    const column = { left: 220, right: 1020 }
    const area = sheetArea(column, 1440)
    expect(area).toEqual({ right: 420, span: 800, over: false })
    const width = sheetWidth(SHEET_NARROW, area.span)
    const left = 1440 - area.right - width
    expect(left).toBeGreaterThanOrEqual(column.left)
    expect(1440 - area.right).toBe(column.right)
  })

  it('treats a hidden column (the pane filling the window) as no column', () => {
    expect(sheetArea({ left: 0, right: 0 }, 1440)).toEqual({ right: 0, span: 1440, over: false })
  })

  // A column too narrow for a sheet and a usable page beside it: the page is not squeezed into a sliver, it keeps its
  // width under the sheet, and the sheet still stops where the browser pane starts.
  it('lets the page keep its width under a sheet in a column too narrow for both, never reaching the browser pane', () => {
    const area = sheetArea({ left: 220, right: 815 }, 1440)
    expect(area).toEqual({ right: 625, span: 595, over: true })
    expect(1440 - area.right - sheetWidth(SHEET_NARROW, area.span)).toBeGreaterThanOrEqual(220)
    expect(sheetArea({ left: 0, right: SHEET_MIN + PAGE_BESIDE_MIN }, 1440).over).toBe(false)
    expect(sheetArea({ left: 0, right: SHEET_MIN + PAGE_BESIDE_MIN - 1 }, 1440).over).toBe(true)
  })
})
