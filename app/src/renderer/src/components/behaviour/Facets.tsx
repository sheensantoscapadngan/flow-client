// A behaviour's facets (one behaviour per fact: the screens, states, waits, copy, the rules it changes or keeps and the
// rest that show it), under small tags naming what each is, in the order a reader takes them in. A behaviour opened on the first screen
// lists them in its detail; a reference row that is a behaviour of its own (a rule standing alone) folds them under
// it, so every facet is on the page wherever its behaviour is (design.md section 18).
import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { rowFacets, type BehaviourRef, type Facet } from '../../../../shared/behaviour'
import { useDisplay } from '../../names'
import type { CardRecord } from '../../../../shared/record'
import { cn } from '../../ui/cn'
import { usePublished } from '../record/store'
import { Askable, useBehaviour } from './context'
import { RowTitle } from './RowTitle'
import { Trailing } from './slots'

/** The facets' tags, naming what each is (a screen, a wait, a state, wording, a rule), in the order a reader takes them
 * in. Never the four questions (behaves, looks, feels, rules): those are not words to show (QA 2026-12-13). */
const TAG: Record<string, string> = {
  screens: 'Screens', outputs: 'What it sends', states: 'States', waits: 'Waits', journeys: 'Journeys', copy: 'Wording',
  rules: 'Changes', contracts: 'What clients call', routes: 'What clients call', existing_users: 'Affects',
  schema: 'What it touches', migrations: 'What it touches', backfills: 'What it touches', json_keys: 'What it touches', also: 'What it touches'
}
const TAGS = ['Changes', 'Screens', 'What it sends', 'States', 'Waits', 'Journeys', 'Wording', 'Still holds', 'What clients call', 'Affects', 'What it touches']

export const FACET_ORDER = ['screens', 'states', 'waits', 'copy', 'outputs', 'existing_users', 'journeys', 'rules', 'contracts', 'routes', 'schema', 'migrations', 'backfills', 'json_keys', 'also']
const FACET_WORD: Record<string, [string, string]> = {
  screens: ['screen', 'screens'], states: ['state', 'states'], waits: ['wait', 'waits'], copy: ['piece of copy', 'pieces of copy'],
  outputs: ['output', 'outputs'], existing_users: ['case for existing users', 'cases for existing users'],
  journeys: ['journey', 'journeys'], rules: ['rule', 'rules'], contracts: ['contract', 'contracts'], routes: ['route', 'routes'],
  schema: ['schema change', 'schema changes'], migrations: ['migration', 'migrations'], backfills: ['backfill', 'backfills'],
  json_keys: ['JSON key', 'JSON keys'], also: ['change underneath', 'changes underneath']
}
export const facetRank = (k: string) => (FACET_ORDER.includes(k) ? FACET_ORDER.indexOf(k) : FACET_ORDER.length)

/** "2 screens, 6 states and 1 wait": what a behaviour is seen in. */
export function facetSummary(items: Facet[]): string {
  const kinds = [...new Set(items.map((f) => f.kind))].sort((a, b) => facetRank(a) - facetRank(b))
  const parts = kinds.map((k) => {
    const n = items.filter((f) => f.kind === k).length
    const [one, many] = FACET_WORD[k] ?? [k, k]
    return `${n} ${n === 1 ? one : many}`
  })
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

/**
 * The facets by tag, each an askable row with its own chips and, where the record has them, its before and now. A
 * rule the change keeps (`kept`) is under "Still holds"; `plain` names facets whose before and now the row already says.
 */
function FacetGroups({ items, record, kept, plain }: { items: Facet[]; record: CardRecord; kept?: (f: Facet) => boolean; plain?: Set<string> }) {
  const { displayText } = useDisplay()
  const tagOf = (f: Facet) => (f.kind === 'rules' && kept?.(f) ? 'Still holds' : TAG[f.kind] ?? 'What it touches')
  const groups = TAGS.map((t) => ({ tag: t, items: items.filter((f) => tagOf(f) === t) })).filter((g) => g.items.length)
  return (
    <>
      {groups.map((g) => (
        <div key={g.tag} data-testid="facet-group" data-tag={g.tag}>
          <span className="mb-0.5 inline-flex h-5 items-center rounded-full bg-surface-2 px-2 text-[11px] font-medium text-muted">{g.tag}</span>
          {g.items.map((f) => {
            const x = record.behaviours.find((r) => r.id === f.ref.id) ?? null
            return (
              <Askable key={f.ref.id} about={f.ref} quote={() => ({ text: f.ref.statement, where: g.tag })} attrs={{ 'data-testid': 'facet', 'data-kind': f.kind }}
                className="flex min-h-7 flex-wrap items-start gap-x-2.5 gap-y-0.5 py-1 pr-[var(--ask-gutter,4rem)] text-[12px] [&>div.absolute]:top-0">
                <span className="min-w-0 flex-1 basis-60" data-statement>
                  <RowTitle text={f.ref.statement} where={f.where} />
                  {!plain?.has(f.ref.id) && x?.before && x.after && x.before !== x.after && <span className="block text-muted">Before: {displayText(x.before)} · Now: {displayText(x.after)}</span>}
                </span>
                <Trailing b={f.ref} className="ml-auto justify-end" />
              </Askable>
            )
          })}
        </div>
      ))}
    </>
  )
}

/**
 * Under a reference row that is a behaviour of its own (a rule standing alone, or any row the record gives facets):
 * one quiet line, "Shown in 1 case for existing users", that opens its facets in place. Nothing when it has none.
 */
export function RowFacets({ b, className }: { b: BehaviourRef; className?: string }) {
  const { task } = useBehaviour()
  const pub = usePublished(task)
  const [open, setOpen] = useState(false)
  const items = pub ? rowFacets(pub.record, b) : []
  if (!pub || !items.length) return null
  return (
    <div className={className} data-testid="row-facets" data-behaviour-of={b.id}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="row-facets-open"
        className="inline-flex cursor-pointer items-center gap-1 rounded-md text-[12px] text-muted outline-none transition-colors duration-150 hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
        <ChevronRight className={cn('size-3 transition-transform duration-150', open && 'rotate-90')} aria-hidden />
        Shown in {facetSummary(items)}
      </button>
      {open && <div className="mt-1 flex flex-col gap-2 border-l border-border pl-3"><FacetGroups items={items} record={pub.record} /></div>}
    </div>
  )
}
