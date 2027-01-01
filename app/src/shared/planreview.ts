// The plan review's findings on the card (design.md section 24): when the plan review (the review of plan.md before
// the build) asks for changes, each finding it left open is a row on the Decisions tab (components/PlanReviewRows.tsx),
// answered there in one click: Change the plan (with a line on how, if the person wants), Keep the plan (with a short
// reason, which the next round reads), or Ask (a thread about that one finding). The engine keeps the answers beside
// plan.md (bin/flow plan_review_answers); once every serious one (high, medium) has one, it revises the plan for the
// ones to change in one pass and has it reviewed again (`flow revise-plan`), as the build's fixes start once every
// serious finding is decided. A finding kept with a reason in an earlier round counts as answered, for the next round
// and for approving. No I/O: unit tested.
//
// After the change was approved, built or discussed, a later round can raise what the change already settled (a
// point decided in discussion, a place the build left the plan, a decision on its record, what the built code does):
// the engine brings the plan in line with those by itself and lists them with their source (`review.synced`). They are
// one quiet line on the section, never rows to answer, and never hold up the revise or approving.
import { displayTitle, engineReason } from './display'
import type { PlanEarlierAnswer, PlanFindingAnswer, PlanReviewFinding, PlanSynced, PlanView } from './types'

/** A plan review finding's key: its row's place on the page (focus), and its thread's (`flow thread`). */
export const planFindingKey = (id: string) => `plan-review:${id}`

const CHANGED = new Set(['changed', 'revised', 'accepted'])
const KEPT = new Set(['kept', 'rejected'])
const SERIOUS = new Set(['high', 'medium', 'critical'])
// Only a checked finding asks (design.md "Only checked findings"): one the check of its claim about the code left unsure
// (`counts` false), or that nothing checked (`verified` unchecked: the pass failed or never ran), asks nothing,
// whatever its severity. It is to look at (toLookAt), never Needs you, and never holds up revising or approving.
const serious = (f: PlanReviewFinding) => SERIOUS.has(f.severity) && f.counts !== false && f.verified !== 'unchecked'
/** A high or medium finding nothing checked: shown "To look at", asking nothing. */
export const toLookAt = (f: PlanReviewFinding) => SERIOUS.has(f.severity) && !serious(f)

export interface PlanReviewRow {
  f: PlanReviewFinding
  /** planFindingKey: the row's entity and its thread's key. */
  key: string
  /** High or medium: the plan is revised once every one of these has an answer. */
  serious: boolean
  /** open: still to answer; change or keep: the answer it has. */
  state: 'open' | 'change' | 'keep'
  /** How to change the plan (may be empty), or why it stays. */
  text: string
  /** Where the answer is: on the row this round (it can still change until the plan is revised), recorded in the plan
   * for this round (the chat recorded it), or an earlier round's Keep the plan the review did not take. */
  from: 'row' | 'plan' | 'earlier' | null
  /** The answer on the row is Flow's own: the finding changes nothing about what the software does. */
  by?: 'flow'
  /** The way to change the plan its thread settled ("How to change the plan:"), where Change the plan's line starts. */
  agreed: string | null
  /** Open, and the same finding an earlier round asked, its answer offered to keep in one click ("You answered this
   * before as …"): reworded past a silent carry, or the plan text it rested on changed since. */
  earlier?: PlanEarlierAnswer | null
  /** The findings this round raised again in other words, answered with this one. */
  repeats?: PlanReviewFinding[]
}

/** The plan's open questions some plan review findings ask too: answering the question settles them. */
export interface PlanQuestionFold {
  id: string
  question: string
  findings: PlanReviewFinding[]
}

/** A finding the change had already settled, as the section's quiet line lists it (bin/flow plan_review_syncs). */
export interface PlanSyncedRow {
  s: PlanSynced
  /** Where it was settled, in plain words: "As you decided in discussion". */
  said: string
}

/** Where a finding the change already settled was settled, as the engine writes it into the plan (PLAN_SYNC_SOURCES). */
export const SYNC_WORDS: Record<string, string> = {
  discussion: 'As you decided in discussion',
  deviation: 'As built, recorded when it was built',
  record: "As decided on the change's record",
  built: 'As the built code does'
}

