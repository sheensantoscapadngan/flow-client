// Setting up how a repository runs, from the app (qa #5, STACK.md "Setting it up"). The engine's `stack-init`
// session runs the stack-init skill as turns; the agent reports its progress with `flow stack progress`, which
// writes stack-setup.json, and each turn's `result` (and `--done`'s `done`) carries that file as `setup`. While a
// turn runs, the same progress shows in the stream as the agent's own `flow stack progress …` commands, and the
// step flow reports itself (a build's estimate) as a `stack_setup` line the engine passes on, so the steps move
// live without polling.
import type { StreamLine } from './types'
import { engineReason, lastSaid, sentenceCase } from './display'

export type SetupState = 'working' | 'needs_you' | 'ready' | 'failed'
export type StepState = 'running' | 'done' | 'failed'

export interface SetupStep {
  step: string
  state: StepState
  /** A step flow reports itself (a build): when it started, for the time so far. */
  since?: string
  /** The agent's own words for a step flow reworded, which the agent's later reports still use. */
  was?: string
}

/** stack-setup.json as the app reads it. */
export interface StackSetup {
  state: SetupState
  steps: SetupStep[]
  /** The one-line summary of what the agent asks (`--ask`); its reply holds the questions themselves. */
  question: string | null
  /** What `--ready` said. */
  summary: string | null
}

/** Where the setup is, for the view. */
export interface SetupView extends StackSetup {
  /** No turn has run yet. */
  fresh: boolean
  /** A turn is streaming. */
  running: boolean
  /** The last `done`: whether flow found a stack profile. */
  outcome: 'ready' | 'no_stack' | null
  /** The agent's last answer: the questions when it asks, what it found when ready. */
  reply: string
  /** The turn ended without a word from the agent's progress (stopped, crashed). */
  error: string | null
}

const EMPTY: StackSetup = { state: 'working', steps: [], question: null, summary: null }

export type ProgressFlag = '--done' | '--failed' | '--ask' | '--ready' | null

/** What one `flow stack progress` does to stack-setup.json: the same rules as lib/flowstack.py's cmd_progress. */
export function applyProgress(prev: StackSetup, text: string, flag: ProgressFlag): StackSetup {
  const data: StackSetup = { ...prev, steps: prev.steps.map((s) => ({ ...s })) }
  if (['ready', 'needs_you', 'failed'].includes(data.state) && flag !== '--ask' && flag !== '--ready') {
    data.state = 'working'
    data.question = null
  }
  if (flag === '--ask' || flag === '--ready') {
    // The turn ends here, so no step is still running while the person reads the question or the app starts.
    for (const s of data.steps) if (s.state === 'running') s.state = 'done'
    data.state = flag === '--ask' ? 'needs_you' : 'ready'
    data.question = flag === '--ask' ? text : null
    data.summary = flag === '--ready' ? text : null
    return data
  }
  const state: StepState = flag === '--done' ? 'done' : flag === '--failed' ? 'failed' : 'running'
  const same = data.steps.findLast((s) => s.step === text || s.was === text)
  // Marking a step done or failed, or reporting the step in hand again, updates it. Starting an earlier step again
  // (proving it after a fix) is a new step after the fix, so the steps read in the order they ran.
  if (same && (same === data.steps[data.steps.length - 1] || state !== 'running')) same.state = state
  else {
    // Starting a new step ends the one still running.
    for (const s of data.steps) if (s.state === 'running') s.state = 'done'
    data.steps.push({ step: text, state })
  }
  if (state === 'failed') data.state = 'failed'
  return data
}

/**
 * A step flow reports itself, from the turn's stream (`stack_setup`, as lib/flowstack.py's report_step makes it):
 * it rewords the agent's running step it `replaces` ("Building the app image" → "…, about 4 min"), or starts anew.
 */
export function applyFlowStep(prev: StackSetup, line: { step: string; replaces?: unknown; since?: unknown }): StackSetup {
  const since = typeof line.since === 'string' ? line.since : undefined
  const old = typeof line.replaces === 'string' ? prev.steps.findLast((s) => s.state === 'running' && (s.step === line.replaces || s.was === line.replaces)) : undefined
  if (old) {
    const steps = prev.steps.map((s) => (s === old ? { ...s, step: line.step, since, was: s.was ?? s.step } : { ...s }))
    return { ...prev, steps }
  }
  const data = applyProgress(prev, line.step, null)
  const last = data.steps[data.steps.length - 1]
  if (last?.step === line.step && since) last.since = since
  return data
}

