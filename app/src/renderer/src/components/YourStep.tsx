// Your step (design.md section 19): a test Flow couldn't finish by itself, inside the Behaviour row it proves
// (2026-12-18; never a panel at the top). See what it needs (the Next panel) opens that row, scrolled to and marked,
// and the browser pane beside the card when the step is done in the app. Users shouldn't have to do anything, so each step leads with why Flow couldn't, in
// one plain line, and the one thing that lets Flow take over (Let Flow do it, Give Flow a test inbox, Give Flow a
// login): Flow then runs the test again. Doing it by hand (It worked / It didn't, `flow test --mark`) is the
// last resort, behind "Or check it yourself" when there is a way to unblock Flow; Walk me through it opens the card's
// chat with the step. What Flow did is one line, its detail behind Details. A test Flow ran and couldn't
// (`untestable`) is a step too, never a dead end: why in one plain
// line, what the test does and where it starts, It worked / It didn't, and Try again for Flow to have another go; its
// full note behind Details. The box never names the AI underneath: Flow is the one doing it.
// Let Flow set it up (2026-12-16, shared/unblock.ts) sits beside the other ways on every step but a judgement: it opens
// the test's own chat, where Flow says what is missing and what it would add or run for this change only, the person
// talks it through, and Go ahead has Flow set it up and test it again. Since 2026-12-17 Flow starts that by
// itself after a pass when what the test lacks is something it can build (SelfSetupRow, status `self_setup`): the step
// says what Flow is doing or built, with Stop, and its chat opens from Open its chat; checking it by hand stays. Once
// set up it stops there (2026-12-19): the step says so and offers Test again, the person's click.
import { ArrowUpRight, Check, ChevronRight, CircleDashed, CircleX, Hand, Loader2, MessageSquare, Play, Sparkles, Square, SquareTerminal } from 'lucide-react'
import { cardSteps, openOf } from '../../../shared/open'
import { pageEntity, pageOf, stepPageKey } from '../../../shared/page'
import { setFocus } from './record/store'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { accessOf, pathEnds, signInWhere, stepGroups, yourSteps, type StepUnblock, type Unblock, type YourStep } from '../../../shared/step'
import type { StepAsks, TaskStatus } from '../../../shared/types'
import { canGoAhead, canSetUp, GO_AHEAD, selfSetupLine, selfSetupWorking, SETUP_FIRST, SETUP_LABEL, setupLine, setupSession, setupState } from '../../../shared/unblock'
import { fileUrl, flow } from '../api'
import { useIntent } from '../intent'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { RowText } from '../ui/row-text'
import { Shot } from '../ui/shot'
import { openInPane } from './BrowserPane'
import { sendTurn, useChatSession } from './Chat'
import { useAskSource, useInlineAsk } from './InlineAsk'
import { IntentLine } from './IntentLine'
import { CopyValue } from './TestLogins'
import { MediaViewer, Recording, type Media, type Zoomed } from './Media'
import { runsOn, useCardEngine } from './Machines'
import { Replay } from './Replay'
import { openTerminal, showTerminal } from './Terminal'

interface Pane {
  layout: string
  covered: boolean
  cycle: () => void
  showCard: () => void
}

/** The card's waiting steps (its test_needs_you stop, and the tests Flow couldn't run that are the person's to try,
 * which an older engine's stop leaves out), and See what it needs: Behaviour, at the row that holds them, the pane
 * beside. A step
 * a test run is on now (Flow took it over) waits for that run. */
export function useYourStep(task: string, s: TaskStatus | null | undefined, pane: Pane) {
  const [at, setAt] = useState(0)
  const stop = s?.needs_you?.find((n) => n.code === 'test_needs_you')
  const run = s?.test?.running ?? null
  const steps = useMemo(() => {
    if (!s) return []
    // Which tests wait on the person: the engine's one list (shared/open.ts cardNeeds), the same the Next panel's
    // sentence and the tab counts read, so Your step never disagrees with them (#84); the ones Open the PR now passed
    // over too, which ask for nothing and stay there to do. An older engine's: its stop, less the tests a run going on
    // tests again.
    const open = openOf(s)
    const ids = open ? cardSteps(open) : null
    const listed = ids ? (ids.length ? yourSteps(s.test, ids) : []) : stop ? yourSteps(s.test, stop.scenarios) : []
    const tried = yourSteps(s.test, null).filter((x) => x.tried && !listed.some((l) => l.id === x.id))
    return [...listed, ...tried].filter((x) => open || !run || (run.only !== null && !run.only.includes(x.id)))
  }, [s, stop, run])
  // One ask per blocker: the steps the same login or inbox holds up, together (status `test.steps`).
  const groups = useMemo(() => stepGroups(steps, s?.test?.steps), [steps, s])
  const show = () => {
    setAt((n) => n + 1)
    // Behaviour opens on the step's line, its detail showing Your step (EvidencePage takes the focus as it shows).
    const key = stepPageKey(pageOf(s), steps.map((x) => x.id))
    if (key) setFocus(task, pageEntity(key))
    // The card in sight first: the pane alone (or its sheet) would hide the step.
    if (pane.covered) return pane.showCard()
    if (pane.layout !== 'closed' || !steps.some((x) => x.inApp)) return
    const start = steps.find((x) => x.start)?.start
    if (start) openInPane(task, start)
    else pane.cycle()
  }
  return { steps, groups, at, show }
}

