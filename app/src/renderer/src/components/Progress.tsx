// How far along a long command is, and roughly how long is left (shared/progress.ts): a thin bar and one line under
// a card's stage dots, the same bar at a board tile's bottom edge, and a bar inside the button that started it. The
// line says what is going on inside the step in plain words (the reviews running, the scenario being tried), and
// opens to the steps with their times, the current one's reviews or scenarios each with how it stands, and the
// agent's latest output, folded. Stalled or stopped, it says so plainly, with Stop or Retry.
import { Check, ChevronRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { active, countWords, duration, fraction, insideList, insideWords, progressLine, stepList, timing, whenWords, type Working } from '../../../shared/progress'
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

const FILL: Record<Working['state'], string> = { running: 'bg-running', stalled: 'bg-needs', stopped: 'bg-failed', done: 'bg-ready', failed: 'bg-failed' }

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
 * Under a card's stage dots: the bar, and "Final checks · 2 of 3: checking what changed · about 4 min left". The line
 * opens to the steps (with how long each took) and the latest output. `onStop` while it is stalled, `onRetry` once it
 * has stopped.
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
  const [output, setOutput] = useState(false)
  const now = useNow(active(w))
  const stuck = w.state === 'stalled' || w.state === 'stopped'
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)} data-testid="progress" data-state={w.state} data-step={w.step}>
      <ProgressBar w={w} now={now} />
      <div className="flex min-h-6 min-w-0 items-center gap-2">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
          className={cn('-mx-1 flex min-w-0 cursor-pointer items-center gap-1 rounded px-1 text-left text-[12px] outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60',
            stuck ? 'text-text' : 'text-muted')}
          data-testid="progress-line">
          <span className="min-w-0 truncate">{progressLine(w, now, named)}</span>
          <ChevronRight className={cn('size-3 flex-none text-faint transition-transform duration-150 ease-out', open && 'rotate-90')} aria-hidden />
        </button>
        <span className="flex-1" />
        {w.state === 'stalled' && onStop && <Button size="sm" variant="ghost" className="h-6 px-2" onClick={onStop} data-testid="progress-stop">Stop</Button>}
        {w.state === 'stopped' && onRetry && <Button size="sm" variant="outline" className="h-6 px-2" onClick={onRetry} data-testid="progress-retry">Retry</Button>}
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
                    <span className={cn('min-w-0 flex-1 truncate', s.state === 'next' && 'text-muted')}>
                      {s.label}{current && w.count && !summary ? ` (${countWords(w.count)})` : ''}
                    </span>
                    {took != null && <span className="flex-none text-muted tabular-nums">{duration(took)}{current ? ' so far' : ''}</span>}
                  </div>
                  {summary && <p className="m-0 mb-0.5 ml-[22px] text-[12px] text-muted" data-testid="progress-inside">{summary}</p>}
                  {inside.length > 0 && (
                    <ul className="m-0 mb-1 ml-[22px] flex list-none flex-col p-0" data-testid="progress-inside-list">
                      {inside.map((x) => (
                        <li key={x.id} className="flex min-h-5 items-center gap-2 text-[12px]" data-testid="progress-inside-item" data-state={x.state}>
                          <InsideMark state={x.state} />
                          <span className={cn('min-w-0 flex-1 truncate', x.state === 'waiting' && 'text-muted')}>{x.name}</span>
                          <span className="flex-none text-muted tabular-nums">{x.words}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              )
            })}
          </ol>
          {stuck && <p className="m-0 mt-1.5 text-[12px] text-muted" data-testid="progress-why">{stuckWords(w, now)}</p>}
          {w.output.length > 0 && (
            <div className="mt-1.5 border-t border-border pt-1.5">
              <button type="button" onClick={() => setOutput((v) => !v)} aria-expanded={output}
                className="flex cursor-pointer items-center gap-1 text-[12px] text-muted hover:text-text" data-testid="progress-output-toggle">
                <ChevronRight className={cn('size-3 transition-transform duration-150 ease-out', output && 'rotate-90')} aria-hidden />
                Latest output
              </button>
              {output && (
                <pre className="m-0 mt-1 max-h-48 overflow-auto rounded bg-surface-2 px-2 py-1.5 font-mono text-[11px] leading-[1.5] whitespace-pre-wrap text-muted select-text" data-testid="progress-output">
                  {w.output.join('\n')}
                </pre>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function stuckWords(w: Working, now: number): string {
  if (w.state === 'stopped') return 'Flow stopped working on this before it finished. Retry starts it again from this step.'
  const { idle } = timing(w, now)
  return `Nothing new for ${duration(idle)}, but it is still running. It may be working through something long. Stop ends it.`
}

function StepMark({ state, tone }: { state: 'done' | 'current' | 'next'; tone: Working['state'] }) {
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

/** Inside a button that started long work: its step and time left, never a bare spinner. */
export function ButtonProgress({ w }: { w: Working }) {
  const now = useNow(active(w))
  const when = whenWords(w, now)
  return (
    <span className="flex min-w-0 items-center gap-1.5" data-testid="button-progress">
      <span className="tabular-nums">{w.of > 1 ? `${w.step} of ${w.of}` : 'Working'}</span>
      {when && <span className="truncate opacity-70">· {when.replace(/ left$/, '')}</span>}
      <span className="absolute inset-x-0 bottom-0 h-[2px] bg-current/15">
        <span className="block h-full bg-current/70 transition-[width] duration-700 ease-out" style={{ width: `${Math.max(fraction(w, now) * 100, 2)}%` }} />
      </span>
    </span>
  )
}
