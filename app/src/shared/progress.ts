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
  /** What is going on inside the step, when the engine knows: each review, or each scenario of a test pass. */
  detail: Detail | null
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
  /** A round of rework inside the step, when there is one (lib/flowprogress.py set_round): its words, its own start
   * and estimate. Absent from an older engine. */
  round?: Round | null
  /** Why the whole command redoes work on a change that already reached Discussion: "edits" (the code changed after it
   * was tested), "plan" (an approved change to the plan). */
  rework?: string | null
}

/** Another build attempt after the simplicity check sent it back (`build`), or a round of the review-fix loop
 * (`fix`): which one, what it is doing (building or checking; fixing `count` findings or re-reviewing `count` fixes). */
export interface Round {
  kind: 'build' | 'fix'
  n: number
  of: number | null
  why: string | null
  doing: string | null
  count: number | null
  started: string | null
  estimate: number | null
}

/** One review or one scenario inside a step. A review is running, done, failed or waiting; a scenario has its result
 * so far (pass, fail, needs-you, untestable), or is being tried, or waits. */
export interface DetailItem {
  id: string
  name: string | null
  state: string
  /** A running review's start, and a finished one's length in seconds. */
  started: string | null
  took: number | null
}

export interface Detail {
  unit: 'reviews' | 'scenarios'
  /** A test pass: setting up the app (setup), trying scenarios (trying), writing its report (report), or over (done). */
  now: 'setup' | 'trying' | 'report' | 'done' | null
  /** A test pass with a list of scenarios to work through (a PR's pass picks its own as it goes). */
  listed: boolean
  items: DetailItem[]
  /** A test pass after a finished pass on older code (bin/flow retest_scope): it reruns `rerun` of the card's `of`
   * scenarios, the ones the changes could affect (`items`), or null while it is still choosing; or every one again,
   * `because` the changes are too broad to pick from. */
  retest?: Retest | null
}

export interface Retest {
  of: number
  rerun: number | null
  because: string | null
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
    detail: toDetail(x.detail),
    started: str(x.started), commandStarted: str(x.command_started), estimate: num(x.estimate_s), later: num(x.later_s) ?? 0,
    lastOutput: str(x.last_output), pid: num(x.pid),
    state: (STATES as readonly string[]).includes(String(x.state)) ? (x.state as Working['state']) : 'running',
    output: Array.isArray(x.output) ? x.output.map(String).slice(-40) : [],
    at: str(x.at),
    took: Array.isArray(x.took) ? x.took.map((t) => Number(t) || 0) : [],
    round: toRound(x.round),
    rework: str(x.rework)
  }
}

function toRound(v: unknown): Round | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Raw
  const n = num(r.n)
  if ((r.kind !== 'build' && r.kind !== 'fix') || !n) return null
  return { kind: r.kind, n, of: num(r.of), why: str(r.why), doing: str(r.doing), count: num(r.count), started: str(r.started), estimate: num(r.estimate_s) }
}

const NOW = ['setup', 'trying', 'report', 'done'] as const

function toDetail(v: unknown): Detail | null {
  if (!v || typeof v !== 'object') return null
  const x = v as Raw
  if (x.unit !== 'reviews' && x.unit !== 'scenarios') return null
  const items = (Array.isArray(x.items) ? x.items : []).filter((i): i is Raw => Boolean(i && typeof i === 'object') && Boolean(str((i as Raw).id)))
    .slice(0, 60).map((i) => ({ id: String(i.id), name: str(i.name) ? noPaths(String(i.name)) || null : null, state: String(i.state ?? 'waiting'), started: str(i.started), took: num(i.took) }))
  const r = x.retest && typeof x.retest === 'object' ? (x.retest as Raw) : null
  const retest = r && num(r.of) ? { of: num(r.of)!, rerun: num(r.rerun), because: str(r.because) } : null
  return { unit: x.unit, now: (NOW as readonly string[]).includes(String(x.now)) ? (x.now as Detail['now']) : null, listed: x.listed === true, items, ...(retest ? { retest } : {}) }
}

/** A name with any path on this machine taken out: the summary never shows one. */
export const noPaths = (s: string) => s.replace(/(?:~|\/(?:Users|home|private|tmp|var|opt|Volumes|root))\/\S*/g, '').replace(/\s+/g, ' ').trim()

/** Whether it is still going (or should be): what the bars and lines show. */
export const active = (w: Working | null | undefined): w is Working => Boolean(w && ['running', 'stalled', 'stopped'].includes(w.state))