// The See what it needs each card has handled: a tab opened again later does not scroll and mark it again.
const handled = new Map<string, number>()

export function YourStepPanel({ task, steps, groups, at, onWalk, onRerun, onMarked, className }: {
  task: string
  steps: YourStep[]
  /** The steps folded by what blocks them (shared/step.ts stepGroups): one ask per blocker. Absent or empty: one per step. */
  groups?: YourStep[][]
  /** Bumped by See what it needs: the panel scrolls into view and shows marked. */
  at: number
  /** Walk me through it: the step, in the chat's composer. */
  onWalk: (step: YourStep) => void
  /** Let Flow do it: just those scenarios again (test --only); null while the card cannot test now. */
  onRerun: ((ids: string[]) => Promise<void>) | null
  onMarked: () => void
  className?: string
}) {
  const ref = useRef<HTMLElement>(null)
  const [zoom, setZoom] = useState<Zoomed | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || !at || handled.get(task) === at) return
    handled.set(task, at)
    el.scrollIntoView({ block: 'start', behavior: 'smooth' })
    el.focus({ preventScroll: true })
    el.dataset.focused = 'true'
    const t = setTimeout(() => delete el.dataset.focused, 1600)
    return () => clearTimeout(t)
  }, [at, task])
  if (!steps.length) return null
  return (
    <section ref={ref} tabIndex={-1} aria-label="Your step" data-testid="your-step" data-entity="your-step"
      className={cn('scroll-mt-4 rounded-[10px] border border-needs/50 bg-surface outline-none transition-shadow duration-300 data-[focused=true]:ring-4 data-[focused=true]:ring-needs/25', className)}>
      <header className="flex items-center gap-2 px-4 pt-3 pb-1">
        <Hand className="size-3.5 flex-none text-needs" aria-hidden />
        <h3 className="m-0 text-[13px] font-semibold">Your step</h3>
        <span className="text-[12px] text-muted" data-testid="your-step-lead">
          {steps.every((x) => x.tried)
            ? steps.length === 1 ? 'A test Flow couldn’t run, for you to try.' : `${steps.length} tests Flow couldn’t run, for you to try.`
            : steps.length === 1 ? 'Flow couldn’t finish a test by itself.' : `Flow couldn’t finish ${steps.length} tests by itself.`}
        </span>
      </header>
      <div className="divide-y divide-border/70">
        {/* Every step shows: one with no group of its own (or groups given empty) is a group of one. */}
        {(groups?.length ? groups : steps.map((st) => [st])).map((g) => (g.length === 1
          ? <Step key={g[0].id} task={task} st={g[0]} onZoom={setZoom} onWalk={() => onWalk(g[0])} onRerun={onRerun} onMarked={onMarked} />
          : <StepGroup key={g[0].id} task={task} steps={g} onZoom={setZoom} onWalk={onWalk} onRerun={onRerun} onMarked={onMarked} />))}
      </div>
      {zoom && <MediaViewer zoom={zoom} onClose={() => setZoom(null)} />}
    </section>
  )
}

function Part({ title, children, testid }: { title: string; children: ReactNode; testid?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid={testid}>
      <h4 className="m-0 text-[11px] font-medium tracking-wide text-faint uppercase">{title}</h4>
      {children}
    </div>
  )
}

/** A quiet disclosure: Details, Or check it yourself. */
function Disclose({ open, onToggle, children, testid }: { open: boolean; onToggle: () => void; children: ReactNode; testid: string }) {
  return (
    <button type="button" onClick={onToggle} aria-expanded={open} data-testid={testid}
      className="inline-flex w-fit flex-none cursor-pointer items-center gap-1 rounded-sm text-[12px] text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
      <ChevronRight className={cn('size-3 transition-transform duration-150', open && 'rotate-90')} aria-hidden />
      {children}
    </button>
  )
}

