// How far along a long command is, and roughly how long is left (shared/progress.ts): a thin bar and one line under
// a card's stage dots, the same bar at a board tile's bottom edge, and a bar inside the button that started it. The
// line says what is going on inside the step in plain words (the reviews running, the scenario being tried), with the
// step's running clock; under it, one live line with the latest thing its agents did and how long ago, ticking, and a
// dot that pulses once per new action (design.md section 30, "Always alive"). It opens to the steps with their times,
// the current one's reviews or scenarios each with its own latest action, and the last actions, newest first, in
// plain words: never raw output. Stalled (only when the engine says so), the live line names the last action and how
// long it has been quiet, amber, with Stop; far past its usual time (the engine's `late`), a line says so beside the
// Next panel's Stop, and nothing stops it by itself; stopped, it says so, with Retry. Before a run shows, StartingLine says the
// click's own words ("Starting the build…").
import { Check, ChevronRight, LoaderCircle, Minus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { active, activityLine, clock, countWords, duration, fraction, insideList, insideWords, lateLine, latestAction, progressLine, recentActions, stallLine, stepList, tellsActivity, timing, whenWords, type StepState, type Working } from '../../../shared/progress'
import { startingPhase, startingWords } from '../../../shared/starting'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'

/** The time now, every `ms` while `on`: what counts a bar's time down between polls. */
export function useNow(on: boolean, ms = 1000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const t = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(t)
  }, [on, ms])
  return now
}

const FILL: Record<Working['state'], string> = { running: 'bg-running', stalled: 'bg-needs', stopped: 'bg-failed', done: 'bg-ready', failed: 'bg-failed', cancelled: 'bg-ready' }

/** A thin bar: how far along the whole command is. */
export function ProgressBar({ w, now, className, testid = 'progress-bar' }: { w: Working; now?: number; className?: string; testid?: string }) {
  const f = fraction(w, now)
  return (
    <div className={cn('h-[3px] w-full overflow-hidden rounded-full bg-surface-2', className)} role="progressbar"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(f * 100)} aria-label={progressLine(w, now)}
      data-testid={testid} data-state={w.state}>
      <div className={cn('h-full rounded-full transition-[width] duration-700 ease-out', FILL[w.state])} style={{ width: `${Math.max(f * 100, 2)}%` }} />
    </div>
  )
}

/**
 * Under a card's stage dots: the bar; "2 of 5: review it · 4 of 10 reviews done · about 4 min left" with the step's
 * clock; and the live line, "Reading orders.ts · 12 s ago". The line opens to the steps (with how long each took), the
 * current one's reviews or scenarios with their own latest action, and the last actions. `onStop` while it is stalled,
 * `onRetry` once it has stopped.
 */