export interface PlanReviewSection {
  rows: PlanReviewRow[]
  /** The findings the change had already settled: one quiet line, never asked, never blocking. */
  synced: PlanSyncedRow[]
  /** answering: rows wait for answers; due: every serious one is answered and the plan is not revised yet (the start
   * did not take: Flow was busy); revising: Flow is revising the plan with them; failed: that pass stopped (`error`);
   * revised: the plan was revised, and the plan review after it did not finish (`error`); answered: the review stands
   * only on findings the person kept, so the plan can be approved; settled: nothing to answer, only findings the
   * change had already settled. */
  phase: 'answering' | 'due' | 'revising' | 'failed' | 'revised' | 'answered' | 'settled'
  /** The serious rows still to answer. */
  needed: number
  /** The rows with an answer. */
  answered: number
  /** Whether the rows' buttons take an answer now. */
  editable: boolean
  error: string | null
  /** Findings that ask what an open plan question asks, under it: no rows of their own. */
  questions?: PlanQuestionFold[]
  /** The earliest round whose answers are asked again because the plan text they rested on changed since: one line on
   * the section, never a note per row. */
  changedSince?: number | null
}

/**
 * The Plan review section, or null when there is none: no review, one that approved, the plan review turned off, or
 * the plan approved. The review is of the current plan (`verdict` revise) until plan.md changes; then its verdict is
 * null and `last_verdict` keeps what it said, and its rows stay until it runs again. `revising`: the card's running
 * command is `flow revise-plan` (an engine that has no `revise` state still says so through its lock).
 */
export function planReviewSection(plan: PlanView | null | undefined, revising = false): PlanReviewSection | null {
  const review = plan?.review
  if (!plan?.exists || !plan.valid || plan.plan_review_enabled === false || !review) return null
  // An approved plan's review is over, except one of the change as it stands (a plan changed after the build).
  if (review.live === false || (plan.approved && !review.live)) return null
  const synced = (review.synced ?? []).map((s): PlanSyncedRow => ({ s, said: SYNC_WORDS[s.source] ?? 'As this change already settled' }))
  const settled = new Set(synced.map((x) => x.s.id))
  const asking = review.verdict === 'revise' || (review.verdict == null && review.last_verdict === 'revise')
  const open = asking ? review.findings.filter((f) => f.status === 'open' && !settled.has(f.id)) : []
  // A repeat goes under the finding it repeats, and one that asks what an open plan question asks under that question
  // (the engine's fold, lib/flowcarry.py): neither is a row of its own.
  const folded = review.folded ?? {}
  const asks = review.asks ?? {}
  const findings = open.filter((f) => !folded[f.id] && !asks[f.id])
  const questions = (plan.open_decisions ?? []).filter((q) => !q.answer)
    .map((q): PlanQuestionFold => ({ id: q.id, question: q.question, findings: open.filter((f) => asks[f.id] === q.id) }))
    .filter((q) => q.findings.length)
  const changedSince = review.changed?.length ? Math.min(...review.changed) : null
  if (!findings.length)
    return synced.length || questions.length
      ? { rows: [], synced, phase: 'settled', needed: 0, answered: 0, editable: false, error: null, questions, changedSince: null } : null
  const responses = plan.responses ?? []
  const latest = new Map(responses.map((r) => [r.id, r] as const))
  // An older engine says nothing of the rows' answers or what an earlier round kept: the plan's lines say it.
  const kept = new Set(review.kept ?? findings.filter((f) => KEPT.has(String(latest.get(f.id)?.outcome ?? '').toLowerCase())).map((f) => f.id))
  const rows = findings.map((f): PlanReviewRow => {
    const key = planFindingKey(f.id)
    const agreed = review.agreed?.[f.id] ?? null
    const own: PlanFindingAnswer | undefined = review.answers?.[f.id]
    if (own) return { f, key, serious: serious(f), state: own.answer, text: own.text ?? '', from: 'row', agreed, ...(own.by === 'flow' ? { by: 'flow' as const } : {}) }
    const now = responses.filter((r) => r.id === f.id && (r.round == null ? review.verdict == null : review.round != null && r.round >= review.round)).at(-1)
    if (now) return { f, key, serious: serious(f), state: KEPT.has(now.outcome.toLowerCase()) ? 'keep' : CHANGED.has(now.outcome.toLowerCase()) ? 'change' : 'change', text: now.text ?? '', from: 'plan', agreed }
    if (kept.has(f.id)) return { f, key, serious: serious(f), state: 'keep', text: review.kept_text?.[f.id] ?? latest.get(f.id)?.text ?? '', from: 'earlier', agreed }
    return { f, key, serious: serious(f), state: 'open', text: '', from: null, agreed, earlier: review.earlier?.[f.id] ?? null }
  }).map((r) => {
    const repeats = open.filter((x) => folded[x.id] === r.f.id)
    return repeats.length ? { ...r, repeats } : r
  })
  const needed = rows.filter((r) => r.serious && r.state === 'open').length
  const answered = rows.filter((r) => r.state !== 'open').length
  const rev = review.revise ?? null
  const phase: PlanReviewSection['phase'] = revising || rev?.status === 'running' ? 'revising'
    : rev?.status === 'failed' || rev?.status === 'stopped' ? 'failed'
    : rev?.status === 'done' ? 'revised'
    : review.verdict === 'revise' && review.answered ? 'answered'
    : review.due ? 'due' : 'answering'
  // The engine's words for it, with nothing of Flow's own by its path or file name (shared/display.ts engineReason).
  const said = (e: string | null | undefined) => (e ? engineReason(e) || null : null)
  const error = phase === 'failed' ? said(rev?.error) ?? (rev?.status === 'stopped' ? 'it stopped before it finished' : null)
    : phase === 'revised' ? said(rev?.review_error) : null
  return { rows, synced, phase, needed, answered, editable: phase === 'answering' || phase === 'due' || phase === 'failed' || phase === 'answered', error, questions, changedSince }
}

