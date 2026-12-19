// What a card has left to read (design.md section 28), for the page around its tabs: the Behaviour and Decisions (a
// review's Findings) tabs' counts and the Next panel's quiet "N not read yet", never a gate. The same items, in the same order, as the tabs list them (shared/readmarks.ts): on Behaviour each
// behaviour's row with its proof, the project's own checks' line and each piece of proof tied to no behaviour. How
// it's built's count is its own, for progress only (shared/builtread.ts): it is never part of what is left.
import { useMemo } from 'react'
import { behaviourModel, toWalkthrough } from '../../../../shared/behaviour'
import { buildChoices } from '../../../../shared/built'
import { builtPartsOf, builtReadItems, codeKeysOf } from '../../../../shared/builtread'
import { behaviourRows } from '../../../../shared/fold'
import { behaviourTabReads, gatesReview } from '../../../../shared/evidence'
import { pageOf } from '../../../../shared/page'
import { decisionReadItems, readProgress, type ReadItem, type ReadProgress } from '../../../../shared/readmarks'
import type { CardRecord, RecDecision } from '../../../../shared/record'
import type { TaskStatus } from '../../../../shared/types'
import { useWalkthrough } from '../behaviour/Behaviour'
import { useCarryMarks, useMeaningCheck, useReadMarks } from './ReadMark'

export interface CardReading {
  /** Everything read on the Behaviour tab: its progress and its tab's count. */
  behaviours: ReadProgress
  decisions: ReadProgress
  /** How it's built's rows (what it touches, the choices made while building): progress only, never in `unread` or
   * `first`, so it never holds up opening the PR or posting a review. */
  built: ReadProgress
  /** Everything unread on Behaviour and Decisions (Findings), behaviours first: the Next panel's quiet line. */
  unread: number
  /** Where the Next panel's Next unread goes first. */
  first: ReadItem | null
}

/** A walkthrough with nothing in it: the rows of a card Flow wrote none for are its record's (Behaviour.tsx). */
const NONE = behaviourModel(toWalkthrough({ sections: [] })!, null)

/**
 * The card's reading, or null where it does not count: before there is anything to read (`active` false), while the
 * marks are being read, or with an engine that keeps none. `hide` leaves out the decisions the page shows elsewhere.
 */
export function useCardReading(task: string, kind: 'build' | 'review', s: TaskStatus | undefined, record: CardRecord | null, active: boolean,
  hide?: (d: RecDecision) => boolean): CardReading | null {
  const { marks, seen, meaning } = useReadMarks(task, true)
  const { w, plan, read } = useWalkthrough(task, kind, s ?? ({} as TaskStatus), Boolean(s) && active)
  const scenarios = s?.test?.scenarios
  // The evidence-led page (record.page, shared/page.ts) has nothing to mark read: what changes there says so on its row.
  const onPage = useMemo(() => Boolean(pageOf(s)), [s])
  // The rows as the Behaviour tab lists them: the walkthrough's, or with none, the record's (Behaviour.tsx Rows).
  const behaviours = useMemo(() => {
    if (onPage || !record || (!w && (!read || !record.behaviours.length))) return []
    const m = w ? behaviourModel(w, null) : NONE
    const { items, folded } = behaviourRows(plan, record, m, m.w.tests)
    return behaviourTabReads(items, folded, record, scenarios)
  }, [onPage, w, read, plan, record, scenarios])
  useCarryMarks(task, behaviours)
  const built = useMemo(() => {
    if (!w) return []
    const m = behaviourModel(w, null)
    return builtReadItems(builtPartsOf(m), buildChoices(m.flows?.decisions, record), record, m.flows, codeKeysOf(s))
  }, [w, record, s])
  const decisions = useMemo(() => (record ? decisionReadItems(record, hide) : []), [record, hide])
  // On a review the project's own checks and the proof tied to no behaviour are read on Behaviour, but are not part of
  // what stands before posting, as the Evidence tab's rows were not: a review's failed tests are its findings
  // (design.md sections 28 and 32).
  const gated = useMemo(() => (kind === 'review' ? behaviours.filter(gatesReview) : behaviours), [kind, behaviours])
  // Rows on any tab whose words changed since they were read: whether they still mean the same is asked here, once
  // for the card, so every tab's rows have their verdict wherever they show.
  const all = useMemo(() => [...behaviours, ...decisions, ...built], [behaviours, decisions, built])
  useMeaningCheck(task, all, active)
  return useMemo(() => {
    if (!active || !marks) return null
    const b = readProgress(behaviours, marks, seen, meaning)
    const g = readProgress(gated, marks, seen, meaning)
    const d = readProgress(decisions, marks, seen, meaning)
    return { behaviours: b, decisions: d, built: readProgress(built, marks, seen, meaning), unread: g.unread.length + d.unread.length,
      first: g.unread[0] ?? d.unread[0] ?? null }
  }, [active, marks, seen, meaning, behaviours, gated, decisions, built])
}