/** flow writes progress times with its machine's offset ("2026-12-13T02:04:28+00:00", lib/flowprogress.py stamp),
 * kept, so they read as the moment they were from any zone; an older flow wrote them local without a zone, read as
 * this Mac's local time, and one of those from another machine comes with that machine's offset (main/machinetime.ts).
 * A fraction is left out. */
const at = (t: string | null) => (t ? new Date(t.replace(/^(.{19})\.\d+/, '$1')).getTime() : NaN)

/** What a command's progress is at `now`, between polls: time left counted down, and over its estimate or not. In a
 * round of rework (another attempt, a fix round), against that round's own start and estimate, so "longer than usual"
 * is said of the round, never of the whole step. */
export function timing(w: Working, now = Date.now()): { took: number; left: number | null; over: boolean; idle: number } {
  const r = w.round
  const inRound = Boolean(r && r.estimate != null && Number.isFinite(at(r.started)))
  const began = inRound ? at(r!.started) : at(w.started)
  const estimate = inRound ? r!.estimate : w.estimate
  const took = Number.isFinite(began) ? Math.max(0, (now - began) / 1000) : 0
  const last = at(w.lastOutput)
  const idle = Number.isFinite(last) ? Math.max(0, (now - last) / 1000) : 0
  if (estimate == null) return { took, left: null, over: false, idle }
  return { took, left: Math.max(estimate - took, 0) + w.later, over: took > estimate, idle }
}

/** How far along the whole command is, 0..1: the steps done, and this one's count or its time against its estimate.
 * Against the step's own start, not a round's: the bar never goes back when another round starts. */
export function fraction(w: Working, now = Date.now()): number {
  if (w.state === 'done') return 1
  const began = at(w.started)
  const took = Number.isFinite(began) ? Math.max(0, (now - began) / 1000) : 0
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
  plan: 'Planning', approve: 'Reviewing the plan', 'revise-plan': 'Revising the plan with your answers', run: 'Building', test: 'Testing', finish: 'Final checks', doc: 'Updating Behaviour and How it’s built',
  review: 'Reviewing', 'stack-init': 'Setting up how it runs', 'stack-up': 'Starting it', app: 'Starting it', 'review-start': 'Starting the review', 'machine-add': 'Adding the machine',
  'machine-update': 'Updating Flow', glance: 'Reading the PR', address: 'Working through the review', tests: 'Writing test scenarios', fix: 'Making the fixes',
  'draft-comments': 'Drafting comments', 'update-base': 'Bringing in the base branch', followup: 'Checking the new commits',
  pr: 'Opening the pull request'
}
export const commandWords = (command: string) => COMMANDS[command] ?? command.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase())

// A run on a change already in Discussion is rework inside it, not a build (lib/flowprogress.py reworking).
const REWORK: Record<string, string> = { edits: 'Re-checking your edits', plan: 'Building what the plan change needs' }
/** What a `flow run` is, in the card's words: "Building", or, on a change already in Discussion, what it redoes. */
export const runWords = (w: Working | null | undefined) => (w?.command === 'run' && w.rework && REWORK[w.rework]) || 'Building'

/** A run on a change that already reached Discussion (status `reached`) is a re-check, even from an engine that does
 * not say so (no `rework`): it is never "Building" there. */
export function asRework(w: Working | null, reached: string | null | undefined): Working | null {
  if (!w || w.command !== 'run' || w.rework || (reached !== 'discussion' && reached !== 'in_review')) return w
  return { ...w, rework: 'edits' }
}

const ROUND_WHY: Record<string, string> = { simplicity: 'the simplicity check asked for a simpler change' }
/**
 * A round of rework in words: "attempt 3: the simplicity check asked for a simpler change", "attempt 3: checking it
 * is as simple as it can be"; "Fixing what the reviews found, round 2: re-reviewing 3 fixes" or "…: fixing 4
 * findings".
 */
export function roundWords(r: Round): string {
  if (r.kind === 'build')
    return `attempt ${r.n}: ${r.doing === 'checking' ? 'checking it is as simple as it can be' : ROUND_WHY[r.why ?? ''] ?? 'building it again'}`
  const what = r.doing === 'reviewing' ? (r.count ? `re-reviewing ${plural(r.count, 'fix', 'fixes')}` : 're-reviewing the fixes')
    : r.count ? `fixing ${plural(r.count, 'finding')}` : 'fixing them'
  return `Fixing what the reviews found, round ${r.n}: ${what}`
}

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

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
/** Lower-cased inside a sentence, unless it starts with an acronym ("GDPR checks"). */
const soft = (s: string) => (/^[A-Z][a-z]/.test(s) ? lower(s) : s)

