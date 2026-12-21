// What is running on a task, as the card means it.
import type { TaskStatus } from './types'
import { active, toWorking } from './progress'

/**
 * The commands holding the task's locks that are runs, not conversations. A chat turn holds a lock too (`plan`,
 * `discuss`, `thread`, and a card's extra chats: `chat`, bin/flow CHAT_LOCKS), but the chat shows it and stops it itself: it is not a run of the card.
 */
const CHAT_COMMANDS = new Set(['plan', 'discuss', 'thread', 'chat'])

export const runs = (s: Pick<TaskStatus, 'running'>) => (s.running ?? []).filter((r) => !CHAT_COMMANDS.has(r.command))

/** The same turns as the card's registry names them (an entry's `what`, lib/flowreasons.json), and the conversation
 * each is a turn of. */
const REPLY: Record<string, 'plan' | 'discuss' | 'thread' | 'chat'> = {
  'running.plan': 'plan', 'running.discuss': 'discuss', 'running.thread': 'thread', 'running.chat': 'chat'
}

type Entry = { what?: { code?: string } | null; pending?: boolean; reserve?: boolean }

/** Whether a registry entry is Flow's reply in a conversation, not a run of the card: the conversation shows it and
 * stops it (the chat's own Stop), so the card's progress panel never lists it (shared/intent.ts runningEntries). */
export const isReply = (e: Entry): boolean => (e.what?.code ?? '') in REPLY

/** Whether Flow's reply runs now in the card's plan conversation or its main one (a review's own chat): the dot on
 * that chat in the card's chat list. A click's own entry and a place kept in line are not a reply running yet. */
export const replying = (s: Pick<TaskStatus, 'entries'> | undefined, conversation: 'plan' | 'discuss'): boolean =>
  (s?.entries ?? []).some((e) => !e.pending && !e.reserve && REPLY[e.what?.code ?? ''] === conversation)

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

/** Whether the card has a run going that its light progress poll follows every second (renderer/src/live.ts): a run
 * holding its lock, or progress (or comments being drafted) still under way. */
export function runGoing(s: Pick<TaskStatus, 'running' | 'working' | 'drafting'>): boolean {
  return runs(s).length > 0 || active(toWorking(s.working)) || active(toWorking(s.drafting))
}

/**
 * The card's status with each scenario in its progress named (status `working` and `drafting`, `detail.items`): an
 * item the engine sent without a name gets the card's own title for that scenario (its test plan, `test.scenarios`),
 * so the progress never falls back to the bare id (shared/progress.ts itemName).
 */
export function withItemNames(s: TaskStatus): TaskStatus {
  const titles = new Map((s.test?.scenarios ?? []).filter((x) => x?.id && x.name).map((x) => [x.id, x.name!]))
  if (!titles.size) return s
  const named = (v: unknown): unknown => {
    const d = v && typeof v === 'object' ? (v as { detail?: { items?: unknown } }).detail : null
    if (!d || !Array.isArray(d.items) || !d.items.some((i) => i && typeof i === 'object' && !(i as { name?: unknown }).name && titles.has((i as { id: string }).id))) return v
    const items = d.items.map((i) => (i && typeof i === 'object' && !(i as { name?: unknown }).name && titles.has((i as { id: string }).id)
      ? { ...(i as object), name: titles.get((i as { id: string }).id) } : i))
    return { ...(v as object), detail: { ...d, items } }
  }
  const working = named(s.working)
  const drafting = named(s.drafting)
  return working === s.working && drafting === s.drafting ? s : { ...s, working, drafting }
}
