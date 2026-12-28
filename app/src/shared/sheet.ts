// How wide a slide-over sheet is (behaviour/Side.tsx's Sheet: the plan, the code behind a reference, a conversation
// about a part). A sheet one reads opens at half the window; one that sits beside the page it talks about (a quoted
// part) opens narrow, so the part stays in view. Either is dragged wider or narrower by its left edge, and the width
// the person chose is remembered, as a share of the window, so it scales with the window.

/** The narrowest a sheet goes: below this its text no longer reads. */
export const SHEET_MIN = 400
/** What a sheet always leaves of the window beside it, so the card under it stays usable. */
export const PAGE_MIN = 360
/** What a sheet over the card's whole page always leaves of the page itself, beside the sidebar. */
export const PAGE_STRIP = 140
/** Where a sheet with no page around it starts: under the window's top bar. */
export const TOP_BAR = 40
/** A sheet that sits beside the page opens this wide. */
export const SHEET_NARROW = 480

/** The width a sheet opens at before the person drags it: half the window for a sheet one reads, else SHEET_NARROW. */
export function defaultSheetWidth(win: number, wide: boolean): number {
  return wide ? win / 2 : SHEET_NARROW
}

/** What a sheet leaves beside it when the page it is over starts `left` px from the window's left: a sidebar dragged
 * wide is never under the sheet, and some of the page always shows. */
export function besideSheet(left: number): number {
  return Math.max(PAGE_MIN, Math.round(left) + PAGE_STRIP)
}

/**
 * A sheet `want` px wide in a window `win` px wide, as it can be: at least SHEET_MIN, leaving `beside` (PAGE_MIN) of the
 * window beside it. In a window too narrow for both, the sheet keeps SHEET_MIN and the page gets what is left; never
 * wider than the window.
 */
export function sheetWidth(want: number, win: number, beside = PAGE_MIN): number {
  const max = Math.max(SHEET_MIN, win - beside)
  const w = Number.isFinite(want) ? want : SHEET_NARROW
  return Math.round(Math.min(win, Math.max(SHEET_MIN, Math.min(w, max))))
}

/** The width a sheet is remembered at (a share of the window), or null when none was kept or it makes no sense. */
export function readSheetRatio(raw: string | null | undefined): number | null {
  const v = Number(raw ?? NaN)
  return raw && Number.isFinite(v) && v > 0 && v < 1 ? v : null
}

/**
 * Where a sheet sits: in the card's own area, never over what is beside it or below it. `column` is the card's column
 * beside the browser pane, its left and right on the window (null: the card has the window's width, or the pane fills
 * the window); `page` is the top and bottom of the area the card scrolls in, under the top bar and above the terminals
 * panel docked at the card's foot (null: no page around the sheet, which then takes the window under the top bar).
 * `right` is how far the sheet's right edge is from the window's, `span` the width the sheet sizes itself in, `top`
 * where it starts and `bottom` how far its foot is from the window's.
 */
export function sheetArea(column: { left: number; right: number } | null, page: { top: number; bottom: number } | null,
  win: { width: number; height: number }): { right: number; span: number; top: number; bottom: number } {
  const top = page ? Math.round(Math.max(0, page.top)) : TOP_BAR
  const bottom = page ? Math.round(Math.max(0, win.height - page.bottom)) : 0
  if (!column || !(column.right > column.left)) return { right: 0, span: win.width, top, bottom }
  const right = Math.min(win.width, Math.max(0, column.right))
  return { right: Math.round(win.width - right), span: Math.round(right - Math.max(0, column.left)), top, bottom }
}
