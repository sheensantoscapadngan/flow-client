// The setup checklist (design.md sections 9 and 13), drawn as This Mac's body until setup is done, and in Set up for
// every other machine: every step Flow needs, in order, the current one open, each with one line of why and one
// button. Output streams under Details; the only windows not drawn here are Apple's own.
import { Check, ChevronRight, Loader2, X } from 'lucide-react'
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { SetupApi, SetupLine, SetupRunId, SetupState, SetupStep, SetupStepId, SignInStep } from '../../../shared/setup'
import { describe } from '../../../shared/checks'
import { CheckWords } from '../components/CheckWords'
import { appName, isGoogle, isGreen, itemLabel, type GoogleTool } from '../../../shared/setup'
import type { DoctorItem } from '../../../shared/types'
import { flow } from '../api'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { cn } from '../ui/cn'
import { Dot } from '../ui/badge'
import { Banner } from '../ui/feedback'
import { plainError } from '../../../shared/errors'
import { AI_TOOLS, isTool, offered, preChecked, TOOL_IDS, type ToolId } from '../../../shared/models'
import { THIS_MACHINE, thisMachine } from '../os'

const BUTTON: Partial<Record<SetupStepId, string>> = {
  clt: 'Install the Command Line Tools',
  flow: 'Put Flow there',
  link: 'Install',
  github: 'Sign in to GitHub',
  codex: 'Sign in to Codex',
  claude: 'Sign in to Claude',
  antigravity: 'Sign in with Google'
}

export interface Run {
  /** Which run this is: Start over begins a new one while the old one is still ending. */
  n: number
  step: SetupRunId
  lines: SetupLine[]
  status: string | null
  login: Extract<SetupLine, { type: 'login' }> | null
  error: string | null
  busy: boolean
  /** Gemini's sign-in, with a company account (not a key). */
  company?: boolean
}

/** Which machine the checklist runs on: This Mac (flow().setup) unless a Set up for another machine provides one. */
const ApiContext = createContext<SetupApi | null>(null)
const useSetupApi = (): SetupApi => useContext(ApiContext) ?? flow().setup

/** Runs one setup step (or one fix, as `rest` with an item), streaming its lines into a Run. */
let runs = 0
export async function runStep(step: SetupRunId, input: Record<string, unknown>, set: (f: (r: Run | null) => Run | null) => void, api: SetupApi = flow().setup) {
  const n = ++runs
  set(() => ({ n, step, lines: [], status: null, login: null, error: null, busy: true, company: step === 'gemini' && !('key' in input) }))
  const res = await api.run(step, input, (l) => {
    set((cur) => {
      if (!cur || cur.n !== n) return cur
      if (l.type === 'status') return { ...cur, status: l.text, lines: [...cur.lines, l] }
      if (l.type === 'login') return { ...cur, login: l }
      return { ...cur, lines: [...cur.lines, l] }
    })
  })
  // Done: the step's last "Installing…" line goes; its output stays under Details.
  set((cur) => (cur && cur.n === n ? { ...cur, busy: false, status: res.ok ? null : cur.status, login: res.ok ? null : cur.login,
    error: res.ok ? null : (res.error ?? 'That did not finish.') } : cur))
  return res
}

