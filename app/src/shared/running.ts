// What is running on a task, as the card means it.
import type { TaskStatus } from './types'

/**
 * The commands holding the task's locks that are runs, not conversations. A chat turn holds a lock too (`plan`,
 * `discuss`, `thread`, and a card's extra chats: `chat`, bin/flow CHAT_LOCKS), but the chat shows it and stops it itself: it is not a run of the card.
 */
const CHAT_COMMANDS = new Set(['plan', 'discuss', 'thread', 'chat'])

export const runs = (s: Pick<TaskStatus, 'running'>) => (s.running ?? []).filter((r) => !CHAT_COMMANDS.has(r.command))

/**
 * Has an action flow accepted shown up yet: a run holds the task's lock, or the card moved on from `where` (what it
 * looked like at the click) to `now`. A stop has arrived when nothing runs.
 */
export function arrived(action: string, where: string, s: Pick<TaskStatus, 'running'>, now: string): boolean {
  const holders = runs(s)
  if (action === 'stop') return holders.length === 0
  // Drafting and posting the comments run beside a test pass: only their own run (`flow comments`) says they started.
  if (action === 'draft' || action === 'post') return holders.some((r) => r.command === 'comments') || now !== where
  return holders.length > 0 || now !== where
}
