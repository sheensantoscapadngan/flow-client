// How wide the app's columns are (ui/column.tsx draws them, each with the one handle): the sidebar, the list of chats,
// the files of a change, a replay's steps, and the Ask panel pinned to the side; and how tall the terminals panel at the
// page's foot is, by the same rules. Each starts at a width of its own, is dragged between its least and its most, and
// always leaves what is beside it the room that needs. The width a person chose is kept as they chose it: a smaller
// window shows the column narrower, and a wider one brings their width back.

export interface ColumnRule {
  /** The width before the person drags it, in the room there is. */
  start: number | ((room: number) => number)
  min: number
  max: number
  /** What it leaves of the room for what is beside it. In a room too small for both, the column keeps its least. */
  rest: number
}

const within = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

export const COLUMNS = {
  sidebar: { start: 220, min: 180, max: 400, rest: 520 },
  chats: { start: (room) => within(room * 0.26, 220, 280), min: 180, max: 480, rest: 440 },
  'changes-files': { start: (room) => (room <= 760 ? 220 : 300), min: 180, max: 640, rest: 360 },
  'replay-steps': { start: 208, min: 144, max: 480, rest: 260 },
  // The room its card has; the page moves over by this much (InlineAsk.tsx).
  'ask-pin': { start: (room) => within(room * 0.4, 360, 448), min: 320, max: 640, rest: 440 }
} satisfies Record<string, ColumnRule>
export type ColumnId = keyof typeof COLUMNS

/** The terminals panel's height, in the height of the page: the page above it always keeps some. */
export const TERMINALS_HEIGHT: ColumnRule = { start: 300, min: 140, max: Infinity, rest: 160 }

/** Where a handle is: on the side of a column, or along the top of a panel. */
export type Edge = 'left' | 'right' | 'top'

/** One arrow key press on a handle. */
export const COLUMN_STEP = 32

/** The widest a column goes in `room`. */
export function columnMax(room: number, r: ColumnRule): number {
  return Math.round(Math.max(r.min, Math.min(r.max, room - r.rest)))
}

/** A column in `room` px, at the width the person wants (null: they never dragged it), as it can be. */
export function columnWidth(want: number | null, room: number, r: ColumnRule): number {
  const w = want ?? (typeof r.start === 'number' ? r.start : r.start(room))
  return Math.round(within(w, r.min, columnMax(room, r)))
}

/** The width a column was left at, or null when none was kept or it makes no sense. */
export function readWidth(raw: string | null | undefined): number | null {
  const v = Number(raw || NaN)
  return Number.isFinite(v) && v > 0 && v < 10_000 ? v : null
}

/** The size a drag makes: the handle is on this `edge` of what was `was` px wide (along its top: tall), and the pointer
 * went `by` px to the right (along the top: down) since. */
export function draggedSize(was: number, by: number, edge: Edge): number {
  return edge === 'right' ? was + by : was - by
}

/** The size an arrow key makes (the handle moves the way the arrow points), or null for any other key. */
export function steppedSize(was: number, key: string, edge: Edge): number | null {
  const [back, on] = edge === 'top' ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
  return key === back ? draggedSize(was, -COLUMN_STEP, edge) : key === on ? draggedSize(was, COLUMN_STEP, edge) : null
}
