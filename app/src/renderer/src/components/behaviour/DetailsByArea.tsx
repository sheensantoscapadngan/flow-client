// "Details by area", at the end of the How it's built tab (design.md section 19): the walkthrough's reference chapters,
// the code files of each area with what they do, folded under one row. It is how the code does it, so it moved here
// from the end of Evidence (2026-12-14). A link to a chapter anywhere in the walkthrough opens How it's built
// here, with this row and that chapter open (askChapter).
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { behaviourModel, checkRows, type Walkthrough } from '../../../../shared/behaviour'
import { InChapter } from './context'
import { Fold, Md } from './Md'
import { ShowRow, ShowRows } from './More'
import { Unchecked } from './Parts'
import { MissingPart } from './Stopped'

// The chapter a link asked for, per card, until this section shows it.
const asked = new Map<string, string>()
const listeners = new Set<() => void>()

/** Asks for a chapter: the section opens at it as it shows, or now when it is showing. */
export function askChapter(task: string, id: string) {
  asked.set(task, id)
  listeners.forEach((l) => l())
}

function useAsked(task: string): string | null {
  return useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => asked.get(task) ?? null)
}

export function DetailsByArea({ task, w }: { task: string; w: Walkthrough | null }) {
  const chapters = useMemo(() => (w ? behaviourModel(w, null).w.chapters : []), [w])
  const unchecked = useMemo(() => (w ? checkRows(w).some((r) => r.check) : false), [w])
  const want = useAsked(task)
  // The row opens for a chapter asked for; `round` remounts it open when one is asked for while it shows.
  const [shown, setShown] = useState<{ id: string; round: number } | null>(null)
  useEffect(() => {
    if (!want || !chapters.some((c) => c.id === want)) return
    asked.delete(task)
    setShown((s) => ({ id: want, round: (s?.round ?? 0) + 1 }))
    requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById(`b-ch-${want}`)?.scrollIntoView({ block: 'start' })))
  }, [want, chapters, task])
  if (!chapters.length) return null
  return (
    <section className="mt-6" data-testid="details-by-area">
      <ShowRows>
        <ShowRow key={shown?.round ?? 0} startOpen={Boolean(shown)} label="Details by area" detail={`${chapters.length}`} testid="details-fold"
          attrs={{ id: 'b-ref-details', 'data-part': 'Details by area' }}>
          {chapters.map((ch, i) => (
            <div key={ch.id} id={`b-ch-${ch.id}`} className="scroll-mt-14" data-part={ch.title}>
              <Fold summary={<span className="text-[13px] text-text">{i + 1}. {ch.title}</span>} testid="chapter" defaultOpen={ch.id === shown?.id}>
                <InChapter>
                  {ch.files.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {ch.files.map((x) => <span key={x} className="rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-muted">{x}</span>)}
                    </div>
                  )}
                  {ch.missing && w ? <MissingPart w={w} id={ch.id} /> : (
                    <>
                      {!ch.check && unchecked && <Unchecked />}
                      <Md text={ch.md} where={ch.title} />
                    </>
                  )}
                </InChapter>
              </Fold>
            </div>
          ))}
        </ShowRow>
      </ShowRows>
    </section>
  )
}
