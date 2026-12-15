// One chat per change (design.md section 25). The engine keeps two conversations, the plan's and the discussion's; the
// change's chat shows them as one, in the order they happened, with a quiet divider where the plan was approved
// ("Plan approved · 18h ago") and where it was reopened to change it ("Changing the plan"). Messages go to the plan's
// conversation while the plan is open and to the discussion once it is approved (shared/logic.ts chatSession). No I/O:
// unit tested.
import type { ChatTurn } from './chat'

export type ChatSessionName = 'plan' | 'discuss'

export type TimelineEntry =
  | { kind: 'turn'; turn: ChatTurn; session: ChatSessionName }
  | { kind: 'divider'; id: string; label: 'Plan approved' | 'Changing the plan'; at: number | null }

export interface TimelineMarks {
  /** The plan is approved now (and not reopened). */
  approved: boolean
  /** When the plan was last approved, when known (the approve stage's end). */
  approvedAt?: number | null
  /** The approved plan is open to change, and since when. */
  replanOpen?: boolean
  replanAt?: number | null
}

/** The time a turn sorts by: its start, or the turn before it in its own conversation when it has none. */
function keyed(turns: ChatTurn[], first: number): { turn: ChatTurn; at: number }[] {
  let last = first
  return turns.map((turn) => {
    if (turn.startedAt != null) last = turn.startedAt
    return { turn, at: last }
  })
}

/** `at` when it falls between two turns' starts (either may be unknown), else null. */
const within = (at: number | null | undefined, after: number | null, before: number | null): number | null =>
  at == null || (after != null && at < after) || (before != null && at > before) ? null : at

/**
 * The two conversations as one, oldest first, with a divider wherever the chat moved from planning to discussing
 * (the plan was approved) or back (it was reopened). A divider closes the list too: "Plan approved" under the last
 * planning turn once the plan is approved, and "Changing the plan" once it is reopened and nothing was said yet.
 */
export function chatTimeline(plan: ChatTurn[], discuss: ChatTurn[], marks: TimelineMarks): TimelineEntry[] {
  // Without a time, the plan's turns came first: it is the conversation a change starts with.
  const a = keyed(plan, -Infinity)
  const b = keyed(discuss, -Infinity)
  const merged: { turn: ChatTurn; session: ChatSessionName }[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (j >= b.length || (i < a.length && a[i].at <= b[j].at)) merged.push({ turn: a[i++].turn, session: 'plan' })
    else merged.push({ turn: b[j++].turn, session: 'discuss' })
  }
  const out: TimelineEntry[] = []
  let prev: { turn: ChatTurn; session: ChatSessionName } | null = null
  const replanAt = marks.replanOpen ? (marks.replanAt ?? null) : null
  let reopenedShown = false
  for (const e of merged) {
    const after = prev?.turn.startedAt ?? null
    const before = e.turn.startedAt
    if (prev && prev.session === 'plan' && e.session === 'discuss') {
      out.push({ kind: 'divider', id: `approved-${e.turn.id}`, label: 'Plan approved', at: within(marks.approvedAt, after, before) })
    } else if (prev && e.session === 'plan' && (prev.session === 'discuss' || (replanAt != null && before != null && before >= replanAt && (after ?? -Infinity) < replanAt))) {
      // Back to planning after the discussion, or straight after the approved plan's own turns once it was reopened.
      if (prev.session === 'plan') out.push({ kind: 'divider', id: `approved-${e.turn.id}`, label: 'Plan approved', at: null })
      out.push({ kind: 'divider', id: `replan-${e.turn.id}`, label: 'Changing the plan', at: within(replanAt, after, before) ?? before })
      if (replanAt != null && (before == null || before >= replanAt)) reopenedShown = true
    }
    out.push({ kind: 'turn', turn: e.turn, session: e.session })
    prev = e
  }
  if (marks.replanOpen && !reopenedShown && (!prev || prev.session === 'discuss' || (replanAt != null && (prev.turn.startedAt ?? -Infinity) < replanAt))) {
    if (prev?.session === 'plan') out.push({ kind: 'divider', id: 'approved-end', label: 'Plan approved', at: null })
    if (prev) out.push({ kind: 'divider', id: 'replan-end', label: 'Changing the plan', at: replanAt })
  } else if (!marks.replanOpen && marks.approved && prev?.session === 'plan') {
    out.push({ kind: 'divider', id: 'approved-end', label: 'Plan approved', at: marks.approvedAt ?? null })
  }
  return out
}

/** A divider's words: "Plan approved · 18h ago", or the label alone when the time is not known. */
export function dividerText(label: string, at: number | null, ago: (iso: string) => string): string {
  const when = at == null || !Number.isFinite(at) ? '' : ago(new Date(at).toISOString())
  return when ? `${label} · ${when}` : label
}

/** An engine time (ISO, possibly without a zone) as milliseconds, or null. */
export function timeOf(v: string | null | undefined): number | null {
  if (!v) return null
  const t = Date.parse(v)
  return Number.isNaN(t) ? null : t
}
