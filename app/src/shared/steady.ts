// A card's status as shown (design.md "Never blank"): a list only shrinks or empties when the data says so. The engine
// marks a part it could not build this time (the record while agents write its files, the findings while a notes file
// is half written) with an `error` and an empty list; that is not the card having nothing, so the part shown before is
// carried over, for at most CARRY_MS, after which what came back shows as it is. A list that is really empty (no
// error) shows empty at once. Run by the card's status resource (renderer/src/resources.ts) on every answer, and, for
// the boards' tiles, by the main process (main/service.ts tasks).
import { hasDetails, toPrDetails } from './github'
import { withNothingRunning } from './running'
import type { TaskStatus, TaskSummary } from './types'

/** The longest a part is carried over while the engine keeps failing to build it. */
export const CARRY_MS = 60_000

/** The parts carried over, kept on the status shown. */
export type Carried = 'record' | 'findings' | 'pr'

const failed = (part: unknown): boolean => Boolean(part && typeof part === 'object' && (part as { error?: unknown }).error)

/**
 * What the card shows, from what it showed (`prev`) and what came back (`next`) at `now`. `since` remembers when each
 * part started failing (the resource entry's own); a part that comes back good is forgotten there.
 */
export function steadyStatus(prev: TaskStatus | undefined, next: TaskStatus, now: number, since: Record<string, number>): TaskStatus {
  const carried: Carried[] = []
  const out: TaskStatus = { ...next }
  const carry = (part: Carried, broken: boolean, keep: () => void) => {
    if (!broken) return void delete since[part]
    since[part] ??= now
    if (now - since[part] >= CARRY_MS) return
    keep()
    carried.push(part)
  }
  const nextRecord = (next as { record?: unknown }).record
  const prevRecord = (prev as { record?: unknown } | undefined)?.record
  carry('record', failed(nextRecord) && Boolean(prevRecord) && !failed(prevRecord),
    () => ((out as { record?: unknown }).record = prevRecord))
  // The findings as they were, without the error's banner while they are carried.
  carry('findings', failed(next.findings) && Boolean(prev?.findings) && !failed(prev?.findings),
    () => (out.findings = prev!.findings))
  // The PR's details (checks, reviews, its description) when this answer has the same PR without them.
  const keepPr = Boolean(prev?.pr?.url && next.pr?.url === prev.pr.url && hasDetails(toPrDetails(prev.pr)) && !hasDetails(toPrDetails(next.pr)))
  carry('pr', keepPr, () => (out.pr = { ...next.pr!, details: prev!.pr!.details }))
  if (carried.length) out.carried = carried
  else delete out.carried
  return out
}

// ------------------------------------------------------------------------------------------------ the boards

/** What the board last read of each card (the main process's own, which alone knows which card failed). */
export interface BoardMemory {
  last: Map<string, TaskSummary>
  /** When each card's status started failing. */
  since: Map<string, number>
}

export const boardMemory = (): BoardMemory => ({ last: new Map(), since: new Map() })

/** A card read well: remembered for the next listing that cannot read it. */
export function tileRead<T extends TaskSummary | null>(mem: BoardMemory, t: T): T {
  if (!t) return t
  mem.last.set(t.name, t)
  mem.since.delete(t.name)
  return t
}

/**
 * The tile of a card the listing has but whose status could not be read this time: its last tile, never a vanished
 * one. Under CARRY_MS it shows as it was (`stale: 'carried'`); after that it stays in its column, saying it cannot be
 * read just now (`stale: 'unread'`), with nothing shown as running. Null when the board never read it.
 */
export function tileUnread(mem: BoardMemory, name: string, now: number): TaskSummary | null {
  const t = mem.last.get(name)
  if (!t) return null
  const since = mem.since.get(name) ?? now
  mem.since.set(name, since)
  return now - since < CARRY_MS ? { ...t, stale: 'carried' } : withNothingRunning({ ...t, stale: 'unread' })
}

/** Forgets the cards a listing no longer has (deleted, or cleaned up): those are gone for real. */
export function tilesListed(mem: BoardMemory, names: Set<string>) {
  for (const n of [...mem.last.keys()]) if (!names.has(n)) (mem.last.delete(n), mem.since.delete(n))
}
