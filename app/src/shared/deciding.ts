// Deciding a build card's findings (design.md section 19, "Deciding never blocks"): each button only records the
// choice, the fixes start by themselves once every finding that needs the person is decided and one is a fix (one pass
// for all of them), and a decision is recorded at once whatever runs on the card: the row shows it decided in the same
// frame (renderer/src/intent.ts lays `decidedHere` or `triageDecided` over the card's status until Flow has it).
import type { DecisionChoice, Finding, TaskStatus, TriageChoice } from './types'

/** What `flow decide` answered (bin/flow cmd_decide): whether the fixes are due now. */
export interface DecideOutcome {
  /** Every finding that needs the person is decided and a fix waits: start the fixes. */
  fixesDue: boolean
  /** An engine older than this: its Fix it records nothing until the fixes are made, so they start at once. */
  older: boolean
}

export function decideOutcome(value: unknown): DecideOutcome {
  const v = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  return { fixesDue: v.fixes_due === true, older: !('fixes_due' in v) }
}

/** Whether the fixes should start after a decision: due now, or Fix it on an engine that decides nothing more. */
export const startFixesAfter = (o: DecideOutcome, choice: DecisionChoice): boolean =>
  o.fixesDue || (o.older && choice === 'fix')

/** What was decided on a build card's finding, as its row says it: a fix waiting to be made or made, or what was
 * chosen otherwise (`decided`); null while it is still to decide. */
export const findingChoice = (f: Pick<Finding, 'pending_fix' | 'decided'>): 'fix' | 'drop' | 'note' | 'defer' | null =>
  f.pending_fix ? 'fix' : f.decided?.choice ?? null

/** The fixes decided and not made yet. */
export const fixesWaiting = (s: Pick<TaskStatus, 'findings'>): number =>
  (s.findings?.open ?? []).filter((f) => f.pending_fix).length

type Offer = { kind: string } | null
/**
 * Whether the findings list offers Make the fixes now: only when the card's notice offers no way to make them, so one
 * button for it shows at a time. `notice` is null when the card shows no notice (an ended card).
 */
export const fixNowOnList = (notice: { primary: Offer; secondary: Offer } | null): boolean =>
  !notice || ![notice.primary, notice.secondary].some((a) => a?.kind === 'fix')

/** A build card's finding decided, as its row shows once Flow has it: a fix waiting to be made (still open, Fix
 * pending), or decided apart (`decided`: dropped, a note, later) with what was chosen and why; its count down either
 * way, and decided again, the newest choice. `from`: decided in its own conversation, which the row says (a click's
 * decision says nothing of where). The overlay a decision lays on the card's status at the click; on a status that
 * already shows it, it changes nothing. */
export function decidedHere(s: TaskStatus, key: string, choice: DecisionChoice, note: string, from?: 'thread'): TaskStatus {
  const f = s.findings
  const was = f && [...f.open, ...(f.decided ?? [])].find((x) => x.key === key)
  if (!f || !was || !(choice === 'fix' || choice === 'drop' || choice === 'note' || choice === 'defer')) return s
  const { decided: _, decided_in: _in, ...bare } = was
  const row = from ? { ...bare, decided_in: from } : bare
  const blocking = (f.blocking ?? []).filter((k) => k !== key)
  if (choice === 'fix') {
    if (was.pending_fix && !was.decided && (!note || was.fix_note === note) && blocking.length === (f.blocking ?? []).length) return s
    const fix = { ...row, pending_fix: true, ...(note ? { fix_note: note } : {}) }
    return { ...s, findings: { ...f, blocking, decided: f.decided?.filter((x) => x.key !== key),
      open: f.open.some((x) => x.key === key) ? f.open.map((x) => (x.key === key ? fix : x)) : [...f.open, fix] } }
  }
  const decided = { choice, reason: note || null }
  if (was.decided?.choice === choice && (was.decided.reason ?? null) === decided.reason && !f.open.some((x) => x.key === key)) return s
  const now = { ...row, pending_fix: false, decided }
  const apart = f.decided ?? []
  return { ...s, findings: { ...f, blocking, open: f.open.filter((x) => x.key !== key),
    decided: apart.some((x) => x.key === key) ? apart.map((x) => (x.key === key ? now : x)) : [...apart, now] } }
}

/** A review finding's decision as the overlay takes it: what was decided, the person's note, and where when not on its
 * row (its own conversation). */
export interface TriageItem {
  key: string
  decision: TriageChoice | 'undecided'
  said?: string
  decided_in?: 'thread'
}

/** A review card's findings decided (comment, drop, or undecided again), with the person's note: as the Findings tab
 * shows them once Flow has the decisions. The overlay a decision lays on the card's status at the click. A decision the
 * status already shows changes nothing, so once Flow has them all the overlay returns the status as it is (the click
 * lets go of it, renderer/src/intent.ts). */
