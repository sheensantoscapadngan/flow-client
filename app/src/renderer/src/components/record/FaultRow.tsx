// A fault the walkthrough marked that no failure showed and no point worth raising is at (0.5.1, the open list's
// `fault` items, app/docs/shapes-decisions.md): under Needs your answer on the Decisions tab (a review's Findings tab),
// saying what goes wrong and where, with its two answers. On a build Raise it makes it a fix Flow makes with the
// others; on a review Comment on it drafts a comment for the author; Drop it leaves it. The answer is recorded as a
// decision under the fault's key ("Fault: …", intent record.decision), and the row leaves the list at the click: the
// shared click mechanism lays the answer over the card's status (renderer/src/intent.ts), so the tab's count drops in
// the same frame and Flow records it in the background. A failure puts the row back, saying why, with Try again.
import { FileCode } from 'lucide-react'
import { FAULT_ANSWERS, faultRequest, withFaultAnswered, type FaultItem } from '../../../../shared/attention'
import { parseRef } from '../../../../shared/codeproof'
import type { CodeRef } from '../../../../shared/behaviour'
import { displayText } from '../../../../shared/display'
import { useIntent } from '../../intent'
import { Button } from '../../ui/button'

/** What each answer does, in a line (bin/flow sync_risk_fixes and sync_fault_comments). */
const HINT: Record<string, string> = {
  'Raise it': 'Records your answer and adds this to the fixes Flow makes, with the others.',
  'Comment on it': 'Records your answer, and Flow drafts a comment for the author with your others. Nothing goes to GitHub until you post it.'
}
const dropHint = (ask: FaultItem['ask']) => (ask === 'finding' ? 'Records that you leave it out of your review.' : "Records that it isn't worth raising. Nothing changes.")

export function FaultRow({ task, f, onCode }: { task: string; f: FaultItem; onCode?: (at: CodeRef) => void }) {
  const intents = useIntent(task)
  const target = `fault:${f.key}`
  const failed = intents.forTarget(target).find((i) => i.phase === 'failed') ?? null
  const answer = (chosen: string) => intents.run('record.decision', faultRequest(task, f, chosen), {
    target, line: true, status: (s) => withFaultAnswered(s, f.key, chosen, f.title)
  })
  const at = f.refs.map((r) => parseRef(r)).find((r) => r !== null) ?? null
  const [act, drop] = FAULT_ANSWERS[f.ask]
  return (
    <div className="flex flex-col gap-1.5 rounded-[10px] border border-border bg-surface p-4 outline-none" data-testid="fault-row" data-entity={f.key}
      data-intent-region="">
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
          {at && onCode && (
            <button type="button" onClick={() => onCode({ ...at, github: null })} data-testid="fault-code"
              className="mt-1 inline-flex max-w-full cursor-pointer items-center gap-1 rounded-sm text-[12px] text-muted underline-offset-2 outline-none hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
              <FileCode className="size-3.5 flex-none" aria-hidden />
              <span className="truncate">{at.path.split('/').pop()}{at.line ? `:${at.line}` : ''}</span>
            </button>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 pl-4">
        <Button size="sm" variant="outline" title={HINT[act]} onClick={() => answer(act)}
          data-testid="fault-act" data-intent="record.decision">{act}</Button>
        <Button size="sm" variant="ghost" title={dropHint(f.ask)} onClick={() => answer(drop)}
          data-testid="fault-drop" data-intent="record.decision">{drop}</Button>
        {failed && (
          <span className="flex flex-wrap items-center gap-2 text-[12px] text-failed" role="alert" data-testid="fault-failed">
            {failed.line}
            <button type="button" onClick={failed.retry} className="cursor-pointer font-medium underline-offset-2 outline-none hover:underline focus-visible:underline">Try again</button>
          </span>
        )}
      </div>
    </div>
  )
}
