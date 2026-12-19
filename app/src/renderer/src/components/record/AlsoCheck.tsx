// "Also check that…" at the bottom of a row's pane on the Behaviour page (behaviour/page/ItemPane.tsx): the person says
// in their own words one more thing the row's test should check, and Flow (skills/draft-scenario, the `case.draft`
// request with `check_of`) turns it into one check on that test. The words show at once as "Drafting…"; the draft
// comes back as "Also check: …" with Keep and Not now; kept, it says it is checked on the next run until a run reports
// it. A draft that failed says why on the pane, with Try again. Taken from the old view's test list (0.4.x Tests.tsx).
import { Loader2, Plus, Sparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { AddedCase } from '../../../../shared/tests'
import type { TaskStatus } from '../../../../shared/types'
import { useIntent, type IntentView } from '../../intent'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { IntentLine } from '../IntentLine'

/** The card's added cases and checks with one changed, as the next status shows them. */
const withAdded = (s: TaskStatus, change: (c: AddedCase[]) => AddedCase[]): TaskStatus =>
  s.test?.added ? { ...s, test: { ...s.test, added: { scenarios: change(s.test.added.scenarios), checks: change(s.test.added.checks) } } } : s

/** A draft kept: it leaves the drafts and is listed as checked on the next run. */
const keptHere = (id: string) => (s: TaskStatus): TaskStatus => withAdded(s, (c) => c.map((x) => (x.id === id ? { ...x, status: 'kept' as const } : x)))

/** A draft dropped: gone. */
const removedHere = (id: string) => (s: TaskStatus): TaskStatus => withAdded(s, (c) => c.filter((x) => x.id !== id))

/** Where the words show while Flow drafts them: on the test they are a check of. */
const draftTarget = (scenario: string) => `check:${scenario}`

const field = 'h-7 w-full min-w-0 rounded-md border border-border bg-bg px-2.5 text-[12px] outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60'

/** The checks the person added to this test: drafts waiting for Keep, and kept ones no run has reported yet. */
export function addedChecks(test: TaskStatus['test'] | null | undefined, scenario: string): { drafts: AddedCase[]; kept: AddedCase[] } {
  const mine = (test?.added?.checks ?? []).filter((c) => c.of === scenario && c.what)
  const reported = new Set((test?.scenarios.find((x) => x.id === scenario)?.checks ?? []).map((c) => c.what?.trim().toLowerCase()))
  return {
    drafts: mine.filter((c) => c.status === 'draft'),
    kept: mine.filter((c) => c.status === 'kept' && !reported.has(c.what!.trim().toLowerCase()))
  }
}

export function AlsoCheck({ task, scenario, test }: { task: string; scenario: string; test: TaskStatus['test'] | null | undefined }) {
  const [adding, setAdding] = useState(false)
  const { run, forTarget } = useIntent(task)
  const views = forTarget(draftTarget(scenario))
  const going = views.filter((v) => v.phase === 'pending' || v.phase === 'started')
  const { drafts, kept } = addedChecks(test, scenario)
  // The box closes at once; the words show as "Drafting…" until Flow has written the check.
  const draft = (words: string) => run('case.draft', { words, check_of: scenario }, { target: draftTarget(scenario), line: true })
  return (
    <div className="flex flex-col gap-1.5" data-testid="also-check" data-scenario={scenario}>
      {kept.map((c) => (
        <div key={c.id} className="flex min-w-0 items-baseline gap-2 text-[12px]" data-testid="also-check-kept" data-id={c.id}>
          <span className="min-w-0 flex-1"><span className="text-muted">Also check: </span>{c.what}</span>
          <span className="flex-none text-faint">Checked on the next run</span>
        </div>
      ))}
      {drafts.map((d) => <CheckDraft key={d.id} task={task} d={d} />)}
      {going.map((v) => <DraftingLine key={v.id} v={v} />)}
      <IntentLine views={views} testid="also-check-error" />
      {adding ? <AddCheck onAdd={(w) => (draft(w), setAdding(false))} onCancel={() => setAdding(false)} />
        : (
          <button type="button" onClick={() => setAdding(true)} data-testid="also-check-open"
            className="inline-flex w-fit cursor-pointer items-center gap-1 rounded-sm text-[12px] text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
            <Plus className="size-3" aria-hidden />Also check that…
          </button>
        )}
    </div>
  )
}

/** One line, in the person's words, which Flow turns into a check that runs with the test. */
function AddCheck({ onAdd, onCancel }: { onAdd: (words: string) => void; onCancel: () => void }) {
  const [words, setWords] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])
  const submit = () => words.trim() && onAdd(words.trim())
  return (
    <form className="flex min-w-0 items-center gap-2" onSubmit={(e) => (e.preventDefault(), submit())}
      onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), onCancel())}>
      <input ref={input} value={words} onChange={(e) => setWords(e.target.value)} aria-label="What else to check" data-testid="also-check-input"
        placeholder="e.g. “no request is sent”" className={field} />
      <Button type="submit" variant="outline" size="sm" disabled={!words.trim()} title={words.trim() ? undefined : 'Say what to check first'}
        data-testid="also-check-add" data-intent="case.draft">Add</Button>
    </form>
  )
}

function DraftingLine({ v }: { v: IntentView }) {
  return (
    <div className="flex min-w-0 items-center gap-2 text-[12px] text-muted" role="status" data-testid="also-check-drafting">
      <Loader2 className="size-3.5 flex-none animate-spin motion-reduce:animate-none" aria-hidden />
      <span className="min-w-0 truncate">Drafting “{String(v.args.words ?? '')}”…</span>
    </div>
  )
}

/** A check Flow drafted onto this test from the person's words: Keep, Not now. */
function CheckDraft({ task, d }: { task: string; d: AddedCase }) {
  const { run, forTarget } = useIntent(task)
  const act = (op: 'keep' | 'remove') =>
    run(op === 'keep' ? 'case.keep' : 'case.remove', { case: d.id }, { target: d.id, line: true, status: op === 'keep' ? keptHere(d.id) : removedHere(d.id) })
  return (
    <div className={cn('flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-dashed border-border px-2 py-1')} data-testid="also-check-draft" data-id={d.id}>
      <Sparkles className="size-3 flex-none text-muted" aria-hidden />
      <span className="min-w-0 flex-1 text-[12px]"><span className="text-muted">Also check: </span>{d.what}</span>
      <Button variant="outline" size="sm" onClick={() => void act('keep')} data-testid="also-check-keep" data-intent="case.keep">Keep</Button>
      <Button variant="ghost" size="sm" onClick={() => void act('remove')} data-testid="also-check-dismiss" data-intent="case.remove">Not now</Button>
      <IntentLine views={forTarget(d.id)} className="basis-full" />
    </div>
  )
}
