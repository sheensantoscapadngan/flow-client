// Replay a test in the app (design.md section 41, "In the app"). Wherever a test shows, whatever its kind: Replay, or
// why it can't be replayed, in plain words, with what the person can do about it (Test again, where that records it
// anew; Try again, where Flow couldn't be asked). Never nothing. Replay plays it again in a tab of the pane of its own:
// the page live in Flow's browser, or the terminal its commands run in, with the test's steps beside it (the done ones
// ticked, the current one marked), the toolbar saying where it is, and one control, Pause and take over, after which the
// page or the terminal is the person's for good (no Hand back, no Continue). Its outcome is said plainly when it ends. Nothing here names a test's id, a port or a host.
import { AlertCircle, Check, ChevronLeft, ChevronRight, ListOrdered, Loader2, MonitorPlay, RotateCw } from 'lucide-react'
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { replayRunOf } from '../../../shared/earlier-run'
import { couldnt } from '../../../shared/errors'
import {
  earlierRunLine, leftOutLine, replayControl, replayGoing, replayNote, replayOffer, replayOffers, replayPage, replayPhase, replayPlace, replayPress, replaySteps, replayWords,
  type CantReplay, type ReplayAsk, type ReplayPhase, type ReplayStepState, type ReplayView
} from '../../../shared/replay'
import { waitingLine } from '../../../shared/reasons'
import { replayPane } from '../../../shared/terminal'
import { flow } from '../api'
import { ask as askFlow } from '../ask'
import { useIntent, type IntentView } from '../intent'
import { IntentLine } from './IntentLine'
import { useProof } from './record/Evidence'
import { RetestLink } from './record/Retest'
import { loadReplays, replaysNow, useReplayFollow, useReplayRead, useReplays } from '../replay'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { Column } from '../ui/column'
import { useHidden } from '../ui/stored'
import { LiveView, openInPane } from './BrowserPane'
import { PaneTools } from './PaneTools'
import { AddressField, IconButton } from './PaneTabs'
import { openTerminal, TerminalView, useTerminals } from './Terminal'

// ------------------------------------------------------------------------------------------------ beside a test

/** How many tests' Replay a row's detail shows side by side; with more, the first, and the rest behind a press. */
const REPLAYS_BESIDE = 3

/** The Replay of each of a row's tests, or why it can't be replayed, each reason once (shared/replay.ts replayOffers).
 * Many tests are not a wall of buttons: the first, and "Replay another of its 8 tests" for the rest. */
export function Replays({ task, scenarios, testAgainBeside, label }: { task: string; scenarios: string[]; testAgainBeside?: boolean; label?: string }) {
  const read = useReplayRead(task)
  const [all, setAll] = useState(false)
  const offers = replayOffers(read, scenarios)
  const plays = offers.filter((x) => x.offer.kind === 'replay')
  const folded = !all && plays.length > REPLAYS_BESIDE
  return (
    <>
      {offers.filter((x) => !folded || x.offer.kind !== 'replay' || x === plays[0]).map(({ id, more }) => (
        <Replay key={id} task={task} scenario={id} className="self-auto" label={label} named={offers.length > 1} more={more} testAgainBeside={testAgainBeside} />
      ))}
      {folded && <Button variant="ghost" size="sm" onClick={() => setAll(true)} data-testid="replays-more">{`Replay another of its ${plays.length} tests`}</Button>}
    </>
  )
}

/** Opens a test's replay in a terminal of its own, on the card's machine (main/terminals.ts), and shows its tab at
 * once: Flow plays the test's commands in it. `since`: the test's last replay before this one. */
async function replayInTerminal(task: string, scenario: string, name: string, since: string | null): Promise<string | null> {
  const { info, error } = await openTerminal({ kind: 'replay', card: task, scenario })
  if (!info) return error ?? 'Flow couldn’t open a terminal.'
  openInPane(task, { kind: 'replay', scenario, name, since, term: info.id })
  void loadReplays(task).catch(() => {})
  return null
}

/** A test's Replay as a press: what the test offers, whether the press is under way, and what came of it. One way for
 * the button in a test's detail and the quiet one on its row and its recording. */
