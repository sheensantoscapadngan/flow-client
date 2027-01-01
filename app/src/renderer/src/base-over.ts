// An update from the base branch that stopped, and was done since (shared/base.ts doneSince): what each card's status
// showed of it is kept here, across restarts, so the update's reason never comes back under the base line when the
// base branch moves on later. One list for every card, the cards seen last, so it never grows without end (a card
// deleted since is among the oldest, which go first). Storage that can't be used never breaks the line: the answer then
// holds for this window.
import { doneSince, type BaseView } from '../../shared/base'

const KEY = 'flow.base-over'
/** How many cards' answers are kept. */
export const KEPT_OVER = 200
/** Each card's update that was done since, by when it began; the newest last. */
let known: Map<string, string> | null = null

function all(): Map<string, string> {
  if (known) return known
  known = new Map()
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    if (Array.isArray(kept)) for (const e of kept) if (Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string') known.set(e[0], e[1])
  } catch {
    // storage off, or not a list: nothing kept
  }
  return known
}

function keep(card: string, started: string | null) {
  const list = all()
  list.delete(card)
  if (started !== null) list.set(card, started)
  for (const oldest of list.keys()) {
    if (list.size <= KEPT_OVER) break
    list.delete(oldest)
  }
  try {
    localStorage.setItem(KEY, JSON.stringify([...list]))
  } catch {
    // storage off, or full: it holds for this window
  }
}

/** The card's update that was done since, by when it began (baseLine's `over`): as its status shows now, else as it
 * showed before. Forgotten once Flow made another update of the card: that one speaks for itself. */
export function updateOver(card: string, v: BaseView | null): string | null {
  const was = all().get(card) ?? null
  const now = doneSince(v)
  if (now && now !== was) keep(card, now)
  else if (was && !now && v?.update?.started && v.update.started !== was) keep(card, null)
  return now ?? all().get(card) ?? null
}