export function SetupChecklist({ state, refresh, onDone, onFailed, api, where }: {
  state: SetupState; refresh: () => Promise<SetupState>; onDone: () => void; onFailed?: (failed: boolean) => void
  /** Another machine's steps (Set up on Machines); This Mac's when left out. */
  api?: SetupApi
  /** That machine's name, for the words; This Mac when left out. */
  where?: string
}) {
  const steps = api ?? flow().setup
  const [open, setOpen] = useState<SetupStepId | null>(null)
  const [run, setRun] = useState<Run | null>(null)
  const [allSteps, setAllSteps] = useState(false)
  const pending = useRef<Promise<unknown> | null>(null)
  const failed = Boolean(run && !run.busy && run.error)
  useEffect(() => onFailed?.(failed), [failed, onFailed])

  const go = async (step: SetupStepId, input: Record<string, unknown> = {}) => {
    const p = runStep(step, input, setRun, steps)
    pending.current = p
    const res = await p
    if (pending.current !== p) return // started over
    const s = await refresh()
    // On to the next step; the optional checks stay open while they still list something.
    const more = step === 'rest' && s.steps.find((x) => x.id === 'rest')?.items.some((d) => !isGreen(d))
    if (res.ok) setOpen(more ? 'rest' : s.current)
  }
  // A sign-in left for another way in: its ending is not shown as a failure.
  const stop = async (step: SetupStepId) => {
    const old = pending.current
    pending.current = null
    setRun(null)
    await steps.stop(step)
    await old?.catch(() => {})
  }
  // A sign-in whose code ran out, or that went wrong in the browser: stop it and begin again.
  const startOver = async (step: SetupStepId) => {
    await stop(step)
    void go(step)
  }

  const shown = open ?? state.current
  const required = state.steps.filter((s) => s.id !== 'rest')
  const rest = state.steps.find((s) => s.id === 'rest' && s.items.some((d) => !isGreen(d)))
  const row = (s: SetupStep, i: number) => (
    <StepRow key={s.id} n={i + 1} step={s} state={state} expanded={shown === s.id} run={run?.step === s.id ? run : null}
      busy={Boolean(run?.busy)} onOpen={() => setOpen(shown === s.id ? null : s.id)} onGo={(input) => void go(s.id, input)}
      onStartOver={() => void startOver(s.id)} onStop={() => void stop(s.id)} />
  )

  return (
    <ApiContext.Provider value={api ?? null}>
    <div className="setup flex flex-col gap-6" data-testid="setup">
      {state.problem && <Banner testid="setup-problem">{state.problem}</Banner>}
      {state.done && (
        // Ready: one card and one button; the steps fold away under it.
        <div className="flex flex-col items-center gap-3 rounded-lg border border-border bg-surface px-6 py-8 text-center" data-testid="setup-ready">
          <span className="grid size-8 place-items-center rounded-full bg-surface-2 text-ready"><Check className="size-4" strokeWidth={2.5} /></span>
          <div>
            <h2 className="m-0 text-[15px] font-semibold">{where ?? THIS_MACHINE} is ready</h2>
            <p className="m-0 mt-1 text-[13px] text-muted">{where ? 'Flow can build, test and review there. New changes can run on it.' : 'Flow can plan, build, test and review here.'}</p>
          </div>
          <Button variant="default" onClick={onDone} data-testid="setup-finish">{where ? 'Done' : 'Open Build'}</Button>
        </div>
      )}
      {state.done ? (
        <div>
          <button type="button" onClick={() => setAllSteps((v) => !v)} aria-expanded={allSteps} data-testid="setup-steps-fold"
            className="inline-flex cursor-pointer items-center gap-1 text-[12px] text-muted hover:text-text">
            <ChevronRight className={cn('size-3 transition-transform duration-150', allSteps && 'rotate-90')} />
            {required.length} steps done
          </button>
          {allSteps && <ol className="setup-steps m-0 mt-2 list-none divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface p-0">{required.map(row)}</ol>}
        </div>
      ) : (
        <ol className="setup-steps m-0 list-none divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface p-0">{required.map(row)}</ol>
      )}
      {rest && (
        // Optional checks: after the required steps, on their own and not numbered.
        <ol className="m-0 list-none overflow-hidden rounded-lg border border-border bg-surface p-0">{row(rest, -1)}</ol>
      )}
    </div>
    </ApiContext.Provider>
  )
}

/** Setup's progress under the top bar: a thin bar in one segment per required step, and the count. */
export function SetupProgress({ state, failed }: { state: SetupState; failed: boolean }) {
  const steps = state.steps.filter((s) => s.id !== 'rest')
  const done = steps.filter((s) => s.status === 'done').length
  return (
    <div className="mb-5 flex items-center gap-3">
      <div className="flex h-0.5 flex-1 gap-1" aria-hidden>
        {steps.map((s) => (
          <span key={s.id} className={cn('h-full flex-1 rounded-full', s.status === 'done' ? 'bg-ready' : s.id === state.current && failed ? 'bg-failed' : 'bg-border')} />
        ))}
      </div>
      <span className={cn('flex-none text-[12px] tabular-nums', failed ? 'text-failed' : 'text-muted')} data-testid="setup-progress">
        {failed ? '1 step failed' : `${done} of ${steps.length}`}
      </span>
    </div>
  )
}

function Mark({ mark, n }: { mark: string; n: number }) {
  const base = 'setup-mark grid size-5 flex-none place-items-center rounded-full text-[11px] font-medium tabular-nums'
  if (mark === 'failed') return <span className={cn(base, 'failed bg-failed-soft text-failed')}><X className="size-3.5" strokeWidth={2.5} /></span>
  if (mark === 'done') return <span className={cn(base, 'done bg-surface-2 text-ready')}><Check className="size-3" strokeWidth={3} /></span>
  if (mark === 'running') return <span className={cn(base, 'running text-muted')}><Loader2 className="size-4 animate-spin" /></span>
  return <span className={cn(base, mark, 'border', mark === 'todo' ? 'border-text text-text' : 'border-border text-muted')}>{n}</span>
}

