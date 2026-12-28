// Try it (design.md section 26): one obvious, labelled button in the header of a change or a review, and ⌘T and ⌘K's
// "Try it", which open what fits the software beside the page. A web UI opens in the browser pane (BrowserPane.tsx);
// anything else opens this pane in its place: a terminal in the worktree for a CLI, with commands to try from the
// profile and the plan; the run log and a way to send it something for a service or an agent; the output and the
// mock cluster's resources for a job.
//
// The terminal is the simplest robust one: each command runs on its own in the change's worktree through the person's
// login shell (POST /api/tasks/<id>/try), its output streamed here, with Stop. It works the same on another machine,
// since it is the engine that runs it. It has no TTY and sends no input: a program that asks a question sees the end
// of its input, and full-screen programs (an editor, a pager) are not for this pane.
import { CornerDownLeft, Play, Square, SquareTerminal } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { testRuns, SOFTWARE_KINDS, toggleDot, type AppState, type PaneLayout, type SoftwareKind } from '../../../shared/browser'
import { heldNow, paneControl, startsOnTry, toTryLine, TRY_TITLE, tryButton, trySuggestions, type TryAsk, type TryHeld } from '../../../shared/tryit'
import { queuedCommandLine } from '../../../shared/waiting'
import type { TaskStatus } from '../../../shared/types'
import { plainError } from '../../../shared/errors'
import { flow } from '../api'
import { ask as askFlow } from '../ask'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { MocksDrawer, useMocks } from './Mocks'
import { BrowserToggle, openInPane, type useAppState } from './BrowserPane'
import { PaneTools } from './PaneTools'
import { ButtonProgress } from './Progress'
import { NoStack } from './StackSetup'
import { mockTitle, countText } from '../../../shared/mocks'
import { mod, otherMod } from '../os'

/** Try it: the pane opens beside the page, and the software starts when it should (not a CLI's: its terminal runs it).
 * No path: the pane shows the app from its start. */
export function tryIt(task: string) {
  openInPane(task, '')
}

/**
 * The top bar's one control for the pane (shared/tryit.ts paneControl). Try it on every card that has not ended:
 * "Try it", then its state in a word (Running, Starting with how far along, Not set up, Flow is testing; Not built yet
 * or Not allowed yet while something is still missing, `held`). It is never hidden or disabled for that: closed, it
 * starts the software when it should and opens the pane, or opens it to say why there is nothing to try yet and how
 * to go on; open, it is pressed and closes it. On a card that has ended, a quiet Browser toggle while the pane still has a use
 * (it is open, or Claude's browser is testing in it), or nothing. ⌘T anywhere on the page, ⌘B too (it opened and
 * closed the pane before there was one button), and ⌘K (a `data-palette` button).
 */
