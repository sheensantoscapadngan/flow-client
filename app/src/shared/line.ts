// A machine's line (design.md section 55): a machine works on a set number of changes at a time, and the builds and
// reviews asked for beyond that wait their turn and start by themselves. Its page shows the number with a way to
// change it, and one quiet line with how many it works on now and how many wait. The engine's part is lib/flowapi.py
// `line`. No Node, no DOM: unit-tested.

/** A card in the line: its folder name, its title, and whether it is a change or a review. */
export interface LineCard {
  name: string
  title: string
  kind: 'build' | 'review'
}

/** GET /api/machine/line: how many cards the machine works on at a time, the ones that hold a turn now, and the ones
 * waiting for one in the order they go. */
export interface MachineLine {
  limit: number
  working: LineCard[]
  waiting: LineCard[]
}

/** `line` in a machine's capacity (lib/flowcapacity.py line): the same, the cards by folder name only. */
export interface LineReport {
  limit: number
  working: string[]
  waiting: string[]
}

/** The fewest and the most a machine can be set to work on at a time (lib/flowapi.py LINE_MAX). */
export const LINE_MIN = 1
export const LINE_MAX = 12

/** A card as the engine names it: by folder name alone (a capacity report), or with its title and kind. One without
 * a title goes by its name, as the engine itself falls back. */
function toCard(c: unknown): LineCard | null {
  if (typeof c === 'string') return c ? { name: c, title: c, kind: 'build' } : null
  if (!c || typeof c !== 'object') return null
  const { name, title, kind } = c as { name?: unknown; title?: unknown; kind?: unknown }
  if (typeof name !== 'string' || !name) return null
  return { name, title: typeof title === 'string' && title ? title : name, kind: kind === 'review' ? 'review' : 'build' }
}

const toCards = (list: unknown): LineCard[] => (Array.isArray(list) ? list.map(toCard).filter((c): c is LineCard => c !== null) : [])

/** The engine's answer as a line, or null when it is not one (a Flow older than the line answers nothing): the page
 * then shows no control at all. A card it can't read is left out; the number must be a whole one from 1 up. */
export function toLine(data: unknown): MachineLine | null {
  if (!data || typeof data !== 'object') return null
  const { limit, working, waiting } = data as { limit?: unknown; working?: unknown; waiting?: unknown }
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < LINE_MIN) return null
  return { limit, working: toCards(working), waiting: toCards(waiting) }
}

/** Whether a number can be sent as a machine's new one: a whole number from LINE_MIN to LINE_MAX. */
export const isLimit = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= LINE_MIN && n <= LINE_MAX

/** The number one step down (`by` -1) or up (+1), kept within what a machine can be set to. One set past the most by
 * hand (its settings file) stays as it is on a step up, and comes back within it on a step down. */
export function stepLimit(limit: number, by: number): number {
  const to = Math.min(Math.max(limit + by, LINE_MIN), LINE_MAX)
  return by > 0 ? Math.max(to, limit) : to
}

/** Whether a step would change the number: the − has nothing to do at the fewest, the + at the most. */
export const canStep = (limit: number, by: number) => stepLimit(limit, by) !== limit

/** The section's heading, and what the number means. */
export const LINE_LABEL = 'Changes at a time'
export const LINE_WORDS = 'Flow builds and reviews this many changes here at once. The rest wait their turn and start by themselves.'

/** What is there now, in one quiet line: "Working on 2 now · 1 waiting", "Nothing running now". */
export function lineNow(l: Pick<MachineLine, 'working' | 'waiting'>): string {
  const working = l.working.length ? `Working on ${l.working.length} now` : 'Nothing running now'
  return l.waiting.length ? `${working} · ${l.waiting.length} waiting` : working
}

/** How many of the waiting cards are named before the rest are counted. */
const NAMED = 2

/** Who goes next, by title, in the order they go: "Next: Order export, then Search filters and 2 more"; null when
 * nothing waits. */
export function lineNext(l: Pick<MachineLine, 'waiting'>): string | null {
  if (!l.waiting.length) return null
  const more = l.waiting.length - NAMED
  return `Next: ${l.waiting.slice(0, NAMED).map((c) => c.title).join(', then ')}${more > 0 ? ` and ${more} more` : ''}`
}

/** What is said when a new number was not kept: why, when Flow said. The old number is back by then. */
export const notSaved = (why?: string | null) => (why?.trim() ? `That was not saved: ${why.trim()}` : 'That was not saved. Try again.')
