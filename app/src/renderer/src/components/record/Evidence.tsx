// What the Behaviour page (behaviour/page/EvidencePage.tsx and ItemPane.tsx) needs of its card to act on what it shows:
// Test again, Show it working, the step only the person can do, and on a review the choices for a finding a seen failure
// shows. The page itself is the engine's (`record.page`); this only carries the card's actions to an item's detail.
import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { Left } from '../../../../shared/findings'
import { scenariosFor, type CardRecord } from '../../../../shared/record'
import type { TaskStatus } from '../../../../shared/types'
import type { YourStep } from '../../../../shared/step'
import { cardEnded } from '../Done'
import { useShowIt, type ShowIt } from './ShowIt'
import { RunTests, type Retest } from './Retest'

/** What the Behaviour page needs from its card to act on a row: what runs the tests, and the steps only the person can do. */
export interface ProofSetup {
  record: CardRecord
  /** The card and its kind. */
  change: { s: TaskStatus; kind: 'build' | 'review' }
  /** Whether there is anything built to see: a card still being planned or built has nothing to show working. */
  built?: boolean
  /** Test again (Retest.tsx) on a row's tests; null where the card cannot test now. */
  retest?: Retest | null
  /** Set up how the change runs, where the card can (its pane): what Run the tests leads to while there is no way. */
  setUp?: (() => void) | null
  /** Your step (YourStep.tsx): the tests Flow couldn't finish, each in the detail of what waits on it. */
  steps?: StepSetup | null
  /** The findings' choices, as the card decides them elsewhere: what a broken row of the Behaviour page offers for the
   * findings its seen failure shows (behaviour/page/ItemPane.tsx), as one list, so deciding one folds it and opens the
   * next (renderer/src/decideFold.ts). A review's Comment on it, Drop it and Ask (Findings.tsx FindingChoices); a
   * build's own, as its Decisions tab has them (panels.tsx ClaimedFindings). `heading` goes over them, only when
   * there is one to show. */
  finding?: ((keys: string[], heading: ReactNode) => ReactNode) | null
  /** What is still to decide (shared/findings.ts Left): each broken row says how many it waits on. */
  left?: Left | null
}

/** The card's waiting steps and what they do (YourStep.tsx useYourStep and YourStepPanel). */
export interface StepSetup {
  steps: YourStep[]
  groups: YourStep[][]
  /** Bumped by See what it needs: the step scrolls into view. */
  at: number
  onWalk: (st: YourStep) => void
  onRerun: ((ids: string[]) => Promise<void>) | null
  onMarked: () => void
}

export interface ProofModel {
  setup: ProofSetup
  show: ShowIt
}

const ProofCtx = createContext<ProofModel | null>(null)

/** The card's actions, where the Behaviour tab has them (ProofProvider); null elsewhere. */
export const useProof = () => useContext(ProofCtx)

/** The card's actions for the Behaviour page's pane, worked out once: its setup and Show it working. */
export function ProofProvider({ task, setup, children }: { task: string; setup: ProofSetup; children: ReactNode }) {
  const { record, change } = setup
  const scenariosOf = useMemo(() => new Map(record.behaviours.map((b) => [b.id, scenariosFor(record, b)])), [record])
  const kept = change.s.test?.added?.scenarios ?? []
  const show = useShowIt(task, change.s, (id) => [...(scenariosOf.get(id) ?? []), ...kept.filter((c) => c.proves?.includes(id)).map((c) => c.id)])
  return <ProofCtx.Provider value={{ setup, show }}>{children}</ProofCtx.Provider>
}

/** Run the tests at the top of the Behaviour tab (Retest.tsx RunTests), from the card's own setup; nothing on a card
 * that has ended or has nothing built. */
export function ProofRunTests({ className }: { className?: string }) {
  const setup = useProof()?.setup
  if (!setup || setup.built === false || cardEnded(setup.change.s)) return null
  return <RunTests s={setup.change.s} retest={setup.retest ?? null} place="behaviour" setUp={setup.setUp} className={className} />
}
