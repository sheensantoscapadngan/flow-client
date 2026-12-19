// Changing an approved plan (design.md section 25), on the page: the banner that stands in for the Next panel while the
// plan is open again, on every tab, with Done changing and Cancel; and the places to start, over the chat's box, until
// the plan changes. shared/replan.ts decides what they say.
import { PencilLine } from 'lucide-react'
import { PLAN_ASK_BODY, PLAN_ASK_TITLE, replanStarts, REPLAN_TITLE } from '../../../shared/replan'
import type { NextAct, NextView } from '../../../shared/stages'
import type { TaskStatus } from '../../../shared/types'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { useEscape } from '../ui/escape'
import { actKey } from './Next'

/**
 * "You're changing the plan", what to do now, and its buttons: Done changing (held until there is a new plan to
 * approve), Cancel (the old plan back, nothing built touched), and Read the plan once the new one is ready.
 */
export function ReplanBanner({ view, onAct, onReadPlan, busy, disabled, compact, extra }: {
  view: Pick<NextView, 'says' | 'primary' | 'secondary'>
  onAct: (a: NextAct) => void
  onReadPlan: () => void
  busy?: string | null
  disabled?: boolean
  /** Over the chat: less padding, so the chat keeps the room. */
  compact?: boolean
  /** Under the line: the plan review's findings when it asks for changes to the new plan. */
  extra?: React.ReactNode
}) {
  // Go through them (the plan review asked for changes) stands where Done changing does until they are answered.
  const walk = view.primary?.kind === 'tab' ? view.primary : null
  const done = walk ? null : view.primary
  const cancel = view.secondary
  return (
    <section className={cn('flex min-w-0 flex-wrap items-start gap-x-4 gap-y-2.5 rounded-[10px] border border-needs/50 bg-surface px-4', compact ? 'mb-2 py-2' : 'mb-4 py-3')}
      data-testid="replan-banner" aria-label="Changing the plan">
      <div className="flex min-w-0 flex-1 basis-[280px] items-start gap-2.5">
        <PencilLine className="mt-[3px] size-3.5 flex-none text-needs" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="m-0 text-[14px] leading-snug font-medium text-text">{REPLAN_TITLE}</p>
          <p className="m-0 mt-0.5 text-[13px] leading-snug text-muted" data-testid="replan-says">{view.says}</p>
        </div>
      </div>
      <div className="flex flex-none items-center gap-2">
        {done && <Button variant="ghost" size="sm" onClick={onReadPlan} data-testid="replan-read">Read the plan</Button>}
        {cancel && (
          <Button variant="outline" size="sm" loading={busy === actKey(cancel)} disabled={disabled} onClick={() => onAct(cancel)}
            title="Put the plan back as it was. Nothing that was built changes." data-testid="replan-cancel">
            {cancel.label}
          </Button>
        )}
        {walk ? (
          <Button variant="default" size="sm" disabled={disabled} onClick={() => onAct(walk)} data-testid="replan-walk">{walk.label}</Button>
        ) : (
          <Button variant="default" size="sm" loading={Boolean(done) && busy === actKey(done!)} disabled={disabled || !done}
            onClick={() => done && onAct(done)} title="Flow checks the new plan, then redoes only the parts it changes"
            data-testid="replan-done" data-palette={done ? 'Done changing the plan' : undefined}>
            Done changing
          </Button>
        )}
      </div>
      {extra && <div className="min-w-0 basis-full">{extra}</div>}
    </section>
  )
}

/** "Start from:" and up to three of what is still open on the change, each putting its words in the box. */
export function ReplanStarts({ s, onPick }: { s: TaskStatus; onPick: (message: string) => void }) {
  if (!s.replan?.open || s.replan.changed) return null
  const starts = replanStarts(s)
  if (!starts.length) return null
  return (
    <div className="mb-2 flex min-w-0 flex-wrap items-center gap-1.5" data-testid="replan-starts">
      <span className="text-[12px] text-muted">Start from:</span>
      {starts.map((x) => (
        <button key={x.message} type="button" className="chip" title={x.message.trim()} onClick={() => onPick(x.message)} data-testid="replan-start">
          {x.label}
        </button>
      ))}
    </div>
  )
}

/**
 * Finishing or opening the PR while the plan has changes not approved: asked once, never refused (bin/flow
 * ask_while_replanning). Open it anyway goes on with what's built; Approve the plan first approves the new plan, as Done
 * changing does. Escape or a click outside asks nothing.
 */
export function PlanUnapprovedAsk({ onAnyway, onApprove, onCancel }: { onAnyway: () => void; onApprove: () => void; onCancel: () => void }) {
  useEscape(onCancel)
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div role="alertdialog" aria-modal="true" aria-label={PLAN_ASK_TITLE} className="dialog w-[440px] max-w-[calc(100vw-32px)]" data-testid="plan-unapproved">
        <h2 className="m-0 text-[15px] font-semibold">{PLAN_ASK_TITLE}</h2>
        <div className="text-[13px] text-muted">{PLAN_ASK_BODY}</div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onApprove} data-testid="plan-unapproved-approve">Approve the plan first</Button>
          <Button variant="default" autoFocus onClick={onAnyway} data-testid="plan-unapproved-anyway">Open it anyway</Button>
        </div>
      </div>
    </div>
  )
}
