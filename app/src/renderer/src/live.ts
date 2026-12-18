// A running card's progress every second (design.md section 30, "Faster"): while the card has a run going, the light
// `GET /api/tasks/<name>/progress` (status's `working` and `drafting` alone, through the same path as the card's status,
// this Mac's Flow or another machine's) is asked every second and laid over the status the card polls, so a new
// action shows within a second. A Flow without the route (404, an older engine) is not asked again for the card: its
// status poll stands, as before. Paused while the window is hidden (shared/poll.ts); stops when nothing runs.
import { useMemo, useRef, useState } from 'react'
import type { LiveProgress } from '../../main/datasource'
import { active, toWorking } from '../../shared/progress'
import { runGoing, withItemNames } from '../../shared/running'
import type { TaskStatus } from '../../shared/types'
import { flow, useRepeat } from './api'

export const LIVE_MS = 1000

export function useLiveProgress(name: string, s: TaskStatus | undefined, refresh: () => void): TaskStatus | undefined {
  const [live, setLive] = useState<{ name: string; v: LiveProgress; at: number } | null>(null)
  const [missing, setMissing] = useState<string | null>(null)
  // When the status itself last changed: progress newer than it is laid over it, older is not.
  const seen = useRef<{ s: TaskStatus | undefined; at: number }>({ s: undefined, at: 0 })
  if (seen.current.s !== s) seen.current = { s, at: Date.now() }
  const going = useRef(false)
  const on = Boolean(s && runGoing(s)) && missing !== name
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
  // Each scenario named by the card's own title when the engine sent none: never a bare id.
  return useMemo(() => {
    const merged = s && live && live.name === name && live.at > statusAt ? { ...s, working: live.v.working, drafting: live.v.drafting } : s
    return merged && withItemNames(merged)
  }, [s, live, name, statusAt])
}
