// What a card has left to read (design.md section 28), for the page around its tabs: How it's built's rows (what it
// touches, the choices made while building), for progress only (shared/builtread.ts). The Behaviour page (record.page,
// shared/page.ts) has nothing to mark read: what changes there says so on its row. Decisions are not read but
// answered (0.5.1). `behaviours`, `unread` and `first` stay for the tabs and the Next panel, and are empty: nothing on
// Behaviour is marked read.
import { useMemo } from 'react'
import { behaviourModel } from '../../../../shared/behaviour'
import { buildChoices } from '../../../../shared/built'
import { builtPartsOf, builtReadItems, codeKeysOf } from '../../../../shared/builtread'
import { readProgress, type ReadItem, type ReadProgress } from '../../../../shared/readmarks'
import type { CardRecord } from '../../../../shared/record'
import type { TaskStatus } from '../../../../shared/types'
import { useWalkthrough } from '../behaviour/Behaviour'
import { useMeaningCheck, useReadMarks } from './ReadMark'

export interface CardReading {
  /** Everything read on the Behaviour tab: its progress and its tab's count. */
  behaviours: ReadProgress
  /** How it's built's rows (what it touches, the choices made while building): progress only, never in `unread` or
   * `first`, so it never holds up opening the PR or posting a review. */
  built: ReadProgress
  /** Everything unread on Behaviour: the Next panel's quiet line. */
  unread: number
  /** Where the Next panel's Next unread goes first. */
  first: ReadItem | null
}

/**
 * The card's reading, or null where it does not count: before there is anything to read (`active` false), while the
 * marks are being read, or with an engine that keeps none.
 */
export function useCardReading(task: string, kind: 'build' | 'review', s: TaskStatus | undefined, record: CardRecord | null, active: boolean): CardReading | null {
  const { marks, seen, meaning } = useReadMarks(task, true)
  const { w } = useWalkthrough(task, kind, s ?? ({} as TaskStatus), Boolean(s) && active)
  const built = useMemo(() => {
    if (!w) return []
    const m = behaviourModel(w)
    return builtReadItems(builtPartsOf(m), buildChoices(m.flows?.decisions, record), record, m.flows, codeKeysOf(s))
  }, [w, record, s])
  // Rows on How it's built whose words changed since they were read: whether they still mean the same is asked here,
  // once for the card.
  useMeaningCheck(task, built, active)
  return useMemo(() => {
    if (!active || !marks) return null
    return { behaviours: readProgress([], marks, seen, meaning), built: readProgress(built, marks, seen, meaning), unread: 0, first: null }
  }, [active, marks, seen, meaning, built])
}
