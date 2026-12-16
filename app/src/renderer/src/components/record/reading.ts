// What a card has left to read (design.md section 28), for the page around its tabs: the Behaviour, Decisions (a
// review's Findings) and, on a build, Evidence tabs' counts, the Next panel's "Read through N more", and the soft gate before the PR is opened or a review posted. The
// same items, in the same order, as the tabs list them (shared/readmarks.ts). How it's built's count is its own, for
// progress only (shared/builtread.ts): it is never part of what is left or the gate.
import { useMemo } from 'react'
import { behaviourModel } from '../../../../shared/behaviour'
import { buildChoices } from '../../../../shared/built'
import { builtPartsOf, builtReadItems } from '../../../../shared/builtread'
import { behaviourRows, foldPrint, foldWords, rowKey } from '../../../../shared/fold'
import { evidenceReadItems, looseProof } from '../../../../shared/evidence'
import { behaviourReadItem, decisionReadItems, readProgress, type ReadItem, type ReadProgress } from '../../../../shared/readmarks'
import type { CardRecord, RecDecision } from '../../../../shared/record'
import type { TaskStatus } from '../../../../shared/types'
import { useWalkthrough } from '../behaviour/Behaviour'
import { useReadMarks } from './ReadMark'

export interface CardReading {
  behaviours: ReadProgress
  decisions: ReadProgress
  evidence: ReadProgress
  /** How it's built's rows (what it touches, the choices made while building): progress only, never in `unread` or
   * `first`, so it never holds up opening the PR or posting a review. */
  built: ReadProgress
  /** Everything unread, behaviours first. */
  unread: number
  /** Where Go to the next unread goes first. */
  first: ReadItem | null
}

/**
 * The card's reading, or null where it does not count: before there is anything to read (`active` false), while the
 * marks are being read, or with an engine that keeps none. `hide` leaves out the decisions the page shows elsewhere.
 */
export function useCardReading(task: string, kind: 'build' | 'review', s: TaskStatus | undefined, record: CardRecord | null, active: boolean,
  hide?: (d: RecDecision) => boolean): CardReading | null {
  const { marks, seen } = useReadMarks(task, true)
  const { w, plan } = useWalkthrough(task, kind, s ?? ({} as TaskStatus), Boolean(s) && active)
  const behaviours = useMemo(() => {
    if (!w || !record) return []
    const { items, folded } = behaviourRows(plan, record, behaviourModel(w, null), w.tests)
    return items.map((c) => behaviourReadItem(c, record, foldPrint(folded.rows.get(rowKey(c))), foldWords(folded.rows.get(rowKey(c)))))
  }, [w, plan, record])
  const built = useMemo(() => {
    if (!w) return []
    const m = behaviourModel(w, null)
    return builtReadItems(builtPartsOf(m), buildChoices(m.flows?.decisions, record), record, m.flows)
  }, [w, record])
  const decisions = useMemo(() => (record ? decisionReadItems(record, hide) : []), [record, hide])
  const scenarios = s?.test?.scenarios
  // On a review the proof is read in each behaviour's row and the failed tests are findings, so Evidence's rows are
  // not counted (their marks stay on the tab): what stands between you and posting is what it does and what you post
  // (design.md sections 28 and 32).
  const evidence = useMemo(() => (record ? evidenceReadItems(record, looseProof(record, scenarios).checks) : []), [record, scenarios])
  const gated = kind !== 'review'
  return useMemo(() => {
    if (!active || !marks) return null
    const b = readProgress(behaviours, marks, seen)
    const d = readProgress(decisions, marks, seen)
    const e = readProgress(evidence, marks, seen)
    return { behaviours: b, decisions: d, evidence: e, built: readProgress(built, marks, seen), unread: b.unread.length + d.unread.length + (gated ? e.unread.length : 0),
      first: b.unread[0] ?? d.unread[0] ?? (gated ? e.unread[0] : null) ?? null }
  }, [active, marks, seen, behaviours, decisions, evidence, built, gated])
}
