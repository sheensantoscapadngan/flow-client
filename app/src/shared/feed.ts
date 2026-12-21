// Push from flow home (design.md section 46, "Pushed, not polled"; the owner design's 4.8): the contract between the
// engine's GET /api/feed, the main process (main/feed.ts) and the renderer (renderer/src/push.ts). No Node, no DOM:
// unit-tested.
//
// The engine streams one JSON object per line over a long-lived GET:
//   GET /api/feed?cards=<name>,<name>&board=1
//   {"type":"hello","revs":{"shop-orders":412},"api":22}
//   {"type":"card","card":"shop-orders","rev":413,"sections":{"head":{"title":"Shop orders"},"entries":[…],
//     "intents":[…],"working":{…},"open":{…}}}
//   {"type":"stale","card":"shop-orders","rev":414,"what":["status","walkthrough","address"]}
//   {"type":"board","rev":88}
//   {"type":"beat"}
// The main process keeps one stream per machine and hands each card's lines to the windows as `card-push`
// ({key, machine, line}); `feed-state` says whether a machine's feed is healthy, and while it is not, the views poll
// at their usual cadences.
import type { OpenView } from './open'

/** The API level whose flow home has GET /api/feed (lib/flowops.py API_LEVEL; fleet.ts NEEDS_API.feed). */
export const FEED_API = 22

/** The key that subscribes the boards: `feedWatch(BOARD_KEY)` asks every machine's feed for `board` lines. A card's
 * name never starts with "@". */
export const BOARD_KEY = '@board'

/** Without a beat for this long the stream is dead: dropped and opened again (the engine beats every 10 s). */
export const BEAT_DEAD_MS = 25_000
/** A change in what is watched reopens a machine's stream after this quiet time, so a burst of mounts is one reopen. */
export const RESUBSCRIBE_MS = 100
/** This many streams dying within DEATHS_WINDOW_MS (or one 404: an older Flow) marks the machine's feed unhealthy. */
export const DEATHS_UNHEALTHY = 3
export const DEATHS_WINDOW_MS = 30_000
/** While a machine's feed is healthy the views poll only as a safety net, this rarely. */
export const SAFETY_POLL_MS = 30_000

/** What a running piece of work on a card is (lib/flowres.py registry entry, as flow home sends it: no lock path). */
export interface RunEntry {
  id: string
  /** The card's folder name (posting replies or a check of fixes runs in a folder of its own, on the card). */
  card: string
  folder?: string
  /** A reason code (lib/flowreasons.json `running.*`), worded by the app. */
  what: { code: string; step?: string; n?: number; of?: number } | null
  /** Resource -> mode, as held now. */
  holds: Record<string, string>
  wants?: Record<string, string>
  /** What it waits for, when it waits: the resource, the entry it waits behind, roughly how long. */
  waits: { res?: string; behind?: string; what?: { code: string } | null; eta_s?: number | null } | null
  by: 'you' | 'flow'
  flow_why?: string | null
  started: string
  pid?: number
  where?: { kind: 'service' | 'terminal'; name?: string | null; app?: string | null }
  stop?: { how: string; confirm: boolean }
  yields?: boolean
  intent?: string | null
  /** A reservation the service holds for an intent whose command is not up yet. */
  reserve?: boolean
  /** How far along it is (its own progress file), when it keeps one: read with toWorking (shared/progress.ts). */
  working?: unknown
}

export type IntentState = 'saved' | 'starting' | 'running' | 'started' | 'done' | 'failed' | 'cancelled' | 'not_needed'

/** A request the person (or Flow) made on a card, as the owner keeps it (lib/flowintent.py `public`). */
export interface IntentItem {
  id: string
  kind: string
  args?: Record<string, unknown>
  by?: 'you' | 'flow'
  from?: string
  created?: string
  state: IntentState
  waits?: { res?: string; behind?: string; what?: { code: string } | null; eta_s?: number | null } | null
  reason?: { code: string; fields?: Record<string, unknown> } | null
  entry?: string
  result?: unknown
  merged?: boolean
}

/** What a card's head shows that its state.json says outright (lib/flowowner.py head_of): read in a moment, never
 * built, so a rename or a stage reached shows at once. Each key present is laid over the status: `title` over its
 * `task.title`, `reached` over its `reached`. */
export interface CardHead {
  title?: string
  reached?: { stage: string }
}

/** What a `card` line carries inline: small, and what the person waits on. Each key present replaces the card's own
 * (`head` is laid over the parts of the status it names); a key absent leaves it as it was. */
