// The rows around the change (the record's `context`, record.ts isAround): a redirect it inherits, a loading state it
// keeps, a form it leaves alone, a rule it keeps. They belong to no criterion, so they show once, quietly, behind one line under What it does, with no
// proof count.
import { behaviourRef, recRowRef } from '../../../../shared/behaviour'
import type { AroundEntry } from '../../../../shared/fold'
import { behaviourTitle, type RecBehaviour } from '../../../../shared/record'
import { Askable } from './context'
import { Inline } from './Md'
import { ShowRow, ShowRows } from './More'
import { BehaviourTitle } from './RowTitle'

const LABEL: Record<string, string> = { states: 'State', waits: 'Wait', copy: 'Copy', existing_users: 'Existing users', rules: 'Still holds', contracts: 'Contract' }

/** The rows themselves (the record's, then `more`, the walkthrough's the record does not hold: a rule the change
 * keeps); `folded` puts them behind an "Around it, unchanged" row, else they show as they are (the first screen's
 * quiet line opens them). */
export function AroundIt({ items, more = [], folded = true }: { items: RecBehaviour[]; more?: AroundEntry[]; folded?: boolean }) {
  const n = items.length + more.length
  if (!n) return null
  const rows = (
    <>
        <p className="m-0 mb-1.5 text-[12px] text-muted">What the change sits beside and leaves as it was. None of it is a behaviour of the change, so none of it is counted.</p>
        <div className="border-l border-border pl-3">
          {items.map((x) => {
            const ref = recRowRef(x, behaviourTitle(x))
            return (
              <Askable key={x.id} about={ref} quote={() => ({ text: ref.statement, where: 'Around it, unchanged' })} attrs={{ 'data-testid': 'around-row' }}
                className="flex min-h-7 items-start gap-2.5 py-1 pr-[var(--ask-gutter,4rem)] text-[12px] [&>div.absolute]:top-0">
                <span className="w-24 flex-none text-muted">{LABEL[x.kind ?? ''] ?? 'Row'}</span>
                <span className="min-w-0 flex-1"><BehaviourTitle b={x} /></span>
              </Askable>
            )
          })}
          {more.map((x) => {
            const ref = behaviourRef(x.row, 'rules', x.statement, x.id)
            return (
              <Askable key={x.id} about={ref} quote={() => ({ text: x.statement, where: 'Around it, unchanged' })} attrs={{ 'data-testid': 'around-row' }}
                className="flex min-h-7 items-start gap-2.5 py-1 pr-[var(--ask-gutter,4rem)] text-[12px] [&>div.absolute]:top-0">
                <span className="w-24 flex-none text-muted">{x.label}</span>
                <span className="min-w-0 flex-1"><Inline text={x.statement} /></span>
              </Askable>
            )
          })}
        </div>
    </>
  )
  if (!folded) return <div className="mt-1 pl-4" data-testid="around">{rows}</div>
  return (
    <ShowRows testid="around">
      <ShowRow label="Around it, unchanged" detail={`${n}`} testid="around-fold">{rows}</ShowRow>
    </ShowRows>
  )
}