function useReplayPress(task: string, scenario: string) {
  const read = useReplayRead(task)
  const offer = replayOffer(read, scenario)
  const plays = replayPress(offer)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { run, forTarget } = useIntent(task)
  const mine = forTarget(`replay:${scenario}`)
  const busy = loading || mine.some((v) => v.phase === 'pending')
  useOpenOnceStarted(task, scenario, plays?.name ?? null, mine, read.view ?? null)
  // The press spins at once. A test's commands play in a terminal the app opens now, which says itself what it waits
  // for; one in a page only is started by Flow, or saved until its browser is free (said under it, with Cancel), or
  // refused with why (with Try again).
  const press = async () => {
    if (!plays || busy) return
    setError(null)
    // The one playing here is shown; one playing in a terminal of the person's own, outside the app, is replaced.
    const term = plays.playing && plays.terminal ? (await flow().terminal.list(replayPane(task))).at(-1)?.id : null
    if (plays.playing && (!plays.terminal || term)) return openInPane(task, { kind: 'replay', scenario, name: plays.name, since: null, term })
    setLoading(true)
    // Its last replay as it is now: the one this press starts is any other.
    await loadReplays(task).catch(() => {})
    const since = replaysNow(task)?.tests[scenario]?.last?.run ?? null
    if (plays.terminal) {
      setError(await replayInTerminal(task, scenario, plays.name, since))
      return setLoading(false)
    }
    setLoading(false)
    const v = run('replay.start', { scenario }, { target: `replay:${scenario}`, line: true, onAnswer: (a) => {
      if (a.state === 'saved') waitingToOpen.set(v.id, { task, scenario, since })
      if (a.state !== 'started' && a.state !== 'done') return
      // Playing: the replay's own tab follows it from here, so the request is over.
      queueMicrotask(() => v.dismiss())
      openInPane(task, { kind: 'replay', scenario, name: plays.name, since })
      void loadReplays(task).catch(() => {})
    } })
  }
  // Taken back (Cancel): nothing opens once the browser is free.
  const said = (
    <>
      <IntentLine views={mine.map((v) => (v.phase === 'saved' ? { ...v, cancel: () => (waitingToOpen.delete(v.id), v.cancel()) } : v))} testid="replay-refused" />
      {error && <span className="text-[12px] text-failed" role="status" data-testid="replay-error">{couldnt('replay this test', error)}</span>}
    </>
  )
  return { read, offer, busy, press, said, waits: mine.some((v) => v.phase === 'saved') }
}

/** The quiet Replay last pressed for each test, in a detail: what came of it is said there and not again by the
 * detail's own Replay. Gone with it, the detail's says it. */
const saysAt = new Map<string, string>()
const sayers = new Set<() => void>()
const useSaysAt = (of: string) => useSyncExternalStore((on) => (sayers.add(on), () => void sayers.delete(on)), () => saysAt.get(of) ?? null)
function setSaysAt(of: string, place: string | null) {
  if (place) saysAt.set(of, place)
  else saysAt.delete(of)
  for (const on of [...sayers]) on()
}

const RUNS = 'Runs this test again in front of you, step by step. Take over at any point to use it yourself.'

const RUNS_EARLIER = 'Runs the steps of that earlier run in front of you. The app may have changed since, so a step that no longer works doesn’t mark the test.'

/**
 * A test's Replay, beside its recording: why it can't be replayed, in words on the page (never only on hover), when it
 * can't, with the fix where there is one (CantReplayLine). The press answers at once (its spinner), opens the replay's
 * tab once Flow has it, or says in plain words why it can't now (a test pass is using Flow's browser). While a replay
 * of it plays, it shows that replay instead of starting another.
 */
