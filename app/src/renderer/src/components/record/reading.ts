// What a card has left to read (design.md section 28), for the page around its tabs: the Behaviour, Decisions (a
// review's Findings) and, on a build, Evidence tabs' counts, the Next panel's "Read through N more", and the soft gate before the PR is opened or a review posted. The
// same items, in the same order, as the tabs list them (shared/readmarks.ts). How it's built's count is its own, for
// progress only (shared/builtread.ts): it is never part of what is left or the gate.
import { useMemo } from 'react'
import { behaviourModel } from '../../../../shared/behaviour'
import { buildChoices } from '../../../../shared/built'
import { builtPartsOf, builtReadItems, codeKeysOf } from '../../../../shared/builtread'
import { behaviourRows } from '../../../../shared/fold'
import { behaviourReadItems, evidenceReadItems, looseProof, readWith } from '../../../../shared/evidence'
import { decisionReadItems, readProgress, type ReadItem, type ReadProgress } from '../../../../shared/readmarks'
import type { CardRecord, RecDecision } from '../../../../shared/record'
import type { TaskStatus } from '../../../../shared/types'
import { useWalkthrough } from '../behaviour/Behaviour'
import { useMeaningCheck, useReadMarks } from './ReadMark'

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
  const { marks, seen, meaning } = useReadMarks(task, true)
  const { w, plan } = useWalkthrough(task, kind, s ?? ({} as TaskStatus), Boolean(s) && active)
  const behaviours = useMemo(() => {
    if (!w || !record) return []
    const { items, folded } = behaviourRows(plan, record, behaviourModel(w, null), w.tests)
    return behaviourReadItems(items, folded, record)
  }, [w, plan, record])
  const built = useMemo(() => {
    if (!w) return []
    const m = behaviourModel(w, null)
    return builtReadItems(builtPartsOf(m), buildChoices(m.flows?.decisions, record), record, m.flows, codeKeysOf(s))
  }, [w, record, s])
  const decisions = useMemo(() => (record ? decisionReadItems(record, hide) : []), [record, hide])
  const scenarios = s?.test?.scenarios
  // On a review the proof is read in each behaviour's row and the failed tests are findings, so Evidence's rows are
  // not counted (their marks stay on the tab): what stands between you and posting is what it does and what you post
  // (design.md sections 28 and 32).
  const evidence = useMemo(() => (record ? evidenceReadItems(record, looseProof(record, scenarios).checks) : []), [record, scenarios])
  const gated = kind !== 'review'
  // Rows on any tab whose words changed since they were read: whether they still mean the same is asked here, once
  // for the card, so every tab's rows have their verdict wherever they show.
  const all = useMemo(() => [...behaviours, ...decisions, ...evidence, ...built], [behaviours, decisions, evidence, built])
  useMeaningCheck(task, all, active)
  return useMemo(() => {
    if (!active || !marks) return null
    const b = readProgress(behaviours, marks, seen, meaning)
    const d = readProgress(decisions, marks, seen, meaning)
    const e = readProgress(evidence, marks, seen, meaning)
    // A behaviour's proof is read in its row (marking the row marks it), so what is left counts it once, with the row:
    // only the Evidence rows no behaviour row shows (the code checks, a behaviour with no row) count on their own.
    const shown = readWith(behaviours)
    const own = gated ? e.unread.filter((i) => !shown.has(i.key)) : []
    return { behaviours: b, decisions: d, evidence: e, built: readProgress(built, marks, seen, meaning), unread: b.unread.length + d.unread.length + own.length,
      first: b.unread[0] ?? d.unread[0] ?? own[0] ?? null }
  }, [active, marks, seen, meaning, behaviours, decisions, evidence, built, gated])
}

