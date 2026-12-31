// A change waiting its turn (design.md section 55). A machine works on so many changes at a time (3 unless its number
// under Machines says otherwise); a build, a review or a check of new commits asked for beyond that waits in line and
// starts by itself when a change ahead of it is done or stops for the person. The line is never a wall: one that waits
// can be moved first (Build next) or taken out of the line, and nothing that works is ever stopped for it. This is the
// one reading of a card that waits, for its page's Next panel and its tile.
import { actionOfKind, runningEntries, savedIntents } from './intent'
import { placeWords } from './reasons'
import { waitOf } from './running'
import type { TaskStatus } from './types'

/** Where a card stands while its work waits for a turn. */
export interface TurnWait {
  /** Its place in line (1: next), and how many changes its machine works on at a time; null when not known yet. */
  n: number | null
  of: number | null
  /** What waits: the saved request (it starts by itself), or work started somewhere that waits in place. */
  intent: string | null
  entry: string | null
  /** What it will do: `run`, `review`, `followup`. */
  command: string
}

type Card = Pick<TaskStatus, 'entries' | 'intents' | 'line'>

const turn = (res: unknown): boolean => String(res ?? '').split(':')[0] === 'turn'
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : null)

/**
 * The card's work that waits for a turn, or null: when none does, and while anything else of the card's is at work
 * (the card then says what runs, and the one that waits keeps its own row under it). Flow's reply in a chat is not
 * work of the card's here: a person may talk about a change while its build waits.
 */
export function turnWait(s: Card | undefined): TurnWait | null {
  if (!s) return null
  const entries = runningEntries(s).filter((e) => !e.pending && !e.reserve)
  if (entries.some((e) => !waitOf(e))) return null
  const saved = savedIntents(s).find((i) => turn(i.waits?.res))
  if (saved) return { n: count(saved.waits?.n), of: count(saved.waits?.of), intent: saved.id, entry: null, command: actionOfKind(saved.kind) }
  const e = entries.find((x) => turn(waitOf(x)?.res))
  if (e) return { n: count(waitOf(e)?.n), of: count(waitOf(e)?.of), intent: null, entry: e.id, command: (e.what?.code ?? '').split('.')[1] ?? 'run' }
  // Approved with every turn taken, before the card's owner has saved its build (bin/flow run_or_wait_in_line).
  return s.line?.asked != null ? { n: null, of: null, intent: null, entry: null, command: 'run' } : null
}

const WHAT: Record<string, [starts: string, first: string]> = {
  run: ['The build', 'Build next'],
  review: ['The review', 'Review next'],
  followup: ['The check of the new commits', 'Check next']
}
const what = (t: TurnWait) => WHAT[t.command] ?? WHAT.run

/** The panel's sentence: "Waiting its turn: 2nd in line." */
export const turnSays = (t: TurnWait): string => `Waiting its turn${placeWords(t.n) ? `: ${placeWords(t.n)}` : ''}.`

/** Under it, why it waits and that nothing is needed: the machine's number, and that it starts by itself. */
export function turnNote(t: TurnWait): string {
  if (!t.of) return `${what(t)[0]} starts by itself when a change ahead of it is done or needs you.`
  const starts = t.of === 1 ? 'when that one is done or needs you' : 'when one of them is done or needs you'
  return `Its machine works on ${t.of} change${t.of === 1 ? '' : 's'} at a time. ${what(t)[0]} starts by itself ${starts}.`
}

/** Moving it first among the ones that wait: offered unless it already is, or its place is not known yet. */
export const turnFirst = (t: TurnWait): string | null => (t.n != null && t.n > 1 ? what(t)[1] : null)

/** Taking it out of the line: it never starts by itself then; the card offers its work again. */
export const TURN_LEAVE = 'Take out of line'

/** The card's status once Build next was clicked, until the engine says its place: next in line. One that already
 * says so is returned as it is. */
export function withTurnFirst<S extends Card>(s: S): S {
  const moves = (w: { res?: string; n?: number | null } | null | undefined): boolean => Boolean(w && turn(w.res) && w.n !== 1)
  if (![...(s.intents ?? []), ...(s.entries ?? [])].some((x) => moves(x.waits))) return s
  const first = <W extends { res?: string; n?: number | null } | null | undefined>(w: W): W => (moves(w) ? { ...w, n: 1 } as W : w)
  return { ...s, intents: (s.intents ?? []).map((i) => ({ ...i, waits: first(i.waits) })),
    entries: (s.entries ?? []).map((e) => ({ ...e, waits: first(e.waits) })) }
}

/** A tile's mark for a card that waits its turn: "2nd in line", "Next in line", or "In line" before its place is
 * known. */
export function turnBadge(line: { n?: number | null } | null | undefined): string | null {
  if (!line) return null
  const place = placeWords(line.n)
  return place ? place.replace(/^./, (c) => c.toUpperCase()) : 'In line'
}
