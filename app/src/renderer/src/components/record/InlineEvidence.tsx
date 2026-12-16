// A behaviour's proof in its own row on Behaviour (design.md section 18), under its before and now: each test and what
// the person saw that proves it, as the Evidence tab shows it (its name and result, what it saw, its recording and
// screenshots opening the media viewer, what it sent), with each of the test's checks and its result. The Evidence
// tab stays the full view, one link away (Open in Evidence), with the way back.
import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { RecEvidence } from '../../../../shared/record'
import { testRows, type TestRow } from '../../../../shared/tests'
import type { TaskStatus } from '../../../../shared/types'
import type { Zoomed } from '../Media'
import { ProofItem } from './Evidence'
import { ScenariosCtx, useScenarioChecks } from './ShowIt'
import { CheckLine } from './Tests'

const RowsCtx = createContext<Map<string, TestRow>>(new Map())

/** The card's tests, for the proof shown in its Behaviour rows: each test's checks and their results. */
export function InlineEvidenceProvider({ s, children }: { s: TaskStatus; children: ReactNode }) {
  const checks = useScenarioChecks(s)
  const rows = useMemo(() => new Map(testRows(s.test).map((r) => [r.id, r])), [s.test])
  return (
    <ScenariosCtx.Provider value={checks}>
      <RowsCtx.Provider value={rows}>{children}</RowsCtx.Provider>
    </ScenariosCtx.Provider>
  )
}

/** Proof that reads in the row in full: a test, or what the person saw. Code checks, contracts and CI are a line each. */
export const inlineProof = (e: RecEvidence) => e.kind === 'scenario' || e.kind === 'observation'

export function InlineEvidence({ task, items, onZoom }: { task: string; items: RecEvidence[]; onZoom: (z: Zoomed) => void }) {
  const rows = useContext(RowsCtx)
  if (!items.length) return null
  return (
    <div className="divide-y divide-border rounded-md border border-border bg-surface" data-testid="inline-evidence">
      {items.map((e) => {
        const checks = e.scenario ? rows.get(e.scenario)?.checks ?? [] : []
        // A test carries its id as its row did (design.md section 19), so the record and tests find it on the page.
        return (
          <div key={e.id} data-behaviour-id={e.scenario ?? e.id} data-behaviour-kind={e.kind === 'scenario' ? 'scenario' : e.kind}>
            <ProofItem task={task} e={e} onZoom={onZoom} result
              below={checks.length > 0 && (
                <ul className="m-0 mt-1.5 flex list-none flex-col gap-0.5 p-0 text-[12px]" data-testid="inline-checks">
                  {checks.map((c, i) => <CheckLine key={i} c={c} />)}
                </ul>
              )} />
          </div>
        )
      })}
    </div>
  )
}
