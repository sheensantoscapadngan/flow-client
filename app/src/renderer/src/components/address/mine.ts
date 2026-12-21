// The inbox's word on the person's own PRs (design.md section 21), for the views that are not the board: App keeps the
// inbox current (one background refresh in flow home, no polling per card) and publishes it here; a card reads its
// PRs' lines (each linked repository's too), and asks for a refresh after posting.
import { useSyncExternalStore } from 'react'
import { mineFor, type CardPrs, type Inbox, type MinePr } from '../../../../shared/inbox'

let inbox: Inbox | null = null
let refresh: () => void = () => {}
const listeners = new Set<() => void>()

export function publishInbox(next: Inbox | null, again: () => void) {
  refresh = again
  if (next === inbox) return
  inbox = next
  listeners.forEach((l) => l())
}

/** What the inbox says of a card's PRs: their threads waiting on the person, and changes requested (mineFor). */
export function useMinePr(card: CardPrs | null | undefined): MinePr | null {
  const now = useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => inbox)
  return mineFor(now, card)
}

export const refreshInbox = () => refresh()