function StepRow({ n, step, state, expanded, run, busy, onOpen, onGo, onStartOver, onStop }: {
  /** Its number in the list; below 1 for the optional checks, which have none. */
  n: number; step: SetupStep; state: SetupState; expanded: boolean; run: Run | null; busy: boolean
  onOpen: () => void; onGo: (input?: Record<string, unknown>) => void; onStartOver: () => void; onStop: () => void
}) {
  // A step that asks for something keeps its form, and what was chosen in it, under its failure.
  const asks = step.id === 'identity' || isGoogle(step.id)
  // A failed step shows only its failure: a red X, "Failed", one line and Try again.
  const failed = Boolean(run && !run.busy && run.error)
  const mark = run?.busy ? 'running' : failed ? 'failed' : step.status
  // A sign-in waits on the person, in the browser: say so instead of "Working…".
  const waiting = run?.busy && run.login ? (step.id === 'github' ? 'Waiting for GitHub…' : 'Waiting for your browser…') : null
  const right = mark === 'done' ? 'Done' : waiting ?? (mark === 'running' ? 'Working…' : mark === 'failed' ? 'Failed' : step.status === 'blocked' ? step.note : step.status === 'optional' && step.id !== 'rest' ? 'Optional' : '')
  return (
    <li className={cn('setup-step min-w-0', mark, expanded && 'expanded')} data-testid={`step-${step.id}`} data-status={step.status}>
      <button
        className="setup-step-head flex h-11 w-full min-w-0 items-center gap-3 px-4 text-left outline-none transition-colors duration-150 ease-out hover:bg-hover focus-visible:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset disabled:cursor-default disabled:hover:bg-transparent"
        onClick={onOpen} disabled={step.status === 'blocked' && !expanded} aria-expanded={expanded}
      >
        {n > 0 || ['done', 'running', 'failed'].includes(mark) ? <Mark mark={mark} n={n} /> : <span className="size-5 flex-none" />}
        <span className={cn('setup-title flex-none font-medium', step.status === 'blocked' && 'font-normal text-muted')}>{step.title}</span>
        <span className="setup-state min-w-0 flex-1 truncate text-right text-[12px] text-muted" title={right}>{right}</span>
        <ChevronRight className={cn('size-3.5 flex-none text-faint transition-transform duration-150 ease-out', expanded && 'rotate-90', step.status === 'blocked' && !expanded && 'invisible')} />
      </button>
      {expanded && (
        <div className="setup-body flex min-w-0 flex-col items-start gap-3 pb-4 pl-12 pr-4 [&>*]:max-w-full">
          <p className="setup-why m-0 text-muted">{step.why}</p>
          {run?.busy && run.status && !run.login && <div className="setup-status flex items-center gap-2 text-[12px]" data-testid="setup-status"><Loader2 className="size-3.5 animate-spin text-muted" />{run.status}</div>}
          {failed && run?.error ? (
            <Banner className="w-full" testid="setup-error"
              action={asks ? undefined : <Button size="sm" onClick={() => onGo()} data-testid="setup-retry">Try again</Button>}>
              {plainError(run.error)}
            </Banner>
          ) : null}
          {(!failed || asks) && <StepBody step={step} state={state} run={run} busy={busy} onGo={onGo} onStartOver={onStartOver} onStop={onStop} />}
          {run && run.lines.some((l) => l.type !== 'status') && <Details run={run} />}
        </div>
      )}
    </li>
  )
}

export function Details({ run }: { run: Run }) {
  return (
    <details className="setup-details w-full">
      <summary className="cursor-pointer text-[12px] text-muted hover:text-text">Details</summary>
      <pre className="mt-2 max-h-60 overflow-auto rounded-md border border-border bg-surface-2 p-3 text-[11px] leading-relaxed whitespace-pre-wrap">
        {run.lines.map((l) => (l.type === 'log' ? l.text : l.type === 'item' ? `${l.state.padEnd(6)} ${l.step}: ${l.message}\n` : '')).join('')}
      </pre>
    </details>
  )
}

function GoButton({ children, ...rest }: { children: React.ReactNode; disabled?: boolean; onClick: () => void }) {
  return <Button variant="default" type="button" data-testid="setup-go" {...rest}>{children}</Button>
}

