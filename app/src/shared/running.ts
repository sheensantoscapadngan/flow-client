// What is running on a task, as the card means it.
import type { RegistryEntry, Waits } from './intent'
import type { TaskStatus, TaskSummary } from './types'
import { active, toWorking, type Working } from './progress'

/**
 * The commands holding the task's locks that are runs, not conversations. A chat turn holds a lock too (`plan`,
 * `discuss`, `thread`, and a card's extra chats: `chat`, bin/flow CHAT_LOCKS), but the chat shows it and stops it itself: it is not a run of the card.
 */
const CHAT_COMMANDS = new Set(['plan', 'discuss', 'thread', 'chat'])

export const runs = (s: Pick<TaskStatus, 'running'>) => (s.running ?? []).filter((r) => !CHAT_COMMANDS.has(r.command))

/*
 * Whether a card runs has two answers, side by side here, and every place asks the one it means (design.md section 13,
 * "What runs is counted once"):
 *
 * - runsNow: Flow runs something for the card on its machine now. Behind a machine's count of what runs there (its
 *   page, its row, its Flow line), the running mark on a card in a machine's list, and the Dock's bar.
 * - underWay: work is under way on the card, as the card says it: it runs now, or work asked for is starting or saved
 *   behind other work. Behind the card's state on the boards: its tile's Running (and never Needs you then), a review's
 *   column, the sidebar's working mark, and the counts of what needs the person (shared/stages.ts waitsOnYou).
 *
 * So anything that runs is under way, and a card whose work was just asked for is under way before it runs.
 */

/**
 * Whether Flow runs something for a card now. It comes from what holds the card, as the engine records it: a run
 * holding its lock (`running`, runs above), or Flow setting a blocked test up by itself (`settingUp`: its turns hold the
 * card as a chat's reply does, so `running` leaves them out). The engine counts a machine's running cards from the same
 * holders (bin/flow FLOW_THERE, lib/flowcapacity.py running), and an update of its Flow waits for them (and for a
 * chat's reply, which the chat shows). Progress (`working`) never decides it: it says what a run is doing, how far
 * along and how long is left. A command's progress stays after it ends (a tile's bar shows where it stopped), and a
 * run may write none.
 */
export const runsNow = (t: Pick<TaskSummary, 'running' | 'settingUp'>): boolean => t.running === true || (t.settingUp ?? 0) > 0

/**
 * Whether work is under way on a card: it runs now (runsNow), or work asked for is starting or saved behind other
 * work. The engine says the latter in `next.state` once the card's owner holds the request (bin/flow task_asked), and
 * the card's own click says it before that (shared/stages.ts withAsked).
 */
export const underWay = (t: Pick<TaskSummary, 'running' | 'settingUp' | 'next'>): boolean => runsNow(t) || t.next?.state === 'running'

/** How many of these cards have work under way (underWay), of one kind or of both: a board's working mark in the
 * sidebar, the cards whose tiles say Running. One whose work only waits for a turn on its machine is not among them:
 * its tile says its place in line, and nothing runs for it (shared/turn.ts). */
export const underWayCount = (tasks: readonly TaskSummary[] | undefined, kind?: TaskSummary['kind']): number =>
  (tasks ?? []).filter((t) => (!kind || (t.kind ?? 'build') === kind) && underWay(t) && !t.line).length

/** A card's last tile with nothing shown running or under way: its machine is not answering, or its status could not
 * be read for a while, so what it last said runs is not known to run now. */
export function withNothingRunning<T extends TaskSummary>(t: T): T {
  return { ...t, running: false, working: null, settingUp: 0, next: t.next?.state === 'running' ? { ...t.next, state: undefined } : t.next }
}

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

// ------------------------------------------------------------------------------------------------ waiting its turn
//
// Work that waits its turn shows what it waits for, with Cancel, and never a step, a count or a clock: those start once
// it has what it waits for (design.md section 43, "A wait is not a step"). These are the one reading of it.

