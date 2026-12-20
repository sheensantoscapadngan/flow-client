// How wide a slide-over sheet is (behaviour/Side.tsx's Sheet: the plan, the code behind a reference, a conversation
// about a part). A sheet one reads opens at half the window; one that sits beside the page it talks about (a quoted
// part) opens narrow, so the part stays in view. Either is dragged wider or narrower by its left edge, and the width
// the person chose is remembered, as a share of the window, so it scales with the window.

/** The narrowest a sheet goes: below this its text no longer reads. */
export const SHEET_MIN = 400
/** What a sheet always leaves of the window beside it, so the card under it stays usable. */
export const PAGE_MIN = 360
/** The least of the page a sheet in the card's column keeps clear beside it: a row's title still reads and is one click
 * away. A column with less room than this beside the sheet is not squeezed into a sliver: the sheet sits over the
 * page's right side instead. */
export const PAGE_BESIDE_MIN = 200
/** A sheet that sits beside the page opens this wide. */
export const SHEET_NARROW = 480
/** One arrow key press on the sheet's edge. */
export const SHEET_STEP = 32

/** The width a sheet opens at before the person drags it: half the window for a sheet one reads, else SHEET_NARROW. */
export function defaultSheetWidth(win: number, wide: boolean): number {
  return wide ? win / 2 : SHEET_NARROW
}

/**
 * A sheet `want` px wide in a window `win` px wide, as it can be: at least SHEET_MIN, leaving PAGE_MIN of the window
 * beside it. In a window too narrow for both, the sheet keeps SHEET_MIN and the page gets what is left; never wider
 * than the window.
 */
export function sheetWidth(want: number, win: number): number {
  const max = Math.max(SHEET_MIN, win - PAGE_MIN)
  const w = Number.isFinite(want) ? want : SHEET_NARROW
  return Math.round(Math.min(win, Math.max(SHEET_MIN, Math.min(w, max))))
}

/** The width a sheet is remembered at (a share of the window), or null when none was kept or it makes no sense. */
export function readSheetRatio(raw: string | null | undefined): number | null {
  const v = Number(raw ?? NaN)
  return raw && Number.isFinite(v) && v > 0 && v < 1 ? v : null
}

/**
 * Where a sheet sits: on the right edge of the card's column, never over what is beside it (the browser pane, open
 * beside the card). `column` is that column's left and right on the window (null: the card has the window to itself);
 * `right` is how far the sheet's right edge is from the window's, `span` the width the sheet sizes itself in. In a
 * column too narrow for the sheet and PAGE_BESIDE_MIN of the page beside it, the page keeps its own width under the
 * sheet (`over`) rather than shrink to a sliver; the sheet still never covers the browser pane.
 */
export function sheetArea(column: { left: number; right: number } | null, win: number): { right: number; span: number; over: boolean } {
  if (!column || !(column.right > column.left)) return { right: 0, span: win, over: false }
  const right = Math.min(win, Math.max(0, column.right))
  const span = Math.round(right - Math.max(0, column.left))
  return { right: Math.round(win - right), span, over: span < SHEET_MIN + PAGE_BESIDE_MIN }
}
