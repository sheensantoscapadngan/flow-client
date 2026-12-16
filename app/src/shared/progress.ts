// How far along a long command is, and roughly how long is left (lib/flowprogress.py, docs/shapes-progress.md): one
// shape for every one (plan, run, test, finish, doc, review, stack-init, machine add and update, ...). The engine
// writes it; these read it, count its time down between polls, and say it in plain words.

export interface Working {
  command: string
  phase: string
  step: number
  of: number
  label: string
  steps: string[]
  count: { done: number; of: number; unit: string } | null
  /** When this step started, and the command. */
  started: string | null
  commandStarted: string | null
  /** The step's usual length, and the later steps', in seconds (null: unknown). */
  estimate: number | null
  later: number
  lastOutput: string | null
  pid: number | null
  /** running | stalled (nothing written for a while, the process alive) | stopped (the process gone) | done | failed. */
  state: 'running' | 'stalled' | 'stopped' | 'done' | 'failed'
  /** The last lines its agents wrote, newest last (status only). */
  output: string[]
  /** When this was written (an event's `at`). */
  at: string | null
  /** How long each step before this one took, in seconds. */
  took: number[]
}

type Raw = Record<string, unknown>
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const STATES = ['running', 'stalled', 'stopped', 'done', 'failed'] as const

/** A progress event, or status's `working`, in the app's shape; null for anything else. */
export function toWorking(v: unknown): Working | null {
  if (!v || typeof v !== 'object') return null
  const x = v as Raw
  const step = num(x.step)
  const of = num(x.of)
  if (!str(x.command) || !step || !of) return null
  const c = x.count as Raw | null | undefined
  return {
    command: String(x.command), phase: String(x.phase ?? ''), step, of, label: String(x.label ?? ''),
    steps: Array.isArray(x.steps) ? x.steps.map(String) : [],
    count: c && num(c.of) ? { done: num(c.done) ?? 0, of: num(c.of)!, unit: String(c.unit ?? '') } : null,
    started: str(x.started), commandStarted: str(x.command_started), estimate: num(x.estimate_s), later: num(x.later_s) ?? 0,
    lastOutput: str(x.last_output), pid: num(x.pid),
    state: (STATES as readonly string[]).includes(String(x.state)) ? (x.state as Working['state']) : 'running',
    output: Array.isArray(x.output) ? x.output.map(String).slice(-40) : [],
    at: str(x.at),
    took: Array.isArray(x.took) ? x.took.map((t) => Number(t) || 0) : []
  }
}

/** Whether it is still going (or should be): what the bars and lines show. */
export const active = (w: Working | null | undefined): w is Working => Boolean(w && ['running', 'stalled', 'stopped'].includes(w.state))

/** flow writes local times without a zone ("2026-12-13T02:04:28"), as Date reads them. */
const at = (t: string | null) => (t ? new Date(t.length === 19 ? t : t.slice(0, 19)).getTime() : NaN)

/** What a command's progress is at `now`, between polls: time left counted down, and over its estimate or not. */
export function timing(w: Working, now = Date.now()): { took: number; left: number | null; over: boolean; idle: number } {
  const began = at(w.started)
  const took = Number.isFinite(began) ? Math.max(0, (now - began) / 1000) : 0
  const last = at(w.lastOutput)
  const idle = Number.isFinite(last) ? Math.max(0, (now - last) / 1000) : 0
  if (w.estimate == null) return { took, left: null, over: false, idle }
  return { took, left: Math.max(w.estimate - took, 0) + w.later, over: took > w.estimate, idle }
}

/** How far along the whole command is, 0..1: the steps done, and this one's count or its time against its estimate. */
export function fraction(w: Working, now = Date.now()): number {
  if (w.state === 'done') return 1
  const { took } = timing(w, now)
  const within = w.count && w.count.of ? w.count.done / w.count.of : w.estimate ? Math.min(took / w.estimate, 0.95) : 0.5
  return Math.min(1, Math.max(0, (w.step - 1 + within) / w.of))
}

