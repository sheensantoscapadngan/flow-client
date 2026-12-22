// A running card's progress every second (design.md section 30, "Faster"): while the card has a run going, the light
// `GET /api/tasks/<name>/progress` (status's `working` and `drafting` alone, through the same path as the card's status,
// this Mac's Flow or another machine's) is asked every second and laid over the status the card polls, so a new
// action shows within a second. A Flow without the route (404, an older engine) is not asked again for the card: its
// status poll stands, as before. Paused while the window is hidden (shared/poll.ts); stops when nothing runs, and while
// the card's machine pushes its changes (push.ts: progress comes inline then).
import { useMemo, useRef, useState } from 'react'
import type { LiveProgress } from '../../main/datasource'
import { active, toWorking } from '../../shared/progress'
import { runGoing, withItemNames, withWaits } from '../../shared/running'
import type { TaskStatus } from '../../shared/types'
import { flow, useRepeat } from './api'
import { useFeedHealthy } from './push'

export const LIVE_MS = 1000

export function useLiveProgress(name: string, s: TaskStatus | undefined, refresh: () => void): TaskStatus | undefined {
  const [live, setLive] = useState<{ name: string; v: LiveProgress; at: number } | null>(null)
  const [missing, setMissing] = useState<string | null>(null)
  // When the status itself last changed: progress newer than it is laid over it, older is not.
  const seen = useRef<{ s: TaskStatus | undefined; at: number }>({ s: undefined, at: 0 })
  if (seen.current.s !== s) seen.current = { s, at: Date.now() }
  const going = useRef(false)
  const pushed = useFeedHealthy(name)
  const on = Boolean(s && runGoing(s)) && missing !== name && !pushed
  useRepeat(async () => {
    const v = await flow().taskProgress(name)
    if (!v) return setMissing(name)
    setLive({ name, v, at: Date.now() })
    // The run ended: the card's whole status now, not at its next poll.
    const now = active(toWorking(v.working)) || active(toWorking(v.drafting))
    if (going.current && !now) refresh()
    going.current = now
  }, LIVE_MS, [name], { on })
  const statusAt = seen.current.at
  // Each scenario named by the card's own title when the engine sent none: never a bare id. And no step or clock of a
  // command that only waits its turn (withWaits), whichever engine wrote it.
  return useMemo(() => {
    if (!s || !live || live.name !== name) return s && withWaits(withItemNames(s))
    const newer = live.at > statusAt
    const merged = { ...s, working: newest(live.v.working, s.working, newer), drafting: newest(live.v.drafting, s.drafting, newer) }
    return withWaits(withItemNames(merged))
  }, [s, live, name, statusAt])
}

/** When the engine wrote a progress (its `written`, from the same file the status reads), or null. */
const writtenAt = (p: unknown): number | null => {
  const w = p && typeof p === 'object' ? (p as { written?: unknown }).written : null
  const t = typeof w === 'string' ? Date.parse(w) : NaN
  return Number.isFinite(t) ? t : null
}

/** The progress the engine wrote last, from the live read and the status's: the bar never steps back because the
 * status that arrived later was built from an older write. Without the engine's times, the one that arrived later. */
export function newest<T>(live: T, status: T, liveArrivedLater: boolean): T {
  const a = writtenAt(live)
  const b = writtenAt(status)
  if (a != null && b != null) return a >= b ? live : status
  return liveArrivedLater ? live : status
}