/**
 * The `flow stack progress` calls in a shell command, in order: `flow stack progress "Reading the repository"`,
 * `… --done`, `--ask "…"`. Quoted with double or single quotes, or a bare word run.
 */
export function progressCalls(command: string): { text: string; flag: ProgressFlag }[] {
  const out: { text: string; flag: ProgressFlag }[] = []
  for (const m of command.matchAll(/\bflow\s+stack\s+progress\b([^;&|\n]*)/g)) {
    const args: string[] = []
    for (const a of m[1].matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g)) args.push(a[1] !== undefined ? a[1].replace(/\\(.)/g, '$1') : a[2] ?? a[3])
    const flags = args.filter((a) => a.startsWith('--'))
    const text = args.filter((a) => !a.startsWith('--')).join(' ').trim()
    const flag = (flags[0] ?? null) as ProgressFlag
    if (text && (flag === null || ['--done', '--failed', '--ask', '--ready'].includes(flag))) out.push({ text, flag })
  }
  return out
}

function asSetup(v: unknown): StackSetup | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const state = ['working', 'needs_you', 'ready', 'failed'].includes(String(o.state)) ? (o.state as SetupState) : 'working'
  const steps = Array.isArray(o.steps)
    ? o.steps.flatMap((s) => {
        const r = s as Record<string, unknown>
        const st = ['running', 'done', 'failed'].includes(String(r?.state)) ? (r.state as StepState) : 'done'
        const extra = { ...(typeof r?.since === 'string' ? { since: r.since } : {}), ...(typeof r?.was === 'string' ? { was: r.was } : {}) }
        return typeof r?.step === 'string' && r.step ? [{ step: r.step, state: st, ...extra }] : []
      })
    : []
  return { state, steps, question: typeof o.question === 'string' ? o.question : null, summary: typeof o.summary === 'string' ? o.summary : null }
}

function texts(content: unknown): string[] {
  if (typeof content === 'string') return [content]
  if (!Array.isArray(content)) return []
  return content.flatMap((c) => (c && typeof c === 'object' && (c as { type?: string }).type === 'text' ? [String((c as { text?: unknown }).text ?? '')] : []))
}

/** The setup so far, from the session's lines (its transcript, then what the running turn streams). */
export function setupView(lines: StreamLine[], running: boolean): SetupView {
  let setup = EMPTY
  let outcome: SetupView['outcome'] = null
  let error: string | null = null
  // The agent's messages this turn, by id (a message streams in parts and repeats whole): the last is its reply.
  let said = new Map<string, string>()
  let reply = ''
  const applied = new Set<string>()
  for (const l of lines) {
    const r = l as Record<string, unknown>
    if (r.type === 'user_message' || (r.type === 'flow' && r.event === 'turn_start')) {
      said = new Map()
      error = null
      outcome = null
      if (setup.state !== 'working') setup = { ...setup, state: 'working', question: null }
      continue
    }
    if (r.type === 'assistant') {
      const m = r.message as { id?: string; content?: unknown } | undefined
      for (const c of Array.isArray(m?.content) ? (m!.content as Record<string, unknown>[]) : []) {
        const command = (c?.input as { command?: unknown } | undefined)?.command
        if (c?.type !== 'tool_use' || typeof command !== 'string') continue
        const key = String(c.id ?? `${m?.id}:${command}`)
        if (applied.has(key)) continue
        applied.add(key)
        for (const p of progressCalls(command)) setup = applyProgress(setup, p.text, p.flag)
      }
      const t = texts(m?.content).join('').trim()
      if (t) said.set(String(m?.id ?? `m${said.size}`), t)
      continue
    }
    if (r.type !== 'flow') continue
    // A step flow reports while the turn runs (a build's estimate), passed on by the engine as it happens.
    if (r.event === 'stack_setup' && typeof r.step === 'string' && r.step) {
      setup = applyFlowStep(setup, r as { step: string })
      continue
    }
    const s = asSetup(r.setup)
    if (r.event === 'result' || r.event === 'done') {
      if (s) setup = s
      if (r.event === 'done') outcome = r.outcome === 'ready' ? 'ready' : 'no_stack'
    } else if (r.event === 'exit' && Number(r.code ?? 0) !== 0) {
      error = r.stopped ? STOPPED : setupWhy(r.error)
    }
    if (said.size) reply = [...said.values()].pop()!
  }
  if (said.size) reply = [...said.values()].pop()!
  return { ...setup, fresh: !lines.length, running, outcome, reply, error }
}

