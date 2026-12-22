// A card's replays (design.md section 41, "In the app"): the engine's view of its recorded tests and their replays,
// one store per card (shared/resource.ts) for every place a test shows (its Replay, or why it can't be replayed) and
// for the pane's replay tab. Asked every REPLAYS_MS while something on screen shows a test, and every second by the
// replay tab while its replay plays (one poll per card, at the shortest of those: never two at once, slower when Flow
// is).
import { createResource } from '../../shared/resource'
import { toReplayView, type ReplayRead, type ReplayView } from '../../shared/replay'
import { flow } from './api'
import { useResource } from './resource'

/** How often the tests' Replay is checked while shown: a recording only comes with a test pass. */
export const REPLAYS_MS = 15_000

const replays = createResource<ReplayView | null>({
  load: async (task) => {
    const r = await flow().replay.view(task)
    if (!r.ok) throw new Error(r.error ?? 'Flow did not answer.')
    return toReplayView(r.value)
  },
  max: 20
})

/** Asks the engine for the card's replays now (one call at a time per card); its answer goes to everything showing it. */
export const loadReplays = (task: string): Promise<void> => replays.refresh(task)

/** The card's replay view as last loaded. */
export const replaysNow = (task: string): ReplayView | null => replays.get(task).value ?? null

/** The card's replays, kept fresh while shown: the view (undefined: not answered yet; null: this Flow has none), and
 * why the last read failed, so what shows a test can say so (`retry` asks again). */
export function useReplayRead(task: string): ReplayRead & { retry: () => void } {
  const r = useResource(replays, task, { every: REPLAYS_MS, arg: undefined })
  return { view: r.value, error: r.error, retry: r.refresh }
}

/** The card's replay view (null: none yet, or this Flow can't replay), kept fresh while shown. */
export const useReplays = (task: string): ReplayView | null => useReplayRead(task).view ?? null

/** While `on`, the card's replays every second (the replay tab, while its replay plays). */
export function useReplayFollow(task: string, on: boolean, ms = 1000) {
  useResource(replays, task, { every: ms, arg: undefined, on })
}
