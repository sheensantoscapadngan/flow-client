// Where a change or a review is, and what to do next (design.md section 24): the labelled stepper, then the Next
// panel, the first thing on the page. The panel is one sentence, what else needs the person (each opening where it is
// settled), and at most two buttons (three on a stop of Flow's own running, with Fix it with Flow); while Flow works it
// shows how far along it is. shared/stages.ts decides all of it.
import { Check, ChevronRight, LoaderCircle, Minus } from 'lucide-react'
import { savedLine, startKind, workLine, workRows, type CardIntent, type RegistryEntry } from '../../../shared/intent'
import { active, batchWords, toWorking, whenWords } from '../../../shared/progress'
import { waitingLine } from '../../../shared/reasons'
import { isReply, waitOf } from '../../../shared/running'
import { startingCancels, startingPhase } from '../../../shared/starting'
import type { NextAct, NextNote, NextView, ReviewAct, StepView } from '../../../shared/stages'
import type { TaskStatus } from '../../../shared/types'
import { cancelRequest, stopWork } from '../intent'
import type { Toast } from '../intent'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { roomRow, useRoom } from '../ui/room'
import { ProgressLine, StartingLine, useNow } from './Progress'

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

/** A button on a change's panel or a review's, or Cancel on a change that waits its turn to be made (New change's
 * page, components/NewCard.tsx). */
type Act = NextAct | ReviewAct | CancelAct
export type CancelAct = { kind: 'cancel'; label: string }

/**
 * The Next panel, a change's or a review's. `onAct` does what a button says; `busy` names the action on its way (its
 * button shows it until Flow answers). Nothing holds the panel's buttons while other work runs on the card (design.md
 * section 43): what runs is listed under the sentence, each with its own Stop, and what waits its turn with Cancel.
 */
