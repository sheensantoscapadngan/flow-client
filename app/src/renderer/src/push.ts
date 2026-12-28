// A card's changes pushed by Flow (design.md section 46, "Pushed, not polled"; shapes in shared/feed.ts). While a card
// is open it is watched through the preload (`feedWatch`; main/feed.ts keeps one stream per machine): each `card` line
// lays its sections (what runs, the person's requests, progress, what needs them) over the card's status in the shared
// store at once, a line older than the status shown is ignored (its `rev`), and a `stale` line reads again what it
// names. While the card's machine's feed is healthy the status poll drops to a safety net (SAFETY_POLL_MS) and the
// one-second progress poll stops (live.ts); while it is not (connecting, dying, or `old`: a Flow from before API level
// 22, or the demo data without FLOW_APP_DEMO_FEED), everything polls as it always did. The boards are watched the
// same way (BOARD_KEY): a `board` line reads the cards again at once (useBoardPush).
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { BOARD_KEY, mergeSections, SAFETY_POLL_MS, type CardPush, type FeedApi, type FeedState } from '../../shared/feed'
import type { TaskStatus } from '../../shared/types'
import { flow } from './api'
import { address, taskStatus, walkthrough } from './resources'

/** The preload's push API (preload/index.ts). */
const feedApi = (): FeedApi => flow()

/** The machine a card's key names (null: this Mac); a task name never has a colon (main/homes.ts cardKey). */
const machineOfKey = (key: string): string | null => {
  const i = key.lastIndexOf(':')
  return i < 0 ? null : key.slice(0, i)
}

/** Each machine's feed health as last said (`feed-state`); unknown is not healthy: the app polls. */
const health = new Map<string, boolean>()
const healthListeners = new Set<() => void>()
let stateOff: (() => void) | null = null
let pushOff: (() => void) | null = null
const watchers = new Map<string, number>()
/** What reads the cards again when a `board` line comes (useBoardPush). */
const boardListeners = new Set<() => void>()

const machineKey = (m: string | null) => m ?? ''

function healthIs(s: FeedState) {
  if (health.get(machineKey(s.machine)) === s.healthy) return
  health.set(machineKey(s.machine), s.healthy)
  healthListeners.forEach((l) => l())
}

function bridgeUp(b: FeedApi) {
  stateOff ??= b.onFeedState(healthIs)
  pushOff ??= b.onCardPush((p) => onPush(p))
}

/** Whether the feed of the machine a card runs on is healthy now. */
export const feedHealthy = (key: string): boolean => health.get(machineKey(machineOfKey(key))) === true

/** A component's view of whether its card's feed is healthy. */
export function useFeedHealthy(key: string): boolean {
  return useSyncExternalStore((l) => (healthListeners.add(l), () => void healthListeners.delete(l)), () => feedHealthy(key))
}

/** What runs on a card, as its owner lists it: which entries. */
const whatRuns = (s: TaskStatus): string => (s.entries ?? []).map((e) => e.id).sort().join('|')

/** One line for one card: laid over its status, or what it names read again; a `board` line: the cards read again. */
export function onPush({ key, line }: CardPush) {
  if (line.type === 'card') {
    // Laid over what the engine last said, never over what is shown: a click's own result (its overlay) stays the
    // click's, to take back if its request fails.
    const prev = taskStatus.base(key)
    // Nothing shown yet: the whole status is read.
    if (!prev) return void taskStatus.refresh(key)
    const next = { ...mergeSections(prev, line.sections), rev: line.rev }
    // The line says what runs, not the rest of the status: once something else runs than the status was read with, the
    // rest is from before that, until Flow has built it again and it is read (a `stale` line).
    const moved = whatRuns(next) !== whatRuns(prev)
    taskStatus.seed(key, moved ? { ...next, stale: true } : next, { rev: line.rev })
  } else if (line.type === 'stale') {
    const what = new Set(line.what)
    if (what.has('status') || !what.size) void taskStatus.refresh(key)
    if (what.has('walkthrough')) void walkthrough.refresh(key)
    if (what.has('address')) void address.refresh(key)
  } else if (line.type === 'board') {
    boardListeners.forEach((l) => l())
  }
}

/** Watches a card: its pushes reach the store, its machine's health is kept. Returns the unwatch; the same card
 * watched twice needs both. A machine whose feed is not healthy polls as before. */
export function watchCard(key: string): () => void {
  const b = feedApi()
  bridgeUp(b)
  const n = watchers.get(key) ?? 0
  watchers.set(key, n + 1)
  if (n === 0) void b.feedWatch(key).then(healthIs, () => {})
  return () => {
    const left = (watchers.get(key) ?? 1) - 1
    if (left > 0) return void watchers.set(key, left)
    watchers.delete(key)
    void b.feedUnwatch(key).catch(() => {})
  }
}

/**
 * Watches the card while it is shown: its pushes reach the store, and while its machine's feed is healthy its status
 * is read only as a safety net. While it is not, the card polls as before.
 */
export function useCardPush(key: string) {
  const healthy = useFeedHealthy(key)
  useEffect(() => watchCard(key), [key])
  // Healthy: the status poll is a safety net. Down: the views' own cadences again.
  useEffect(() => (healthy ? taskStatus.live(key, SAFETY_POLL_MS) : undefined), [key, healthy])
  return healthy
}

/** Watches the boards: each `board` line (a card's tile changed, or the cards did) calls `changed` at once. Returns
 * the unwatch. */
export function watchBoard(changed: () => void): () => void {
  boardListeners.add(changed)
  const off = watchCard(BOARD_KEY)
  return () => {
    boardListeners.delete(changed)
    off()
  }
}

/** Watches the boards while mounted (watchBoard). Returns whether this Mac's feed is healthy: while it is, the boards'
 * poll can be a safety net. */
export function useBoardPush(changed: () => void): boolean {
  const latest = useRef(changed)
  latest.current = changed
  useEffect(() => watchBoard(() => latest.current()), [])
  return useFeedHealthy(BOARD_KEY)
}

/** Forgets the feed's state (tests). */
export function resetPush() {
  stateOff?.()
  pushOff?.()
  stateOff = pushOff = null
  health.clear()
  watchers.clear()
  boardListeners.clear()
}
