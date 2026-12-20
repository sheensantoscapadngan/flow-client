// After a change is built, nobody changes its plan (design.md section 25): the plan is the record of what it set out
// to do. Once it is built, any decision the person records about what it does or how it's built ("Leave out archived
// orders", "Use a background job instead of polling") is something Flow makes true: the engine decides that, whatever
// button or chat it came from, checks whether the code already does it, and otherwise makes the code follow it as a
// fix, bringing plan.md in line and citing the decision, with no plan session, plan review round or approving again;
// the stage never goes back. This decides where the app offers it (Change what's built: the chat's tools, the
// Decisions tab's foot, the card's ⋯ and ⌘K, and Claude's "This changes what's built" in the chat), what it sends
// (POST /api/decisions), the one status a decision's row shows while its fix waits and once it is made, and the
// record as the click shows it at once. Before the build the plan is changed and approved as ever (shared/replan.ts).
// No I/O: unit tested.
import { cardRecord, conversationName, type DecisionRequest, type RecDecision } from './record'
import type { NeedsYou, TaskStatus } from './types'

/** The question a change after the build is recorded under (bin/flow CHANGE_QUESTION): for what it does and how it's
 * built alike. */
export const CHANGE_QUESTION = 'What should be different?'
/** Every question a change after the build was recorded under: an older Flow asked only about what it does. */
export const CHANGE_QUESTIONS = [CHANGE_QUESTION, 'What should it do differently?']
export const isChangeQuestion = (q: string | null | undefined): boolean => CHANGE_QUESTIONS.includes((q ?? '').trim())
/** One label for both kinds of change after the build: what it does, and how it's built. ("Change it" is Worth a
 * second look's answer to a choice, beside Keep it.) */
export const CHANGE_LABEL = 'Change what’s built'
export const CHANGE_PLACEHOLDER = 'Say what should be different, such as “Leave out archived orders” or “Use a background job instead of polling”'
export const CHANGE_HELP = 'Flow records it as a decision, makes the code follow it, and brings the plan in line. Nothing is planned or approved again.'
/** The tooltip of the buttons that open it. */
export const CHANGE_TITLE = 'Say what should be different, in what it does or how it’s built: Flow makes the code follow it and brings the plan in line'
/** The rare way back to planning a built change (the ⋯ menu): the plan reopened, as before the build. */
export const REPLAN_LABEL = 'Re-plan from scratch'

/** Whether the change is built: its code was implemented (and may have changed since), and its plan is not reopened
 * to be planned again from scratch. */
export function isBuilt(s: Pick<TaskStatus, 'stages' | 'replan'>): boolean {
  if (s.replan?.open) return false
  return ['done', 'stale'].includes(s.stages?.find((x) => x.name === 'implement')?.status ?? '')
}

/** Whether Change what’s built is offered: on a built change that is not finished. */
export function canChangeWhatItDoes(s: Pick<TaskStatus, 'stages' | 'replan' | 'phase'>): boolean {
  return isBuilt(s) && s.phase !== 'finished'
}

/** Change what's built, as POST /api/decisions takes it: the person's words as the decision, `after_build` asked. No
 * `kind`: the decision's check files it under what it does or how it's built. */