export function NextPanel<A extends Act>({ view, onAct, onNote, busy: asked, disabled, extra, onStop, onRetry, compact, fix, also, start, onRetryStart, onDismissStart, flowLine, card, s, toast }: {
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
  /** Over the chat, the chat keeps the room (shared/room.ts): less spacing, and the lines under the sentence fold
   * behind "Show N more" when the block above the chat would take more than its share. The panel says the same lines
   * on every tab, each one click away at most (tests/unit/next-compact.test.ts). */
  compact?: boolean
  /** Fix it with Flow (components/Repair.tsx), first of the buttons on a stop whose cause is Flow's own running. */
  fix?: React.ReactNode
  /** One more way on that the card offers beside the panel's own buttons, quieter than them: Open the PR now while the
   * work isn't finished, `title` saying what it passes over (shared/prnow.ts). */
  also?: { act: A; title: string; testid: string } | null
  /** A click whose run has not shown yet (renderer/src/intent.ts startsOf): its own line, or why it failed, until the progress takes over. */
  start?: { action: string; at: number; late: boolean; error?: string | null; id?: string; cancel?: () => void } | null
  onRetryStart?: () => void
  onDismissStart?: () => void
  /** How Flow's latest round of its own went ("Flow made the fixes · they check out"), one quiet line that opens What
   * Flow did (design.md section 37); null before Flow has done any, and while it runs (the progress line says it). */
  flowLine?: { text: string; onOpen: () => void } | null
  /** The card, its status and its toast: what runs on it and what waits, listed with Stop and Cancel (WorkList). */
  card?: string
  s?: TaskStatus
  toast?: Toast
}) {
  // The button spins while its work is on its way, and is free again once its line says it didn't start (by the
  // line's own clock).
  const now = useNow(Boolean(start && !start.late))
  const gaveUp = Boolean(start && (start.late || startingPhase(now - start.at) === 'late'))
  const busy = gaveUp ? null : asked
  // The click's starting line, until its work shows its own progress. While it shows its Cancel, the request's row
  // under the panel steps aside; otherwise that row carries the Cancel (shared/intent.ts workRows). A failure's line
  // steps aside here only for work that was already running when it failed, and is back once that ends, still true.
  // Work started since ends it for good where it is kept (renderer/src/intent.ts movedOn): it never comes back on
  // the card that work left.
  const line = start && !(start.action !== 'stop' && active(view.working)) ? start : null
  const room = useRoom(Boolean(compact), card)
  const working = line ? <StartingLine start={line} onRetry={onRetryStart} onDismiss={onDismissStart} />
    : view.working && <ProgressLine w={view.working} onStop={onStop} onRetry={onRetry} named={false} />
  // One line of the panel under its sentence: over the chat it shows whole or folds (ui/room.tsx roomRow).
  const row = (node: React.ReactNode) => (compact && node ? <div className="min-w-0" {...roomRow()}>{node}</div> : node)
  // Every line on every tab. Over the chat they sit under the sentence's row, with the panel's other lines, so they
  // fold together.
  const notes = view.notes.length > 0 && (
    <ul className={cn('m-0 flex list-none flex-col p-0', compact ? 'gap-0.5 pl-[18px]' : 'mt-1.5 gap-1')} data-testid="next-notes">
      {view.notes.map((n, i) => (
        <li key={i} className="flex min-w-0 items-center gap-1.5 text-[12px]" {...roomRow(n.needs)}>
          {n.needs && <span aria-hidden className="size-1.5 flex-none rounded-full bg-needs" />}
          {n.tab || n.act ? (
            <button type="button" onClick={() => onNote(n)} data-testid="next-note" data-palette={n.act?.label}
              // A note that starts something spins from the press while it is the one starting; nothing holds
              // it while other work runs.
              data-intent={n.act && (n.act as Act).kind === 'action' ? startKind((n.act as Act & { action: string }).action) : n.act?.kind === 'tests' ? 'test.again' : undefined}
              aria-busy={n.act && busy === actKey(n.act as A) ? true : undefined}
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
  )
  const button = (a: A | null, primary: boolean, own?: { title: string; testid: string }) =>
    a && (
      <Button key={a.label} variant={primary ? 'default' : 'outline'} size="sm" loading={busy === actKey(a)} disabled={disabled}
        onClick={() => onAct(a)} data-testid={own?.testid ?? (a.kind === 'line' ? `line-${a.go}` : primary ? 'primary' : a.kind === 'stop' ? 'stop-run' : 'next-secondary')} title={own?.title}
        data-intent={a.kind === 'action' ? startKind(a.action) : a.kind === 'tests' ? 'test.again' : a.kind === 'keep' ? 'start.keep-plan' : a.kind === 'stop' ? 'stop'
          : a.kind === 'line' ? (a.go === 'first' ? 'line.first' : a.intent ? 'intent.cancel' : 'stop') : undefined}
        // ⌘K offers what the page offers (design.md section 22): Check the merge, from wherever it shows.
        data-palette={actKey(a) === 'merge-check' ? a.label : undefined}
        kbd={primary && actKey(a) === 'approve' ? '⌘↵' : undefined}>
        {a.label}
      </Button>
    )
  return (
    <section ref={room.box} onClickCapture={room.onClick}
      className={cn('next flex min-w-0 scroll-mt-4 flex-col rounded-[10px] border bg-surface px-4 transition-shadow duration-300 data-[focused=true]:ring-4 data-[focused=true]:ring-ring/40', compact ? 'mb-2 gap-1.5 py-2' : 'mb-4 gap-2.5 py-3', TONE[view.state])}
      data-testid="next" data-state={view.state} data-compact={compact ? '' : undefined} aria-label="What happens next" data-intent-region="">
      <div className="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-2.5">
        <div className="flex min-w-0 flex-1 basis-[280px] items-start gap-2.5">
          <span aria-hidden className={cn('mt-[7px] size-2 flex-none rounded-full',
            // One that only waits its turn runs nothing: a quiet ring, as its row has (design.md section 55).
            view.turn ? 'border border-border-strong' : view.state === 'running' ? 'animate-pulse bg-running' : view.state === 'needs_you' ? 'bg-needs' : view.state === 'stopped' ? 'bg-failed' : 'bg-ready')} />
          <div className="min-w-0 flex-1">
            <p ref={room.says.ref} className={cn('m-0 text-[14px] leading-snug text-text [overflow-wrap:anywhere]', room.says.className)} style={room.says.style} data-testid="next-says">{view.says}</p>
            {!compact && notes}
          </div>
        </div>
        {(view.primary || view.secondary || fix || also) && (
          <div className="flex max-w-full flex-none flex-wrap items-center gap-2">
            {fix}
            {also && button(also.act, false, also)}
            {button(view.secondary, false)}
            {button(view.primary, true)}
          </div>
        )}
      </div>
      {/* Over the chat the run's own line leads, so a fold never hides how far along it is. */}
      {room.rest(<>
        {compact && row(working)}
        {compact && notes}
        {!compact && working}
        {card && s && <WorkList card={card} s={s} toast={toast ?? null} lead={view.state === 'running' && (view.leads ?? true)} compact={compact} turn={view.turn}
          starting={line && startingCancels({ ...line, late: gaveUp }) ? line.id : undefined} />}
        {row(flowLine && !view.working && (
          <button type="button" onClick={flowLine.onOpen} data-testid="flow-log-line" data-palette="What Flow did"
            className="inline-flex w-fit min-w-0 cursor-pointer items-center gap-1 rounded-sm text-left text-[12px] text-muted outline-none underline-offset-2 hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60 active:text-text">
            <span className="min-w-0 truncate">{flowLine.text}</span>
            <span className="flex-none"> · What Flow did</span>
            <ChevronRight className="size-3 flex-none text-faint" aria-hidden />
          </button>
        ))}
        {row(extra)}
      </>)}
    </section>
  )
}

/** The name an act starts under (startsOf's `busy`), to show its button busy. */
export const actKey = (a: Act): string => (a.kind === 'action' ? a.action : a.kind === 'keep' ? 'keep-plan' : a.kind === 'line' ? `line-${a.go}` : a.kind)

/**
 * What runs on the card and what waits its turn (design.md section 43, "One list of what needs you"), under the
 * panel's sentence: each running entry with its own line, how long it has left, where it runs when that is a terminal,
 * how many of its batch are done ("6 of 10 reviews done"), and Stop (Stopping… from the click); what has started and
 * waits its turn, and each saved request, with what it waits for and Cancel, never a step or a clock; a request not
 * picked up yet with Cancel (shared/intent.ts workRows): one row per request.
 */
export function WorkList({ card, s, toast, lead, compact, starting, turn }: { card: string; s: TaskStatus; toast: Toast | null; lead: boolean | string; compact?: boolean; starting?: string
  /** The panel says the card waits its turn, with the ways out as its buttons: that request or entry is not listed again. */
  turn?: { intent: string | null; entry: string | null } }) {
  const rows = workRows(s, lead, starting)
  const shown = rows.entries.filter((e) => !(turn?.entry && e.id === turn.entry))
  const saved = rows.saved.filter((i) => !(turn?.intent && i.id === turn.intent))
  if (!shown.length && !saved.length) return null
  return (
    <ul className={cn('m-0 flex list-none flex-col gap-1 p-0 text-[12px]', compact && 'gap-0.5')} data-testid="work-list" data-intent-region="">
      {shown.map((e) => (waitOf(e) ? <WaitingRow key={e.id} card={card} e={e} toast={toast} named={e.id === lead} />
        : <EntryRow key={e.id} card={card} e={e} toast={toast} also={!lead} />))}
      {saved.map((i) => <SavedRow key={i.id} card={card} i={i} />)}
    </ul>
  )
}

function EntryRow({ card, e, toast, also }: { card: string; e: RegistryEntry; toast: Toast | null; also: boolean }) {
  const w = toWorking(e.working)
  const when = w ? whenWords(w) : ''
  const line = workLine(e)
  const where = e.where?.kind === 'terminal' ? (e.where.name ? `in ${e.where.name}` : 'in a terminal') : ''
  const words = [also ? `Also running: ${lower(line)}` : line, where, w && batchWords(w), when].filter(Boolean).join(' · ')
  return (
    <li className="flex min-w-0 items-center gap-1.5 text-muted" data-testid="work-entry" data-pending={e.pending ? '' : undefined} {...roomRow()}>
      {e.pending || e.stopping ? <LoaderCircle className="size-3 flex-none animate-spin text-faint" aria-hidden />
        : <span aria-hidden className="size-1.5 flex-none animate-pulse rounded-full bg-running" />}
      <span className="min-w-0 truncate">{e.stopping ? `Stopping: ${lower(line)}` : words}</span>
      {/* A reply in a chat is stopped in that chat, which shows it. */}
      {!e.pending && !e.reserve && !e.stopping && !isReply(e) && (
        <button type="button" data-testid="work-stop" data-intent="stop"
          className="flex-none cursor-pointer rounded-sm text-muted outline-none hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60 underline-offset-2"
          onClick={() => stopWork(card, e.id, toast)}>
          · Stop
        </button>
      )}
      {/* A request not picked up yet (the click's own entry, or the place Flow keeps while it starts): Cancel. */}
      {(e.pending || e.reserve) && e.intent && !e.stopping && (
        <button type="button" data-testid="work-cancel-start" data-intent="intent.cancel"
          className="flex-none cursor-pointer rounded-sm text-muted outline-none hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60 underline-offset-2"
          onClick={() => cancelRequest(card, e.intent!)}>
          · Cancel
        </button>
      )}
    </li>
  )
}

const lower = (s: string) => s.replace(/^./, (c) => c.toLowerCase())

/** Work that has started and waits its turn: one quiet line, "Opening the pull request · Waiting for edits to finish
 * (about 4 min)", with Cancel. `named`: the panel's sentence already says which it is. */
function WaitingRow({ card, e, toast, named }: { card: string; e: RegistryEntry; toast: Toast | null; named: boolean }) {
  const words = [named ? '' : workLine(e), waitingLine(waitOf(e))].filter(Boolean).join(' · ')
  return (
    <li className="flex min-w-0 items-center gap-1.5 text-muted" data-testid="work-waiting" {...roomRow()}>
      {e.stopping ? <LoaderCircle className="size-3 flex-none animate-spin text-faint" aria-hidden />
        : <span aria-hidden className="size-1.5 flex-none rounded-full border border-border-strong" />}
      <span className="min-w-0 truncate">{e.stopping ? `Cancelling: ${lower(workLine(e))}` : words}</span>
      {!e.stopping && (
        <button type="button" data-testid="work-cancel-waiting" data-intent="stop"
          className="flex-none cursor-pointer rounded-sm text-muted outline-none hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60 underline-offset-2"
          onClick={() => stopWork(card, e.id, toast)}>
          · Cancel
        </button>
      )}
    </li>
  )
}

function SavedRow({ card, i }: { card: string; i: CardIntent }) {
  return (
    <li className="flex min-w-0 items-center gap-1.5 text-muted" data-testid="work-saved" data-kind={i.kind} {...roomRow()}>
      <span aria-hidden className="size-1.5 flex-none rounded-full border border-border-strong" />
      <span className="min-w-0 truncate">{savedLine(i.kind, i.waits)}</span>
      <button type="button" data-testid="work-cancel" data-intent="intent.cancel"
        className="flex-none cursor-pointer rounded-sm text-muted outline-none hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60 underline-offset-2"
        onClick={() => cancelRequest(card, i.id)}>
        · Cancel
      </button>
    </li>
  )
}
