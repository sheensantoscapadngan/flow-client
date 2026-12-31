// A conversation keeps its room (design.md section 24, "Over a conversation"). On a page that hosts a conversation,
// what sits above it is bounded. The card's head, the tabs and the chat row are a few lines by design; the Next panel is
// the part that grows (a long error, many notes, what runs and what waits, a log), so the panel gives way. It always
// shows its sentence and its buttons. Under them it shows three lines at most, and the rest folds behind one line,
// "Show 4 more". Opened, the panel shows everything, and scrolls in place once the part above the conversation would
// pass two thirds of the page.
//
// The numbers are pixels of the page (a line of the panel is 18, with 2 between lines):
//   REST_LINES  the most the panel's lines take while folded: three lines, or two and the fold line.
//   FIRST       the first line shows whole up to this height, with the fold line under it when more follows: over a
//               chat it is the run's own line (its bar, the step, what it is doing now and, far past its usual time,
//               that it is late), and what Flow is doing now is never behind the fold.
//   FOLD_LINE   the fold line itself, with the space over it.
//   SAYS_LINES  the lines of the sentence that show while folded (a stop's sentence can carry a long error).
//   ABOVE_OPEN  the share of the page the part above the conversation may take once the person opened the panel.
//   ROOM_MIN    the least of the conversation that stays in sight under an opened panel: about six lines of a message.
// The fold is the same in every window, so the panel never changes with the window's size; only the opened panel's
// height follows the page. renderer/src/ui/room.tsx measures the lines and applies this; tests/unit/room.test.ts and
// tests/e2e/room.spec.mts guard it.

export const REST_LINES = 64
export const FOLD_LINE = 22
export const FIRST = 90
export const SAYS_LINES = 3
export const ABOVE_OPEN = 2 / 3
export const ROOM_MIN = 140
/** The lines of a long sentence that show once the panel is opened; past them the sentence scrolls in place. */
export const SAYS_LINES_OPEN = 8

/** One line of the panel under its sentence, measured from the top of those lines. */
export interface RoomRow {
  top: number
  bottom: number
  /** It needs the person (a note with the amber dot). */
  needs: boolean
}

/** What an opened panel is measured against, in pixels. */
export interface RoomSizes {
  /** The page's height, and how far down it the part above the conversation ends now. */
  page: number
  above: number
  /** How much of the conversation shows now; null when the page shows none to measure. */
  room: number | null
  /** The sentence: its height now, its whole height, and one line of it. */
  says: { now: number; all: number; line: number }
  /** The lines under it: their height now, and the height they are cut at while folded. */
  lines: { now: number; folded: number }
}

/**
 * How tall the opened panel's sentence and lines may be before each scrolls in place. They grow from their folded
 * heights by what the page can give: until the part above the conversation takes ABOVE_OPEN of the page, and never
 * past the point where less than ROOM_MIN of the conversation would show. The sentence grows first (to
 * SAYS_LINES_OPEN lines at most), then the lines. Neither is ever shorter than it is folded.
 */
export function openRoom(z: RoomSizes): { says: number; lines: number } {
  const says = Math.min(z.says.all, SAYS_LINES * z.says.line)
  const grown = z.says.now - says + (z.lines.now - z.lines.folded)
  const share = z.page * ABOVE_OPEN - (z.above - grown)
  const slack = z.room == null ? Infinity : z.room + grown - ROOM_MIN
  const extra = Math.max(0, Math.floor(Math.min(share, slack)))
  const more = Math.min(Math.max(0, Math.min(z.says.all, SAYS_LINES_OPEN * z.says.line) - says), extra)
  return { says: says + more, lines: z.lines.folded + extra - more }
}

/** What a fold shows: how many rows, the height they are cut at (null: nothing is cut), and what is behind the line. */
export interface RoomFold {
  shown: number
  clip: number | null
  hidden: number
  /** How many of the hidden rows need the person. */
  needs: number
}

/**
 * Where the rows fold: every row when they fit in `budget`; otherwise the rows that fit above the fold line, cut at
 * the last one's foot, so no row is ever half shown. One short row alone is never hidden ("Show 1 more" would take
 * the line it frees), but one tall row is (a log, a run's opened steps). The first row shows whenever it is no taller
 * than FIRST, with the fold line under it when more follows: over a chat it is the run's own line, and what Flow is
 * doing now is never behind the fold.
 */
export function foldAt(rows: RoomRow[], budget = REST_LINES): RoomFold {
  const all: RoomFold = { shown: rows.length, clip: null, hidden: 0, needs: 0 }
  const height = rows.length ? rows[rows.length - 1].bottom : 0
  if (height <= budget) return all
  let shown = 0
  while (shown < rows.length && rows[shown].bottom <= budget - FOLD_LINE) shown++
  if (!shown && rows[0].bottom <= FIRST) shown = 1
  const rest = rows.slice(shown)
  if (!rest.length || (rest.length === 1 && rest[0].bottom - rest[0].top <= FOLD_LINE)) return all
  return { shown, clip: shown ? rows[shown - 1].bottom : 0, hidden: rest.length, needs: rest.filter((r) => r.needs).length }
}

/**
 * The fold line's words: "Show 4 more", and "1 needs you" beside it when a hidden line needs the person, so a fold
 * never hides that silently. With only the sentence cut short, "Show all". Opened, "Show less".
 */
export function foldWords(f: { open: boolean; hidden: number; needs: number }): { label: string; needs: string } {
  if (f.open) return { label: 'Show less', needs: '' }
  return { label: f.hidden ? `Show ${f.hidden} more` : 'Show all', needs: f.needs ? `${f.needs} ${f.needs === 1 ? 'needs' : 'need'} you` : '' }
}