export function TryItButton({ task, app, status, pane, live, held = null }: {
  task: string
  app: ReturnType<typeof useAppState>
  status: TaskStatus | null
  pane: { layout: PaneLayout; toggle: () => void }
  /** The card has not ended. */
  live: boolean
  /** Why there is nothing to try yet (shared/tryit.ts tryHeld); the pane says it in full (BrowserPane's `held`). */
  held?: TryHeld | null
}) {
  const open = pane.layout !== 'closed'
  const testing = testRuns(status) && app.app?.state === 'running'
  const control = paneControl(live, open, testing)
  // Closed, with something to try: the pane opens and starts it. With nothing to try yet, it opens to say why.
  const click = control === 'try' && !open && !heldNow(held, app.app) ? () => tryIt(task) : pane.toggle
  // ⌘T and ⌘B do what the button on screen does. Opening or closing the pane mounts a new button (BrowserSplit wraps
  // the card only while the pane is open), so the keys are taken and handed over in the commit that swaps them, not
  // in a passive effect: React may run those well after the commit, and until then the old button's listener answered
  // with the old button's action (⌘B on an open pane opened it again).
  const latest = useRef(click)
  useLayoutEffect(() => {
    latest.current = click
  })
  useLayoutEffect(() => {
    if (!control) return
    const key = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase()
      if (mod(e) && !e.shiftKey && !e.altKey && !otherMod(e) && (k === 't' || k === 'b')) {
        e.preventDefault()
        latest.current()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [control])
  if (control === 'browser') return <BrowserToggle layout={pane.layout} onClick={pane.toggle} dot={toggleDot(app.app?.state ?? null, testing)} />
  if (control !== 'try') return null
  const b = tryButton(app.app, testing, held)
  const working = b.state === 'starting' && app.busy?.working ? app.busy.working : null
  const close = `Close the ${TRY_TITLE[app.app?.kind ?? 'web'].toLowerCase()}`
  const dot = b.state === 'running' ? 'bg-ready' : b.state === 'failed' ? 'bg-failed'
    : b.state === 'starting' || b.state === 'testing' ? 'bg-running animate-[pulse_2s_ease-in-out_infinite]' : null
  return (
    <Button variant="outline" size="sm" onClick={click} data-testid="try-it-header" data-state={b.state} aria-pressed={open}
      data-palette={open ? close : 'Try it'} kbd="⌘T" title={open ? close : 'Open it beside the page'}
      className={cn(working && 'relative overflow-hidden', open && 'border-border-strong bg-surface-2 hover:bg-surface-2')}>
      <Play strokeWidth={1.75} />Try it
      {b.words && (
        <span className="inline-flex items-center gap-1 font-normal text-muted" data-testid="try-it-state">
          <span aria-hidden>·</span>
          {dot && <span className={cn('size-1.5 rounded-full', dot)} aria-hidden />}
          {b.words}
        </span>
      )}
      {working && <ButtonProgress w={working} />}
    </Button>
  )
}

/** Whether the pane for this app is Try it's own (anything but a web UI). */
export const ownPane = (app: AppState | null) => Boolean(app && app.kind !== 'web' && SOFTWARE_KINDS.includes(app.kind))
export { startsOnTry }

// ------------------------------------------------------------------------------------------------ runs, kept per card

interface Run {
  id: number
  command: string
  lines: string[]
  code: number | null
  stopped: boolean
  error: string | null
}

/** A command typed while another runs: it runs next, in order (never refused: the box stays open). */
interface Queued {
  id: number
  command: string
}

interface Store {
  runs: Run[]
  running: boolean
  queue: Queued[]
  log: Run | null
  logRunning: boolean
  listeners: Set<() => void>
  snap: { runs: Run[]; running: boolean; queue: Queued[]; log: Run | null; logRunning: boolean }
}

// What was run stays when the pane closes or the page changes, as a terminal's scrollback does.
const stores = new Map<string, Store>()
let runIds = 1
const MAX_LINES = 2000

function storeOf(task: string): Store {
  let s = stores.get(task)
  if (!s) {
    s = { runs: [], running: false, queue: [], log: null, logRunning: false, listeners: new Set(), snap: { runs: [], running: false, queue: [], log: null, logRunning: false } }
    stores.set(task, s)
  }
  return s
}

function emit(s: Store) {
  s.snap = { runs: s.runs, running: s.running, queue: s.queue, log: s.log, logRunning: s.logRunning }
  for (const l of s.listeners) l()
}

function useStore(task: string) {
  const s = storeOf(task)
  return useSyncExternalStore((cb) => (s.listeners.add(cb), () => s.listeners.delete(cb)), () => s.snap)
}

/** Takes back a command waiting to run. */
function unqueue(task: string, id: number) {
  const s = storeOf(task)
  s.queue = s.queue.filter((q) => q.id !== id)
  emit(s)
}

/** Runs a command, or follows the log, streaming its lines into the card's store. A command asked for while another
 * runs waits its turn, shown under the output with Cancel, and runs when that one ends. */
async function run(task: string, ask: TryAsk) {
  const s = storeOf(task)
  const log = 'log' in ask
  if (log && s.logRunning) return
  if (!log && s.running) {
    s.queue = [...s.queue, { id: runIds++, command: ask.command }]
    emit(s)
    return
  }
  const r: Run = { id: runIds++, command: log ? 'flow stack logs --follow' : ask.command, lines: [], code: null, stopped: false, error: null }
  const update = (patch: Partial<Run>) => {
    const next = { ...(log ? s.log! : s.runs.find((x) => x.id === r.id)!), ...patch }
    if (log) s.log = next
    else s.runs = s.runs.map((x) => (x.id === r.id ? next : x))
    emit(s)
  }
  if (log) (s.log = r), (s.logRunning = true)
  else (s.runs = [...s.runs.slice(-49), r]), (s.running = true)
  emit(s)
  let pending: string[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  const flush = () => {
    timer = null
    const cur = log ? s.log! : s.runs.find((x) => x.id === r.id)
    if (cur && pending.length) update({ lines: [...cur.lines, ...pending].slice(-MAX_LINES) })
    pending = []
  }
  const res = await flow().tryRun(task, ask, (l) => {
    const t = toTryLine(l)
    if (!t) return
    if (t.event === 'output') {
      pending.push(t.text)
      timer ??= setTimeout(flush, 50)
    } else if (t.event === 'exit') {
      flush()
      update({ code: t.code, stopped: t.stopped })
    }
  })
  if (timer) clearTimeout(timer)
  flush()
  if (log) s.logRunning = false
  else s.running = false
  if (!res.ok) update({ error: res.error ? plainError(res.error) : 'Flow did not answer.' })
  else emit(s)
  const next = log ? undefined : s.queue[0]
  if (next) {
    s.queue = s.queue.slice(1)
    void run(task, { command: next.command })
  }
}

// ------------------------------------------------------------------------------------------------ the pane

/** Try it's pane for anything but a web UI: what fits the kind, under a toolbar that names it. */
export function TryPane({ task, status, app: appState, held, notice = null }: {
  task: string
  status: TaskStatus | null
  app: ReturnType<typeof useAppState>
  /** Why there is nothing to try yet, in place of the terminal or the log (BrowserPane's `held`, while it shows). */
  held?: ReactNode
  /** One row under the toolbar (BrowserPane's `notice`): the tests the card owes, with Run the tests. */
  notice?: ReactNode
}) {
  const { app } = appState
  const kind: SoftwareKind = app?.kind ?? 'cli'
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col border-l border-border bg-surface" data-testid="try-pane" data-kind={kind}>
      <div className="flex h-9 flex-none items-center gap-2 border-b border-border px-3" data-testid="try-toolbar">
        <SquareTerminal className="size-3.5 text-muted" strokeWidth={1.75} />
        <span className="min-w-0 truncate text-xs font-medium text-text">{TRY_TITLE[kind]}</span>
        <span className="flex-1" />
        {startsOnTry(kind) && !held && <SoftwareState app={appState} />}
        <PaneTools />
      </div>
      {!held && notice}
      {held ? (
        <div className="flex min-h-0 flex-1 items-start justify-center overflow-y-auto bg-bg px-4 pt-16">{held}</div>
      ) : app?.state === 'no_setup' ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6"><NoStack task={task} onReady={() => void appState.act('start')} /></div>
      ) : kind === 'cli' ? (
        <Terminal task={task} suggestions={trySuggestions(status?.plan?.scenarios as { how?: string | null }[] | undefined, app?.tryCommands ?? [])}
          hint="Each command runs in this change's folder. Programs that ask for input get none." />
      ) : kind === 'job' ? (
        <JobView task={task} app={appState} />
      ) : (
        <ServiceView task={task} app={appState} suggestions={app?.tryCommands ?? []} />
      )}
    </div>
  )
}

/** The software's state for a service, an agent or a job: Running with Stop, Starting, or Start. */
function SoftwareState({ app }: { app: ReturnType<typeof useAppState> }) {
  const state = app.app?.state
  if (state === 'running')
    return (
      <span className="inline-flex items-center gap-2 text-xs text-muted">
        <span className="size-1.5 rounded-full bg-ready" aria-hidden />Running
        <Button variant="ghost" size="sm" onClick={() => void app.act('stop')} data-testid="try-stop-app">Stop</Button>
      </span>
    )
  if (state === 'starting') return <span className="text-xs text-muted" data-testid="try-starting">Starting…</span>
  if (state === 'no_setup' || state === 'busy') return null
  return <Button variant="outline" size="sm" onClick={() => void app.act('start')} data-testid="try-start-app"><Play />Start</Button>
}

/** A command's output as a terminal shows it: the prompt and command, then its lines, then how it ended. */
function RunBlock({ r, prompt = true }: { r: { command: string; lines: string[]; code: number | null; stopped: boolean; error: string | null }; prompt?: boolean }) {
  return (
    <div className="flex flex-col" data-testid="try-run" data-code={r.code ?? undefined}>
      {prompt && <div className="text-text"><span className="text-muted select-none">$ </span>{r.command}</div>}
      {r.lines.map((l, i) => <div key={i} className="whitespace-pre-wrap break-words text-muted">{l || ' '}</div>)}
      {r.error && <div className="text-failed" data-testid="try-error">{r.error}</div>}
      {r.code != null && (r.stopped || r.code !== 0) && (
        <div className={cn('select-none', r.stopped ? 'text-muted' : 'text-failed')} data-testid="try-exit">
          {r.stopped ? 'Stopped' : `Exited with code ${r.code}`}
        </div>
      )}
    </div>
  )
}

/** Keeps a scrolled-to-bottom view at the bottom as lines come in. */
function useFollow(dep: unknown) {
  const ref = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  useEffect(() => {
    const el = ref.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [dep])
  const onScroll = () => {
    const el = ref.current
    if (el) pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
  }
  return { ref, onScroll }
}

/** The terminal: the commands run so far, suggestions to try, and one line to type the next. */
function Terminal({ task, suggestions, hint, placeholder = 'Type a command', send }: {
  task: string
  suggestions: string[]
  hint: string
  placeholder?: string
  /** Turns what is typed into the command run (a service's input goes to it through a command). */
  send?: (typed: string) => string
}) {
  const snap = useStore(task)
  const [input, setInput] = useState('')
  const [back, setBack] = useState<number | null>(null)
  // Stop shows at once; the command's last line says how it ended.
  const [stopping, setStopping] = useState(false)
  useEffect(() => {
    if (!snap.running) setStopping(false)
  }, [snap.running])
  const stop = () => {
    setStopping(true)
    void askFlow(task, 'try.stop', {}).then((r) => !r.ok && setStopping(false))
  }
  const box = useRef<HTMLInputElement>(null)
  const follow = useFollow(snap.runs)
  const history = snap.runs.map((r) => r.command)
  const go = (cmd: string) => {
    const c = cmd.trim()
    if (!c) return
    setInput('')
    setBack(null)
    void run(task, { command: send ? send(c) : c })
    box.current?.focus()
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="try-terminal" data-intent-region="">
      <div ref={follow.ref} onScroll={follow.onScroll} className="min-h-0 flex-1 overflow-y-auto bg-bg px-3 py-2 font-mono text-[12px] leading-[18px]">
        {!snap.runs.length && <p className="m-0 font-sans text-[12px] text-muted">{hint}</p>}
        <div className="flex flex-col gap-2">{snap.runs.map((r) => <RunBlock key={r.id} r={r} />)}</div>
      </div>
      {snap.queue.length > 0 && (
        <div className="flex flex-none flex-col gap-1 border-t border-border px-3 pt-2 text-[12px]" role="status" data-testid="try-queued">
          <span className="text-muted">{queuedCommandLine(snap.queue.length)}</span>
          {snap.queue.map((q) => (
            <span key={q.id} className="flex min-w-0 items-center gap-2" data-testid="try-queued-item">
              <span className="min-w-0 truncate font-mono text-text"><span className="text-muted select-none">$ </span>{q.command}</span>
              <Button variant="link" size="sm" className="h-auto p-0 text-[12px] text-muted" onClick={() => unqueue(task, q.id)} data-testid="try-queued-cancel">Cancel</Button>
            </span>
          ))}
        </div>
      )}
      {!snap.running && suggestions.length > 0 && (
        <div className="flex flex-none flex-wrap gap-1.5 border-t border-border px-3 pt-2" data-testid="try-suggestions">
          {suggestions.map((c) => (
            <button key={c} type="button" className="chip font-mono text-[11px]" onClick={() => go(c)}>{c}</button>
          ))}
        </div>
      )}
      <form className="flex flex-none items-center gap-2 px-3 py-2" onSubmit={(e) => (e.preventDefault(), go(input))}>
        <span className="font-mono text-[12px] text-muted select-none" aria-hidden>$</span>
        {/* Never refused while a command runs: what is typed runs next (try-queued). */}
        <input ref={box} value={input} onChange={(e) => setInput(e.target.value)} placeholder={snap.running ? 'Type the next command: it runs when this one ends' : placeholder}
          aria-label={placeholder} spellCheck={false} autoCapitalize="off" autoCorrect="off"
          onKeyDown={(e) => {
            // ↑ and ↓ go through what was run, as in a shell.
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
            if (!history.length) return
            e.preventDefault()
            const at = back == null ? history.length : back
            const next = Math.max(0, Math.min(history.length, at + (e.key === 'ArrowUp' ? -1 : 1)))
            setBack(next === history.length ? null : next)
            setInput(next === history.length ? '' : history[next])
          }}
          className="min-w-0 flex-1 bg-transparent font-mono text-[12px] text-text outline-none placeholder:text-faint disabled:opacity-60"
          data-testid="try-input" />
        {snap.running ? (
          // Not the form's submit: Enter in the box queues the next command, never stops this one.
          <Button type="button" variant="outline" size="sm" loading={stopping} onClick={() => !stopping && stop()} data-testid="try-stop" data-intent="try.stop"><Square />{stopping ? 'Stopping…' : 'Stop'}</Button>
        ) : (
          <Button variant="ghost" size="sm" type="submit" disabled={!input.trim()} aria-label="Run" data-testid="try-run-button"><CornerDownLeft />Run</Button>
        )}
      </form>
    </div>
  )
}

/** The run log, followed while the software runs (`flow stack logs --follow`); it starts once it is running. */
function RunLog({ task, app, className }: { task: string; app: ReturnType<typeof useAppState>; className?: string }) {
  const snap = useStore(task)
  const follow = useFollow(snap.log?.lines.length)
  const running = app.app?.state === 'running'
  useEffect(() => {
    if (running && !snap.logRunning) void run(task, { log: true })
    if (!running && snap.logRunning) void flow().tryStop(task, true)
  }, [running, task]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div ref={follow.ref} onScroll={follow.onScroll} className={cn('min-h-0 overflow-y-auto bg-bg px-3 py-2 font-mono text-[12px] leading-[18px]', className)} data-testid="try-log">
      {snap.log ? <RunBlock r={snap.log} prompt={false} />
        : <p className="m-0 font-sans text-[12px] text-muted">{app.app?.state === 'starting' ? 'Starting… the log follows once it runs.' : 'The log shows here once it runs.'}</p>}
    </div>
  )
}

/** A service or an agent: its run log, and a line to send it something - a command run beside it, with FLOW_URL. */
function ServiceView({ task, app, suggestions }: { task: string; app: ReturnType<typeof useAppState>; suggestions: string[] }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <RunLog task={task} app={app} className="flex-[3] border-b border-border" />
      <div className="flex min-h-0 flex-[2] flex-col">
        <div className="flex-none px-3 pt-2 text-xs font-medium text-text">Send it something</div>
        <Terminal task={task} suggestions={suggestions} placeholder="A command, e.g. curl $FLOW_URL/health"
          hint="Runs a command in this change's folder while it runs, with its address in $FLOW_URL." />
      </div>
    </div>
  )
}

/** A job: its output, and what it made in the mock cluster (the stack's mocks, LocalStack, Kubernetes …). */
function JobView({ task, app }: { task: string; app: ReturnType<typeof useAppState> }) {
  const running = app.app?.state === 'running'
  const mocks = useMocks(task, running)
  const [open, setOpen] = useState(false)
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <RunLog task={task} app={app} className="flex-[3] border-b border-border" />
      <div className="flex min-h-0 flex-[2] flex-col overflow-y-auto px-3 py-2" data-testid="try-resources">
        <div className="mb-1.5 flex items-center gap-2">
          <span className="text-xs font-medium text-text">In the mock cluster</span>
          <span className="flex-1" />
          {mocks.list.length > 0 && <Button variant="ghost" size="sm" onClick={() => setOpen(true)} data-testid="try-resources-open">Show what it received</Button>}
        </div>
        {mocks.list.length ? (
          <div className="flex flex-col divide-y divide-border rounded-md border border-border">
            {mocks.list.map((m) => (
              <div key={`${m.repo ?? ""}-${m.name}`} className="flex h-9 items-center gap-2 px-3 text-[13px]" data-testid="try-resource">
                <span className="min-w-0 flex-1 truncate text-text">{mockTitle(m)}</span>
                <span className="flex-none text-xs text-muted">{countText(m)}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="m-0 text-[12px] text-muted">{running ? 'Nothing there yet.' : 'Start it to see what it makes.'}</p>
        )}
      </div>
      {open && <MocksDrawer task={task} mocks={mocks} onClose={() => setOpen(false)} />}
    </div>
  )
}
