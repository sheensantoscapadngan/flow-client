// What needs the person across Flow, in one place (design.md "Notifications"): the sidebar's counts, the number on the
// app's icon and the notifications all read it, so none says a number, or a card, another does not. No Node, no DOM.
import { isDone } from './done'
import { mineFor, waitingTiles, type Inbox, type InboxPr } from './inbox'
import { waitsOnYou } from './stages'
import type { TaskSummary } from './types'

/** The reviewers' comments waiting on the person on a card's own pull requests, as the inbox counts them. */
export const commentsWaiting = (inbox: Inbox | null | undefined, t: TaskSummary): number => mineFor(inbox, t)?.waiting ?? 0

/** Whether a card needs the person: its tile says so (shared/stages.ts waitsOnYou), or reviewers wait on them on its
 * pull request. A finished card never does. */
export const cardNeedsYou = (t: TaskSummary, inbox: Inbox | null | undefined): boolean =>
  !isDone(t) && (waitsOnYou(t) || commentsWaiting(inbox, t) > 0)

export interface NeedsYou {
  cards: TaskSummary[]
  /** The pull requests waiting for the person's review, with no card yet. */
  prs: InboxPr[]
  /** The sidebar's counts: Build's, and Review's with the pull requests. */
  build: number
  review: number
  /** The number on the app's icon: the two together. */
  total: number
}

export function whatNeedsYou(tasks: TaskSummary[] | undefined, inbox: Inbox | null | undefined): NeedsYou {
  const cards = (tasks ?? []).filter((t) => cardNeedsYou(t, inbox))
  const prs = waitingTiles(inbox, tasks)
  const review = cards.filter((t) => t.kind === 'review').length + prs.length
  const build = cards.filter((t) => (t.kind ?? 'build') === 'build').length
  return { cards, prs, build, review, total: build + review }
}
