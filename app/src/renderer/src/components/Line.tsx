// A machine's line on its own page (design.md section 55): how many changes the machine works on at a time, with a −
// and a + that change it, and one quiet line with how many it works on now and how many wait their turn, then who goes
// next. A new number shows at once and is saved behind it; only a save that failed puts the old one back, and says
// why. The buttons are never held back by what runs: a number can be changed while the machine works. Nothing at all
// on a machine whose Flow is older than the line. The words are shared/line.ts.
import { Minus, Plus } from 'lucide-react'
import { useState } from 'react'
import type { Capacity } from '../../../shared/machines'
import { canStep, LINE_LABEL, LINE_WORDS, lineNext, lineNow, notSaved, stepLimit, toLine } from '../../../shared/line'
import { useResource } from '../resource'
import { flow } from '../api'
import { line, settingKey } from '../settings-data'
import { Button } from '../ui/button'
import { PANEL, Section } from './MachinePage'

/** The changes to the number, one after another, so the last click is what a machine keeps. */
let saving: Promise<unknown> = Promise.resolve()
let clicks = 0

export function LineSection({ machine, capacity }: {
  /** The machine's id, or null for this one. */
  machine: string | null
  capacity: Capacity | null | undefined
}) {
  const key = settingKey(machine)
  const [error, setError] = useState<string | null>(null)
  // The machine's last report until its own answer is in; a report without the part is a Flow that has none.
  const known = toLine(capacity?.line)
  const read = useResource(line, key, { every: 15_000, arg: undefined, fresh: true, on: Boolean(known) }).value
  const l = (known && read) || known
  if (!l) return null

  // Shown at once; the machine's answer takes its place, and only a failed save puts it back.
  const step = (by: number) => {
    const limit = stepLimit(l.limit, by)
    const id = `limit-${++clicks}`
    setError(null)
    if (line.base(key) === undefined) line.seed(key, l)
    line.overlay(key, id, (v) => v && { ...v, limit })
    saving = saving.then(async () => {
      const r = await flow().setLine(machine, limit).catch(() => null)
      if (r?.ok && r.value) line.seed(key, r.value, { own: true })
      else setError(notSaved(r?.error))
      line.drop(key, id)
    })
  }

  // Who goes next is said by title, which only the machine's own answer has (its report names the cards' folders).
  const next = read ? lineNext(l) : null
  return (
    <Section title={LINE_LABEL} testid="line">
      <ul className={PANEL}>
        <li className="flex min-w-0 items-center gap-4 px-4 py-3 text-[13px]">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span data-testid="line-words">{LINE_WORDS}</span>
            <span className="text-[12px] text-muted" data-testid="line-now">{lineNow(l)}</span>
            {next && <span className="truncate text-[12px] text-muted" title={next} data-testid="line-next">{next}</span>}
          </span>
          <span className="flex flex-none items-center gap-1" role="group" aria-label={LINE_LABEL}>
            <Button size="icon" aria-label="One fewer" title="One fewer" disabled={!canStep(l.limit, -1)} onClick={() => step(-1)} data-testid="line-fewer"><Minus /></Button>
            <output className="min-w-7 text-center text-[13px] font-medium tabular-nums" aria-live="polite" data-testid="line-limit">{l.limit}</output>
            <Button size="icon" aria-label="One more" title="One more" disabled={!canStep(l.limit, 1)} onClick={() => step(1)} data-testid="line-more"><Plus /></Button>
          </span>
        </li>
      </ul>
      {error && <p className="mt-2 mb-0 px-1 text-[12px] text-failed" role="alert" data-testid="line-error">{error}</p>}
    </Section>
  )
}
