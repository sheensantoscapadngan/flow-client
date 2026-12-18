// Replay a test in the app (design.md section 41, "In the app"). Beside a browser test's video, wherever the test
// shows: Replay, or "Can't replay this test" with why. Replay plays it again in Flow's browser, in a tab of the pane of
// its own: the page live, with the test's steps beside it (the done ones ticked, the current one marked), the toolbar
// saying where it is, and one control, Pause and take over, after which the page is the person's for good (no Hand
// back, no Continue). Its outcome is said plainly when it ends. Nothing here names a test's id, a port or a host.
import { AlertCircle, Check, ChevronLeft, ChevronRight, Loader2, MonitorPlay, RotateCw } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { couldnt } from '../../../shared/errors'
import {
  CANT_REPLAY, refusalWords, replayControl, replayGoing, replayNote, replayOffer, replayPage, replayPhase, replaySteps, replayWords,
  type ReplayAsk, type ReplayPhase, type ReplayStepState
} from '../../../shared/replay'
import { flow } from '../api'
import { loadReplays, replaysNow, useReplayFollow, useReplays } from '../replay'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { LiveView, openInPane } from './BrowserPane'
import { AddressField, IconButton } from './PaneTabs'

// ------------------------------------------------------------------------------------------------ beside a test

/**
 * A test's Replay, beside its video: nothing when the test has no recording, "Can't replay this test" (why on hover)
 * when its recording was refused, the line why when this machine's Flow can't replay. The press answers at once (its
 * spinner), opens the replay's tab once Flow has it, or says in plain words why it can't now (a test pass is using
 * Flow's browser). While a replay of it plays, it shows that replay instead of starting another.
 */
export function Replay({ task, scenario, className }: { task: string; scenario: string | null | undefined; className?: string }) {
  const view = useReplays(task)
  const offer = replayOffer(view, scenario)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  if (!offer || !scenario) return null
  if (offer.kind === 'cant')
    return (
      <span className={cn('inline-flex items-center gap-1 self-center text-[12px] text-muted', className)} title={`${CANT_REPLAY}: ${offer.why[0].toLowerCase()}${offer.why.slice(1)}`}
        data-testid="replay-cant">
        <MonitorPlay className="size-3.5" aria-hidden />{CANT_REPLAY}
      </span>
    )
  if (offer.kind === 'not-offered')
    return <span className={cn('self-center text-[12px] text-muted', className)} data-testid="replay-not-offered">{offer.why}</span>
  const press = async () => {
    setRefused(null)
    if (offer.playing) return openInPane(task, { kind: 'replay', scenario, name: offer.name, since: null })
    setBusy(true)
    // Its last replay as it is now: the one this press starts is any other.
    await loadReplays(task).catch(() => {})
    const since = replaysNow(task)?.tests[scenario]?.last?.run ?? null
    const r = await flow().replay.start(task, scenario)
    setBusy(false)
    if (!r.ok || !r.value) return setRefused(couldnt('start the replay', r.error))
    const words = refusalWords(r.value)
    if (words) return setRefused(words)
    openInPane(task, { kind: 'replay', scenario, name: offer.name, since })
    void loadReplays(task).catch(() => {})
  }
  return (
    <span className={cn('inline-flex max-w-[260px] flex-col items-start gap-1 self-center', className)}>
      <Button variant="outline" size="sm" loading={busy} onClick={() => void press()} data-testid="replay"
        title="Plays this test again in Flow’s browser, step by step. Pause and take over at any point to use it yourself.">
        {busy ? <Loader2 className="animate-spin" /> : <MonitorPlay />}{offer.playing ? 'Show the replay' : 'Replay'}
      </Button>
      {refused && <span className="text-[12px] text-needs" role="status" data-testid="replay-refused">{refused}</span>}
    </span>
  )
}

// ------------------------------------------------------------------------------------------------ the pane's tab