/** The tests set to how the person found them, as the next status shows them: the step goes from Your step at once. */
const marked = (ids: string[], mark: 'pass' | 'fail' | 'skip') => (s: TaskStatus): TaskStatus => {
  // As the engine records it, so the click's result and Flow's own are the same: "can't be proven" is left untested.
  const result = mark === 'skip' ? 'untestable' : mark
  return s.test ? { ...s, test: { ...s.test, scenarios: s.test.scenarios.map((sc) => (ids.includes(sc.id) ? { ...sc, result } : sc)) } } : s
}

/** These tests running again, as the next status shows them once Flow takes them over. */
const testing = (ids: string[]) => (s: TaskStatus): TaskStatus =>
  s.test ? { ...s, test: { ...s.test, running: { only: ids, progress: {} } } } : s

/** Flow's own setup of a test stopped, as the next status shows it. */
const setupStopped = (id: string) => (s: TaskStatus): TaskStatus =>
  s.test ? { ...s, test: { ...s.test, scenarios: s.test.scenarios.map((sc) => (sc.id === id && sc.self_setup ? { ...sc, self_setup: { ...sc.self_setup, state: 'stopped' as const, why: null } } : sc)) } } : s

/** What the person gives with an unblock, beside its kind: a login's value, or what the real check asked for. */
type Given = Pick<StepUnblock, 'kind' | 'value' | 'details'>

/** Hands these tests to Flow (a stand-in allowed, a login given, access to the real service): they show running again
 * at once; a request that waits for the app says so on the row (IntentLine). */
function useUnblock(task: string, unblock: Unblock | null, onRerun: ((ids: string[]) => Promise<void>) | null) {
  const { run } = useIntent(task)
  return (ids: string[], given?: Given) => {
    if (!unblock) return
    if (unblock.kind === 'flow') return void onRerun?.(ids)
    if (!given && unblock.kind !== 'stand-in') return
    run('step.unblock', { case: ids[0], ...(given ?? { kind: 'stand-in' }), ...(ids.length > 1 ? { scenarios: ids.slice(1) } : {}) },
      { target: ids[0], line: true, status: testing(ids) })
  }
}

/**
 * Several tests one blocker holds up (the same login, the same inbox): asked once. Why Flow couldn't check them and
 * the one thing that unblocks them all lead; giving it unblocks every one and Flow runs them again in one pass. Each
 * test follows with its own way to check it by hand.
 */
function StepGroup({ task, steps, onZoom, onWalk, onRerun, onMarked }: {
  task: string
  steps: YourStep[]
  onZoom: (z: Zoomed) => void
  onWalk: (step: YourStep) => void
  onRerun: ((ids: string[]) => Promise<void>) | null
  onMarked: () => void
}) {
  const lead = steps[0]
  const ids = steps.map((x) => x.id)
  const unblock = lead.unblock?.kind === 'flow' && !onRerun ? null : lead.unblock
  const give = useUnblock(task, unblock, onRerun)
  const { forTarget } = useIntent(task)
  return (
    <div className="flex flex-col text-[13px]" data-testid="your-step-group" data-blocker={lead.blocker.kind} data-count={steps.length}>
      <div className="flex flex-col gap-3 px-4 pt-3 pb-2">
        <Part title={`Why Flow couldn’t check ${steps.length} tests`} testid="your-step-group-blocker">
          <p className="m-0 leading-5" data-testid="your-step-group-why">{lead.blocker.why}</p>
        </Part>
        <Part title="The tests it holds up" testid="your-step-group-tests">
          <ul className="m-0 flex list-disc flex-col gap-0.5 pl-4">
            {steps.map((x) => <li key={x.id} data-testid="your-step-group-test" data-id={x.id}><RowText text={x.name} /></li>)}
          </ul>
        </Part>
        {unblock && <UnblockRow task={task} u={unblock} onGo={(v) => give(ids, v)} onWalk={() => onWalk(lead)} setUp={null} />}
        <IntentLine views={forTarget(lead.id)} testid="your-step-error" />
      </div>
      <div className="divide-y divide-border/50 border-l-2 border-border/70 ml-4">
        {steps.map((st) => <Step key={st.id} task={task} st={st} grouped onZoom={onZoom} onWalk={() => onWalk(st)} onRerun={onRerun} onMarked={onMarked} />)}
      </div>
    </div>
  )
}

