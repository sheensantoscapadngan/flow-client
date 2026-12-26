// The conversations a person minimized (design.md section 19, "Minimize and reopen"): one dock for the whole app, a
// row of chips along the window's foot that the page makes room for, fed by every Ask panel (renderer InlineAsk). A
// chip per thread, the newest first, kept across pages and restarts until the person closes it; a chip whose card or
// machine is gone, or whose thread has nothing said, is dropped. The renderer's store (components/ask-dock.ts) keeps
// the list and the dock (components/AskDock.tsx) draws it. No DOM: unit-tested.
import { plain, type BehaviourRef, type ItemKey } from './behaviour'
import type { ChatTurn } from './chat'
import { LOCAL } from './fleet'
import type { TabId } from './logic'
import { machineState, type MachineEntry } from './machines'
import type { ReviewTab } from './review'

/**
 * Where an Ask host is in the app, as the app goes back there: the page (a change, a review, or the Machines pages),
 * the tab it shows, and which of the page's hosts it is when the page has more than one: the card's Next panel (on
 * every tab), a review's View changes. A change's and a review's name is its card's; on the Machines pages it is the
 * machine's id (LOCAL for this Mac), null for the list.
 */
export type AskAt =
  | { view: 'card'; name: string; tab?: TabId; part?: 'next' }
  | { view: 'review'; name: string; tab?: ReviewTab; part?: 'next' | 'changes' }
  | { view: 'machine'; name: string | null; tab?: undefined; part?: undefined }

/** Where a thread was asked, with the page or tab in plain words ("Decisions", "This Mac"): what a chip says where
 * there is no card to name. */
export type AskPlace = AskAt & { label: string }

/**
 * A thread as it was asked, enough to open it again when the page that asked it is gone or the app restarted: the
 * renderer's InlineTarget without its live parts (the highlight's range, what sits above its box, what closing does),
 * which the conversation's own button gives again (InlineAsk useAskSource).
 */
export interface SavedAsk {
  key: string
  task: string
  quote: { text: string; where: string; about?: BehaviourRef | null; item?: ItemKey | null; thread?: string | null }
  suggestions?: string[]
  preface?: string
  session?: 'plan' | 'discuss'
  source?: string
  conversation?: { session: string; label: string; title?: string }
  /** Opened by Change, with nothing said yet: it asks what should be different, and the first thing said is that change. */
  change?: boolean
}

/**
 * A conversation and where it was asked: all it takes to go back to it and open it there, from the dock or from a
 * notification that Flow replied in it. `row`: it shows inside its own row (a finding's), which opens in place of a panel.
 */
export interface Asked {
  ask: SavedAsk
  place: AskPlace
  row?: boolean
}

/** A minimized thread: a chip on the dock. */
export interface DockThread extends Asked {
  /** Flow's answers in the thread when it was minimized; null until the chip has read the thread. More than this is a
   * new reply. */
  seen: number | null
}

/** The most chips kept: past this, the oldest goes (its thread stays, and its row still says it has replies). */
export const DOCK_MAX = 30

/** A chip's size on the dock, in pixels: each chip, the gap between two, and the "+n more" button. */
export const CHIP = { width: 240, gap: 6, more: 96 }

/** The two places are the same Ask host: the same page and part (a tab's host stays one host as its tab changes). */
export const sameHost = (a: AskAt, b: AskAt) => a.view === b.view && a.name === b.name && (a.part ?? null) === (b.part ?? null)

/** The card a place is on, if it is on one. */
export const placeCard = (p: AskAt): string | null => (p.view === 'machine' ? null : p.name)

/** The chat session a thread's turns are in. */
export const askSession = (a: SavedAsk): string => a.conversation?.session ?? `thread:${a.key}`

/** What a chip says it is about: a conversation's own name ("Repair This Mac"), else the words it quotes. */
export const chipWords = (a: SavedAsk): string => (a.conversation ? a.conversation.title ?? a.conversation.label : plain(a.quote.text))

/** Flow's answers in a thread: its turns that have ended (answered, stopped or failed). */
export const answersIn = (turns: readonly ChatTurn[]): number => turns.filter((t) => t.state !== 'running').length

/** Whether Flow has answered since the chip was minimized. */
export const unread = (t: DockThread, answers: number): boolean => t.seen !== null && answers > t.seen

