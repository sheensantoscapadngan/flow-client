// A fault the walkthrough marked that no failure showed and no point worth raising is at (0.5.1, the open list's
// `fault` items, app/docs/shapes-decisions.md): under Needs your answer on the Decisions tab (a review's Findings tab),
// saying what goes wrong, with its two answers, and where it is in the code behind its `</>` control. On a build Raise
// it makes it a fix Flow makes with the others; on a review Comment on it drafts a comment for the author; Drop it
// leaves it. The answer is recorded as a decision under the fault's key ("Fault: …", intent record.decision), and the
// row folds at the click to one line saying the answer, with Change, as a finding's does (renderer/src/decideFold.ts):
// the shared click mechanism lays the answer over the card's status (renderer/src/intent.ts), so the tab's count drops
// in the same frame and Flow records it in the background. A failure opens the row again, saying why, with Try again.
import { FAULT_ANSWERED, FAULT_ANSWERS, faultRequest, withFaultAnswered, type FaultItem } from '../../../../shared/attention'
import { restatedBy } from '../../../../shared/also'
import { parseRef } from '../../../../shared/codeproof'
import type { CodeRef } from '../../../../shared/behaviour'
import { useDisplay } from '../../names'
import { useIntent } from '../../intent'
import { useCodePlaces, type CodePlace } from '../CodePlaces'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'

/** What each answer does, in a line (bin/flow sync_risk_fixes and sync_fault_comments). */
const HINT: Record<string, string> = {
  'Raise it': 'Records your answer and adds this to the fixes Flow makes, with the others.',
  'Comment on it': 'Records your answer, and Flow drafts a comment for the author with your others. Nothing goes to GitHub until you post it.'
}
const dropHint = (ask: FaultItem['ask']) => (ask === 'finding' ? 'Records that you leave it out of your review.' : "Records that it isn't worth raising. Nothing changes.")

export function FaultRow({ task, f, chosen = null, answer: decision = null, open = true, onToggle, onCode }: {
  task: string
  f: FaultItem
  /** Its answer, once it has one: the row folds to it. */
  chosen?: string | null
  /** The record's decision that answer is: the row shows it, so the record's line does not (shared/attention.ts
   * recordApart). */
  answer?: string | null
  /** Open: what goes wrong, with the answers. An answered row is folded until Change opens it. */
  open?: boolean
  onToggle?: (to: boolean) => void
  onCode?: (at: CodeRef) => void
}) {
  const { displayText } = useDisplay()
  const intents = useIntent(task)
  // Its requests are on its key, so the fold knows a decision made here (decideFold.ts).
  const target = f.key
  const failed = intents.forTarget(target).find((i) => i.phase === 'failed') ?? null
  const answer = (to: string) => intents.run('record.decision', faultRequest(task, f, to), {
    target, line: true, status: (s) => withFaultAnswered(s, f.key, to, f.title, undefined, f.choices)
  })
  // Where it is in the code, behind the row's `</>` control (CodePlaces.tsx), each opening beside the view.
  const places = useCodePlaces([{
    places: f.refs.map((r) => parseRef(r)).filter((r) => r !== null).map((r): CodePlace => {
      const at: CodeRef = { ...r, github: null }
      return { ...at, open: onCode ? () => onCode(at) : null }
    })
  }], 'pl-4')
  const [act, drop] = FAULT_ANSWERS[f.ask]
  const restated = restatedBy(f)
  if (chosen && !open) return (
    <div className="flex min-w-0 items-center gap-2.5 rounded-[10px] border border-border bg-surface px-4 py-2.5 outline-none" data-testid="fault-row"
      data-entity={f.key} data-answered={chosen} data-decision={decision ?? undefined} data-intent-region="">
      <div className="min-w-0 flex-1 truncate text-[13px] text-muted" data-testid="fault-title">{displayText(f.title)}</div>
      <Badge tone="neutral" className="flex-none" data-testid="fault-answered">{FAULT_ANSWERED[chosen] ?? chosen}</Badge>
      <Button variant="ghost" size="sm" className="flex-none text-muted" onClick={() => onToggle?.(true)}
        title="Answer it again: the newest answer is the one that counts" data-testid="fault-change">Change</Button>
    </div>
  )
  return (
    <div className="flex flex-col gap-1.5 rounded-[10px] border border-border bg-surface p-4 outline-none" data-testid="fault-row" data-entity={f.key}
      data-answered={chosen ?? undefined} data-decision={decision ?? undefined} data-intent-region="" {...places.row}>
      <div className="flex items-start gap-2.5">
        <span className="mt-[7px] size-1.5 flex-none rounded-full bg-needs" aria-hidden />
        <div className="min-w-0 flex-1 text-[13px]">
          <span className="text-muted">{f.ask === 'finding' ? 'Comment on this fault?' : 'Raise this fault?'}</span>
          <div className="font-medium text-text [overflow-wrap:anywhere]" data-testid="fault-title">{displayText(f.title)}</div>
          {/* What goes wrong: the engine's words when the title alone does not say it, and that it was read in the
              code, as no test showed it. */}
          <div className="mt-0.5 text-muted [overflow-wrap:anywhere]" data-testid="fault-detail">
            {f.detail ? `${displayText(f.detail)} ` : ''}Read in the code; no test has shown it yet.
          </div>
          {/* The same problem in other words, folded here: this row's answer settles it too. */}
          {restated && <p className="m-0 mt-1 text-[12px] text-muted [overflow-wrap:anywhere]" data-testid="fault-restated">{displayText(restated)}</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 pl-4">
        <Button size="sm" variant="outline" title={HINT[act]} onClick={() => answer(act)}
          data-testid="fault-act" data-intent="record.decision">{act}</Button>
        <Button size="sm" variant="ghost" title={dropHint(f.ask)} onClick={() => answer(drop)}
          data-testid="fault-drop" data-intent="record.decision">{drop}</Button>
        {/* Changing an answer: Cancel leaves it as it was. */}
        {chosen && <Button size="sm" variant="ghost" onClick={() => onToggle?.(false)} data-testid="fault-cancel">Cancel</Button>}
        {failed && (
          <span className="flex flex-wrap items-center gap-2 text-[12px] text-failed" role="alert" data-testid="fault-failed">
            {failed.line}
            <button type="button" onClick={failed.retry} className="cursor-pointer font-medium underline-offset-2 outline-none hover:underline focus-visible:underline">Try again</button>
          </span>
        )}
        {places.toggle && <span className="ml-auto flex-none">{places.toggle}</span>}
      </div>
      {places.list}
    </div>
  )
}