export function changeRequest(task: string, text: string, from: { conversation?: string; quote?: string | null; turn?: number | null } = {}): DecisionRequest | null {
  const chosen = text.trim().replace(/\s+/g, ' ')
  if (!chosen) return null
  return {
    task, question: CHANGE_QUESTION, settles: null, options: [], chosen, why: '', who: 'user', about: [],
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

/** How the engine answered a decision recorded after the build (`fix` on the decision it returns, from any path): its
 * fix is pending, waits for the card's current work, is held because it changes what the change is for, or there is
 * none because the code already does it. */
export type ChangeFix = 'pending' | 'waiting' | 'held' | 'already'

export function changeFixOf(decision: unknown): ChangeFix | null {
  const fix = (decision as { fix?: unknown } | null)?.fix
  return fix === 'pending' || fix === 'waiting' || fix === 'held' || fix === 'already' ? fix : null
}

/** What Change what's built says once it was recorded: Flow making it, done, waiting, already so, or a change of
 * direction. No `fix` is a Flow that took it as a plain decision (older than Change what's built): it never says Flow
 * makes it. */
export function recordedLine(fix: ChangeFix | null, made: boolean): string {
  if (fix === 'held') return 'This changes what the change is for. Start a new card for it, or make it here anyway.'
  if (fix === 'already') return 'The code already does this.'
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

// ------------------------------------------------------------------------------------------------ one status a row

/** Where a decision made after the build stands, the same wherever it was recorded: Flow making the code follow it,
 * done, nothing to do because the code already does it, or held because it changes what the change is for. */
export type ChangeStatus = 'making' | 'done' | 'already' | 'held'

/** The status's words on the decision's row. */
export const CHANGE_STATUS: Record<ChangeStatus, string> = {
  making: 'Making the code follow this…',
  done: 'Done',
  already: 'The code already does this',
  held: 'Held: it changes what the change is for'
}

/** The panel's longer line for each status (Change what's built, once recorded). */
export function statusLine(st: ChangeStatus): string {
  return st === 'held' ? recordedLine('held', false) : st === 'already' ? recordedLine('already', false)
    : st === 'done' ? recordedLine('pending', true) : recordedLine('pending', false)
}

/**
 * A decision's status as a change after the build, or null when it is none (made before the build, about the work,
 * or replaced by a newer one: latest wins). From the decision as the record holds it (`after_build`, its check's
 * `already`, `direction` and `here`) and its fix in the card's notes (`change_of`).
 */
export function changeStatus(d: Pick<RecDecision, 'id' | 'afterBuild' | 'check' | 'superseded_by'>, s: Pick<TaskStatus, 'discuss'> | null | undefined): ChangeStatus | null {
  if (!d.afterBuild || d.superseded_by) return null
  const c = d.check
  if (c?.direction && !c.here) return 'held'
  const fix = (s?.discuss?.points ?? []).filter((p) => p.change_of === d.id && p.decision === 'change').at(-1)
  if (fix) return fix.status === 'applied' ? 'done' : 'making'
  if (c?.already) return 'already'
  return 'making'
}

/** Whether a decision recorded now is about the product, so that, on a built change, the engine makes it true (bin/flow
 * changes_after_build): not one about the work (`process`), an answer to a risk, a point or a fault (`subject`), a settled
 * conflict, or one Flow made itself. */
export function aboutTheProduct(r: Pick<DecisionRequest, 'kind' | 'subject' | 'settle_conflict' | 'who'>): boolean {
  return r.kind !== 'process' && !r.subject && !r.settle_conflict && ['user', 'reviewer', 'claude-recommended'].includes(r.who ?? 'user')
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

/**
 * The card's status with a decision just recorded on a built change, as the engine will show it: on the record at once,
 * made after the build (its row says Flow is making the code follow it until the engine answers), and the one it
 * replaces no longer current. Laid by the shared click mechanism for every `record.decision` (renderer/src/intent.ts),
 * so every path shows it the same. Converges: once the record holds a decision with the same answer recorded since,
 * the status is returned as it is.
 */
export function withRecordedChange(s: TaskStatus, args: Record<string, unknown>, id: string, at = new Date().toISOString()): TaskStatus {
  const req = args as unknown as Partial<DecisionRequest>
  const chosen = typeof req.chosen === 'string' ? req.chosen.trim() : ''
  if (!chosen || !s.stages || !isBuilt(s) || !aboutTheProduct({ kind: req.kind, subject: req.subject, settle_conflict: req.settle_conflict, who: req.who ?? 'user' })) return s
  const rec = obj((s as { record?: unknown }).record)
  const ds = Array.isArray(rec.decisions) ? (rec.decisions as unknown[]) : null
  if (!ds) return s
  // The record holds it once a decision with these words is there (an older Flow stores it with no after_build).
  const same = (d: unknown) => obj(d).source === 'recorded' && String(obj(d).chosen ?? '').trim() === chosen
  if (ds.some(same) || ds.some((d) => obj(d).id === `pending:${id}`)) return s
  const supersedes = typeof req.supersedes === 'string' && req.supersedes ? req.supersedes : null
  const shown = { id: `pending:${id}`, question: req.question ?? CHANGE_QUESTION, options: req.options ?? [], chosen, why: req.why ?? '', who: req.who ?? 'user',
    at, about: req.about ?? [], from: req.from ?? null, source: 'recorded', status: 'current', supersedes, after_build: req.after_build ?? 'asked', check: null,
    conflicts: [], ...(req.kind === 'build' ? { kind: 'build' } : {}) }
  const decisions = ds.map((d) => (supersedes && obj(d).id === supersedes ? { ...obj(d), status: 'superseded', superseded_by: shown.id } : d))
  return { ...s, record: { ...rec, decisions: [...decisions, shown] } } as TaskStatus
}

/** The record's decisions made after the build, as the card's status holds them: for the status of one by id. */
export function changeStatusOf(s: TaskStatus | null | undefined, id: string): ChangeStatus | null {
  if (!s || !id) return null
  const d = cardRecord(s).decisions.find((x) => x.id === id)
  return d ? changeStatus(d, s) : null
}

/** The decisions whose fix waits in the card's notes and that `known` (what the card saw waiting before) does not
 * hold: the ones newly recorded, from any path, whose fix the card starts (Card.tsx). All of them when nothing was
 * seen yet. */
export function newChangeFixes(s: Pick<TaskStatus, 'discuss'>, known: ReadonlySet<string> | null): string[] {
  return changesAfterBuild(s).filter((c) => !c.made && c.decision && !known?.has(c.decision)).map((c) => c.decision)
}
