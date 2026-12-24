// The steps of Flow's own a chat's last reply offers (shared/chatsteps.ts, design.md section 52), without the ones the
// person answered already: one clicked or put away is not offered again, also after a restart.
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { offeredSteps, type OfferedStep } from '../../shared/chatsteps'
import { useChatSession } from './components/Chat'

const KEPT = 100
const KEY = 'flow.steps-answered'
let answered: readonly string[] | null = null
const watchers = new Set<() => void>()

function all(): readonly string[] {
  if (answered) return answered
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    answered = Array.isArray(kept) ? kept.filter((x): x is string => typeof x === 'string') : []
  } catch {
    answered = []
  }
  return answered
}

const keyOf = (task: string, session: string, id: string) => `${task}|${session}|${id}`

/** The person answered an offered step: it goes at once. */
export function answerStep(task: string, session: string, o: OfferedStep) {
  answered = [...all(), keyOf(task, session, o.id)].slice(-KEPT)
  try {
    localStorage.setItem(KEY, JSON.stringify(answered))
  } catch {
    // Not kept: it holds while the app is open.
  }
  watchers.forEach((w) => w())
}

/** The steps a chat's last reply offers and nobody answered yet. */
export function useOffered(task: string, session: string): OfferedStep[] {
  const { lines } = useChatSession(task, session)
  const done = useSyncExternalStore(useCallback((l: () => void) => (watchers.add(l), () => void watchers.delete(l)), []), all)
  return useMemo(() => offeredSteps(lines).filter((o) => !done.includes(keyOf(task, session, o.id))), [lines, done, task, session])
}