/** "security, impact and usability", "security, impact and 3 more". */
function names(list: string[], most = 3): string {
  const shown = list.slice(0, list.length > most ? most - 1 : most).map(soft)
  const rest = list.length - shown.length
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}` : (shown[0] ?? '')
}

const SCENARIO_WORDS: Record<string, string> = { pass: 'passed', fail: 'failed', 'needs-you': 'need you', untestable: 'skipped' }

/** How the scenarios with a result so far went: "2 passed, 1 failed". */
function results(items: DetailItem[]): string {
  return Object.entries(SCENARIO_WORDS).map(([state, word]) => {
    const n = items.filter((i) => i.state === state).length
    return n ? `${n} ${state === 'needs-you' && n === 1 ? 'needs you' : word}` : ''
  }).filter(Boolean).join(', ')
}

/** A scenario as the summary names it: its name in quotes, or its id. */
export const scenarioName = (i: DetailItem) => (i.name ? `“${i.name}”` : i.id)

/**
 * A test pass after a finished pass on older code, in a line (bin/flow retest_scope): "Retesting 10 of 59 scenarios the
 * changes could affect, 4 done", "Working out which of the 59 scenarios the changes could affect" while it chooses, or
 * "Retesting all 59 scenarios, as dependencies changed (package-lock.json)". `what` names the changes: "the new
 * commits" on a review's follow-up. Null for any other pass.
 */
export function retestWords(d: Detail | null | undefined, what = 'the changes'): string | null {
  const r = d?.retest
  if (!d || !r) return null
  const done = d.items.filter((i) => SCENARIO_WORDS[i.state]).length
  const sofar = done ? `, ${done} done` : ''
  if (r.because) return `Retesting all ${plural(r.of, 'scenario')}, as ${r.because}${sofar}`
  if (r.rerun === null) return `Working out which of the ${plural(r.of, 'scenario')} ${what} could affect`
  if (r.rerun === 0) return `Nothing to retest: ${what} reach none of the ${plural(r.of, 'scenario')}`
  return `Retesting ${r.rerun} of ${plural(r.of, 'scenario')} ${what} could affect${sofar}`
}

/**
 * What is going on inside the step, in plain words: "5 of 10 reviews done · security and impact still running", or
 * "Trying “Export members as CSV” (3 of 9) · 2 passed". Null when the engine says nothing about it.
 */
export function insideWords(w: Working, now = Date.now()): string | null {
  const d = w.detail
  if (!d) return null
  if (d.unit === 'scenarios' && d.retest && d.now !== 'done') {
    // Retesting what the changes could affect: how many of all, how far, and the one it tries now.
    const trying = d.items.find((i) => i.state === 'trying')
    const now = d.now === 'report' ? 'writing up what it found' : trying ? `trying ${scenarioName(trying)}`
      : d.now === 'setup' && d.retest.rerun !== null ? 'setting up the app first' : ''
    return [retestWords(d), now].filter(Boolean).join(' · ')
  }
  if (d.unit === 'reviews') {
    if (!d.items.length) return null
    const done = d.items.filter((i) => i.state === 'done' || i.state === 'failed').length
    const running = d.items.filter((i) => i.state === 'running').map((i) => i.name ?? i.id)
    if (done === d.items.length) return `All ${plural(done, 'review')} done`
    const head = `${done} of ${plural(d.items.length, 'review')} done`
    if (running.length) return `${head} · ${names(running)} still running`
    return `${head} · ${d.items.length - done} waiting to start`
  }
  const said = results(d.items)
  const tried = d.items.filter((i) => SCENARIO_WORDS[i.state]).length
  const known = d.items.length
  if (d.now === 'setup') return 'Setting up the app and its data'
  if (d.now === 'report') return [`Writing up what it found`, said].filter(Boolean).join(' · ')
  if (d.now === 'done') return [`Tried ${plural(tried, 'scenario')}`, said].filter(Boolean).join(' · ')
  const trying = d.items.findIndex((i) => i.state === 'trying')
  if (trying >= 0) {
    // N of M only when the pass has a list to work through; a PR's pass picks its scenarios as it goes.
    const of = d.listed ? ` (${trying + 1} of ${known})` : ''
    return [`Trying ${scenarioName(d.items[trying])}${of}`, said].filter(Boolean).join(' · ')
  }
  if (tried) return [`${plural(tried, 'scenario')} tried so far`, said].join(' · ')
  // Past its setup and still at work, though it has named no scenario yet (lib/flowscenarios.py tried): how recently
  // it wrote anything says it is not stuck. A stalled pass says that itself (whenWords).
  const last = at(w.lastOutput)
  return w.state === 'running' && Number.isFinite(last)
    ? `Trying the scenarios · last output ${duration(Math.max(0, (now - last) / 1000))} ago` : 'Trying the scenarios'
}

/** One line: "Final checks · 2 of 3: checking what changed (6 of 10 reviews) · about 4 min left"; with what is going on
 * inside the step in place of its count: "2 of 3: try it end to end · trying “Export members as CSV” (3 of 9) · …". */
export function progressLine(w: Working, now = Date.now(), named = true): string {
  const inside = insideWords(w, now)
  const count = !inside && w.count ? ` (${countWords(w.count)})` : ''
  const head = w.command === 'run' ? runWords(w) : commandWords(w.command)
  const upper = (s: string) => s.replace(/^./, (c) => c.toUpperCase())
  if (w.round) {
    // Rework inside the step says which round it is and why, in place of the step's name: "Building, attempt 3: the
    // simplicity check asked for a simpler change", "Building · Fixing what the reviews found, round 2: re-reviewing 3
    // fixes · 2 of 4 reviews done · about 6 min left".
    const words = roundWords(w.round)
    const lead = w.round.kind === 'build' && named && head === 'Building' ? [`Building, ${words}`]
      : [named ? head : '', upper(words)]
    return [...lead, inside ? soft(inside) : '', whenWords(w, now)].filter(Boolean).join(' · ')
  }
  const step = w.of > 1 ? `${w.step} of ${w.of}: ${lower(stepLabel(w.label))}` : lower(stepLabel(w.label))
  // `named`: false under a sentence that already says what is running ("Building. Nothing needed from you.").
  return [named ? head : '', `${named ? step : upper(step)}${count}`,
    inside ? soft(inside) : '', whenWords(w, now)].filter(Boolean).join(' · ')
}

/** The reviews or scenarios inside the current step, each with how it stands in words: "done in 4 min", "running,
 * 2 min so far", "waiting"; "passed", "trying now". */
export function insideList(w: Working, now = Date.now()): { id: string; name: string; state: string; words: string }[] {
  const d = w.detail
  if (!d) return []
  return d.items.map((i) => {
    if (d.unit === 'scenarios') {
      const words = i.state === 'trying' ? 'trying now' : i.state === 'waiting' ? 'waiting' : SCENARIO_WORDS[i.state] ?? i.state
      return { id: i.id, name: i.name ? `${i.id} ${i.name}` : i.id, state: i.state, words: words === 'need you' ? 'needs you' : words }
    }
    const began = at(i.started)
    const words = i.state === 'running' ? (Number.isFinite(began) ? `running, ${duration(Math.max(0, (now - began) / 1000))} so far` : 'running')
      : i.state === 'done' ? (i.took != null ? `done in ${duration(i.took)}` : 'done')
        : i.state === 'failed' ? 'did not finish' : 'waiting'
    return { id: i.id, name: i.name ?? i.id, state: i.state, words }
  })
}

/** The steps with their state and how long each took: a done one in full, the current one so far. */
export function stepList(w: Working, now = Date.now()): { label: string; state: 'done' | 'current' | 'next'; took: number | null }[] {
  const labels = (w.steps.length === w.of ? w.steps : Array.from({ length: w.of }, (_, i) => (i === w.step - 1 ? w.label : `Step ${i + 1}`))).map(stepLabel)
  const began = at(w.started)
  const r = w.round
  return labels.map((label, i) => {
    const state = i < w.step - 1 || w.state === 'done' ? 'done' : i === w.step - 1 ? 'current' : 'next'
    // The step a round is in says which one: "Check it is as simple as it can be · attempt 2".
    const round = state === 'current' && r ? ` · ${r.kind === 'build' ? `attempt ${r.n}` : `round ${r.n}`}` : ''
    return { label: label + round, state,
      took: state === 'current' ? (Number.isFinite(began) ? Math.max(0, (now - began) / 1000) : 0) : state === 'done' ? (w.took[i] ?? null) : null }
  })
}

/** The most advanced of several running commands, for the Dock's bar: the one furthest along. */
export function furthest(list: (Working | null | undefined)[], now = Date.now()): number | null {
  const going = list.filter((w): w is Working => Boolean(w && (w.state === 'running' || w.state === 'stalled')))
  return going.length ? Math.max(...going.map((w) => fraction(w, now))) : null
}