type Card = Pick<TaskStatus, 'running' | 'entries' | 'pr_now' | 'working' | 'drafting'>
type Run = { command: string; pid?: number }

const waitIn = (progress: unknown): Waits | null => {
  const w = progress && typeof progress === 'object' ? (progress as { state?: unknown; waits?: Waits | null }) : null
  return w?.state === 'waiting' ? (w.waits ?? {}) : null
}

/** What an entry on the card waits its turn for, or null while it is at work: what it stands in line for on the
 * card's registry, or what its own progress says. */
export const waitOf = (e: Pick<RegistryEntry, 'waits' | 'working'>): Waits | null => e.waits ?? waitIn(e.working)

/** The entries of one running command (its process's), not the places kept for requests still starting. */
const entriesOf = (s: Pick<Card, 'entries'>, run: Run): RegistryEntry[] =>
  run.pid == null ? [] : (s.entries ?? []).filter((e) => !e.pending && !e.reserve && e.pid === run.pid)

/**
 * Whether a running command only waits its turn, and on which entry: its progress says so, or (an engine from before
 * that) everything it has on the card's registry stands in line. An engine that lists no entries says it of the pull
 * request alone (`pr_now.waiting`).
 */
export function waitingRun(s: Pick<Card, 'entries' | 'pr_now'>, run: Run): { entry: string | null } | null {
  const own = entriesOf(s, run)
  if (own.length) {
    const said = own.find((e) => waitIn(e.working)) ?? (own.every((e) => e.waits) ? own[0] : null)
    return said ? { entry: said.id } : null
  }
  return run.command === 'pr' && !s.entries?.length && s.pr_now?.waiting ? { entry: null } : null
}

/** The card's running commands (runs), the ones at work before the ones that wait their turn: the first is the one
 * the card names. */
export function runsInTurn(s: Pick<Card, 'running' | 'entries' | 'pr_now'>): ReturnType<typeof runs> {
  const all = runs(s)
  return [...all.filter((r) => !waitingRun(s, r)), ...all.filter((r) => waitingRun(s, r))]
}

/** The entry that is this running command's own, or undefined when the card's registry does not list it. */
export const entryOfRun = (s: Pick<Card, 'entries'>, run: Run): string | undefined => entriesOf(s, run)[0]?.id

/** How far one running command is: its own progress where its entry has it, else the card's, unless that is known to
 * be another command's (two run side by side and one keeps the card's line). */
export function progressOf(s: Pick<Card, 'running' | 'entries' | 'working'>, run: Run): Working | null {
  const w = toWorking(s.working)
  const others = new Set([...runs(s), ...(s.entries ?? [])].map((x) => x.pid).filter((pid) => pid != null && pid !== run.pid))
  if (w && !(w.pid != null && others.has(w.pid))) return w
  return entriesOf(s, run).map((e) => toWorking(e.working)).find(Boolean) ?? null
}

/** The card's status with the progress of every command that waits its turn read as waiting: an engine from before
 * progress said so wrote its first step, with a clock, as the command was started. */
export function withWaits(s: TaskStatus): TaskStatus {
  const held = new Map((s.entries ?? []).flatMap((e) => {
    const run = { command: e.command ?? '', pid: e.pid }
    return e.pid != null && !e.pending && !e.reserve && waitingRun(s, run) ? [[e.pid, e.waits ?? null] as const] : []
  }))
  if (!held.size) return s
  const read = (v: unknown): unknown => {
    const w = toWorking(v)
    return w && w.pid != null && held.has(w.pid) && (w.state === 'running' || w.state === 'stalled')
      ? { ...(v as object), state: 'waiting', waits: held.get(w.pid) } : v
  }
  return { ...s, working: read(s.working), drafting: read(s.drafting), entries: (s.entries ?? []).map((e) => ({ ...e, working: read(e.working) })) }
}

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