function Step({ task, st, grouped, onZoom, onWalk, onRerun, onMarked }: {
  task: string
  st: YourStep
  /** One of several tests one blocker holds up: the group says why and how to unblock it, once (StepGroup). */
  grouped?: boolean
  onZoom: (z: Zoomed) => void
  onWalk: () => void
  onRerun: ((ids: string[]) => Promise<void>) | null
  onMarked: () => void
}) {
  const [saw, setSaw] = useState('')
  const [details, setDetails] = useState(false)
  const { run, forTarget } = useIntent(task)
  // A way to unblock Flow puts checking it by hand behind a quiet link; with none, it is the way.
  const unblock = st.unblock?.kind === 'flow' && !onRerun ? null : st.unblock
  // In a group the one way to unblock Flow is the group's: here only checking it by hand, and setting it up.
  const ask = grouped ? null : unblock
  const [manual, setManual] = useState(!unblock)
  const media: Media[] = [...(st.video ? [{ src: fileUrl(task, st.video, st.seen), video: true, caption: st.name }] : []), ...st.shots.map((p) => ({ src: fileUrl(task, p, st.seen), caption: st.name }))]
  const shots = media.filter((m) => !m.video)
  // The step goes from Your step at once, set to how it went; a failure brings it back with its reason and Try again.
  const mark = (result: 'pass' | 'fail' | 'skip') =>
    run('step.mark', { case: st.id, result, ...(saw.trim() ? { saw: saw.trim() } : {}) }, { target: st.id, line: true, status: marked([st.id], result) })
  const give = useUnblock(task, unblock, onRerun)
  return (
    <div className={cn('flex flex-col gap-3 py-3 text-[13px]', grouped ? 'pr-4 pl-3' : 'px-4')} data-testid="your-step-item" data-id={st.id} data-blocker={st.blocker.kind}
      data-grouped={grouped ? 'true' : undefined} data-intent-region="">
      {/* In plain parts (2026-12-15: the box read as the test's log): what Flow wants to know, why it couldn't check
          it, then how to check it and what you should see. */}
      <div className="font-medium" data-testid="your-step-name"><RowText text={st.name} /></div>
      {st.want && (
        <Part title="What Flow wants to know" testid="your-step-want">
          <p className="m-0 leading-5"><RowText text={st.want} /></p>
        </Part>
      )}
      {!grouped && (
        <Part title="Why Flow couldn’t check it" testid="your-step-blocker">
          <p className="m-0 leading-5" data-testid="your-step-why">{st.blocker.why}</p>
        </Part>
      )}
      {st.selfSetup && <SelfSetupRow task={task} st={st} onRerun={onRerun} />}

      {ask && <UnblockRow task={task} u={ask} onGo={(v) => give([st.id], v)} onWalk={onWalk}
        setUp={canSetUp(st) ? <SetupButton task={task} st={st} onDone={onMarked} /> : null} />}
      {/* With no one thing that unblocks Flow here, Let Flow set it up leads, above checking it by hand. */}
      {!ask && canSetUp(st) && (
        <div className="flex flex-wrap items-center gap-1.5" data-testid="your-step-setup-row">
          <SetupButton task={task} st={st} onDone={onMarked} primary={!unblock} />
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 text-[12px] text-muted" data-testid="your-step-summary">{st.summary}</span>
          {(st.did || st.saw || st.done.length > 0 || media.length > 0 || (st.tried && st.note)) && (
            <Disclose open={details} onToggle={() => setDetails((d) => !d)} testid="your-step-details-toggle">Details</Disclose>
          )}
        </div>
        {details && (
          <div className="flex flex-col gap-1 rounded-md bg-surface-2 px-2.5 py-2 text-[12px]" data-testid="your-step-did">
            {/* Why Flow couldn't run it, as Flow wrote it: the line above says it plainly. */}
            {st.tried && st.note && <p className="m-0" data-testid="your-step-note">Why it couldn’t run: <RowText text={st.note} /></p>}
            {st.did && <p className="m-0"><RowText text={st.did} /></p>}
            {st.saw && <p className="m-0 text-muted">It saw: <RowText text={st.saw} /></p>}
            {st.done.length > 0 && (
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                {st.done.map((c, i) => (
                  <li key={i} className="flex min-w-0 items-start gap-2" data-testid="your-step-done" data-result={c.result}>
                    {c.result === 'pass' ? <Check className="mt-[3px] size-3 flex-none text-ready" aria-label="Passed" /> : <CircleX className="mt-[3px] size-3 flex-none text-failed" aria-label="Failed" />}
                    <span className="min-w-0"><RowText text={c.what} /></span>
                  </li>
                ))}
              </ul>
            )}
            {/* Its recording first, ready to play (Media.tsx Recording), then its screenshots, then Replay. */}
            {st.video && <Recording src={fileUrl(task, st.video, st.seen)} label={st.name} className="mt-1 max-w-[480px]" />}
            {shots.length > 0 && (
              <div className="mt-1 flex flex-wrap gap-2">
                {shots.map((m) => <Shot key={m.src} src={m.src} onOpen={() => onZoom({ ...m, items: media })} />)}
              </div>
            )}
            {media.length > 0 && <Replay task={task} scenario={st.id} className="mt-1" />}
          </div>
        )}
      </div>

      {unblock && <Disclose open={manual} onToggle={() => setManual((m) => !m)} testid="your-step-manual-toggle">{grouped ? 'Check this one yourself' : 'Or check it yourself'}</Disclose>}
      {manual && (
        <div className={cn('flex flex-col gap-3', unblock && 'border-l-2 border-border pl-3')} data-testid="your-step-manual">
          <Part title="How to check it" testid="your-step-todo">
            {st.todo && <p className="m-0 leading-5" data-testid="your-step-text"><RowText text={st.todo} /></p>}
            {st.start && <StartAt task={task} path={st.start} />}
            {!st.todo && !st.start && <p className="m-0 leading-5 text-muted" data-testid="your-step-text">Walk through it with Flow to see what to do.</p>}
          </Part>
          {st.open.length > 0 && (
            <Part title="What you should see" testid="your-step-checks">
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                {st.open.map((what, i) => (
                  <li key={i} className="flex min-w-0 items-start gap-2" data-testid="your-step-check">
                    <CircleDashed className="mt-[3px] size-3 flex-none text-faint" aria-hidden />
                    <span className="min-w-0"><RowText text={what} /></span>
                  </li>
                ))}
              </ul>
            </Part>
          )}
          <div className="flex flex-col gap-2">
            <input value={saw} onChange={(e) => setSaw(e.target.value)} aria-label="What you saw" data-testid="your-step-saw"
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.value.trim() && void mark('pass')}
              placeholder="What you saw, or why it can’t be proven, in a line (optional)"
              className="h-8 w-full min-w-0 rounded-md border border-border bg-bg px-2.5 text-[13px] outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60" />
            <div className="flex flex-wrap items-center gap-1.5">
              <Button variant={unblock || canSetUp(st) ? 'outline' : 'default'} size="sm" onClick={() => void mark('pass')} data-testid="your-step-worked" data-intent="step.mark">
                <Check />It worked
              </Button>
              <Button variant="outline" size="sm" onClick={() => void mark('fail')} data-testid="your-step-failed" data-intent="step.mark">
                <CircleX />It didn’t
              </Button>
              {/* Flow tried every way round and the person can't either (a page not reachable until a launch): left
                  untested as their choice, with the line above as why, and not asked again (`flow test --mark ID skip`). */}
              <Button variant="ghost" size="sm" onClick={() => void mark('skip')} data-testid="your-step-skip" data-intent="step.mark"
                title="Leave it untested for now. Flow won’t ask again; the line above, if any, says why.">
                Can’t prove this now
              </Button>
              <span className="flex-1" />
              {/* Flow's other go at a test it couldn't run: just that test again (test --only). */}
              {st.tried && onRerun && (
                <Button variant="ghost" size="sm" onClick={() => void onRerun([st.id])} data-testid="your-step-retry" title="Flow runs this test again">
                  <Play />Try again
                </Button>
              )}
              {!ask && <WalkButton onWalk={onWalk} />}
            </div>
          </div>
        </div>
      )}
      <IntentLine views={forTarget(st.id)} testid="your-step-error" />
    </div>
  )
}

/**
 * Where the step starts, on one line however long its path: Start at and the path, cut in the middle when it does not
 * fit (its start and its last part with the query stay, shared/step.ts pathEnds), the whole path on hover and to
 * screen readers. A click opens it in the pane beside the card; the copy button copies the path.
 */
function StartAt({ task, path }: { task: string; path: string }) {
  const { head, tail } = pathEnds(path)
  const label = `Start at ${path} in the browser pane`
  return (
    <div className="flex min-w-0 items-center gap-1" data-testid="your-step-start-row">
      <button type="button" onClick={() => openInPane(task, path)} title={label} aria-label={label} data-testid="your-step-start"
        className="group inline-flex min-w-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-sm text-[13px] text-text outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
        <span className="flex-none">Start at</span>
        <code className="flex min-w-0 rounded bg-surface-2 px-1 py-px font-mono text-[0.92em] [&>span]:underline-offset-2 group-hover:[&>span]:underline">
          <span className="min-w-0 truncate">{head}</span>
          <span className="max-w-full flex-none truncate">{tail}</span>
        </code>
        <ArrowUpRight className="size-3.5 flex-none text-muted" aria-hidden />
      </button>
      <CopyValue text={path} label="Copy the path" testid="your-step-start-copy" />
    </div>
  )
}

function WalkButton({ onWalk }: { onWalk: () => void }) {
  return (
    <Button variant="ghost" size="sm" onClick={onWalk} data-testid="your-step-walk" title="Go through it in this change’s chat">
      <MessageSquare />Walk me through it
    </Button>
  )
}

const FIELD = 'h-8 w-full min-w-0 rounded-md border border-border bg-bg px-2.5 text-[13px] outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60'

/**
 * What the real check needs, in the order the person does it: sign in on this computer with the service's own command
 * (to copy, or typed ready in this change's terminal: they press Enter, Flow never signs in for them), the names only
 * they know, the secret in a field of its own. Then Flow runs this test again, and nothing else.
 */
function AccessForm({ task, asks, onGive, onLeave }: { task: string; asks: StepAsks; onGive: (g: Given) => void; onLeave: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(asks.details.map((d) => [d.id, d.value ?? ''])))
  const [secret, setSecret] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  const self = useRef<HTMLFormElement>(null)
  useEffect(() => {
    self.current?.querySelector<HTMLElement>('input, button')?.focus()
  }, [])
  const given = accessOf(asks, values, secret)
  const type = async () => {
    setError(null)
    const { info, error: why } = await openTerminal({ kind: 'card', card: task })
    if (!info) return setError(why)
    showTerminal(task, info.id)
    // Typed, never run: signing in is the person's own.
    flow().terminal.input(info.id, asks.sign_in!)
  }
  return (
    <form ref={self} className="flex max-w-[560px] flex-col gap-3 rounded-md border border-border p-3" data-testid="your-step-access" data-intent-region=""
      onKeyDown={(e) => e.key === 'Escape' && onLeave()}
      onSubmit={(e) => {
        e.preventDefault()
        if (given) onGive(given)
        else {
          setMissing(true)
          self.current?.querySelector<HTMLInputElement>('input:placeholder-shown')?.focus()
        }
      }}>
      {asks.sign_in && (
        <Part title={`Sign in on ${signInWhere(runsOn(task))}`} testid="your-step-signin">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <code className="min-w-0 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[12px] break-words" data-testid="your-step-signin-command">{asks.sign_in}</code>
            <CopyValue text={asks.sign_in} label="Copy the command" testid="your-step-signin-copy" />
            <Button type="button" variant="outline" size="sm" onClick={() => void type()} data-testid="your-step-signin-terminal"
              title="Opens this change’s terminal with the command typed; press Enter there to sign in">
              <SquareTerminal />Open in a terminal
            </Button>
          </div>
          {error && <p className="m-0 text-[12px] text-failed" role="alert">{error}</p>}
        </Part>
      )}
      {asks.details.map((d) => (
        <label key={d.id} className="flex flex-col gap-1 text-[12px] text-muted">
          {d.label}
          <input value={values[d.id] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [d.id]: e.target.value }))} placeholder=" " maxLength={200}
            autoComplete="off" spellCheck={false} data-testid="your-step-detail" data-id={d.id} className={cn(FIELD, 'text-text')} />
        </label>
      ))}
      {asks.secret && (
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          {asks.secret}
          <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder=" " autoComplete="off" spellCheck={false}
            data-testid="your-step-secret" className={cn(FIELD, 'text-text')} />
          <span>Kept privately for this change, and never shown.</span>
        </label>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="submit" variant="default" size="sm" data-testid="your-step-access-give" data-intent="step.unblock" title="Flow runs only this test again, for real">
          <Play />{asks.sign_in ? 'I’m signed in, test it again' : 'Test it again'}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onLeave} data-testid="your-step-access-cancel">Cancel</Button>
        {missing && !given && <span className="text-[12px] text-needs" role="status" data-testid="your-step-access-missing">Fill in what it asks for first.</span>}
      </div>
    </form>
  )
}

