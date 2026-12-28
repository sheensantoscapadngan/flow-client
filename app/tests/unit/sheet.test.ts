// A slide-over sheet's width (shared/sheet.ts): half the window for a sheet one reads, kept between its own minimum
// and what the card beside it needs, and the width the person dragged it to read back safely.
import { describe, expect, it } from 'vitest'
import { besideSheet, defaultSheetWidth, PAGE_MIN, readSheetRatio, sheetArea, SHEET_MIN, SHEET_NARROW, sheetWidth, TOP_BAR } from '../../src/shared/sheet'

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

  it('leaves some of the page beside a sidebar of any width, never reaching over the sidebar', () => {
    // At the sidebar's own width, and hidden, as it was.
    expect(besideSheet(220)).toBe(PAGE_MIN)
    expect(besideSheet(0)).toBe(PAGE_MIN)
    expect(1440 - sheetWidth(1400, 1440, besideSheet(400))).toBeGreaterThan(400)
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
  const win = { width: 1440, height: 900 }
  /** The card's page under the top bar, to the window's foot. */
  const page = { top: 40, bottom: 900 }

  it('takes the window when the card has it to itself', () => {
    expect(sheetArea(null, page, { width: 1400, height: 900 })).toEqual({ right: 0, span: 1400, top: 40, bottom: 0 })
  })

  it('starts under the top bar when there is no page around it', () => {
    expect(sheetArea(null, null, win)).toEqual({ right: 0, span: 1440, top: TOP_BAR, bottom: 0 })
  })

  // The guard for a sheet covering the browser pane: the sheet sits on the card's column, its right edge where the
  // column ends, and sizes itself in the column, so it never reaches over what is beside the card.
  it('keeps to the card column beside the browser pane, never over it', () => {
    const column = { left: 220, right: 1020 }
    const area = sheetArea(column, page, win)
    expect(area).toEqual({ right: 420, span: 800, top: 40, bottom: 0 })
    const width = sheetWidth(SHEET_NARROW, area.span)
    const left = 1440 - area.right - width
    expect(left).toBeGreaterThanOrEqual(column.left)
    expect(1440 - area.right).toBe(column.right)
  })

  it('treats a hidden column (the pane filling the window) as no column', () => {
    expect(sheetArea({ left: 0, right: 0 }, page, win)).toEqual({ right: 0, span: 1440, top: 40, bottom: 0 })
  })

  // The guard for a sheet running down over the terminals panel at the card's foot: the sheet ends where the card's
  // page ends, beside the browser pane or not.
  it('ends where the card page ends, above a terminals panel', () => {
    const above = { top: 40, bottom: 620 }
    expect(sheetArea(null, above, win)).toMatchObject({ top: 40, bottom: 280 })
    expect(sheetArea({ left: 220, right: 1020 }, above, win)).toMatchObject({ right: 420, top: 40, bottom: 280 })
    // An update bar over the page moves the sheet's top down with it.
    expect(sheetArea(null, { top: 72, bottom: 900 }, win)).toMatchObject({ top: 72, bottom: 0 })
  })
})
