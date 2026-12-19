// A card's changes pushed by Flow (design.md section 29, "Push first, poll as the fallback"; shapes in shared/feed.ts).
// While a card is open it is watched: each `card` line lays its sections (what runs, the person's requests, progress,
// what needs them) over the card's status in the shared store at once, a line older than the status shown is ignored
// (its `rev`), and a `stale` line reads again what it names. While the card's machine's feed is healthy the status poll
// drops to a safety net and the one-second progress poll stops (live.ts); when the feed is down, or the app or the
// engine has none (an older Flow, or before the main process has the feed), everything polls as it always did.
import { useEffect, useSyncExternalStore } from 'react'
import { mergeSections, SAFETY_POLL_MS, type CardPush, type FeedApi, type FeedState } from '../../shared/feed'
import { flow } from './api'
import { address, taskStatus, walkthrough } from './resources'

/** The preload's feed, when this app's main process has one (an app built before push has none: it polls). */
export function feedBridge(): FeedApi | null {
  const f = flow() as unknown as Partial<FeedApi>
  return typeof f.feedWatch === 'function' && typeof f.onCardPush === 'function' ? (f as FeedApi) : null
}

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

/** One line for one card: laid over its status, or what it names read again. */
export function onPush({ key, line }: CardPush) {
  if (line.type === 'card') {
    const prev = taskStatus.get(key).value
    // Nothing shown yet: the whole status is read.
    if (!prev) return void taskStatus.refresh(key)
    taskStatus.seed(key, { ...mergeSections(prev, line.sections), rev: line.rev }, { rev: line.rev })
  } else if (line.type === 'stale') {
    const what = new Set(line.what)
    if (what.has('status') || !what.size) void taskStatus.refresh(key)
    if (what.has('walkthrough')) void walkthrough.refresh(key)
    if (what.has('address')) void address.refresh(key)
  }
}

/** Watches a card: its pushes reach the store, its machine's health is kept. Returns the unwatch; the same card
 * watched twice needs both. Without a feed, nothing (the card polls as before). */
export function watchCard(key: string): () => void {
  const b = feedBridge()
  if (!b) return () => {}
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
 * is read only as a safety net. Without a feed nothing changes: the card polls as before.
 */
export function useCardPush(key: string) {
  const healthy = useFeedHealthy(key)
  useEffect(() => watchCard(key), [key])
  // Healthy: the status poll is a safety net. Down: the views' own cadences again.
  useEffect(() => (healthy ? taskStatus.live(key, SAFETY_POLL_MS) : undefined), [key, healthy])
  return healthy
}

/** Forgets the feed's state (tests). */
export function resetPush() {
  stateOff?.()
  pushOff?.()
  stateOff = pushOff = null
  health.clear()
  watchers.clear()
}