/** What the person says of a sign-in they did themselves, for a test that only asked for a login in words. */
const SIGNED_IN: StepAsks = { sign_in: '', details: [{ id: 'use', label: 'What Flow should use there: an account, a project' }] }

/** The one thing that lets Flow take over, Let Flow set it up, and Walk me through it. A login opens a field to paste
 * it in first, or to say they signed in where the card runs; access to a service opens what it asks for. */
function UnblockRow({ task, u, onGo, onWalk, setUp }: { task: string; u: Unblock; onGo: (given?: Given) => void; onWalk: () => void; setUp: ReactNode }) {
  const [asking, setAsking] = useState(false)
  const [signedIn, setSignedIn] = useState(false)
  const [value, setValue] = useState('')
  const engine = useCardEngine(task)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (asking) field.current?.focus()
  }, [asking])
  const give = () => value.trim() && onGo({ kind: 'login', value: value.trim() })
  const opens = u.kind === 'login' || u.kind === 'access'
  const form = u.kind === 'access' && asking ? u.asks : u.kind === 'login' && signedIn ? SIGNED_IN : null
  return (
    <div className="flex flex-col gap-2" data-testid="your-step-unblock-row">
      {form && <AccessForm task={task} asks={form} onLeave={() => (setAsking(false), setSignedIn(false))}
        onGive={(g) => onGo(u.kind === 'login' ? { ...g, kind: 'sign-in' } : g)} />}
      <div className="flex flex-wrap items-center gap-1.5">
        {!(opens && asking) && (
          <Button variant="default" size="sm" data-testid="your-step-unblock" data-kind={u.kind} data-intent={opens ? undefined : 'step.unblock'}
            onClick={() => (opens ? setAsking(true) : onGo())}
            title={u.kind === 'login' ? 'Kept privately for this change; Flow then runs the test again'
              : u.kind === 'access' ? 'What the real check needs; Flow then runs only this test again' : 'Flow runs this test again by itself'}>
            <Play />{u.label}
          </Button>
        )}
        {u.kind === 'login' && asking && !signedIn && (
          <>
            <input ref={field} type="password" value={value} onChange={(e) => setValue(e.target.value)} aria-label={u.placeholder}
              onKeyDown={(e) => (e.key === 'Enter' ? give() : e.key === 'Escape' && setAsking(false))} placeholder={u.placeholder} data-testid="your-step-login"
              autoComplete="off" spellCheck={false}
              className="h-7 max-w-[280px] min-w-[160px] flex-1 rounded-md border border-border bg-bg px-2.5 text-xs outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60" />
            <Button variant="default" size="sm" disabled={!value.trim()} title={value.trim() ? undefined : 'Paste the key or login first'} onClick={give} data-testid="your-step-login-give" data-intent="step.unblock">
              Give it to Flow
            </Button>
            {engine.has('signedInStep') && (
              <Button variant="ghost" size="sm" onClick={() => setSignedIn(true)} data-testid="your-step-signed-in"
                title="Flow uses the sign-in you did in the service’s own tool, for this test only">
                I’m signed in on {signInWhere(runsOn(task))}
              </Button>
            )}
          </>
        )}
        {setUp}
        <WalkButton onWalk={onWalk} />
      </div>
      {u.kind === 'login' && asking && !signedIn && <p className="m-0 text-[12px] text-muted">Kept privately for this change. Flow uses it to run the test again, and never shows it.</p>}
    </div>
  )
}