const STEP_ICON: Record<ReplayStepState, ReactNode> = {
  done: <Check className="size-3.5 text-ready" aria-label="Done" />,
  current: <Loader2 className="size-3.5 animate-spin text-running" aria-label="Playing" />,
  here: <span className="size-2 rounded-full bg-text" aria-label="Where it stopped" />,
  broke: <AlertCircle className="size-3.5 text-failed" aria-label="Couldn’t do it" />,
  todo: <span className="size-1.5 rounded-full bg-faint" aria-hidden />
}

/**
 * The replay's tab: its toolbar (where it is, and its one control), the reason when it couldn't go on, and the page
 * with the steps beside it. `taken`: the person took it over here, which is final; `onTaken` keeps that on the tab.
 * `tools`: the pane's own buttons at the toolbar's end (Fill the window).
 */
export function ReplayTab({ task, ask, taken, onTaken, tools }: {
  task: string
  ask: ReplayAsk
  taken: boolean
  onTaken: () => void
  tools?: ReactNode
}) {
  const view = useReplays(task)
  const [clock, setClock] = useState(() => Date.now())
  const phase = replayPhase(view, ask, clock, taken)
  // Followed every second while it plays (shared/poll.ts, as the card's progress is), and once more when it ends.
  useReplayFollow(task, replayGoing(phase))
  useEffect(() => {
    if (phase.kind !== 'starting') return
    const t = setInterval(() => setClock(Date.now()), 1000)
    return () => clearInterval(t)
  }, [phase.kind])
  const page = usePage(replayPage(view, ask), ask)
  const [pressing, setPressing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [liveTaken, setLiveTaken] = useState(false)
  const [path, setPath] = useState('')
  const control = replayControl(phase)
  const yours = phase.kind === 'yours'

  /** Pause and take over (or Take over, once it ended): the replay stops where it is, and the page is the person's
   * from here, through the pane's take-over (the live view takes it over once this tab is theirs). Final. */
  const takeOver = async () => {
    setPressing(true)
    setError(null)
    const r = await flow().replay.stop(task, true, ask.scenario)
    setPressing(false)
    if (!r.ok) return setError(couldnt('take over', r.error))
    onTaken()
    void loadReplays(task).catch(() => {})
  }
  const go = async (input: string) => {
    const u = await flow().app.go(task, input)
    if (u) void flow().live.navigate(u)
  }

  const words = replayWords(phase, ask.name)
  const note = replayNote(phase)
  const steps = replaySteps(view?.tests[ask.scenario]?.steps ?? [], phase)
  return (
    <>
      <div className="flex h-9 flex-none items-center gap-1 border-b border-border px-2" data-testid="replay-toolbar" data-phase={phase.kind}
        data-why={phase.kind === 'ended' ? phase.why : undefined}>
        <PhaseDot phase={phase} />
        <span className={cn('min-w-0 truncate px-1 text-xs', yours ? 'font-medium text-text' : 'text-text')} title={words} data-testid="replay-words">{words}</span>
        {yours && (
          <>
            <IconButton label="Back" onClick={() => void flow().live.history('back')}><ChevronLeft /></IconButton>
            <IconButton label="Forward" onClick={() => void flow().live.history('forward')}><ChevronRight /></IconButton>
            <IconButton label="Reload" onClick={() => void flow().live.history('reload')}><RotateCw /></IconButton>
            <AddressField path={path} outside={null} readOnly={!liveTaken} onGo={(v) => void go(v)} />
          </>
        )}
        {!yours && <span className="flex-1" />}
        {control && (
          <Button variant={control === 'pause' ? 'default' : 'outline'} size="sm" loading={pressing} onClick={() => void takeOver()}
            data-testid="replay-take-over" title="The replay stops where it is and the page is yours from here. Flow doesn’t take it back.">
            {control === 'pause' ? 'Pause and take over' : 'Take over'}
          </Button>
        )}
        {tools}
      </div>
      {(note || error) && (
        <div className={cn('flex flex-none flex-col gap-0.5 border-b border-border bg-surface-2 px-3 py-1.5 text-xs', error ? 'text-failed' : 'text-text')}
          role="status" data-testid="replay-note">
          <span>{error ?? note!.text}</span>
          {!error && note && (
            <span className="text-muted">
              {note.hint}
              {phase.kind === 'ended' && phase.why === 'setup' && <> <code className="font-mono text-[11px]">flow stack reset</code>, then replay.</>}
            </span>
          )}
        </div>
      )}
      <div className="relative flex min-h-0 flex-1">
        <ol className="m-0 flex w-52 flex-none list-none flex-col gap-0.5 overflow-y-auto border-r border-border bg-surface p-2" data-testid="replay-steps"
          aria-label="The test’s steps">
          {steps.map((s) => (
            <li key={s.n} data-testid="replay-step" data-state={s.state} aria-current={s.state === 'current' ? 'step' : undefined}
              className={cn('flex min-w-0 items-start gap-2 rounded-md px-2 py-1.5 text-[12px]',
                s.state === 'current' && 'bg-running/10 text-text', s.state === 'here' && 'bg-hover text-text', s.state === 'broke' && 'bg-failed/10 text-text',
                s.state === 'todo' && 'text-faint', s.state === 'done' && 'text-muted')}>
              <span className="mt-0.5 inline-flex size-3.5 flex-none items-center justify-center">{STEP_ICON[s.state]}</span>
              <span className="w-4 flex-none text-right tabular-nums">{s.n}.</span>
              <span className="min-w-0 flex-1">{s.name}</span>
            </li>
          ))}
        </ol>
        <div className="relative min-w-0 flex-1 bg-bg">
          {page ? (
            <LiveView key={page} task={task} page={page} kept={yours} taken={liveTaken} onTaken={setLiveTaken} onPath={setPath} base={null}
              driving={phase.kind === 'playing' || phase.kind === 'setting-up'} />
          ) : (
            <div className="absolute inset-0 flex items-start justify-center bg-surface-2 px-4 pt-16" data-testid="replay-waiting">
              <div className="flex max-w-[340px] flex-col items-center gap-1.5 text-center">
                {phase.kind === 'ended' ? (
                  <div className="text-[13px] text-muted">Nothing opened in Flow’s browser.</div>
                ) : (
                  <>
                    <Loader2 className="size-4 animate-spin text-muted" aria-hidden />
                    <div className="text-[13px] font-medium text-text">{phase.kind === 'starting' ? 'Starting the replay' : 'Setting this test up'}</div>
                    <div className="text-xs text-muted">Its data and its sign-in first. The page shows here before its first step.</div>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  )
}

/** The replay's page once known, kept for the tab: after it ends, or once the person closes their turn elsewhere, the
 * view may no longer name it, and the page stays where it was. */
function usePage(page: string | null, ask: ReplayAsk): string | null {
  const key = `${ask.scenario}\n${ask.since}\n${ask.at}`
  const [kept, setKept] = useState<{ key: string; page: string } | null>(null)
  useEffect(() => {
    if (page && (kept?.page !== page || kept.key !== key)) setKept({ key, page })
  }, [page, key, kept])
  return page ?? (kept?.key === key ? kept.page : null)
}

function PhaseDot({ phase }: { phase: ReplayPhase }) {
  if (phase.kind === 'starting' || phase.kind === 'setting-up') return <Loader2 className="size-3.5 flex-none animate-spin text-muted" aria-hidden />
  if (phase.kind === 'playing') return <span className="ml-1 size-1.5 flex-none rounded-full bg-running animate-[pulse_2s_ease-in-out_infinite]" aria-hidden />
  if (phase.kind === 'yours') return <span className="ml-1 size-1.5 flex-none rounded-full bg-ready" aria-hidden />
  if (phase.why === 'done') return <Check className="size-3.5 flex-none text-ready" aria-hidden />
  if (phase.why === 'broke' || phase.why === 'setup') return <AlertCircle className="size-3.5 flex-none text-failed" aria-hidden />
  return <span className="ml-1 size-1.5 flex-none rounded-full bg-faint" aria-hidden />
}
