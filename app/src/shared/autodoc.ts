// The walkthrough written again by itself once the code has settled (design.md section 18, lib/flowautodoc.py):
// the quiet mark a stale walkthrough carries meanwhile, and whether a walkthrough being written is the only thing
// running on the card (the Next panel then shows the person's own next step).
import type { TaskStatus } from './types'
import { asked } from './intent'
import { runs } from './running'

export type AutoDocState = 'waiting' | 'due' | 'held' | 'writing' | 'failed'

/** The service's `walkthrough.auto`: what it does about a stale walkthrough by itself, and when. */
export interface AutoDoc {
  state: AutoDocState
  /** The settle window, in seconds. */
  settle: number
  /** When the last change landed, and when the window ends (flow's local ISO time). */
  changed: string | null
  due: string | null
}

const STATES: AutoDocState[] = ['waiting', 'due', 'held', 'writing', 'failed']

/** The card's automatic update (a build's or a review's), or null where Flow does not keep the walkthrough up by itself
 * (an older engine, a fresh walkthrough). */
export function autoDocOf(s: object): AutoDoc | null {
  const wt = (s as { walkthrough?: unknown }).walkthrough
  const w = wt && typeof wt === 'object' ? (wt as { auto?: unknown }) : null
  const a = w?.auto && typeof w.auto === 'object' ? (w.auto as Record<string, unknown>) : null
  if (!a || !STATES.includes(a.state as AutoDocState)) return null
  return {
    state: a.state as AutoDocState,
    settle: typeof a.settle === 'number' && a.settle >= 0 ? a.settle : 1800,
    changed: typeof a.changed === 'string' ? a.changed : null,
    due: typeof a.due === 'string' ? a.due : null
  }
}

/**
 * The quiet mark beside the headline of a walkthrough written before the latest changes (design.md section 30). What
 * Flow does about it by itself is not the person's to follow, so the mark is a word or two, never the window or a
 * countdown: "Updating soon" while Flow waits to write it again, "Updating…" while it does, "Out of date" when its own
 * try did not finish, and "May be out of date" where Flow keeps no automatic update (a done card, an older engine).
 */
export function staleMark(auto: AutoDoc | null): { label: string; busy: boolean } {
  if (!auto) return { label: 'May be out of date', busy: false }
  switch (auto.state) {
    case 'waiting':
    case 'held':
      return { label: 'Updating soon', busy: false }
    case 'due':
    case 'writing':
      return { label: 'Updating…', busy: true }
    case 'failed':
      return { label: 'Out of date', busy: false }
  }
}

/** Whether a running command is the walkthrough being written (`flow doc`). */
export const isDocRun = (r: { lock?: string; command?: string }) =>
  r.lock === 'doc' || /(^|\s)(flow\s+)?doc(\s|$)/.test(r.command ?? '')

/** Whether the only work under way on the card is the walkthrough being written, or asked to be (shared/intent.ts
 * asked): the Next panel then says what else the person can do rather than asking them to wait on it (Behaviour's own
 * mark says it is updating). */
export function onlyDocRuns(s: Pick<TaskStatus, 'running' | 'entries' | 'intents'>): boolean {
  const going = [...runs(s).map((r) => (isDocRun(r) ? 'doc' : r.command)), ...asked(s).map((a) => a.command)]
  return going.length > 0 && going.every((c) => c === 'doc')
}

/** The card as it is apart from the walkthrough being written: what the Next panel says while it is written. */
export function besideDocRun(s: TaskStatus): TaskStatus {
  return { ...s, running: (s.running ?? []).filter((r) => !isDocRun(r)), working: null,
    entries: (s.entries ?? []).filter((e) => e.what?.code !== 'running.doc'),
    intents: (s.intents ?? []).filter((i) => !(i.state === 'saved' && i.kind === 'start.doc')),
    next: s.next ? { ...s.next, state: undefined, stopped: null } : s.next }
}