export function Replay({ task, scenario, label, named, more, testAgainBeside, className }: {
  task: string
  scenario: string
  /** The press's words ("Replay it" in a row's detail); "Replay" by default. */
  label?: string
  /** One of several tests side by side: the press, and why it can't, each say which test. */
  named?: boolean
  /** How many other tests beside it can't be replayed for the same reason: said once, here. */
  more?: number
  /** Test again for this test is already beside it (a row's detail): a reason it fixes says so, without a second one. */
  testAgainBeside?: boolean
  className?: string
}) {
  const { read, offer, busy, press, said } = useReplayPress(task, scenario)
  const elsewhere = useSaysAt(`${task}:${scenario}`)
  if (offer.kind === 'cant') {
    const line = <CantReplayLine scenario={scenario} cant={offer} named={named} more={more} beside={testAgainBeside} className={className} />
    if (!offer.earlier) return line
    // Its last run left no steps, an earlier one's are still there: why, then that run's own press.
    return (
      <div className="flex w-full min-w-0 flex-col items-start gap-1.5" data-testid="replay-earlier-of">
        {line}
        <Button variant="outline" size="sm" className="ml-[22px]" loading={busy} onClick={() => void press()} data-testid="replay-earlier" data-intent="replay.start" title={RUNS_EARLIER}>
          {busy ? <Loader2 className="animate-spin" /> : <MonitorPlay />}{offer.earlier.playing ? 'Show the replay' : replayRunOf(offer.earlier.at)}
        </Button>
        {!elsewhere && said}
      </div>
    )
  }
  if (offer.kind === 'unread') {
    return (
      <ReplayLine className={className} testid="replay-unread" say="Couldn’t check whether this test can be replayed.">
        <Button variant="link" size="sm" className="ml-1 h-auto flex-none p-0" onClick={read.retry} data-testid="replay-retry">Try again</Button>
      </ReplayLine>
    )
  }
  // Asked for the first time: said only when the answer takes a moment, so a detail that opens doesn't flicker.
  if (offer.kind === 'checking') return <ReplayLine className={cn('animate-[fade-in_200ms_ease-out_400ms_backwards]', className)} testid="replay-checking" say="Checking whether this test can be replayed…" quiet />
  return (
    <span className={cn('inline-flex max-w-[260px] flex-col items-start gap-1 self-center', className)}>
      <Button variant="outline" size="sm" loading={busy} onClick={() => void press()} data-testid="replay" data-intent="replay.start" title={RUNS}>
        {busy ? <Loader2 className="animate-spin" /> : <MonitorPlay />}{offer.playing ? 'Show the replay' : named ? `Replay ${short(offer.name)}` : label ?? 'Replay'}
      </Button>
      {!elsewhere && said}
    </span>
  )
}

/**
 * Replay where a test shows in passing: on a behaviour's row and tile in the list, and on the recording itself. A small
 * press in the place's own type, there only when the test can be replayed: why it can't is said in its detail, not on
 * every row. `scenarios`: the tests it could play, the one that matters first; the first that can be replayed is the
 * one. Two pieces, so each place puts them where they fit: the press, and what came of it (what it waits for, with
 * Cancel; why it didn't start), said where it was pressed. `inDetail`: the test's own Replay is on the same page.
 */
export function useQuietReplay(task: string, scenarios: string[], { inDetail = false, className }: { inDetail?: boolean; className?: string } = {}): { press: ReactNode; said: ReactNode } {
  const place = useId()
  const [pressed, setPressed] = useState<string | null>(null)
  const read = useReplayRead(task)
  const scenario = scenarios.find((id) => replayOffer(read, id).kind === 'replay') ?? ''
  const { offer, busy, press, said, waits } = useReplayPress(task, scenario)
  const of = `${task}:${scenario}`
  const at = useSaysAt(of)
  useEffect(() => () => void (saysAt.get(of) === place && setSaysAt(of, null)), [of, place])
  if (!scenario || offer.kind !== 'replay') return { press: null, said: null }
  const go = () => {
    setPressed(scenario)
    if (inDetail) setSaysAt(of, place)
    void press()
  }
  return {
    press: (
      <button type="button" onClick={(e) => (e.stopPropagation(), go())} aria-busy={busy || undefined} data-testid="replay-quiet" data-scenario={scenario} data-intent="replay.start"
        aria-label={`${offer.playing ? 'Show the replay' : 'Replay'}: ${offer.name}`} title={offer.playing ? 'Playing now. Show it.' : RUNS} className={cn(QUIET, className)}>
        {/* While it plays, the detail's own button says so in words; on its recording the mark alone does. */}
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : <MonitorPlay className={cn(offer.playing && 'text-running')} aria-hidden />}
        {waits ? 'Waiting its turn' : !offer.playing ? 'Replay' : inDetail ? null : 'Show the replay'}
      </button>
    ),
    said: pressed === scenario && (!inDetail || at === place) ? said : null
  }
}

