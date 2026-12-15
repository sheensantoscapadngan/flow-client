// A card's main action stays busy from the click until flow shows the command running (or the card moved on), so a
// second click cannot start it twice. flow answers the POST before the run shows in its status.
import { useCallback, useEffect, useState } from 'react'
import { arrived } from '../../shared/running'
import type { TaskStatus } from '../../shared/types'
import { actionVerb, couldnt } from '../../shared/errors'

/** Shows one sentence: an error (stays until dismissed) or, with 'info', a note that goes by itself. */
/** A toast is one sentence; `action` puts one link beside it (Open the pull request, after a merge). */
export type Toast = (text: string, tone?: 'error' | 'info', action?: { label: string; run: () => void }) => void

/** Longest a started action waits to show up before the button is free again. */
export const STARTING_MS = 15_000

/**
 * Runs a card action; until it arrives, `starting` names it. A refusal because the same command is already running
 * counts as started: it is, and that is what the person wanted.
 */
export function useAction(name: string, s: TaskStatus | undefined, where: string, refresh: () => void, toast: Toast) {
  const [starting, setStarting] = useState<{ action: string; where: string; at: number } | null>(null)
  const [posting, setPosting] = useState(false)
  useEffect(() => {
    if (!starting || !s) return
    if (arrived(starting.action, starting.where, s, where)) return setStarting(null)
    const t = setTimeout(() => setStarting(null), Math.max(0, starting.at + STARTING_MS - Date.now()))
    return () => clearTimeout(t)
  }, [starting, s, where])
  const act = useCallback(
    async (action: string, run: () => Promise<{ ok: boolean; error?: string }>) => {
      setPosting(true)
      const r = await run()
      setPosting(false)
      if (r.ok || /already running/i.test(r.error ?? '')) setStarting({ action, where, at: Date.now() })
      else toast(couldnt(actionVerb(action), r.error))
      refresh()
      return r.ok
    },
    [where, refresh, toast]
  )
  return { act, busy: posting || Boolean(starting), starting: starting?.action ?? null }
}

export const startingLabel = (action: string) => (action === 'stop' ? 'Stopping…' : 'Starting…')