export function ProgressLine({ w, onStop, onRetry, className, named = true }: {
  w: Working
  onStop?: () => void
  onRetry?: () => void
  className?: string
  /** False under a sentence that already names the command (the Next panel's): the step and time left only. */
  named?: boolean
}) {
  const [open, setOpen] = useState(false)
  const now = useNow(active(w))
  const stuck = w.state === 'stalled' || w.state === 'stopped'
  const began = w.started ? new Date(w.started.replace(/^(.{19})\.\d+/, '$1')).getTime() : NaN
  const ran = Number.isFinite(began) ? Math.max(0, (now - began) / 1000) : null
  const recent = open && tellsActivity(w) ? recentActions(w, now) : []
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)} data-testid="progress" data-state={w.state} data-step={w.step}>
      <ProgressBar w={w} now={now} />
      <div className="flex min-w-0 flex-col">
        <div className="flex min-h-6 min-w-0 items-center gap-2">
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
            className={cn('-mx-1 flex min-w-0 cursor-pointer items-center gap-1 rounded px-1 text-left text-[12px] outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60',
              stuck ? 'text-text' : 'text-muted')}
            data-testid="progress-line">
            <span className="min-w-0 truncate">{progressLine(w, now, named)}</span>
            <ChevronRight className={cn('size-3 flex-none text-faint transition-transform duration-150 ease-out', open && 'rotate-90')} aria-hidden />
          </button>
          {/* The step's own clock, ticking every second: never a line that looks frozen. */}
          {ran != null && active(w) && w.state !== 'stopped' && (
            <span className="flex-none text-[12px] text-faint tabular-nums" title={`${duration(ran)} in this step`} data-testid="progress-clock">{clock(ran)}</span>
          )}
          <span className="flex-1" />
          {w.state === 'stalled' && onStop && <Button size="sm" variant="ghost" className="h-6 px-2" onClick={onStop} data-testid="progress-stop">Stop</Button>}
          {w.state === 'stopped' && onRetry && <Button size="sm" variant="outline" className="h-6 px-2" onClick={onRetry} data-testid="progress-retry">Retry</Button>}
        </div>
        <LiveLine w={w} now={now} />
        {/* Far past its usual time: said once, beside the panel's one Stop; Flow never stops it by itself. */}
        {lateLine(w) && <p className="m-0 text-[12px] text-needs" data-testid="progress-late">{lateLine(w)}</p>}
      </div>
      {open && (
        <div className="rounded-lg border border-border bg-surface px-3 py-2" data-testid="progress-steps">
          <ol className="m-0 flex list-none flex-col gap-0.5 p-0">
            {stepList(w, now).map((s, i) => {
              const took = s.took
              const current = s.state === 'current'
              const inside = current ? insideList(w, now) : []
              const summary = current ? insideWords(w) : null
              return (
                <li key={i} className="flex flex-col" data-testid="progress-step" data-state={s.state}>
                  <div className="flex min-h-6 items-center gap-2 text-[12px]">
                    <StepMark state={s.state} tone={w.state} />
                    <span className={cn('min-w-0 flex-1 truncate', (s.state === 'next' || s.state === 'skipped') && 'text-muted')}>
                      {s.label}{current && w.count && !summary ? ` (${countWords(w.count)})` : ''}
                    </span>
                    {took != null && <span className="flex-none text-muted tabular-nums">{duration(took)}{current ? ' so far' : ''}</span>}
                    {s.state === 'skipped' && <span className="flex-none text-muted">Skipped</span>}
                  </div>
                  {/* Why it was skipped, in words on the card (never only on hover). */}
                  {s.why && <p className="m-0 mb-0.5 ml-[22px] text-[12px] text-muted" data-testid="progress-skipped-why">{s.why}</p>}
                  {summary && <p className="m-0 mb-0.5 ml-[22px] text-[12px] text-muted" data-testid="progress-inside">{summary}</p>}
                  {inside.length > 0 && (
                    <ul className="m-0 mb-1 ml-[22px] flex list-none flex-col p-0" data-testid="progress-inside-list">
                      {inside.map((x) => (
                        <li key={x.id} className="flex flex-col" data-testid="progress-inside-item" data-state={x.state}>
                          <div className="flex min-h-5 items-center gap-2 text-[12px]">
                            <InsideMark state={x.state} />
                            <span className={cn('min-w-0 flex-1 truncate', (x.state === 'waiting' || x.state === 'skipped') && 'text-muted')}>{x.name}</span>
                            <span className="flex-none text-muted tabular-nums">{x.words}</span>
                          </div>
                          {/* A review or scenario under way: its own latest action. */}
                          {x.doing && <p className="m-0 ml-4 truncate text-[11px] text-faint" data-testid="progress-inside-doing">{x.doing}</p>}
                          {/* A review that could not run here: why, in words on the card. */}
                          {x.why && <p className="m-0 ml-4 text-[11px] text-muted" data-testid="progress-inside-why">Not run: {x.why}.</p>}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              )
            })}
          </ol>
          {stuck && <p className="m-0 mt-1.5 text-[12px] text-muted" data-testid="progress-why">{stuckWords(w, now)}</p>}
          {recent.length > 0 && (
            <div className="mt-1.5 border-t border-border pt-1.5" data-testid="progress-actions">
              <p className="m-0 mb-0.5 text-[11px] font-medium text-faint">What it did last</p>
              <ol className="m-0 flex list-none flex-col p-0">
                {recent.map((a, i) => (
                  <li key={`${a.at}-${i}`} className="flex min-h-5 min-w-0 items-center gap-2 text-[12px]" data-testid="progress-action" data-open={a.open ? '' : undefined}>
                    <span className={cn('min-w-0 flex-1 truncate', i > 0 && 'text-muted')}>{a.text}</span>
                    <span className="flex-none text-faint tabular-nums">{a.age}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
          {!tellsActivity(w) && w.lastOutput && w.state === 'running' && (
            // An older engine says only when it last wrote anything: that, never the raw output itself.
            <p className="m-0 mt-1.5 border-t border-border pt-1.5 text-[12px] text-muted" data-testid="progress-last-output">
              Last output {duration(timing(w, now).idle)} ago
            </p>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * The one live line under a running step: the latest action and how long ago, ticking ("Editing orders.ts · just
 * now", "Running the tests · for 2 min"), with a dot that pulses once per new action; stalled, the last action and how
 * long it has been quiet, amber. Nothing from an engine that does not say what its agents do.
 */
export function LiveLine({ w, now: given, className, testid = 'progress-now' }: { w: Working; now?: number; className?: string; testid?: string }) {
  // Its own clock when the caller has none ticking.
  const tick = useNow(given == null && active(w))
  const now = given ?? tick
  if (!tellsActivity(w) || !active(w) || w.state === 'stopped') return null
  if (w.state === 'stalled')
    return (
      <span className={cn('flex min-h-5 min-w-0 items-center gap-1.5 text-[12px] text-needs', className)} data-testid={testid} data-state="stalled">
        <span aria-hidden className="size-1.5 flex-none rounded-full bg-needs" />
        <span className="min-w-0 truncate">{stallLine(w, now)}</span>
      </span>
    )
  const live = latestAction(w)
  if (!live) return null
  return (
    <span className={cn('flex min-h-5 min-w-0 items-center gap-1.5 text-[12px] text-muted', className)} data-testid={testid} data-open={live.open ? '' : undefined}>
      <LiveDot at={live.at} />
      <span className="min-w-0 truncate">{activityLine(live, now)}</span>
    </span>
  )
}

function stuckWords(w: Working, now: number): string {
  if (w.state === 'stopped') return 'Flow stopped working on this before it finished. Retry starts it again from this step.'
  const { idle } = timing(w, now)
  if (tellsActivity(w)) return `Nothing new for ${duration(idle)}, but it is still running. Stop ends it.`
  return `Nothing new for ${duration(idle)}, but it is still running. It may be working through something long. Stop ends it.`
}

/** A small dot beside the live line: a ring goes out from it once each time a new action comes in (keyed on the
 * action's time), still under reduced motion (styles.css .live-ring). */
function LiveDot({ at, tone = 'bg-running' }: { at: string; tone?: string }) {
  return (
    <span className="relative flex size-1.5 flex-none" aria-hidden data-testid="live-dot" data-at={at}>
      <span key={at} className={cn('live-ring absolute inset-0 rounded-full', tone)} />
      <span className={cn('relative size-1.5 rounded-full', tone)} />
    </span>
  )
}

/**
 * Between a click and its run showing up (renderer/src/intent.ts startsOf): the action's own words at once, with
 * a clock ("Starting the build… 0:04"); past 15 s "Still starting the build · Flow hasn't picked it up yet"; past a
 * minute, "The build didn't start within a minute." with Try again. While it is on its way, Cancel takes it back.
 */
export function StartingLine({ start, onRetry, onDismiss, className }: {
  start: { action: string; at: number; late: boolean; error?: string | null; cancel?: () => void }
  onRetry?: () => void
  onDismiss?: () => void
  className?: string
}) {
  const now = useNow(!start.late)
  const phase = start.late ? 'late' : startingPhase(now - start.at)
  const words = start.error ?? startingWords(start.action, phase)
  if (!words) return null
  return (
    // What didn't start reads at full contrast; the dot beside it carries the colour.
    <div className={cn('flex min-h-6 min-w-0 items-center gap-2 text-[12px]', phase === 'late' ? 'text-text' : 'text-muted', className)}
      data-testid="starting-line" data-phase={phase} data-action={start.action} role="status">
      {phase === 'late' ? <span aria-hidden className="size-1.5 flex-none rounded-full bg-needs" />
        : <LoaderCircle className="size-3 flex-none animate-spin text-faint" aria-hidden />}
      <span className="min-w-0 truncate" data-testid="starting-words">{words}</span>
      {phase !== 'late' && <span className="flex-none text-faint tabular-nums">{clock((now - start.at) / 1000)}</span>}
      <span className="flex-1" />
      {phase !== 'late' && start.cancel && <Button size="sm" variant="ghost" className="h-6 px-2" onClick={start.cancel} data-testid="starting-cancel" data-intent="intent.cancel">Cancel</Button>}
      {phase === 'late' && onRetry && <Button size="sm" variant="outline" className="h-6 px-2" onClick={onRetry} data-testid="starting-retry">Try again</Button>}
      {phase === 'late' && onDismiss && <Button size="sm" variant="ghost" className="h-6 px-2" onClick={onDismiss} data-testid="starting-dismiss">Dismiss</Button>}
    </div>
  )
}

function StepMark({ state, tone }: { state: StepState; tone: Working['state'] }) {
  if (state === 'skipped') return <span className="flex size-3.5 flex-none items-center justify-center rounded-full border border-border-strong text-muted [&_svg]:size-2.5" aria-label="Skipped"><Minus strokeWidth={3} /></span>
  if (state === 'done') return <span className="flex size-3.5 flex-none items-center justify-center rounded-full bg-ready text-bg [&_svg]:size-2.5" aria-label="Done"><Check strokeWidth={3} /></span>
  if (state === 'current')
    return <span className={cn('size-3.5 flex-none rounded-full border-2', tone === 'stalled' ? 'border-needs' : tone === 'stopped' ? 'border-failed' : 'border-running')} aria-label="Now" />
  return <span className="size-3.5 flex-none rounded-full border border-border-strong" aria-hidden />
}

/** A review or scenario inside the current step: done or passed, failed, going now, or waiting. */
function InsideMark({ state }: { state: string }) {
  const tone = state === 'done' || state === 'pass' ? 'bg-ready' : state === 'fail' || state === 'failed' ? 'bg-failed'
    : state === 'needs-you' ? 'bg-needs' : state === 'running' || state === 'trying' ? 'bg-running animate-pulse' : 'border border-border-strong'
  return <span className={cn('size-2 flex-none rounded-full', tone)} aria-hidden />
}

/** A board tile's bottom edge: the same bar, with the time left on hover. */
export function TileProgress({ w }: { w: Working }) {
  const now = useNow(active(w), 5000)
  return (
    <div className="absolute inset-x-0 bottom-0" title={[progressLine(w, now)].join('')} data-testid="tile-progress" data-state={w.state}>
      <ProgressBar w={w} now={now} className="rounded-none bg-transparent" testid="tile-progress-bar" />
    </div>
  )
}

/** Inside a button that started long work: its step and the step's running clock, never a bare spinner nor a line
 * that stands still; the full line and the latest action in its tooltip. */
export function ButtonProgress({ w }: { w: Working }) {
  const now = useNow(active(w))
  const when = whenWords(w, now)
  const t = timing(w, now)
  const live = tellsActivity(w) ? latestAction(w) : null
  const title = [progressLine(w, now), live ? activityLine(live, now) : ''].filter(Boolean).join('\n')
  return (
    <span className="flex min-w-0 items-center gap-1.5" data-testid="button-progress" title={title}>
      <span className="tabular-nums">{w.of > 1 ? `${w.step} of ${w.of}` : 'Working'}</span>
      {active(w) && w.state !== 'stopped' && w.started ? <span className="opacity-70 tabular-nums" data-testid="button-progress-clock">· {clock(t.took)}</span>
        : when && <span className="truncate opacity-70">· {when.replace(/ left$/, '')}</span>}
      <span className="absolute inset-x-0 bottom-0 h-[2px] bg-current/15">
        <span className="block h-full bg-current/70 transition-[width] duration-700 ease-out" style={{ width: `${Math.max(fraction(w, now) * 100, 2)}%` }} />
      </span>
    </span>
  )
}

/** A wait with no steps to show (connecting to a machine): what it does, a spinner and how long it has taken so far,
 * ticking, so it never reads as hung. The clock counts from when it first shows. */
export function WaitLine({ text, className, testid = 'wait-line' }: { text: string; className?: string; testid?: string }) {
  const [since] = useState(() => Date.now())
  const now = useNow(true)
  return (
    <div className={cn('flex min-h-6 min-w-0 items-center gap-2 text-[12px] text-muted', className)} role="status" data-testid={testid}>
      <LoaderCircle className="size-3 flex-none animate-spin text-faint" aria-hidden />
      <span className="min-w-0 truncate">{text}</span>
      <span className="flex-none text-faint tabular-nums">{clock((now - since) / 1000)}</span>
    </div>
  )
}