/**
 * Let Flow set it up: opens the test's own chat beside the card (InlineAsk's panel), sending the request the first
 * time so Flow's plan comes at once. While a setup runs, it says so.
 */
function SetupButton({ task, st, onDone, primary }: { task: string; st: YourStep; onDone: () => void; primary?: boolean }) {
  const inline = useInlineAsk()
  const session = setupSession(st.id)
  const key = `step:${st.id}`
  // Read here so the conversation so far is loaded before the click.
  const snap = useChatSession(task, session)
  const state = setupState(snap.lines)
  const show = (from: Element) => inline?.open(from, {
    key, task, quote: { text: st.name, where: 'Your step', about: null, item: null }, suggestions: [],
    source: SETUP_LABEL,
    conversation: { session, label: `${SETUP_LABEL}: ${st.name}`, end: <SetupEnd task={task} id={st.id} onDone={onDone} /> }
  })
  const open = (from: Element) => {
    show(from)
    // Flow's own attempt has its chat already: the person reads it, and never starts a second turn beside it.
    if (snap.loaded && !snap.lines.length && !snap.running && !st.selfSetup) void sendTurn(task, session, SETUP_FIRST)
  }
  // Its chip on the dock reopens it as it is, through this button.
  const button = useAskSource<HTMLButtonElement>(key, show)
  if (!inline) return null
  const working = state.phase === 'planning' || state.phase === 'setting-up' || state.phase === 'testing' || selfSetupWorking(st.selfSetup)
  return (
    <Button ref={button} variant={primary ? 'default' : 'outline'} size="sm" onClick={(e) => open(e.currentTarget)} data-testid="your-step-setup"
      data-phase={state.phase} title="Flow says what it would set up for this change only; you talk it through, and it sets it up and tests it again">
      <Sparkles />{working ? 'Flow is setting it up…' : st.selfSetup || snap.lines.length ? 'Open its chat' : SETUP_LABEL}
    </Button>
  )
}