/** "about 4 min left", "less than a minute left", "about 1 h 20 min left". */
export function timeLeft(seconds: number): string {
  if (seconds < 60) return 'less than a minute left'
  const min = Math.round(seconds / 60)
  if (min < 60) return `about ${min} min left`
  const h = Math.floor(min / 60)
  const m = Math.round((min % 60) / 10) * 10
  return `about ${h} h${m ? ` ${m} min` : ''} left`
}

/** "6 min", "40 s", "1 h 5 min", "under a second": how long something took or has been quiet. */
export function duration(seconds: number): string {
  const s = Math.round(seconds)
  // Never "0 s" (QA L4).
  if (s < 1) return 'under a second'
  if (s < 60) return `${s} s`
  const min = Math.round(s / 60)
  if (min < 60) return `${min} min`
  return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`
}

// What each command is, in the card's words.
const COMMANDS: Record<string, string> = {
  plan: 'Planning', run: 'Building', test: 'Testing', finish: 'Final checks', doc: 'Updating Behaviour and How it’s built',
  review: 'Reviewing', 'stack-init': 'Setting up how it runs', 'stack-up': 'Starting it', app: 'Starting it', 'review-start': 'Starting the review', 'machine-add': 'Adding the machine',
  'machine-update': 'Updating Flow', glance: 'Reading the PR', address: 'Working through the review', tests: 'Writing test scenarios', fix: 'Making the fixes',
  'draft-comments': 'Drafting comments', 'update-base': 'Bringing in the base branch'
}
export const commandWords = (command: string) => COMMANDS[command] ?? command.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase())

const lower = (s: string) => s.replace(/^./, (c) => c.toLowerCase())

// A step the engine names by its own file, which the person never sees: what it does (Behaviour and How it's built
// show what it writes).
const STEP_LABELS: Record<string, string> = { 'Write the walkthrough': 'Write it up' }
/** A step's label in the card's words. */
export const stepLabel = (label: string) => STEP_LABELS[label] ?? label

/** The time part: "about 4 min left", "longer than usual", or, stalled or stopped, what happened. */
export function whenWords(w: Working, now = Date.now()): string {
  const t = timing(w, now)
  if (w.state === 'stopped') return 'Stopped before it finished'
  if (w.state === 'stalled') return `No output for ${duration(t.idle)}, still running`
  if (t.left == null) return ''
  if (t.over) return 'longer than usual'
  return timeLeft(t.left)
}

/** A step's inner count: "6 of 10 reviews", or a clone's "42%". */
export const countWords = (c: NonNullable<Working['count']>) => (c.unit === 'percent' ? `${c.done}%` : `${c.done} of ${c.of} ${c.unit}`)

/** One line: "Final checks · 2 of 3: checking what changed (6 of 10 reviews) · about 4 min left". */
export function progressLine(w: Working, now = Date.now(), named = true): string {
  const count = w.count ? ` (${countWords(w.count)})` : ''
  const step = w.of > 1 ? `${w.step} of ${w.of}: ${lower(stepLabel(w.label))}` : lower(stepLabel(w.label))
  // `named`: false under a sentence that already says what is running ("Building. Nothing needed from you.").
  return [named ? commandWords(w.command) : '', `${named ? step : step.replace(/^./, (c) => c.toUpperCase())}${count}`, whenWords(w, now)].filter(Boolean).join(' · ')
}

/** The steps with their state and how long each took: a done one in full, the current one so far. */
export function stepList(w: Working, now = Date.now()): { label: string; state: 'done' | 'current' | 'next'; took: number | null }[] {
  const labels = (w.steps.length === w.of ? w.steps : Array.from({ length: w.of }, (_, i) => (i === w.step - 1 ? w.label : `Step ${i + 1}`))).map(stepLabel)
  return labels.map((label, i) => {
    const state = i < w.step - 1 || w.state === 'done' ? 'done' : i === w.step - 1 ? 'current' : 'next'
    return { label, state, took: state === 'current' ? timing(w, now).took : state === 'done' ? (w.took[i] ?? null) : null }
  })
}

/** The most advanced of several running commands, for the Dock's bar: the one furthest along. */
export function furthest(list: (Working | null | undefined)[], now = Date.now()): number | null {
  const going = list.filter((w): w is Working => Boolean(w && (w.state === 'running' || w.state === 'stalled')))
  return going.length ? Math.max(...going.map((w) => fraction(w, now))) : null
}