function StepBody({ step, state, run, busy, onGo, onStartOver, onStop }: { step: SetupStep; state: SetupState; run: Run | null; busy: boolean; onGo: (input?: Record<string, unknown>) => void; onStartOver: () => void; onStop: () => void }) {
  const p = state.probe
  const open = step.items.filter((d) => !isGreen(d))
  if (step.status === 'done') return <p className="m-0 text-[12px] text-muted" data-testid="step-done-note">{step.note ?? 'All set.'}</p>
  const label = buttonLabel(step, state, open.length)
  // Another machine that installs as root asks for its sudo password once, here, before the first such step.
  if (step.password && p.remote && !run?.busy) {
    return (
      <>
        {step.id === 'tools' || step.id === 'containers' ? <ItemList items={open} run={run} /> : step.note && <p className="m-0 text-[12px] text-muted">{step.note}</p>}
        <PasswordForm host={p.remote.host} busy={busy} label={label} onGo={(password) => onGo({ password })} />
      </>
    )
  }
  switch (step.id) {
    case 'clt':
    case 'flow':
      return (
        <>
          {step.note && <p className="m-0 text-[12px] text-muted" data-testid="step-note">{step.note}</p>}
          {step.status !== 'blocked' && !(step.id === 'clt' && p.remote?.os === 'mac') && <GoButton disabled={busy} onClick={() => onGo()}>{label}</GoButton>}
        </>
      )
    case 'tools':
      return (
        <>
          <ItemList items={open} run={run} />
          {step.note && <p className="m-0 text-[12px] text-muted">{step.note}</p>}
          <GoButton disabled={busy} onClick={() => onGo()}>{label}</GoButton>
        </>
      )
    case 'containers':
      return (
        <>
          <ItemList items={open} run={run} />
          <GoButton disabled={busy} onClick={() => onGo()}>{label}</GoButton>
        </>
      )
    case 'github':
    case 'codex':
    case 'claude':
      return (
        <>
          {run?.login && <Login key={run.n} n={run.n} step={step.id} login={run.login} busy={run.busy} onStartOver={onStartOver} />}
          {step.status !== 'blocked' && !run?.busy && (
            <GoButton disabled={busy} onClick={() => onGo()}>{run?.error ? 'Try again' : BUTTON[step.id]}</GoButton>
          )}
        </>
      )
    case 'identity':
      return <IdentityStep busy={busy} onGo={onGo} />
    case 'agents':
      return <AgentsStep step={step} busy={busy} onGo={onGo} />
    case 'antigravity':
      return <AntigravityStep where={p.remote?.host} blocked={step.status === 'blocked'} run={run} busy={busy} onGo={onGo} onStartOver={onStartOver} onStop={onStop} />
    case 'gemini':
      return (
        <>
          {run?.login && <Login key={run.n} n={run.n} step={step.id} login={run.login} busy={run.busy} onStartOver={onStartOver} />}
          {step.status !== 'blocked' && !run?.busy && <GeminiKey where={p.remote?.host} after={run} onGo={onGo} />}
        </>
      )
    case 'rest':
      return (
        <div className="checks w-full divide-y divide-border">
          {open.map((d) => (
            <div className="check flex min-h-8 items-center gap-3 py-1.5" key={d.id + d.message} data-testid="rest-item">
              <Dot tone={d.level === 'fail' ? 'failed' : 'needs'} />
              <CheckWords words={describe(d)} />
              {d.action && d.action.kind !== 'signin' ? (
                <Button size="sm" disabled={busy} onClick={() => onGo({ item: d.id })} data-testid="rest-fix">
                  {d.id === 'settings.folder' ? 'Start with defaults' : 'Fix'}
                </Button>
              ) : (
                !describe(d).own && d.fix && <code className="fix rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted select-all">{d.fix}</code>
              )}
            </div>
          ))}
        </div>
      )
    default:
      return (
        <>
          <ItemList items={open} run={run} />
          {step.status !== 'blocked' && <GoButton disabled={busy} onClick={() => onGo()}>{BUTTON[step.id] ?? 'Do it'}</GoButton>}
        </>
      )
  }
}

/** The step's one button, in the words of the machine it runs on. */
function buttonLabel(step: SetupStep, state: SetupState, open: number): string {
  const p = state.probe
  const r = p.remote
  switch (step.id) {
    case 'clt':
      return r || p.os === 'linux' ? 'Install the system packages' : BUTTON.clt!
    case 'tools':
      return p.brew ? `Install ${open === 1 ? 'it' : `these ${open}`}` : 'Install Homebrew and these tools'
    case 'containers':
      if (r) return r.os === 'mac' ? 'Start it' : step.items.some((d) => d.id === 'tool.docker' && !isGreen(d)) ? 'Install Docker' : 'Start Docker'
      if (p.os === 'linux') return step.items.some((d) => d.id === 'tool.docker' && !isGreen(d)) ? 'Install Docker' : 'Start Docker'
      return p.containerApp ? `Start ${appName(p.containerApp)}` : 'Install OrbStack'
    default:
      return BUTTON[step.id] ?? 'Do it'
  }
}

