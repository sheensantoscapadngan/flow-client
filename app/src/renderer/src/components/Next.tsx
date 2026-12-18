// Where a change or a review is, and what to do next (design.md section 24): the labelled stepper, then the Next
// panel, the first thing on the page. The panel is one sentence, what else needs the person (each opening where it is
// settled), and at most two buttons (three on a stop of Flow's own running, with Fix it with Flow); while Flow works it
// shows how far along it is. shared/stages.ts decides all of it.
import { Check, ChevronRight, LoaderCircle, Minus } from 'lucide-react'
import { active } from '../../../shared/progress'
import type { NextAct, NextNote, NextView, ReviewAct, StepView } from '../../../shared/stages'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { ProgressLine, StartingLine } from './Progress'

/** Every step named at all times: done ones ticked, the current one highlighted, amber when it needs the person. */
export function Stepper({ steps, className }: { steps: StepView[]; className?: string }) {
  return (
    <ol className={cn('m-0 flex min-w-0 list-none flex-wrap items-center gap-x-1.5 gap-y-1 p-0', className)} data-testid="stepper" aria-label="Stages">
      {steps.map((x, i) => (
        <li key={x.id} className={cn('flex min-w-0 items-center gap-1.5', x.kept && 'opacity-60')} data-testid="step" data-step={x.id} data-status={x.status}
          data-kept={x.kept ? '' : undefined}
          title={x.kept ? 'Kept while you change the plan. Flow redoes only the parts your change touches.'
            : x.status === 'skipped' ? 'Skipped: you opened the pull request before this finished.' : undefined}
          aria-current={x.status === 'now' || x.status === 'needs' ? 'step' : undefined}>
          {i > 0 && <span aria-hidden className={cn('h-px w-5 flex-none', x.status === 'later' ? 'bg-border-strong' : 'bg-text/30')} />}
          <span aria-hidden className={cn('flex size-4 flex-none items-center justify-center rounded-full [&_svg]:size-2.5',
            x.status === 'done' && 'bg-text/80 text-bg',
            x.status === 'now' && 'bg-running ring-[3px] ring-running/20',
            x.status === 'needs' && 'bg-needs ring-[3px] ring-needs/20',
            x.status === 'later' && 'border border-border-strong',
            // Passed over on the way to the PR: an outline, crossed by a dash, never a tick.
            x.status === 'skipped' && 'border border-dashed border-text/50 text-muted')}>
            {x.status === 'done' && <Check strokeWidth={3} />}
            {x.status === 'skipped' && <Minus strokeWidth={3} />}
          </span>
          <span className={cn('text-[12px] whitespace-nowrap', x.status === 'later' || x.status === 'skipped' ? 'text-muted' : 'text-text', (x.status === 'now' || x.status === 'needs') && 'font-medium')}>
            {x.label}
            {x.status === 'skipped' && <span className="sr-only">, skipped</span>}
            {x.status === 'needs' && <span className="sr-only">, needs you</span>}
            {x.kept && <span className="sr-only">, kept</span>}
          </span>
          {x.note && <span className="rounded-full bg-needs-soft px-1.5 text-[11px] leading-4 font-medium whitespace-nowrap text-needs" data-testid="step-note">{x.note}</span>}
        </li>
      ))}
    </ol>
  )
}

const TONE: Record<NextView['state'], string> = {
  running: 'border-border',
  ready: 'border-border',
  needs_you: 'border-needs/50',
  stopped: 'border-failed/50'
}

/** A button on a change's panel or a review's. */
type Act = NextAct | ReviewAct

/**
 * The Next panel, a change's or a review's. `onAct` does what a button says; `busy` names the action starting (its button shows it); `disabled`
 * holds every button (Flow unreachable, or Claude still answering in the chat).
 */
