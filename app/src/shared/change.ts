// After a change is built, nobody changes its plan (design.md section 25): the plan is the record of what it set out
// to do. A change in what it does is a decision ("leave out archived orders"), which Flow makes the code follow as a
// fix, bringing plan.md in line and citing the decision, with no plan session, plan review round or approving again;
// the stage never goes back. This decides where the app offers it (Change what it does: the chat's tools, the card's
// ⋯ and ⌘K, and Claude's "This changes what it does" in the chat), what it sends (POST /api/decisions with
// `after_build`), and what the card says while its fix waits and once it is made. Before the build the plan is
// changed and approved as ever (shared/replan.ts). No I/O: unit tested.
import { conversationName, type DecisionRequest } from './record'
import type { NeedsYou, TaskStatus } from './types'

/** The question every change after the build is recorded under (bin/flow CHANGE_QUESTION). */
export const CHANGE_QUESTION = 'What should it do differently?'
export const CHANGE_LABEL = 'Change what it does'
export const CHANGE_PLACEHOLDER = 'Say what it should do differently, such as “leave out archived orders”'
export const CHANGE_HELP = 'Flow records it as a decision, makes the code do it, and brings the plan in line. Nothing is planned or approved again.'
/** The rare way back to planning a built change (the ⋯ menu): the plan reopened, as before the build. */
export const REPLAN_LABEL = 'Re-plan from scratch'

/** Whether the change is built: its code was implemented (and may have changed since), and its plan is not reopened
 * to be planned again from scratch. */
export function isBuilt(s: Pick<TaskStatus, 'stages' | 'replan'>): boolean {
  if (s.replan?.open) return false
  return ['done', 'stale'].includes(s.stages?.find((x) => x.name === 'implement')?.status ?? '')
}

/** Whether Change what it does is offered: on a built change that is not finished. */
export function canChangeWhatItDoes(s: Pick<TaskStatus, 'stages' | 'replan' | 'phase'>): boolean {
  return isBuilt(s) && s.phase !== 'finished'
}

/** Change what it does, as POST /api/decisions takes it: the person's words as the decision, `after_build` asked. */
export function changeRequest(task: string, text: string, from: { conversation?: string; quote?: string | null; turn?: number | null } = {}): DecisionRequest | null {
  const chosen = text.trim().replace(/\s+/g, ' ')
  if (!chosen) return null
  return {
    task, question: CHANGE_QUESTION, settles: null, options: [], chosen, why: '', who: 'user', about: [], kind: 'behaviour',
    // The conversation it was said in, by its transcript's name (a chat's `chat:c2` is `chat-c2`).
    from: { conversation: conversationName(from.conversation ?? 'discuss'), turn: from.turn ?? null, quote: from.quote ?? chosen },
    after_build: 'asked'
  }
}

/** A change decided after the build, as the card's notes hold its fix: the decision, its words, and whether it is made. */
export interface ChangeAfterBuild {
  point: string
  decision: string
  text: string
  made: boolean
}

export function changesAfterBuild(s: Pick<TaskStatus, 'discuss'>): ChangeAfterBuild[] {
  return (s.discuss?.points ?? []).filter((p) => p.change_of && p.decision === 'change').map((p) => ({
    // The fix's own summary says what was made once it is; until then it is the decision's words.
    point: p.id ?? '', decision: p.change_of ?? '', made: p.status === 'applied', text: p.summary ?? p.note ?? ''
  }))
}

/** How the engine answered Change what it does (`fix` on the decision it returns): its fix is pending, waits for the
 * card's current work, or is held because the change changes what the change is for. */
export type ChangeFix = 'pending' | 'waiting' | 'held'

export function changeFixOf(decision: unknown): ChangeFix | null {
  const fix = (decision as { fix?: unknown } | null)?.fix
  return fix === 'pending' || fix === 'waiting' || fix === 'held' ? fix : null
}

/** What Change what it does says once it was recorded: Flow making it, done, waiting, or a change of direction. No
 * `fix` is a Flow that took it as a plain decision (older than Change what it does): it never says Flow makes it. */
export function recordedLine(fix: ChangeFix | null, made: boolean): string {
  if (fix === 'held') return 'This changes what the change is for. Start a new card for it, or make it here anyway.'
  if (made) return 'Done: the code does it now, and the plan says so.'
  if (fix === 'waiting') return 'Recorded. Flow makes the code do it once its current work ends.'
  if (fix === null) return 'Recorded as a decision. This Flow does not make the code follow it by itself: update Flow to use this.'
  return 'Recorded. Flow is making the code do it, and bringing the plan in line.'
}

/** Whether the fixes a fixes_pending stop lists are all changes decided after the build: it then says so in their
 * words, not as fixes of findings. */
export function onlyChangesPending(s: Pick<TaskStatus, 'discuss'>, n: NeedsYou): boolean {
  const ids = (n as { points?: string[] }).points ?? []
  const changes = new Set(changesAfterBuild(s).filter((c) => !c.made).map((c) => c.point))
  return ids.length > 0 && ids.every((id) => changes.has(id))
}