/** The sudo password on another machine: asked once for the whole setup, kept only until it closes. */
function PasswordForm({ host, busy, label, onGo }: { host: string; busy: boolean; label: string; onGo: (password: string) => void }) {
  const [password, setPassword] = useState('')
  return (
    <form className="setup-form flex w-full flex-col gap-2" data-testid="setup-password"
      onSubmit={(e) => { e.preventDefault(); if (password) (onGo(password), setPassword('')) }}>
      <label htmlFor={`sudo-${host}`} className="text-[12px] text-muted">
        This installs as root on {host}. Your password there, asked once for this setup and never saved.
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input id={`sudo-${host}`} type="password" className="w-60" autoComplete="off" value={password} placeholder="Password"
          onChange={(e) => setPassword(e.target.value)} data-testid="sudo-password" />
        <Button variant="default" type="submit" disabled={busy || !password} data-testid="setup-go">{label}</Button>
      </div>
    </form>
  )
}

/** What a step will fix, each marked as its install line comes in. */
function ItemList({ items, run }: { items: DoctorItem[]; run: Run | null }) {
  if (!items.length) return null
  const states = new Map<string, string>()
  for (const l of run?.lines ?? []) if (l.type === 'item') states.set(l.step, l.state)
  return (
    <ul className="setup-items m-0 flex list-none flex-col gap-1 p-0">
      {items.map((d) => {
        const st = d.action?.step ? states.get(d.action.step) : undefined
        const tone = st === 'done' || st === 'ok' ? 'ready' : st === 'failed' ? 'failed' : 'neutral'
        return (
          <li key={d.id + d.message} className="flex items-center gap-2 [overflow-wrap:anywhere]">
            <Dot tone={tone} />
            {itemLabel(d)}
          </li>
        )
      })}
    </ul>
  )
}

/**
 * One account's sign-in in place, outside the checklist: an account left signed out after setup, on This Mac's checks
 * or a machine's connections. The same sign-in as the setup step (the code with Copy and the time left, Reopen and
 * Start over); the button sits in its row, and what the sign-in shows goes on a line of its own under it.
 */
export function SignIn({ step, onDone, api, label = 'Sign in', autoStart = false }: {
  step: SignInStep; onDone: () => void; api?: SetupApi; label?: string
  /** Starts at once (the person already asked for it with another button: a card's Sign in again). */
  autoStart?: boolean
}) {
  const steps = api ?? flow().setup
  const [run, setRun] = useState<Run | null>(null)
  // The form for an API key: Gemini CLI's starts with it, Antigravity's shows it when asked to.
  const [asking, setAsking] = useState(false)
  const pending = useRef<Promise<unknown> | null>(null)
  const go = async (input: Record<string, unknown> = {}) => {
    const p = runStep(step, input, setRun, steps)
    pending.current = p
    const res = await p
    if (pending.current !== p || !res.ok) return
    setAsking(false)
    onDone()
  }
  const start = () => (step === 'gemini' ? setAsking(true) : void go())
  const started = useRef(false)
  useEffect(() => {
    if (!autoStart || started.current) return
    started.current = true
    start()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart])
  const stop = async () => {
    const old = pending.current
    pending.current = null
    setRun(null)
    await steps.stop(step)
    await old?.catch(() => {})
  }
  const startOver = async () => {
    await stop()
    void go()
  }
  const useKey = step === 'antigravity' ? () => (setAsking(true), void stop()) : undefined
  return (
    <ApiContext.Provider value={api ?? null}>
      {run?.busy ? (
        <span className="flex flex-none items-center gap-1.5 text-[12px] text-muted" data-testid="sign-in-waiting">
          <Loader2 className="size-3.5 animate-spin" />{run.login ? (step === 'github' ? 'Waiting for GitHub…' : 'Waiting for your browser…') : asking && run.status ? run.status : 'Starting…'}
        </span>
      ) : !asking && (
        <Button size="sm" onClick={start} data-testid="sign-in">{run?.error ? 'Try again' : label}</Button>
      )}
      {asking && !run?.busy && (
        <div className="basis-full pt-1">
          {step === 'gemini' ? <GeminiKey after={run} onGo={(input) => void go(input)} />
            : <AntigravityKey onGo={(input) => void go(input)} onGoogle={() => (setAsking(false), void go())} />}
        </div>
      )}
      {(run?.login || (run && !run.busy && run.error)) && (
        <div className="basis-full pt-1" data-testid="sign-in-body">
          {run.login && run.busy && <Login n={run.n} step={step} login={run.login} busy={run.busy} onStartOver={() => void startOver()} onKey={useKey} />}
          {!run.busy && run.error && <p className="m-0 text-[12px] text-failed" data-testid="sign-in-error">{plainError(run.error)}</p>}
          {!run.busy && run.error && !asking && useKey && <UseKey onClick={useKey} />}
        </div>
      )}
    </ApiContext.Provider>
  )
}

