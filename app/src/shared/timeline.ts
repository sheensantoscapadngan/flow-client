// The Plan chat (design.md section 37): the plan's conversation, with a quiet divider where the plan was approved
// ("Plan approved · 18h ago") and where it was reopened to change it ("Changing the plan"). There is no Main chat
// joining it to the discussion any more (0.4.3): once the plan is approved the person talks in chats of their own, and
// the Plan chat waits under Closed, to read. No I/O: unit tested.
import type { ChatTurn } from './chat'

export type TimelineEntry =
  | { kind: 'turn'; turn: ChatTurn }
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

/**
 * The plan's turns, oldest first, closed by "Plan approved" once it is approved; reopened to change it, "Changing the
 * plan" stands before the first turn said since, after "Plan approved" when anything was said before it (or both close
 * the list, before anything is said).
 */
export function planTimeline(turns: ChatTurn[], marks: TimelineMarks): TimelineEntry[] {
  const out: TimelineEntry[] = []
  const replanAt = marks.replanOpen ? (marks.replanAt ?? null) : null
  // The first turn of the plan being changed: the first that started at or after it was reopened.
  const from = replanAt == null ? -1 : turns.findIndex((t) => t.startedAt != null && t.startedAt >= replanAt)
  turns.forEach((turn, i) => {
    // "Plan approved" closes what was said before; a plan conversation that starts with the change has only the second.
    if (i === from && i > 0) out.push({ kind: 'divider', id: `approved-${turn.id}`, label: 'Plan approved', at: null })
    if (i === from) out.push({ kind: 'divider', id: `replan-${turn.id}`, label: 'Changing the plan', at: replanAt })
    out.push({ kind: 'turn', turn })
  })
  if (marks.replanOpen && from < 0 && turns.length)
    out.push({ kind: 'divider', id: 'approved-end', label: 'Plan approved', at: null }, { kind: 'divider', id: 'replan-end', label: 'Changing the plan', at: replanAt })
  else if (!marks.replanOpen && marks.approved && turns.length)
    out.push({ kind: 'divider', id: 'approved-end', label: 'Plan approved', at: marks.approvedAt ?? null })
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