export function NextPanel<A extends Act>({ view, onAct, onNote, busy, disabled, extra, onStop, onRetry, compact, fix, start, onRetryStart, onDismissStart, flowLine }: {
  view: Omit<NextView, 'primary' | 'secondary' | 'fix'> & { primary: A | null; secondary: A | null }
  onAct: (a: A) => void
  onNote: (n: NextNote) => void
  busy?: string | null
  disabled?: boolean
  /** Anything the page adds under the sentence (the plan review's line, what setup left). */
  extra?: React.ReactNode
  /** While it runs and seems stuck, the line's own Stop: the panel's Stop, never a second one. */
  onStop?: () => void
  onRetry?: () => void
  /** Over the chat: no notes and less padding, so the chat keeps the room (2026-12-14). The notes' counts are
   * on the tabs. */
  compact?: boolean
  /** Fix it with Flow (components/Repair.tsx), first of the buttons on a stop whose cause is Flow's own running. */
  fix?: React.ReactNode
  /** A click whose run has not shown yet (renderer/src/starting.ts): its own line until the progress takes over. */
  start?: { action: string; at: number; late: boolean } | null
  onRetryStart?: () => void
  onDismissStart?: () => void
  /** How Flow's latest round of its own went ("Flow made the fixes · they check out"), one quiet line that opens What
   * Flow did (design.md section 37); null before Flow has done any, and while it runs (the progress line says it). */
  flowLine?: { text: string; onOpen: () => void } | null
}) {
  const button = (a: A | null, primary: boolean) =>
    a && (
      <Button key={a.label} variant={primary ? 'default' : 'outline'} size="sm" loading={busy === actKey(a)} disabled={disabled}
        onClick={() => onAct(a)} data-testid={primary ? 'primary' : a.kind === 'stop' ? 'stop-run' : 'next-secondary'}
        // ⌘K offers what the page offers (design.md section 22): Check the merge, from wherever it shows.
        data-palette={actKey(a) === 'merge-check' ? a.label : undefined}
        kbd={primary && actKey(a) === 'approve' ? '⌘↵' : undefined}>
        {a.label}
      </Button>
    )
  return (
    <section className={cn('next flex min-w-0 flex-col gap-2.5 rounded-[10px] border bg-surface px-4', compact ? 'mb-2 py-2' : 'mb-4 py-3', TONE[view.state])}
      data-testid="next" data-state={view.state} data-compact={compact ? '' : undefined} aria-label="What happens next">
      <div className="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-2.5">
        <div className="flex min-w-0 flex-1 basis-[280px] items-start gap-2.5">
          <span aria-hidden className={cn('mt-[7px] size-2 flex-none rounded-full',
            view.state === 'running' ? 'animate-pulse bg-running' : view.state === 'needs_you' ? 'bg-needs' : view.state === 'stopped' ? 'bg-failed' : 'bg-ready')} />
          <div className="min-w-0 flex-1">
            <p className="m-0 text-[14px] leading-snug text-text" data-testid="next-says">{view.says}</p>
            {!compact && view.notes.length > 0 && (
              <ul className="m-0 mt-1.5 flex list-none flex-col gap-1 p-0" data-testid="next-notes">
                {view.notes.map((n, i) => (
                  <li key={i} className="flex min-w-0 items-center gap-1.5 text-[12px]">
                    {n.needs && <span aria-hidden className="size-1.5 flex-none rounded-full bg-needs" />}
                    {n.tab || n.act ? (
                      <button type="button" onClick={() => onNote(n)} data-testid="next-note" data-palette={n.act?.label}
                        // A note that starts something (Open the PR now) holds while an action starts, and spins from
                        // the press while it is the one starting.
                        disabled={Boolean(n.act) && Boolean(busy)} aria-busy={n.act && busy === actKey(n.act as A) ? true : undefined}
                        className={cn('inline-flex min-w-0 cursor-pointer items-center gap-0.5 rounded-sm text-left outline-none hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60 underline-offset-2 disabled:cursor-default disabled:no-underline',
                          n.needs ? 'text-text' : 'text-muted')}>
                        <span className="min-w-0">{n.text}</span>
                        {n.act ? <span className="ml-1 flex flex-none items-center gap-1 text-muted"> · {busy === actKey(n.act as A) && <LoaderCircle className="size-3 animate-spin" aria-hidden data-testid="next-note-busy" />}{n.act.label}</span>
                          : <ChevronRight className="size-3 flex-none text-faint" aria-hidden />}
                      </button>
                    ) : <span className="text-muted" data-testid="next-note">{n.text}</span>}
                    {/* A second way to settle it (Undo my edit beside Make the code match), as quiet as the first. */}
                    {n.second && (
                      <button type="button" onClick={() => onNote({ ...n, act: n.second })} data-testid="next-note-second" data-palette={n.second.label}
                        className="flex-none cursor-pointer rounded-sm text-muted outline-none hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60 underline-offset-2">
                        · {n.second.label}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        {(view.primary || view.secondary || fix) && (
          <div className="flex max-w-full flex-none flex-wrap items-center gap-2">
            {fix}
            {button(view.secondary, false)}
            {button(view.primary, true)}
          </div>
        )}
      </div>
      {start && !(start.action !== 'stop' && active(view.working)) ? <StartingLine start={start} onRetry={onRetryStart} onDismiss={onDismissStart} />
        : view.working && <ProgressLine w={view.working} onStop={onStop} onRetry={onRetry} named={false} />}
      {flowLine && !view.working && (
        <button type="button" onClick={flowLine.onOpen} data-testid="flow-log-line" data-palette="What Flow did"
          className="inline-flex w-fit min-w-0 cursor-pointer items-center gap-1 rounded-sm text-left text-[12px] text-muted outline-none underline-offset-2 hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60 active:text-text">
          <span className="min-w-0 truncate">{flowLine.text}</span>
          <span className="flex-none"> · What Flow did</span>
          <ChevronRight className="size-3 flex-none text-faint" aria-hidden />
        </button>
      )}
      {extra}
    </section>
  )
}

/** The name an act starts under (useAction's `starting`), to show its button busy. */
export const actKey = (a: Act): string => (a.kind === 'action' ? a.action : a.kind === 'keep' ? 'keep-plan' : a.kind)