/** The setup step that signs in with a doctor item's tool (signin.gh is GitHub's). */
export const signInStep = (tool: string | undefined): SignInStep | null =>
  tool === 'gh' || tool === 'github' ? 'github' : isTool(tool) ? tool : null

/** Where a person makes a Gemini API key. */
const GEMINI_KEYS = 'https://aistudio.google.com/apikey'

/** How a Google tool signs in, handed on by its form: a key, or (Gemini CLI) a company account with its Google Cloud
 * project ('' for none). */
export type GoogleWay = { key: string } | { project: string }

const SMALL_LINK = 'h-auto p-0 text-[12px]'

/** A Gemini API key, for Antigravity or Gemini CLI: pasted here, checked with Google, then kept. `links`: the other way
 * in, beside where to get one. */
function KeyForm({ tool, note, links, onGo, onCancel }: { tool: GoogleTool; note: string; links: React.ReactNode; onGo: (key: string) => void; onCancel?: () => void }) {
  const [text, setText] = useState('')
  return (
    <form className="setup-form flex w-full min-w-0 flex-col gap-2" data-testid={`${tool}-key`}
      onSubmit={(e) => { e.preventDefault(); if (text.trim()) (onGo(text.trim()), setText('')) }}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <input type="password" className="w-72 max-w-full" autoComplete="off" spellCheck={false} aria-label="Gemini API key" placeholder="Paste your Gemini API key"
          value={text} onChange={(e) => setText(e.target.value)} data-testid={`${tool}-key-field`} />
        <Button variant="default" size="sm" type="submit" data-testid={`${tool}-key-save`}>Use this key</Button>
        {onCancel && <Button variant="ghost" size="sm" onClick={onCancel} data-testid={`${tool}-cancel`}>Cancel</Button>}
      </div>
      <p className="m-0 flex flex-wrap items-center gap-x-1.5 text-[12px] text-muted">
        <Button variant="link" className={SMALL_LINK} onClick={() => void flow().openExternal(GEMINI_KEYS)} data-testid={`${tool}-get-key`}>Get a key from Google</Button>
        <span aria-hidden>·</span>
        {links}
      </p>
      <p className="m-0 text-[12px] text-muted">{note}</p>
    </form>
  )
}

const UseKey = ({ onClick }: { onClick: () => void }) => (
  <Button variant="link" className={cn(SMALL_LINK, 'text-muted hover:text-text')} onClick={onClick} data-testid="antigravity-use-key">Use an API key instead</Button>
)

/** Antigravity's second way in: a Gemini API key, which Flow keeps for its own runs of it. */
export function AntigravityKey({ where, onGo, onGoogle, onCancel }: {
  /** The machine it is for; this one when left out. */
  where?: string
  onGo: (way: GoogleWay) => void
  /** Back to the first way: signing in with a Google account. */
  onGoogle: () => void
  onCancel?: () => void
}) {
  return (
    <KeyForm tool="antigravity" onGo={(key) => onGo({ key })} onCancel={onCancel}
      links={<Button variant="link" className={SMALL_LINK} onClick={onGoogle} data-testid="antigravity-google">Sign in with Google instead</Button>}
      note={`Flow checks the key with Google, then keeps it in Flow's settings on ${where ?? thisMachine}.`} />
  )
}

/** Antigravity's sign-in in the checklist: with Google, or with a key when asked to, which stays through a wrong one. */
function AntigravityStep({ where, blocked, run, busy, onGo, onStartOver, onStop }: {
  where?: string; blocked: boolean; run: Run | null; busy: boolean; onGo: (input?: Record<string, unknown>) => void; onStartOver: () => void; onStop: () => void
}) {
  const [key, setKey] = useState(false)
  const useKey = () => {
    setKey(true)
    if (run?.busy) onStop()
  }
  if (run?.login && run.busy) return <Login key={run.n} n={run.n} step="antigravity" login={run.login} busy onStartOver={onStartOver} onKey={useKey} />
  if (blocked || run?.busy) return null
  if (key) return <AntigravityKey where={where} onGo={onGo} onGoogle={() => (setKey(false), onGo())} />
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <GoButton disabled={busy} onClick={() => onGo()}>{run?.error ? 'Try again' : BUTTON.antigravity}</GoButton>
      <UseKey onClick={useKey} />
    </div>
  )
}