/** Minimized: first on the dock (the newest, what ⌘. reopens), and only once. */
export function dock(list: readonly DockThread[], t: DockThread): DockThread[] {
  return [t, ...list.filter((x) => x.ask.key !== t.ask.key)].slice(0, DOCK_MAX)
}

/** Opened again, or closed: off the dock. */
export function undock(list: readonly DockThread[], key: string): DockThread[] {
  return list.some((x) => x.ask.key === key) ? list.filter((x) => x.ask.key !== key) : (list as DockThread[])
}

/** The chip has read its thread: the answers it had then, unless it already knows. */
export function seen(list: readonly DockThread[], key: string, answers: number): DockThread[] {
  return list.some((x) => x.ask.key === key && x.seen === null) ? list.map((x) => (x.ask.key === key && x.seen === null ? { ...x, seen: answers } : x)) : (list as DockThread[])
}

/** What ⌘. reopens: the thread minimized last. */
export const lastDocked = (list: readonly DockThread[]): DockThread | null => list[0] ?? null

/**
 * The chips whose page is still there: a card still on the boards (not deleted, nor merged and cleaned up), a machine
 * Flow still lists. A list not read yet (undefined) keeps every chip it would judge, and so do the boards while a
 * machine does not answer: its cards may be missing from them (Flow has not listed them since it started). This Mac
 * and the Machines list are always there.
 */
export function pruned(list: readonly DockThread[], live: { cards?: readonly { name: string }[]; machines?: readonly MachineEntry[] }): DockThread[] {
  const machines = live.machines && new Set(live.machines.map((m) => m.id))
  const cards = live.cards && live.machines?.every((m) => m.this || machineState(m) !== 'away') ? new Set(live.cards.map((c) => c.name)) : undefined
  const here = (p: AskPlace) => p.view === 'machine'
    ? p.name === null || p.name === LOCAL || !machines || machines.has(p.name)
    : !cards || (p.name !== null && cards.has(p.name))
  return list.every((t) => here(t.place)) ? (list as DockThread[]) : list.filter((t) => here(t.place))
}

/** How many of `n` chips show in a dock `width` pixels wide; the rest wait under "+n more", which then needs its room. */
export function fitting(n: number, width: number, size = CHIP): number {
  const per = size.width + size.gap
  if (n * per - size.gap <= width) return n
  return Math.max(0, Math.min(n, Math.floor((width - size.more) / per)))
}

/** The dock as it is kept between launches. */
export function writeDock(list: readonly DockThread[]): string {
  return JSON.stringify({ v: 1, threads: list })
}

const str = (v: unknown): v is string => typeof v === 'string'
const VIEWS = new Set<unknown>(['card', 'review', 'machine'])

/** A conversation with its place, whole; null for anything else (what a window or an earlier launch handed over). */
export function readAsked(v: unknown): Asked | null {
  const t = v as Partial<Asked> | null | undefined
  const a = t?.ask
  const p = t?.place
  return a && p && str(a.key) && str(a.task) && a.quote && str(a.quote.text) && str(a.quote.where)
    && VIEWS.has(p.view) && (p.view === 'machine' ? p.name === null || str(p.name) : str(p.name)) && str(p.label)
    && (a.conversation === undefined || (str(a.conversation.session) && str(a.conversation.label))) ? (t as Asked) : null
}

/** The dock kept from the last launch: only well-formed threads, anything else read as nothing. */
export function readDock(raw: string | null | undefined): DockThread[] {
  let data: unknown
  try {
    data = raw ? JSON.parse(raw) : null
  } catch {
    return []
  }
  const threads = (data as { v?: unknown; threads?: unknown } | null)?.threads
  if ((data as { v?: unknown } | null)?.v !== 1 || !Array.isArray(threads)) return []
  const ok = (t: Partial<DockThread> | null): t is DockThread => Boolean(readAsked(t)) && (t!.seen === null || typeof t!.seen === 'number')
  return (threads as (Partial<DockThread> | null)[]).filter(ok).reduce<DockThread[]>((list, t) => (list.some((x) => x.ask.key === t.ask.key) ? list : [...list, t]), []).slice(0, DOCK_MAX)
}
