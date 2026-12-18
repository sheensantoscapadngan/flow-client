// A card's replays (design.md section 41, "In the app"): the engine's view of its recorded tests and their replays,
// one store per card for every place a test shows (its Replay, or why it can't be replayed) and for the pane's replay
// tab. Asked every REPLAYS_MS while something on screen shows a test, and every second by the replay tab while its
// replay plays (the same poll the card's progress uses, shared/poll.ts: never two at once, slower when Flow is).
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { startPoll, windowShown, type Poll } from '../../shared/poll'
import { toReplayView, type ReplayView } from '../../shared/replay'
import { flow } from './api'

/** How often the tests' Replay is checked while shown: a recording only comes with a test pass. */
export const REPLAYS_MS = 15_000

interface Entry {
  view: ReplayView | null
  subs: Set<() => void>
  poll: Poll | null
  loading: Promise<void> | null
}

const entries = new Map<string, Entry>()
const entry = (task: string): Entry =>
  entries.get(task) ?? (entries.set(task, { view: null, subs: new Set(), poll: null, loading: null }), entries.get(task)!)

/** Asks the engine for the card's replays now (one call at a time per card); its answer goes to everything showing it. */
export function loadReplays(task: string): Promise<void> {
  const e = entry(task)
  e.loading ??= (async () => {
    try {
      const r = await flow().replay.view(task)
      if (!r.ok) throw new Error(r.error ?? 'Flow did not answer.')
      e.view = toReplayView(r.value)
      e.subs.forEach((l) => l())
    } finally {
      e.loading = null
    }
  })()
  return e.loading
}

/** The card's replay view as last loaded. */
export const replaysNow = (task: string): ReplayView | null => entry(task).view

/** The card's replay view (null: none yet, or this Flow can't replay), kept fresh while shown. */
export function useReplays(task: string): ReplayView | null {
  // One subscription per task (a new function each render would stop and start the poll every time).
  const subscribe = useCallback((l: () => void) => {
    const e = entry(task)
    e.subs.add(l)
    e.poll ??= startPoll(() => loadReplays(task), { every: REPLAYS_MS, active: windowShown })
    return () => {
      e.subs.delete(l)
      if (!e.subs.size) (e.poll?.stop(), (e.poll = null))
    }
  }, [task])
  return useSyncExternalStore(subscribe, () => entry(task).view)
}

/** While `on`, the card's replays every second (the replay tab, while its replay plays). */
export function useReplayFollow(task: string, on: boolean, ms = 1000) {
  useEffect(() => {
    if (!on) return
    const poll = startPoll(() => loadReplays(task), { every: ms, active: windowShown })
    return () => poll.stop()
  }, [task, on, ms])
}