/**
 * Gemini CLI's two ways in: an API key, pasted here, or a company account with Gemini Code Assist, signed in to in the
 * browser (Google takes no personal accounts there), with the company's Google Cloud project, which most need. The key
 * goes to Gemini CLI's own settings once Google accepts it.
 */
export function GeminiKey({ where, after, onGo, onCancel }: {
  /** The machine it is for; this one when left out. */
  where?: string
  /** The sign-in that just failed, whose way it comes back to (never to a personal account's). */
  after?: Run | null
  onGo: (way: GoogleWay) => void
  onCancel?: () => void
}) {
  const [company, setCompany] = useState(Boolean(after?.company && !/personal account/.test(after.error ?? '')))
  const [project, setProject] = useState('')
  if (!company)
    return (
      <KeyForm tool="gemini" onGo={(key) => onGo({ key })} onCancel={onCancel}
        links={
          <>
            <span>Your company has Gemini Code Assist?</span>
            <Button variant="link" className={SMALL_LINK} onClick={() => setCompany(true)} data-testid="gemini-company">Sign in with its account</Button>
          </>
        }
        note={`Flow checks the key with Google, then keeps it in Gemini CLI's own settings${where ? ` on ${where}` : ''}.`} />
    )
  return (
    <form className="setup-form flex w-full min-w-0 flex-col gap-2" data-testid="gemini-key" onSubmit={(e) => { e.preventDefault(); onGo({ project: project.trim() }); setProject('') }}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <input type="text" className="w-72 max-w-full" autoComplete="off" spellCheck={false} aria-label="Google Cloud project ID (optional)" placeholder="Google Cloud project ID (optional)"
          value={project} onChange={(e) => setProject(e.target.value)} data-testid="gemini-project-field" />
        <Button variant="default" size="sm" type="submit" data-testid="gemini-sign-in">Sign in with Google</Button>
        {onCancel && <Button variant="ghost" size="sm" onClick={onCancel} data-testid="gemini-cancel">Cancel</Button>}
      </div>
      <p className="m-0 text-[12px]">
        <Button variant="link" className={SMALL_LINK} onClick={() => (setCompany(false), setProject(''))} data-testid="gemini-use-key">Use an API key instead</Button>
      </p>
      <p className="m-0 text-[12px] text-muted">
        Most companies have a project for this: ask whoever set up Gemini Code Assist. Google no longer lets personal accounts sign in here.
      </p>
    </form>
  )
}

/** How long a GitHub one-time code lasts (GitHub's device flow gives 15 minutes). */
const CODE_MINUTES = 15

/**
 * A sign-in in the browser. GitHub: the code with Copy inside its box, one line saying where it goes,
 * how long it lasts, and Reopen and Start over. Claude and Codex: one line, Reopen and Start over, and a field for a
 * code only when the page shows one. Antigravity and Gemini CLI: the code their page shows is always pasted here; `onKey`
 * leaves it for an API key.
 */
export function Login({ n, step, login, busy, onStartOver, onKey }: { n: number; step: SetupStepId; login: Extract<SetupLine, { type: 'login' }>; busy: boolean; onStartOver: () => void; onKey?: () => void }) {
  const api = useSetupApi()
  const [copied, setCopied] = useState(false)
  const [code, setCode] = useState('')
  const [since] = useState(() => Date.now())
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!login.code || !busy) return
    const t = setInterval(() => setNow(Date.now()), 10_000)
    return () => clearInterval(t)
  }, [login.code, busy])
  const left = login.code ? Math.ceil((since + CODE_MINUTES * 60_000 - now) / 60_000) : null
  const expired = left !== null && left <= 0
  const link = (label: string, onClick: () => void, testid: string) => (
    <Button variant="link" className="text-[12px] text-muted hover:text-text" onClick={onClick} data-testid={testid}>{label}</Button>
  )
  return (
    <div className="setup-login flex w-full flex-col gap-2" data-testid="login" data-run={n}>
      {login.code && (
        <div className={cn('login-code flex max-w-[360px] items-center gap-4 rounded-lg border border-border bg-surface-2 py-2.5 pr-2.5 pl-4', expired && 'opacity-50')}>
          <strong className={cn('flex-1 font-mono text-2xl font-semibold tracking-widest', expired && 'line-through')} data-testid="login-code">{login.code}</strong>
          <Button size="sm" disabled={expired} onClick={() => { void navigator.clipboard?.writeText(login.code!).catch(() => {}); setCopied(true) }}>
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
      )}
      {busy && (
        <p className="m-0 flex flex-wrap items-center gap-x-1.5 text-[12px] text-muted" data-testid="login-line">
          <span>{expired ? 'This code expired.' : step === 'github' ? 'Enter it on GitHub in your browser.' : isGoogle(step) ? (login.again ? "That code didn't work. Sign in again, then paste the new one." : 'Sign in in your browser, then paste the code it shows here.') : 'Finish signing in in your browser.'}</span>
          {!expired && login.url && link(step === 'github' ? 'Reopen GitHub' : 'Reopen', () => void flow().openExternal(login.url!), 'login-open')}
          {left !== null && !expired && <span data-testid="login-expiry">· Expires in {left} min</span>}
          <span aria-hidden>·</span>
          {link('Start over', onStartOver, 'login-restart')}
          {onKey && <span aria-hidden>·</span>}
          {onKey && link('Use an API key instead', onKey, 'antigravity-use-key')}
        </p>
      )}
      {login.asksCode && busy && (
        <div className="login-paste flex flex-col gap-1.5">
          {!isGoogle(step) && <label htmlFor={`login-paste-${step}`} className="text-[12px] text-muted">If the page shows a code, paste it here.</label>}
          <div className="flex items-center gap-2">
            <input id={`login-paste-${step}`} type="text" value={code} placeholder="Code" aria-label={isGoogle(step) ? 'The code the page shows' : undefined} onChange={(e) => setCode(e.target.value)} data-testid="login-paste" />
            <Button disabled={!code.trim()} onClick={() => { void api.input(step, code.trim()); setCode('') }}>Send</Button>
          </div>
        </div>
      )}
    </div>
  )
}