const QUIET = 'inline-flex flex-none cursor-pointer items-center gap-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3'

/** The quiet Replay on a row's picture, in its top corner (a terminal's bar, so it covers no words): beside the row's
 * own button, never inside it, so each is one press of its own and a click anywhere else still opens the row. `at`
 * places the picture's box over the picture; `under`, what came of the press, below the row. */
export function PictureReplay({ task, scenarios, at, under }: { task: string; scenarios: string[]; at: string; under: string }) {
  const { press, said } = useQuietReplay(task, scenarios, {
    className: 'pointer-events-auto h-[22px] rounded-md border border-border bg-surface px-1.5 text-[11px] text-muted transition-colors duration-150 hover:border-border-strong hover:text-text'
  })
  if (!press) return null
  return (
    <>
      <span className={cn('pointer-events-none absolute flex aspect-[16/10] items-start justify-end p-1', at)}>{press}</span>
      {said && <div className={under}>{said}</div>}
    </>
  )
}

/** The quiet Replay at the end of a line of text. */
export function LineReplay({ task, scenarios, inDetail, className }: { task: string; scenarios: string[]; inDetail?: boolean; className?: string }) {
  const { press, said } = useQuietReplay(task, scenarios, { inDetail, className: 'h-6 rounded-md px-1.5 text-[12px] text-muted hover:bg-hover hover:text-text' })
  if (!press) return null
  return <span className={cn('inline-flex flex-none flex-col items-end gap-1', className)}>{press}{said}</span>
}

/** A test's name cut to fit a button. */
const short = (name: string) => (name.length > 36 ? `${name.slice(0, 35).trimEnd()}…` : name)

/** A line where Replay would be. */
function ReplayLine({ say, then, quiet, children, testid, code, className }: { say: ReactNode; then?: string | null; quiet?: boolean; children?: ReactNode; testid: string; code?: string | null; className?: string }) {
  return (
    <div className={cn('flex w-full min-w-0 items-start gap-2 text-[12px]', className)} data-testid={testid} data-reason={code ?? undefined}>
      <MonitorPlay className="mt-0.5 size-3.5 flex-none text-muted" aria-hidden />
      <div className="flex min-w-0 flex-col">
        <span className={quiet ? 'text-muted' : 'text-text'} data-testid={`${testid}-why`}>{say}</span>
        {then && <span className="text-muted" data-testid={`${testid}-then`}>{then}</span>}
      </div>
      {children}
    </div>
  )
}

/**
 * Why a test can't be replayed, said where Replay would be (shared/replay.ts CANT_REPLAY, from the engine's reason
 * code): what it is, then what the person can do. Where that is Test again (it records the test anew), the button is
 * here, or already beside it (`beside`); on a card that can't test any more, the line says only why. A reason with no
 * fix says so plainly.
 */
function CantReplayLine({ scenario, cant, named, more = 0, beside, className }: {
  scenario: string
  cant: CantReplay & { name: string | null }
  named?: boolean
  more?: number
  beside?: boolean
  className?: string
}) {
  const retest = useProof()?.setup.retest ?? null
  const fixable = cant.fix === 'test-again' && (beside || retest)
  const then = cant.fix !== 'test-again' || fixable ? cant.then : null
  return (
    <ReplayLine className={className} testid="replay-cant" code={cant.code}
      say={`${named && cant.name ? `${short(cant.name)}: ` : ''}${cant.say}${more ? ` The same goes for ${more === 1 ? 'the other test' : `${more} other tests`} here.` : ''}`} then={then}>
      {fixable && !beside && retest && <RetestLink retest={retest} ids={[scenario]} strong className="ml-1 flex-none" />}
    </ReplayLine>
  )
}