/**
 * Flow setting the test up by itself, after its pass (status `self_setup`, shared/unblock.ts selfSetupLine): what it is
 * doing or what it built, in a line, and Stop while it works. Once set up, Test again: Flow never runs it again by
 * itself. Its chat opens from the button beside the other ways, and checking it by hand stays below.
 */
function SelfSetupRow({ task, st, onRerun }: { task: string; st: YourStep; onRerun: ((ids: string[]) => Promise<void>) | null }) {
  const { run, forTarget } = useIntent(task)
  const self = st.selfSetup!
  const working = selfSetupWorking(self)
  const line = selfSetupLine(self)
  if (!line) return null
  // Shown stopped at once; the step stays the person's.
  const stop = () => run('chat.stop', { session: setupSession(st.id) }, { target: `setup:${st.id}`, line: true, status: setupStopped(st.id) })
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid="your-step-self-setup" data-state={self.state}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 rounded-md bg-surface-2 px-2.5 py-2">
        {working
          ? <Loader2 className="size-3.5 flex-none animate-spin text-muted motion-reduce:animate-none" aria-hidden />
          : <Sparkles className={cn('size-3.5 flex-none', self.state === 'failed' ? 'text-failed' : 'text-muted')} aria-hidden />}
        <span className="min-w-0 flex-1 text-[12px] leading-5" data-testid="your-step-self-setup-line">{line}</span>
        {working && self.state !== 'queued' && (
          <Button variant="outline" size="sm" onClick={() => void stop()} data-testid="your-step-self-setup-stop" data-intent="chat.stop"
            title="Flow stops setting it up; the test stays yours to do, or to hand to Flow again">
            <Square />Stop
          </Button>
        )}
        {self.state === 'set-up' && onRerun && (
          <Button variant="outline" size="sm" data-testid="your-step-self-setup-retest" title="Flow runs this test again"
            onClick={() => void onRerun([st.id])}>
            <Play />Test again
          </Button>
        )}
      </div>
      <IntentLine views={forTarget(`setup:${st.id}`)} />
    </div>
  )
}