/** The one line for findings asked again because the plan text their earlier answers rested on changed, or null. */
export function changedLine(s: Pick<PlanReviewSection, 'changedSince' | 'rows'>): string | null {
  if (s.changedSince == null) return null
  const n = s.rows.filter((r) => r.state === 'open' && r.earlier?.unchanged === false).length
  if (!n) return null
  return `Changed since round ${s.changedSince}: the plan now reads differently where ${n === 1 ? 'a finding you answered points, so it is' : `${n} findings you answered point, so they are`} asked again.`
}

/** After a row's earlier answer: why it is asked again, or how the finding read then, only when it read differently
 * (the match says reworded, or the title is not the one shown now); nothing when it read the same. */
export function earlierAfter(e: PlanEarlierAnswer, titleNow: string | null | undefined): string {
  if (e.unchanged === false) return ' The plan reads differently there now, so Flow asks again.'
  const then = displayTitle(e.title ?? '').replace(/[.\s]+$/, '')
  const now = displayTitle(titleNow ?? '').replace(/[.\s]+$/, '')
  const reworded = e.why === 'reworded' || then.toLowerCase() !== now.toLowerCase()
  return then && reworded ? ` It read then: ${then}.` : ''
}

/** What a row offers from an earlier round: "You answered this before as: Keep the plan (A dash is shown)". */
export function earlierWords(e: PlanEarlierAnswer): string {
  const said = e.text?.trim().replace(/[.\s]+$/, '')
  return `You answered this in round ${e.round} as: ${e.answer === 'keep' ? 'Keep the plan' : 'Change the plan'}${said ? ` (${said})` : ''}.`
}

export interface PlanReviewWalk {
  /** asked: the review of this plan asked for changes; going: the plan changed since and some findings still wait for
   * an answer; settled: every one has one. */
  state: 'asked' | 'going' | 'settled'
  /** The findings the review left open, in its order. */
  findings: PlanReviewFinding[]
  /** How many of them have an answer (on their rows, or in the plan). */
  settled: number
  /** The serious ones still to answer, in order: where Answer them opens. */
  needed: string[]
}

/** Where answering the plan review's findings is, for the Next panel, or null when there is nothing to answer. */
export function planReviewWalk(plan: PlanView | null | undefined): PlanReviewWalk | null {
  const section = planReviewSection(plan)
  if (!section?.rows.length) return null
  const findings = section.rows.map((r) => r.f)
  const settled = section.answered
  const needed = section.rows.filter((r) => r.serious && r.state === 'open').map((r) => r.f.id)
  if (plan?.review?.verdict === 'revise') return { state: 'asked', findings, settled, needed }
  return { state: settled === findings.length ? 'settled' : 'going', findings, settled, needed }
}

/** A finding's answer as its row says it. */
export const ANSWER_WORDS: Record<PlanReviewRow['state'], string> = { open: 'Open', change: 'Change the plan', keep: 'Keep the plan' }

/** A recorded answer from the plan (its Plan review responses) in the same words: the plan's own Plan review list. */
export const OUTCOME_WORDS: Record<string, string> = {
  changed: 'Changed the plan', revised: 'Changed the plan', accepted: 'Changed the plan', kept: 'Kept', rejected: 'Kept',
  synced: 'Already settled'
}
