// A card's action answers at once (design.md section 30, "Clicks answer at once"): its button spins from the press,
// through the POST, until flow shows the command running (or the card moved on), so a second click cannot start it
// twice; and an action that starts a run has its own line on the card meanwhile ("Starting the build…"), which says it
// is still starting past STILL_MS and that it didn't start past GAVE_UP_MS, with Try again (shared/starting.ts).
import { useCallback, useEffect, useRef, useState } from 'react'
import { arrived } from '../../shared/running'
import type { TaskStatus } from '../../shared/types'
import { actionVerb, couldnt } from '../../shared/errors'
import { GAVE_UP_MS, startsRun } from '../../shared/starting'

/** Shows one sentence: an error (stays until dismissed) or, with 'info', a note that goes by itself. */
/** A toast is one sentence; `action` puts one link beside it (Open the pull request, after a merge). */
export type Toast = (text: string, tone?: 'error' | 'info', action?: { label: string; run: () => void }) => void

/** Longest an action that starts no run of its own waits to show up before the button is free again. */
export const STARTING_MS = 15_000

type Run = () => Promise<{ ok: boolean; error?: string }>

/** An action between its press and its run showing: `at` the press, `posting` while its POST is out. */
export interface Starting {
  action: string
  at: number
  posting: boolean
}

/**
 * Runs a card action; until it arrives, `starting` names it (from the press). A refusal because the same command is
 * already running counts as started: it is, and that is what the person wanted. `late`: an action that never showed
 * within GAVE_UP_MS; `retry` presses it again.
 */
export function useAction(name: string, s: TaskStatus | undefined, where: string, refresh: () => void, toast: Toast) {
  const [starting, setStarting] = useState<(Starting & { where: string }) | null>(null)
  const [late, setLate] = useState<(Starting & { where: string }) | null>(null)
  const runs = useRef(new Map<string, Run>())
  useEffect(() => {
    if (!s) return
    if (late && arrived(late.action, late.where, s, where)) setLate(null)
    if (!starting || starting.posting) return
    if (arrived(starting.action, starting.where, s, where)) return setStarting(null)
    // One that starts a run waits a minute, saying so on its line; any other frees its button as before.
    const limit = startsRun(starting.action) ? GAVE_UP_MS : STARTING_MS
    // Checked every second against the clock (not one long timer), so a clock that jumps (a sleep) is caught up.
    const check = () => {
      if (Date.now() - starting.at < limit) return
      setStarting(null)
      if (startsRun(starting.action)) setLate(starting)
    }
    check()
    const t = setInterval(check, 1000)
    return () => clearInterval(t)
  }, [starting, late, s, where])
  // A card opened on another one starts afresh.
  useEffect(() => (setStarting(null), setLate(null)), [name])
  const act = useCallback(
    async (action: string, run: Run) => {
      runs.current.set(action, run)
      const at = Date.now()
      setLate(null)
      setStarting({ action, at, posting: true, where })
      const r = await run().catch((e: unknown) => ({ ok: false, error: String((e as Error)?.message ?? e) }))
      if (r.ok || /already running/i.test(r.error ?? '')) setStarting((x) => (x && x.at === at ? { ...x, posting: false } : x))
      else {
        setStarting((x) => (x && x.at === at ? null : x))
        toast(couldnt(actionVerb(action), r.error))
      }
      refresh()
      return r.ok
    },
    [where, refresh, toast]
  )
  const retry = useCallback(() => {
    const run = late && runs.current.get(late.action)
    if (late && run) void act(late.action, run)
  }, [late, act])
  return {
    act, busy: Boolean(starting), starting: starting?.action ?? null,
    /** For the card's line: what is starting (or didn't), since when. */
    start: starting && startsRun(starting.action) ? { action: starting.action, at: starting.at, late: false } : late ? { action: late.action, at: late.at, late: true } : null,
    retry, dismiss: () => setLate(null)
  }
}

export const startingLabel = (action: string) => (action === 'stop' ? 'Stopping…' : 'Starting…')