const STOPPED = 'Stopped.'

/** How a turn that failed ended, in one line: what it printed last, in the app's words (shared/display.ts). All it
 * printed is under Details (setupLog). */
function setupWhy(error: unknown): string {
  const said = typeof error === 'string' ? engineReason(lastSaid(error)) : ''
  return said ? `${sentenceCase(said)}${/[!?…]$/.test(said) ? '' : '.'}` : 'The setup turn did not finish.'
}

/** Whether the setup ended on a failure, whose log the view offers under Details: not a question, not a Stop. */
export function setupFailed(v: Pick<SetupView, 'running' | 'state' | 'outcome' | 'error'>): boolean {
  if (v.running || v.state === 'needs_you' || v.error === STOPPED) return false
  return v.state === 'failed' || v.outcome === 'no_stack' || Boolean(v.error)
}

/**
 * What the setup's last turn ran and what came back, as plain text for Details on a failure: the commands (not its own
 * progress reports), their output, the agent's words and how the turn ended. Never the message that started it: that is
 * Flow's request, not something the person typed (design.md "Progress, not machinery").
 */
export function setupLog(lines: StreamLine[], max = 200): string {
  // A message streams in parts and repeats whole: each block keeps its first place and its last text.
  const out = new Map<string, string>()
  // Its own progress reports, whose output is only the step again.
  const own = new Set<string>()
  let n = 0
  for (const l of lines) {
    const r = l as Record<string, unknown>
    if (r.type === 'user_message' || (r.type === 'flow' && r.event === 'turn_start')) {
      out.clear()
      own.clear()
    } else if (r.type === 'assistant') {
      const m = r.message as { id?: string; content?: unknown } | undefined
      const blocks = Array.isArray(m?.content) ? (m!.content as Record<string, unknown>[]) : []
      blocks.forEach((c, i) => {
        const command = (c?.input as { command?: unknown } | undefined)?.command
        if (c?.type === 'tool_use' && typeof command === 'string') {
          if (progressCalls(command).length) own.add(String(c.id))
          else out.set(`use:${String(c.id ?? `${m?.id}:${i}`)}`, `$ ${command.trim()}`)
        }
        else if (c?.type === 'text' && typeof c.text === 'string' && c.text.trim()) out.set(`text:${m?.id ?? n}:${i}`, c.text.trim())
      })
    } else if (r.type === 'user') {
      const m = r.message as { content?: unknown } | undefined
      for (const c of Array.isArray(m?.content) ? (m!.content as Record<string, unknown>[]) : []) {
        if (c?.type !== 'tool_result' || own.has(String(c.tool_use_id))) continue
        const text = texts(c.content).join('\n').trim()
        if (text) out.set(`result:${String(c.tool_use_id ?? n)}`, text)
      }
    } else if (r.type === 'flow' && r.event === 'exit' && Number(r.code ?? 0) !== 0 && typeof r.error === 'string' && r.error) {
      out.set(`exit:${n}`, r.error)
    }
    n++
  }
  return [...out.values()].join('\n').split('\n').slice(-max).join('\n')
}

/** Whether the agent's question is about baseline data, where "Start empty" is an answer. */
export function asksForData(v: Pick<SetupView, 'question' | 'reply'>): boolean {
  return /\b(baseline|seed|dump|snapshot|data ?base|sample data|data)\b/i.test(`${v.question ?? ''}\n${v.reply}`)
}

/** What a finished setup left for the person, as one line: "Left for you: Social sign-in needs real keys." */
export function leftForYou(notes: string[] | undefined | null): string | null {
  const said = (notes ?? []).map((n) => n.trim().replace(/[.;]+$/, '')).filter(Boolean)
  return said.length ? `Left for you: ${said.join('; ')}.` : null
}

export const START_EMPTY = 'Start empty: no baseline data. Start the database empty and seed only what it needs to run.'
export const FIRST_MESSAGE = 'Set up how this repository runs, so Flow can start its app here.'
