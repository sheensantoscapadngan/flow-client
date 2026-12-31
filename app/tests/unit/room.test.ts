// A conversation keeps its room (shared/room.ts): where the Next panel's lines fold over a chat, what the fold line
// says, and how tall the opened panel may get. tests/e2e/room.spec.mts guards the same on the screen.
import { describe, expect, it } from 'vitest'
import { ABOVE_OPEN, FIRST, FOLD_LINE, foldAt, foldWords, openRoom, REST_LINES, ROOM_MIN, SAYS_LINES, SAYS_LINES_OPEN, type RoomRow } from '../../src/shared/room'

/** Rows of one line each (18px, 2 between), as the panel's notes are; `needs` names the ones that need the person. */
const lines = (n: number, needs: number[] = []): RoomRow[] => Array.from({ length: n }, (_, i) => ({ top: i * 20, bottom: i * 20 + 18, needs: needs.includes(i) }))

describe('where the lines fold', () => {
  it('up to three lines show whole, with no fold line', () => {
    for (const n of [0, 1, 2, 3]) expect(foldAt(lines(n))).toEqual({ shown: n, clip: null, hidden: 0, needs: 0 })
  })

  it('more than three: two show, and the rest is behind the fold line, which fits where the third was', () => {
    expect(foldAt(lines(4))).toEqual({ shown: 2, clip: 38, hidden: 2, needs: 0 })
    expect(foldAt(lines(9))).toEqual({ shown: 2, clip: 38, hidden: 7, needs: 0 })
    expect(38 + FOLD_LINE).toBeLessThanOrEqual(REST_LINES)
  })

  it('no row is cut in half: the cut is always the foot of the last row that shows', () => {
    const rows: RoomRow[] = [{ top: 0, bottom: 18, needs: false }, { top: 20, bottom: 56, needs: false }, { top: 58, bottom: 76, needs: false }]
    expect(foldAt(rows)).toMatchObject({ shown: 1, clip: 18, hidden: 2 })
  })

  it('counts the folded rows that need the person', () => {
    expect(foldAt(lines(6, [0, 3, 5]))).toMatchObject({ shown: 2, hidden: 4, needs: 2 })
  })

  it('one short line alone is never hidden, but one tall thing is', () => {
    // Three lines and a little: the fold line would take the room the fourth frees.
    const short: RoomRow[] = [{ top: 0, bottom: 18, needs: false }, { top: 20, bottom: 38, needs: false }, { top: 44, bottom: 66, needs: false }]
    expect(foldAt(short)).toMatchObject({ shown: 3, hidden: 0, clip: null })
    // Two lines and a log.
    const log: RoomRow[] = [{ top: 0, bottom: 18, needs: false }, { top: 20, bottom: 38, needs: false }, { top: 44, bottom: 344, needs: false }]
    expect(foldAt(log)).toMatchObject({ shown: 2, hidden: 1, clip: 38 })
  })

  it('the first row is never behind the fold while it is no taller than a run’s own line', () => {
    // A run's line (its bar, the step, what it is doing now), then notes: it shows, and the fold line comes under it.
    const run: RoomRow[] = [{ top: 0, bottom: 53, needs: false }, { top: 59, bottom: 77, needs: true }, { top: 79, bottom: 97, needs: false }]
    expect(foldAt(run)).toEqual({ shown: 1, clip: 53, hidden: 2, needs: 1 })
    // Far past its usual time it says so on one more line: alone, it shows whole with no fold line.
    expect(foldAt([{ top: 0, bottom: 71, needs: false }])).toEqual({ shown: 1, clip: null, hidden: 0, needs: 0 })
    expect(foldAt([{ top: 0, bottom: FIRST, needs: false }, { top: FIRST + 6, bottom: FIRST + 306, needs: false }])).toMatchObject({ shown: 1, clip: FIRST, hidden: 1 })
    // Its steps opened, it is a tall thing like any other.
    expect(foldAt([{ top: 0, bottom: FIRST + 1, needs: false }, { top: FIRST + 7, bottom: FIRST + 25, needs: false }])).toMatchObject({ shown: 0, clip: 0, hidden: 2 })
  })

  it('a first row taller than the room folds too, leaving the sentence, the buttons and the fold line', () => {
    expect(foldAt([{ top: 0, bottom: 300, needs: false }])).toEqual({ shown: 0, clip: 0, hidden: 1, needs: 0 })
  })
})

describe('what the fold line says', () => {
  it('how many lines it holds, and when one of them needs the person', () => {
    expect(foldWords({ open: false, hidden: 4, needs: 0 })).toEqual({ label: 'Show 4 more', needs: '' })
    expect(foldWords({ open: false, hidden: 4, needs: 1 })).toEqual({ label: 'Show 4 more', needs: '1 needs you' })
    expect(foldWords({ open: false, hidden: 4, needs: 2 })).toEqual({ label: 'Show 4 more', needs: '2 need you' })
  })

  it('Show all when only the sentence is cut, Show less once opened', () => {
    expect(foldWords({ open: false, hidden: 0, needs: 0 }).label).toBe('Show all')
    expect(foldWords({ open: true, hidden: 4, needs: 1 })).toEqual({ label: 'Show less', needs: '' })
  })
})

describe('how tall the opened panel gets', () => {
  const says = { now: 19, all: 19, line: 19 }

  it('grows until the part above the conversation takes two thirds of the page', () => {
    // A 900px page, 350 of it above the conversation, 400 of conversation showing.
    const o = openRoom({ page: 900, above: 350, room: 400, says, lines: { now: 38, folded: 38 } })
    expect(o).toEqual({ says: 19, lines: 38 + 900 * ABOVE_OPEN - 350 })
  })

  it('never leaves less of the conversation than ROOM_MIN', () => {
    const o = openRoom({ page: 720, above: 350, room: 200, says, lines: { now: 38, folded: 38 } })
    expect(o.lines).toBe(38 + 200 - ROOM_MIN)
  })

  it('says the same whether it is measured folded or opened', () => {
    const folded = openRoom({ page: 720, above: 350, room: 200, says, lines: { now: 38, folded: 38 } })
    const opened = openRoom({ page: 720, above: 350 + 60, room: 200 - 60, says, lines: { now: 98, folded: 38 } })
    expect(opened).toEqual(folded)
  })

  it('is never shorter than the folded panel, however little room there is', () => {
    expect(openRoom({ page: 640, above: 400, room: 90, says, lines: { now: 38, folded: 38 } })).toEqual({ says: 19, lines: 38 })
  })

  it('a long sentence grows first, to eight lines at most, then the lines', () => {
    const long = { now: SAYS_LINES * 19, all: 20 * 19, line: 19 }
    const o = openRoom({ page: 900, above: 400, room: 400, says: long, lines: { now: 38, folded: 38 } })
    expect(o.says).toBe(SAYS_LINES_OPEN * 19)
    expect(o.lines).toBe(38 + (900 * ABOVE_OPEN - 400) - (SAYS_LINES_OPEN - SAYS_LINES) * 19)
    // With room for two lines more, the sentence takes them and the lines stay as they were.
    const tight = openRoom({ page: 900, above: 400, room: ROOM_MIN + 38, says: long, lines: { now: 38, folded: 38 } })
    expect(tight).toEqual({ says: (SAYS_LINES + 2) * 19, lines: 38 })
  })

  it('with no conversation to measure, only the page bounds it', () => {
    expect(openRoom({ page: 900, above: 350, room: null, says, lines: { now: 38, folded: 38 } }).lines).toBe(38 + 250)
  })
})