/** The replays this window saved while Flow's browser was busy (their request's id), each with the replay before it:
 * one opens its tab once, wherever its test shows, as the press asked. */
const waitingToOpen = new Map<string, { task: string; scenario: string; since: string | null }>()

/** A replay saved while Flow's browser was busy opens its tab once it plays: its replays are followed every second
 * while it waits. Kept here, not on the saved request: the request is over as soon as Flow lists it running, which
 * can be before its replay is read. One taken back (Cancel) plays nothing and opens nothing. */
function useOpenOnceStarted(task: string, scenario: string | null | undefined, name: string | null, mine: IntentView[], view: ReplayView | null) {
  const waiting = [...waitingToOpen].find(([, w]) => w.task === task && w.scenario === scenario) ?? null
  useReplayFollow(task, Boolean(waiting))
  const id = waiting?.[0] ?? null
  const since = waiting?.[1].since ?? null
  // Playing, or already over by the time it is read (a short replay ends between two reads): a replay newer than the
  // one before the press is this one, and its tab says how it went.
  const last = scenario ? view?.tests[scenario]?.last ?? null : null
  const started = Boolean(scenario && ((view?.now?.state === 'playing' && view.now.scenario === scenario) || (last && last.run !== since)))
  const over = mine.some((v) => v.id === id && (v.phase === 'failed' || v.phase === 'not_needed'))
  useEffect(() => {
    if (id && over) waitingToOpen.delete(id)
    // Once, wherever the test shows: the first of its rows to see it started opens it.
    if (!id || over || !started || !scenario || !name || !waitingToOpen.delete(id)) return
    mine.find((v) => v.id === id)?.dismiss()
    openInPane(task, { kind: 'replay', scenario, name, since })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per saved request (its views are new each render)
  }, [task, scenario, name, id, started, over])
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
 * The replay's tab: its toolbar (where it is, and its one control), the reason when it couldn't go on, and the page or
 * the terminal it plays in, with the steps beside it. A test's commands run in a terminal of the tab's own (`ask.term`),
 * which nothing typed reaches until it is taken over; a test with both shows the one its step is in, and both once it is
 * the person's. `taken`: the person took it over here, which is final; `onTaken` keeps that on the tab. `onCancel`: a
 * replay waiting its turn is called off (the tab closes). The steps are as wide as the person drags them, or hidden from
 * the toolbar, and stay so for every replay: the page or the terminal takes the room.
 */
export function ReplayTab({ task, ask, taken, onTaken, onCancel }: {
  task: string
  ask: ReplayAsk
  taken: boolean
  onTaken: () => void
  onCancel: () => void
}) {
  const view = useReplays(task)
  const [clock, setClock] = useState(() => Date.now())
  const terminals = useTerminals(replayPane(task))
  const info = ask.term ? terminals.list.find((t) => t.id === ask.term) ?? null : null
  const term = ask.term && (info || terminals.loaded)
    ? { gone: !info || info.state === 'ended' || info.state === 'failed', error: info?.error ?? null } : null
  const phase = replayPhase(view, ask, clock, taken, term)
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
  const test = view?.tests[ask.scenario] ?? null
  const control = replayControl(phase)
  const yours = phase.kind === 'yours'
  // Once nothing plays, a test with both lets the person look at either.
  const place = ask.term ? replayPlace(test, phase) : 'page'
  const [picked, setPicked] = useState<'page' | 'terminal' | null>(null)
  const both = Boolean(ask.term && page && !replayGoing(phase))
  const show = both && picked ? picked : place
  const [stepsHidden, toggleSteps] = useHidden('flow.replay.steps.hidden')
  const keyboard = useRef(false)
  keyboard.current = yours && show === 'terminal'

  /** Pause and take over (or Take over, once it ended): the replay stops where it is, and the page or the terminal is
   * the person's from here (the live view takes the page over once this tab is theirs). Final. */
  const takeOver = async () => {
    setPressing(true)
    setError(null)
    const r = await askFlow(task, 'replay.stop', { take_over: true, scenario: ask.scenario })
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
  const step = / · step \d+ of \d+$/.exec(words)?.[0] ?? ''
  const note = replayNote(phase, show, Boolean(test?.last?.earlier))
  const steps = replaySteps(test?.steps ?? [], phase, test?.commands)
  const left = leftOutLine(test) ?? earlierRunLine(test)
  const waiting = phase.kind === 'starting' || phase.kind === 'setting-up'
  return (
    <>
      <div className="@container/replay flex h-9 flex-none items-center gap-1 border-b border-border px-2" data-testid="replay-toolbar" data-phase={phase.kind}
        data-why={phase.kind === 'ended' ? phase.why : undefined}>
        {/* First, over the list it hides: at the other end it would slide under the pointer as Take over goes. */}
        {steps.length > 0 && <StepsToggle hidden={stepsHidden} onClick={toggleSteps} />}
        <PhaseDot phase={phase} />
        {/* The test's name gives way in a narrow pane, never the step it is on. */}
        <span className={cn('flex min-w-0 px-1 text-xs whitespace-pre text-text', yours && 'font-medium')} title={words} data-testid="replay-words">
          <span className="truncate">{words.slice(0, words.length - step.length)}</span>
          {step && <span className="flex-none">{step}</span>}
        </span>
        {both && <PlacePicker show={show} onPick={setPicked} />}
        {yours && show === 'page' && (
          <>
            <IconButton label="Back" onClick={() => void flow().live.history('back')}><ChevronLeft /></IconButton>
            <IconButton label="Forward" onClick={() => void flow().live.history('forward')}><ChevronRight /></IconButton>
            <IconButton label="Reload" onClick={() => void flow().live.history('reload')}><RotateCw /></IconButton>
            <AddressField path={path} outside={null} readOnly={!liveTaken} onGo={(v) => void go(v)} />
          </>
        )}
        {!(yours && show === 'page') && <span className="flex-1" />}
        {control && (
          <Button variant={control === 'pause' ? 'default' : 'outline'} size="sm" loading={pressing} onClick={() => !pressing && void takeOver()} data-intent="replay.stop"
            data-testid="replay-take-over" title={`The replay stops where it is and the ${show} is yours from here. Flow doesn’t take it back.`}>
            {control === 'pause' ? 'Pause and take over' : 'Take over'}
          </Button>
        )}
        <PaneTools />
      </div>
      {(note || error) && (
        <div className={cn('flex flex-none flex-col gap-0.5 border-b border-border bg-surface-2 px-3 py-1.5 text-xs', error ? 'text-failed' : 'text-text')}
          role="status" data-testid="replay-note">
          <span>{error ?? note!.text}</span>
          {!error && note && (
            <span className="text-muted">{note.hint}</span>
          )}
        </div>
      )}
      {left && <div className="flex-none border-b border-border bg-surface-2 px-3 py-1.5 text-xs text-muted" data-testid="replay-left-out">{left}</div>}
      <div className="relative flex min-h-0 flex-1">
        {/* A test that only looked at a page has no steps: its page has the whole tab. */}
        {steps.length > 0 && !stepsHidden && (
          <Column id="replay-steps" label="Resize the steps" className="flex flex-col border-r border-border bg-surface">
          <ol className="m-0 flex min-h-0 flex-1 list-none flex-col gap-0.5 overflow-y-auto p-2" data-testid="replay-steps" aria-label="The test’s steps">
            {steps.map((s) => (
              <li key={s.n} data-testid="replay-step" data-state={s.state} aria-current={s.state === 'current' ? 'step' : undefined}
                className={cn('flex min-w-0 items-start gap-2 rounded-md px-2 py-1.5 text-[12px]',
                  s.state === 'current' && 'bg-running/10 text-text', s.state === 'here' && 'bg-hover text-text', s.state === 'broke' && 'bg-failed/10 text-text',
                  s.state === 'todo' && 'text-faint', s.state === 'done' && 'text-muted')}>
                <span className="mt-0.5 inline-flex size-3.5 flex-none items-center justify-center">{STEP_ICON[s.state]}</span>
                <span className="w-4 flex-none text-right tabular-nums">{s.n}.</span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="[overflow-wrap:anywhere]">{s.name}</span>
                  {s.command && <code className="line-clamp-2 font-mono text-[11px] text-faint [overflow-wrap:anywhere]" title={s.command} data-testid="replay-command">{s.command}</code>}
                </span>
              </li>
            ))}
          </ol>
          </Column>
        )}
        <div className="relative min-w-0 flex-1 bg-bg" data-testid="replay-place" data-show={show}>
          {ask.term && info && <TerminalView key={ask.term} id={ask.term} visible={show === 'terminal'} keyboard={keyboard} replay={{ locked: !yours }} />}
          {show === 'page' && page && (
            <LiveView key={page} task={task} page={page} kept={yours} taken={liveTaken} onTaken={setLiveTaken} onPath={setPath} base={null}
              driving={phase.kind === 'playing' || phase.kind === 'setting-up'} />
          )}
          {(show === 'page' ? !page : waiting) && (
            <div className="absolute inset-0 flex items-start justify-center bg-surface-2 px-4 pt-16" data-testid="replay-waiting">
              <div className="flex max-w-[340px] flex-col items-center gap-1.5 text-center">
                {waiting ? <Before phase={phase} terminal={show === 'terminal'} onCancel={onCancel} /> : (
                  <div className="text-[13px] text-muted">Nothing opened in Flow’s browser.</div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  )
}

/** Hides the test's steps, so the page or the terminal has the whole tab, or shows them again; the toolbar says which
 * step it is on either way. In words where they fit, else its icon with the same words on it. */
function StepsToggle({ hidden, onClick }: { hidden: boolean; onClick: () => void }) {
  const label = hidden ? 'Show steps' : 'Hide steps'
  return (
    <Button variant="ghost" size="sm" onClick={onClick} title={label} aria-label={label} aria-expanded={!hidden} data-testid="replay-steps-toggle" className="flex-none">
      <ListOrdered strokeWidth={1.75} /><span className="@max-[540px]/replay:hidden">{label}</span>
    </Button>
  )
}

/** What goes on before a replay's first step: it waits its turn (with Cancel), its app starts, or it is set up. */
function Before({ phase, terminal, onCancel }: { phase: ReplayPhase; terminal: boolean; onCancel: () => void }) {
  const waits = phase.kind === 'setting-up' ? phase.waits : null
  const app = phase.kind === 'setting-up' && phase.app
  const first = terminal ? 'Its first command shows here.' : 'The page shows here before its first step.'
  return (
    <>
      <Loader2 className="size-4 animate-spin text-muted" aria-hidden />
      <div className="text-[13px] font-medium text-text" data-testid="replay-before">
        {waits ? waitingLine(waits) : phase.kind === 'starting' ? 'Starting the replay' : app ? 'Starting the app' : 'Setting this test up'}
      </div>
      <div className="text-xs text-muted">
        {waits ? 'The replay starts by itself after that.'
          : app ? 'It wasn’t running, so Flow starts it first, which can take a few minutes. Then its data and sign-in.'
            : terminal ? `Anything it needs first. ${first}` : `Its data and its sign-in first. ${first}`}
      </div>
      {waits && <Button variant="outline" size="sm" className="mt-1.5" onClick={onCancel} data-testid="replay-cancel">Cancel</Button>}
    </>
  )
}

/** Which of the two a replay with a page and commands shows, once nothing plays. */
function PlacePicker({ show, onPick }: { show: 'page' | 'terminal'; onPick: (p: 'page' | 'terminal') => void }) {
  return (
    <span className="ml-1 inline-flex flex-none gap-0.5 rounded-md bg-surface-2 p-0.5" role="group" aria-label="What shows" data-testid="replay-places">
      {(['page', 'terminal'] as const).map((p) => (
        <button key={p} type="button" aria-pressed={show === p} onClick={() => onPick(p)} data-testid={`replay-show-${p}`}
          className={cn('h-6 rounded px-2 text-[12px]', show === p ? 'bg-bg text-text shadow-sm' : 'text-muted hover:text-text')}>
          {p === 'page' ? 'Page' : 'Terminal'}
        </button>
      ))}
    </span>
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