export function triageDecided(s: TaskStatus, all: TriageItem[]): TaskStatus {
  const t = s.triage
  const rounds = s.followup?.findings
  if (!t && !rounds) return s
  const items = all.filter((i) => !shown(s, i))
  if (!items.length) return s
  const keys = new Set(items.map((i) => i.key))
  const by = new Map(items.map((i) => [i.key, i]))
  const kept = (t?.decisions ?? []).filter((d) => !keys.has(d.key ?? d.id))
  const added = items.filter((i) => i.decision !== 'undecided').map((i) => {
    const was = t?.decisions.find((d) => (d.key ?? d.id) === i.key)
    const { decided_in: _in, ...before } = was ?? { id: i.key }
    return { ...before, key: i.key, decision: i.decision as TriageChoice, ...(i.said !== undefined ? { said: i.said } : {}),
      ...(i.decided_in ? { decided_in: i.decided_in } : {}) }
  })
  const undone = items.filter((i) => i.decision === 'undecided').map((i) => i.key)
  return {
    ...s,
    ...(t ? { triage: { ...t, decisions: [...kept, ...added], undecided: [...t.undecided.filter((k) => !keys.has(k)), ...undone] } } : {}),
    ...(s.followup && rounds ? { followup: { ...s.followup, findings: rounds.map((f) => {
      const i = by.get(f.key)
      if (!i) return f
      const { decided_in: _in, ...before } = f
      return { ...before, decision: i.decision === 'undecided' ? null : i.decision, ...(i.decided_in ? { decided_in: i.decided_in } : {}) }
    }) } } : {})
  }
}

/** Whether the status already shows a finding decided so: its decision, and its note when one is given. */
function shown(s: TaskStatus, i: TriageItem): boolean {
  const d = s.triage?.decisions.find((x) => (x.key ?? x.id) === i.key)
  const f = s.followup?.findings?.find((x) => x.key === i.key)
  const decided = (d ? d.decision : null) ?? (f?.decision || null)
  if (i.decision === 'undecided') return !decided
  return decided === i.decision && (!d || i.said === undefined || (d.said ?? '') === i.said)
}

/** A plan review finding answered (change, keep) or its answer taken back (undo), as its row shows once Flow has it. The
 * overlay a plan answer lays on the card's status at the click. */
export function planAnswered(s: TaskStatus, id: string, answer: 'change' | 'keep' | 'undo', text: string): TaskStatus {
  const review = s.plan?.review
  if (!s.plan || !review) return s
  // Already so (Flow has it): the status as it is, so the click lets go of it.
  const was = review.answers?.[id]
  if (answer === 'undo' ? !was : was?.answer === answer && (was.text ?? '') === text) return s
  const answers = { ...(review.answers ?? {}) }
  if (answer === 'undo') delete answers[id]
  else answers[id] = { answer, text }
  return { ...s, plan: { ...s.plan, review: { ...review, answers } } }
}

/** How a finding's fix will be made, as its row says it, with where the line came from; null when nothing says. */
export function fixHow(f: Pick<Finding, 'pending_fix' | 'fix_note' | 'fix_how' | 'agreed_fix' | 'thread'>):
  { text: string; from: 'you' | 'thread' } | null {
  if (f.fix_how?.text) return f.fix_how
  // An engine older than fix_how: the person's line, as before.
  if (f.pending_fix && f.fix_note) return { text: f.fix_note, from: 'you' }
  if (f.agreed_fix) return { text: f.agreed_fix, from: 'thread' }
  return null
}

/** The line under "How it will be fixed" saying where the words came from. */
export const fixHowSource = (from: 'you' | 'thread'): string =>
  from === 'thread' ? 'As agreed in the thread below.' : 'Your line on how to fix it.'

/** The high-severity stop's sentence: how many need a decision, and, once some fixes wait, that they start after. */
export function findingsStopSays(left: number, waiting: number): string {
  const head = `${left === 1 ? 'A serious finding needs' : `${left} serious findings need`} your decision.`
  return waiting ? `${head} Flow makes the ${waiting === 1 ? 'fix' : `${waiting} fixes`} you chose once ${left === 1 ? 'it is' : 'they are'} decided.` : head
}

/** What the person typed on a finding's row before it was saved: kept across a refresh and a failed save. */
const drafts = new Map<string, { choice: 'fix' | 'drop' | 'note' | 'defer'; reason: string }>()
export const rowDraft = {
  get: (id: string) => drafts.get(id) ?? null,
  set: (id: string, d: { choice: 'fix' | 'drop' | 'note' | 'defer'; reason: string } | null) => (d ? drafts.set(id, d) : drafts.delete(id)),
  clear: () => drafts.clear()
}

/** A finding decided in its own conversation, as the turn's `recorded` line says it (bin/flow finding_decided): the
 * decision as its row's button sends it (`decide`'s args), on a review or on the person's own change, and whether the
 * fixes are due now. Null for any other line. */
export interface ThreadDecision {
  key: string
  decision: DecisionChoice
  note: string
  said?: string
  review: boolean
  fixesDue: boolean
}

export function threadDecision(line: Record<string, unknown>): ThreadDecision | null {
  if (line.type !== 'flow' || line.event !== 'recorded' || !line.finding || typeof line.finding !== 'object') return null
  const f = line.finding as Record<string, unknown>
  const review = line.review === true
  const decision = f.decision as DecisionChoice
  const allowed: readonly string[] = review ? ['comment', 'drop'] : ['fix', 'drop', 'note', 'defer']
  if (typeof f.key !== 'string' || !f.key || !allowed.includes(decision)) return null
  return { key: f.key, decision, note: typeof f.note === 'string' ? f.note : '', review, fixesDue: line.fixes_due === true,
    ...(typeof f.said === 'string' && f.said ? { said: f.said } : {}) }
}