/** Setup's first question: which AI tools this person uses, pre-checked with the ones already set up here. Only the
 * chosen tools are installed and signed in to, and everything Flow runs goes to them. */
function AgentsStep({ step, busy, onGo }: { step: SetupStep; busy: boolean; onGo: (input?: Record<string, unknown>) => void }) {
  const item = step.items.find((d) => d.id === 'agents.chosen')
  const [chosen, setChosen] = useState<ToolId[]>(() => preChecked(item?.tools))
  // The Flow there says which tools it knows: one from before Antigravity isn't asked for it.
  const tools = AI_TOOLS.filter((t) => (!item?.tools || item.tools[t.id]) && offered(t.id, { installed: item?.tools?.[t.id]?.installed, used: item?.used?.includes(t.id) }))
  const toggle = (id: ToolId) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]))
  return (
    <form className="setup-form flex w-full flex-col gap-3" data-testid="agents-form"
      onSubmit={(e) => { e.preventDefault(); if (chosen.length) onGo({ tools: TOOL_IDS.filter((id) => chosen.includes(id)) }) }}>
      <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
        <legend className="sr-only">Which AI tools do you use?</legend>
        {tools.map((t) => {
          const state = item?.tools?.[t.id]
          const note = state?.installed && state.signed_in ? 'Set up here' : state?.installed ? 'Installed, not signed in' : 'Not installed yet'
          return (
            <label key={t.id} className="flex cursor-pointer items-center gap-2.5 text-[13px]" data-testid={`agent-tool-${t.id}`}>
              <Checkbox checked={chosen.includes(t.id)} onChange={() => toggle(t.id)} disabled={busy} />
              <span className="font-medium">{t.title}</span>
              <span className="text-[12px] text-muted">· {t.account} · {note}</span>
            </label>
          )
        })}
      </fieldset>
      <div>
        <Button variant="default" type="submit" disabled={busy || !chosen.length} data-testid="setup-go">
          {chosen.length ? `Use ${chosen.length === 1 ? 'this one' : `these ${chosen.length}`}` : 'Choose at least one'}
        </Button>
      </div>
    </form>
  )
}

function IdentityStep({ busy, onGo }: { busy: boolean; onGo: (input?: Record<string, unknown>) => void }) {
  const api = useSetupApi()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  useEffect(() => {
    api.identity().then((d) => {
      setName((n) => n || d.name)
      setEmail((e) => e || d.email)
    }, () => {})
  }, [api])
  return (
    <form className="setup-form flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); onGo({ name, email }) }}>
      <label className="flex flex-col gap-1 text-[12px] text-muted">Name <input type="text" className="w-60" value={name} onChange={(e) => setName(e.target.value)} data-testid="git-name" /></label>
      <label className="flex flex-col gap-1 text-[12px] text-muted">Email <input type="email" className="w-60" value={email} onChange={(e) => setEmail(e.target.value)} data-testid="git-email" /></label>
      <Button variant="default" type="submit" disabled={busy || !name.trim() || !email.trim()} data-testid="setup-go">Save</Button>
    </form>
  )
}