export interface CardSections {
  /** The card's title and the stage it reached, as state.json says them now. */
  head?: CardHead
  /** What runs on the card now (its registry). */
  entries?: RunEntry[]
  /** Its open and recently ended intents. */
  intents?: IntentItem[]
  /** From an older Flow: the intent ids its owner applied to date. Never laid over the card (mergeSections): a line
   * carries no status, so it cannot say which requests the status the app holds shows. */
  applied?: string[]
  /** How far along its lead command is (status `working`, read with toWorking). */
  working?: unknown
  /** Comments being drafted on their own (status `drafting`). */
  drafting?: unknown
  /** What needs the person (status `open`), sent after a write the owner made or a status it built again. */
  open?: OpenView
}

/** What a `stale` line names: read it again (the read hits the owner's cache, built again already or being built). */
export type StaleWhat = 'status' | 'walkthrough' | 'address' | 'chats' | 'events'

export interface FeedHello { type: 'hello'; revs: Record<string, number>; api: number; board?: number }
export interface FeedCard { type: 'card'; card: string; rev: number; sections: CardSections }
export interface FeedStale { type: 'stale'; card: string; rev: number; what: StaleWhat[] }
export interface FeedBoard { type: 'board'; rev: number }
export interface FeedBeat { type: 'beat' }
export type FeedLine = FeedHello | FeedCard | FeedStale | FeedBoard | FeedBeat

/** A line for the windows (`card-push`): a card's `card` or `stale` line under the card's key, or a `board` line
 * under BOARD_KEY. `machine`: null for this Mac. */
export interface CardPush {
  key: string
  machine: string | null
  line: FeedCard | FeedStale | FeedBoard
}

/** Whether a machine's feed delivers (`feed-state`). Not healthy: its views poll at their usual cadences. `why`: the
 * feed is older than this Flow (`old`), keeps dying (`dying`), or is not up yet (`connecting`). */
export interface FeedState {
  machine: string | null
  healthy: boolean
  why?: 'old' | 'dying' | 'connecting'
}

/** The preload API (window.flow()) for push. `feedWatch` answers with the machine's feed state now; the same key
 * watched twice needs two `feedUnwatch`. `onCardPush` and `onFeedState` return their unsubscribe. */
export interface FeedApi {
  feedWatch(key: string): Promise<FeedState>
  feedUnwatch(key: string): Promise<void>
  onCardPush(cb: (p: CardPush) => void): () => void
  onFeedState(cb: (s: FeedState) => void): () => void
}

const STALE: readonly StaleWhat[] = ['status', 'walkthrough', 'address', 'chats', 'events']

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** One line of the stream as the contract has it, or null for anything else (a line of another shape is skipped, so
 * a newer engine's extra line types never break an older app). */
export function toFeedLine(v: unknown): FeedLine | null {
  if (!isObj(v)) return null
  switch (v.type) {
    case 'hello':
      return isObj(v.revs) && typeof v.api === 'number'
        ? { type: 'hello', revs: Object.fromEntries(Object.entries(v.revs).filter(([, r]) => typeof r === 'number')) as Record<string, number>,
            api: v.api, ...(typeof v.board === 'number' ? { board: v.board } : {}) }
        : null
    case 'card':
      return typeof v.card === 'string' && typeof v.rev === 'number' && isObj(v.sections)
        ? { type: 'card', card: v.card, rev: v.rev, sections: v.sections as CardSections } : null
    case 'stale':
      return typeof v.card === 'string' && typeof v.rev === 'number' && Array.isArray(v.what)
        ? { type: 'stale', card: v.card, rev: v.rev, what: v.what.filter((w): w is StaleWhat => STALE.includes(w as StaleWhat)) } : null
    case 'board':
      return typeof v.rev === 'number' ? { type: 'board', rev: v.rev } : null
    case 'beat':
      return { type: 'beat' }
    default:
      return null
  }
}

/** The feed's path for these card names (sorted, so the same set is the same stream) and the board. */
export function feedPath(cards: Iterable<string>, board: boolean): string {
  const names = [...new Set(cards)].sort()
  const q = [names.length ? `cards=${names.map(encodeURIComponent).join(',')}` : '', board ? 'board=1' : ''].filter(Boolean)
  return `/api/feed${q.length ? `?${q.join('&')}` : ''}`
}

/** Sections laid over what a card had: each key the line carries replaces the card's own, and its head is laid over
 * the status's title and the stage it reached. */
export function mergeSections<T extends object>(prev: T, sections: CardSections): T {
  const { head, applied: _applied, ...rest } = sections
  const out: Record<string, unknown> = { ...prev, ...rest }
  if (head?.title && isObj(out.task)) out.task = { ...out.task, title: head.title }
  if (head?.reached) out.reached = head.reached
  return out as T
}
