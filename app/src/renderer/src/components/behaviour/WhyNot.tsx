// Under a behaviour that is not proven, the record's plain reason why ("v2 couldn't be tested: the live v2 page sends
// you to /admin/signup"), with the evidence it rests on as chips that open it where it shows in full, in the row. What ran on older
// code is one line ("8 checks ran on older code", lib/flowrecord.py older_code), with "Retesting now." while a run
// tests the row again; the chips, once the row is open, name each piece once.
import type { BehaviourRef } from '../../../../shared/behaviour'
import { rowTesting } from '../../../../shared/autoprove'
import { nameOf } from '../../../../shared/display'
import { useDisplay } from '../../names'
import { rowChips, scenariosFor } from '../../../../shared/record'
import { cn } from '../../ui/cn'
import { jumpTo, usePublished } from '../record/store'
import { useBehaviour } from './context'

/** A piece of proof the row shows is brought into view there; any other (shown in full under another row, or in a row
 * not open yet) opens the row it is in, on the same tab. */
function openProof(task: string, id: string, from: HTMLElement) {
  const here = from.closest('[data-testid="behaviour-item"]')?.querySelector<HTMLElement>(`[data-testid="behaviour-detail"] [data-entity="${CSS.escape(id)}"]`)
  if (!here) return jumpTo(task, 'behaviour', id, from)
  here.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  here.dataset.focused = 'true'
  setTimeout(() => delete here.dataset.focused, 1600)
}

/** `refs`: the evidence chips too (an opened row); the first screen keeps to the reason. */
export function WhyNot({ b, className, refs: withRefs = true }: { b: BehaviourRef; className?: string; refs?: boolean }) {
  const { plainText } = useDisplay()
  const { task } = useBehaviour()
  const pub = usePublished(task)
  const chips = pub ? rowChips(pub.record, b) : null
  const why = chips?.b?.whyNot
  if (!pub || !chips?.b || !why || chips.state === 'proven') return null
  const pieces = why.refs.map((id) => pub.record.evidence.find((e) => e.id === id)).filter((e) => e != null)
  // The same test from two runs is one chip.
  const named = new Set<string>()
  const refs = !withRefs ? [] : pieces.filter((e) => {
    const name = plainText(nameOf(e.title, 'This evidence'))
    return named.has(name) ? false : (named.add(name), true)
  })
  const retesting = pieces.some((e) => !e.fresh) && rowTesting(pub.run ?? null, chips.b.id, scenariosFor(pub.record, chips.b))
  return (
    <p className={cn('m-0 flex flex-wrap items-baseline gap-x-1.5 gap-y-1 text-[12px] text-muted', className)} data-testid="why-not">
      <span>{plainText(why.text)}</span>
      {retesting && <span data-testid="why-not-retesting">Retesting now.</span>}
      {refs.map((e) => (
        <button key={e.id} type="button" data-testid="why-not-ref" title="Open this evidence"
          onClick={(ev) => openProof(task, e.id, ev.currentTarget)}
          className="inline-flex h-5 max-w-60 cursor-pointer items-center truncate rounded-full bg-surface-2 px-2 text-[11px] text-muted outline-none transition-colors duration-150 hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
          {plainText(nameOf(e.title, 'This evidence'))}
        </button>
      ))}
    </p>
  )
}