/** Above the chat's box: where the setup stands, Go ahead, and Remember this for the repository. */
function SetupEnd({ task, id, onDone }: { task: string; id: string; onDone: () => void }) {
  const session = setupSession(id)
  const snap = useChatSession(task, session)
  const state = setupState(snap.lines)
  const { run, forTarget } = useIntent(task)
  // Kept shows at once; a failure takes it back, its reason on the line below with Try again.
  const [kept, setKept] = useState(false)
  // A setup that ended changed the test's result: the card reads it again.
  const ended = state.phase === 'tested' || state.phase === 'set-up'
  useEffect(() => {
    if (ended) onDone()
  }, [ended]) // eslint-disable-line react-hooks/exhaustive-deps
  const views = [...forTarget(`setup:${id}`), ...forTarget(`remember:${id}`)]
  const line = kept ? 'Kept for the repository: the next change’s tests start with it.' : setupLine(state)
  if (!line && !canGoAhead(state) && !views.length) return null
  // Go ahead is a turn in the test's chat: sent at once, or queued behind Flow's reply (the chat shows it waiting).
  const goAhead = () => run('go_ahead', { case: id }, { target: `setup:${id}`, line: true, via: () => sendTurn(task, session, GO_AHEAD) })
  const remember = () => {
    setKept(true)
    run('step.remember', { case: id }, { target: `remember:${id}`, line: true, onAnswer: (a) => a.state === 'failed' && setKept(false) })
  }
  return (
    <div className="flex min-h-8 flex-wrap items-center gap-2 pl-3.5" data-testid="setup-end" data-phase={state.phase} data-intent-region="">
      {line && <span className={cn('min-w-0 flex-1 text-[12px]', state.phase === 'failed' || state.phase === 'refused' ? 'text-failed' : 'text-muted')} data-testid="setup-line">{line}</span>}
      {canGoAhead(state) && (
        <Button variant="default" size="sm" data-testid="setup-go" data-intent="go_ahead" title="Flow sets it up for this change only, then tests it again"
          onClick={goAhead}>
          <Play />Go ahead
        </Button>
      )}
      {state.remember && !kept && (
        <Button variant="outline" size="sm" data-testid="setup-remember" data-intent="step.remember"
          title={`${state.remember.summary} (${state.remember.files.join(', ')} in the repository’s stack profile)`}
          onClick={remember}>
          Remember this for the repository
        </Button>
      )}
      <IntentLine views={views} className="basis-full" testid="setup-error" />
    </div>
  )
}
