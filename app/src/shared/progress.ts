// How far along a long command is, and roughly how long is left (lib/flowprogress.py, docs/shapes-progress.md): one
// shape for every one (plan, run, test, finish, doc, review, stack-init, machine add and update, ...). The engine
// writes it; these read it, count its time down between polls, and say it in plain words.
import { AI_TOOLS } from './models'
import { engineClause, noMachinePaths } from './display'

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
  /** Whether the step's estimate is a median of earlier runs (false: Flow's own default, nothing to go by yet), so
   * "than usual" is true; absent from an older engine, which is read as true, as before. */
  estimateKnown?: boolean
  /** Far past its usual time (lib/flowprogress.py judge: 3 times the estimate and at least 15 min past it), and the
   * estimate that is against (the round's, in a round). Only from status's judged progress; never a reason to stop it. */
  late?: boolean
  usual?: number | null
  later: number
  /** Whether the later steps' lengths are medians of earlier runs too (false: at least one is Flow's own default, so
   * what is left of the whole command is not known); absent from an older engine, read as known. */
  laterKnown?: boolean
  /** The steps the command did not do, each with why in plain words (lib/flowprogress.py Progress.skip): a follow-up
   * round's end-to-end pass while Flow may not run the PR's code. Empty from an older engine. */
  skipped: { step: number; why: string }[]
  lastOutput: string | null
  pid: number | null
  /** running | stalled (nothing written for a while, the process alive) | stopped (the process gone) | done | failed |
   * cancelled (it did not finish because the person stopped it: the engine's `chosen`, a fact noted where the stop was
   * carried out; over like done, never an alert). */
  state: 'running' | 'stalled' | 'stopped' | 'done' | 'failed' | 'cancelled'
  /** On a run that follows an attempt that did not finish: what it keeps of it (bin/flow resumed_as). */
  resumed?: Resume | null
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
  /** What the step's agents are doing, in plain words (lib/flowactivity.py, since 0.4.1): the latest action, the last
   * several (newest last), and when any of them last did anything. Absent from an older engine: the card then shows
   * what it showed before. */
  activity?: Activity | null
  actions?: Action[]
  lastActivity?: string | null
}

/** What starting a command again keeps of its last attempt (bin/flow carry_on): it carries on, with how much was done
 * where that is counted, or does all of it again (the code moved on, nothing holds, or the person's Start over). */
export interface Resume {
  mode: 'carry_on' | 'again'
  done?: number
  of?: number
  unit?: string
}

export function toResume(v: unknown): Resume | null {
  if (!v || typeof v !== 'object') return null
  const x = v as Raw
  if (x.mode !== 'carry_on' && x.mode !== 'again') return null
  const done = num(x.done)
  const of = num(x.of)
  return { mode: x.mode, ...(x.mode === 'carry_on' && done && of && str(x.unit) ? { done, of, unit: String(x.unit) } : {}) }
}

/** One thing an agent did, in plain words: "Editing orders.ts", "Running the tests". */
export interface Action {
  text: string
  at: string
  kind: string
}

/** The latest action; `open` while it is still going (a tool call whose result has not come), since `since`. */
export interface Activity extends Action {
  open: boolean
  since: string | null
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
  /** Whether the round's estimate is a median of earlier rounds like it. */
  estimateKnown?: boolean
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
  /** A running review far past the step's estimate (lib/flowprogress.py judge). */
  late?: boolean
  /** This review's or scenario's own latest action (since 0.4.1). */
  activity?: Activity | null
  /** A finished review's tool (lib/flowprogress.py review_detail `runner`): the main reviewer's, or the second look's. */
  runner?: string | null
  /** A review that is needed but could not run here (state `skipped`): why, in words ("it needs a second AI tool,
   * and none is set up here"). */
  why?: string | null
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

/** A progress event, or status's `working`, in the app's shape; null for anything else. Work that waits its turn
 * (`state: "waiting"`) has none to show: no step, no count and no clock before it has what it waits for. What it waits
 * for is said where it is listed (shared/running.ts waitOf). */
export function toWorking(v: unknown): Working | null {
  if (!v || typeof v !== 'object') return null
  const x = v as Raw
  if (x.state === 'waiting') return null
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
    ...(typeof x.estimate_known === 'boolean' ? { estimateKnown: x.estimate_known } : {}),
    ...(typeof x.later_known === 'boolean' ? { laterKnown: x.later_known } : {}),
    skipped: (Array.isArray(x.skipped) ? x.skipped : []).flatMap((k) => {
      const n = num((k as Raw | null)?.step)
      // The engine's words for it, with nothing of Flow's own by its path, file name or command.
      const said = str((k as Raw | null)?.why)
      const why = said ? engineClause(said.split('\n').find((l) => l.trim())) || 'Flow skipped this step.' : null
      return n && why ? [{ step: n, why }] : []
    }),
    ...(x.late === true ? { late: true, usual: num(x.usual_s) } : {}),
    lastOutput: str(x.last_output), pid: num(x.pid),
    // A stop the person chose (the engine's `chosen`) is over, whatever state its command ended in.
    state: x.chosen && x.state !== 'done' ? 'cancelled' : (STATES as readonly string[]).includes(String(x.state)) ? (x.state as Working['state']) : 'running',
    resumed: toResume(x.resumed),
    at: str(x.at),
    took: Array.isArray(x.took) ? x.took.map((t) => Number(t) || 0) : [],
    round: toRound(x.round),
    rework: str(x.rework),
    activity: toActivity(x.activity),
    actions: toActions(x.actions),
    lastActivity: str(x.last_activity)
  }
}

/** An action's words as the person may see them: one line, no path on this machine, nothing that reads as machinery
 * (a JSON object, a command line); the engine writes plain words, this only makes sure. */
function plain(v: unknown): string | null {
  const t = str(v)
  if (!t) return null
  const one = noPaths(t.replace(/\s+/g, ' ')).trim()
  if (!one || /^[[{<$#>]/.test(one)) return null
  return one.length > 120 ? `${one.slice(0, 119).trimEnd()}…` : one
}

function toAction(v: unknown): Action | null {
  if (!v || typeof v !== 'object') return null
  const x = v as Raw
  const text = plain(x.text)
  const when = str(x.at)
  if (!text || !when || !Number.isFinite(at(when))) return null
  return { text, at: when, kind: str(x.kind) ?? 'say' }
}

/** The engine's `activity` (the latest action), or null for anything else. */
export function toActivity(v: unknown): Activity | null {
  const a = toAction(v)
  if (!a) return null
  const x = v as Raw
  const since = str(x.since)
  return { ...a, open: x.open === true, since: since && Number.isFinite(at(since)) ? since : null }
}

/** The engine's `actions`, newest last, with a repeat of the one before it folded into it (the later one kept). */
function toActions(v: unknown): Action[] {
  const list = (Array.isArray(v) ? v : []).map(toAction).filter((a): a is Action => Boolean(a))
  return list.filter((a, i) => list[i + 1]?.text !== a.text).slice(-12)
}

function toRound(v: unknown): Round | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Raw
  const n = num(r.n)
  if ((r.kind !== 'build' && r.kind !== 'fix') || !n) return null
  return { kind: r.kind, n, of: num(r.of), why: str(r.why), doing: str(r.doing), count: num(r.count), started: str(r.started), estimate: num(r.estimate_s),
    ...(typeof r.estimate_known === 'boolean' ? { estimateKnown: r.estimate_known } : {}) }
}

const NOW = ['setup', 'trying', 'report', 'done'] as const

function toDetail(v: unknown): Detail | null {
  if (!v || typeof v !== 'object') return null
  const x = v as Raw
  if (x.unit !== 'reviews' && x.unit !== 'scenarios') return null
  const items = (Array.isArray(x.items) ? x.items : []).filter((i): i is Raw => Boolean(i && typeof i === 'object') && Boolean(str((i as Raw).id)))
    .slice(0, 60).map((i) => ({ id: String(i.id), name: str(i.name) ? noPaths(String(i.name)) || null : null, state: String(i.state ?? 'waiting'), started: str(i.started), took: num(i.took),
      ...(i.late === true ? { late: true } : {}),
      ...(str(i.runner) ? { runner: String(i.runner) } : {}),
      ...(str(i.why) ? { why: noPaths(String(i.why)) } : {}),
      ...(toActivity(i.activity) ? { activity: toActivity(i.activity) } : {}) }))
  const r = x.retest && typeof x.retest === 'object' ? (x.retest as Raw) : null
  const retest = r && num(r.of) ? { of: num(r.of)!, rerun: num(r.rerun), because: str(r.because) } : null
  return { unit: x.unit, now: (NOW as readonly string[]).includes(String(x.now)) ? (x.now as Detail['now']) : null, listed: x.listed === true, items, ...(retest ? { retest } : {}) }
}

/** A name with any path on this machine taken out: the summary never shows one. Flow's own files and commands are in
 * words first (shared/display.ts flowWords). */
export const noPaths = (s: string) => noMachinePaths(s).replace(/\s+/g, ' ').trim()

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
  const last = lastMoved(w)
  const idle = Number.isFinite(last) ? Math.max(0, (now - last) / 1000) : 0
  if (estimate == null) return { took, left: null, over: false, idle }
  return { took, left: Math.max(estimate - took, 0) + w.later, over: took > estimate, idle }
}

/** When the step last did anything: its agents' last action (since 0.4.1), else the last time it wrote output. */
function lastMoved(w: Working): number {
  const acted = Math.max(at(w.lastActivity ?? null), at(w.activity?.at ?? null))
  return Number.isFinite(acted) ? acted : at(w.lastOutput)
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

/** A running clock: "0:07", "4:12", "1:04:12". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const p = (n: number) => String(n).padStart(2, '0')
  const h = Math.floor(s / 3600)
  return h ? `${h}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`
}

/** How long ago, counting up every second while it is short: "just now" (under 5 s), "12 s ago", "3 min ago",
 * "1 h 5 min ago". Floored, so it never jumps back between polls. */
export function ago(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 5) return 'just now'
  if (s < 60) return `${s} s ago`
  return `${span(s)} ago`
}

/** "12 s", "3 min", "1 h 5 min": floored, for what is still counting. */
function span(s: number): string {
  if (s < 60) return `${s} s`
  const min = Math.floor(s / 60)
  if (min < 60) return `${min} min`
  return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`
}

/** Whether the engine says what its agents are doing (0.4.1 on): an older one's card shows what it showed before. */
export const tellsActivity = (w: Working | null | undefined): boolean => Boolean(w && (w.activity || w.actions?.length || w.lastActivity))

/** The latest action to show: the engine's `activity`, else the newest of its `actions`. */
export function latestAction(w: Working): Activity | null {
  if (w.activity) return w.activity
  const last = w.actions?.[w.actions.length - 1]
  return last ? { ...last, open: false, since: null } : null
}

/** An action's age: "just now", "12 s ago"; one still going says how long it has been going: "for 2 min". */
export function actionAge(a: Activity, now = Date.now()): string {
  if (a.open) {
    const began = at(a.since ?? a.at)
    const s = Number.isFinite(began) ? Math.max(0, Math.floor((now - began) / 1000)) : 0
    return s < 5 ? 'just now' : `for ${span(s)}`
  }
  const t = at(a.at)
  return ago(Number.isFinite(t) ? (now - t) / 1000 : 0)
}

/** The live line under a running step: "Editing orders.ts · just now", "Running the tests · for 2 min". */
export const activityLine = (a: Activity, now = Date.now()) => `${a.text} · ${actionAge(a, now)}`

/** A stalled step's line, naming the last thing it did and how long it has been quiet: "Nothing new for 6 min · last:
 * Running the tests". (The action's own words stay as the engine wrote them, so no past tense is made up.) */
export function stallLine(w: Working, now = Date.now()): string {
  const quiet = `Nothing new for ${duration(timing(w, now).idle)}`
  const last = latestAction(w)
  return last ? `${quiet} · last: ${last.text}` : quiet
}

/** The last actions, newest first, each with its age, at most `most`; the latest one says so while it is going. */
export function recentActions(w: Working, now = Date.now(), most = 8): { text: string; age: string; at: string; open: boolean }[] {
  const latest = w.activity
  const list: Activity[] = (w.actions ?? []).map((a) => ({ ...a, open: false, since: null }))
  const top = list[list.length - 1]
  if (latest && (!top || top.text !== latest.text)) list.push(latest)
  else if (latest && top) list[list.length - 1] = latest
  return list.reverse().slice(0, most).map((a) => ({ text: a.text, age: actionAge(a, now), at: a.at, open: a.open }))
}

// What each command Flow runs with progress is, in the card's words (lib/flowprogress.py STEPS, and the commands that
// keep their own: delete, done, stack-teardown), and what each request that starts work on a card starts, from the
// click until its command holds the card (shared/intent.ts asked): every one has its own words.
const COMMANDS: Record<string, string> = {
  plan: 'Planning', approve: 'Reviewing the plan', 'revise-plan': 'Revising the plan with your answers', run: 'Building', test: 'Testing', finish: 'Final checks', doc: 'Updating Behavior and How it’s built',
  review: 'Reviewing', 'stack-init': 'Setting up how it runs', 'stack-up': 'Starting it', 'stack-teardown': 'Stopping the app', app: 'Starting it', 'review-start': 'Starting the review', 'machine-add': 'Adding the machine',
  'machine-update': 'Updating Flow', glance: 'Reading the PR', address: 'Working through the review', tests: 'Writing test scenarios', fix: 'Making the fixes',
  'draft-comments': 'Drafting comments', 'update-base': 'Bringing in the base branch', followup: 'Checking the new commits', 'run-code': 'Trying their code end to end',
  pr: 'Opening the pull request', 'pr-now': 'Opening the pull request', comments: 'Posting the comments', replies: 'Posting your replies', post: 'Posting to the pull request',
  'replies-push': 'Pushing your fixes and posting your replies', done: 'Cleaning up', delete: 'Deleting the card', 'merge-check': 'Checking the merge',
  change: 'Changing what it does', discuss: 'Working on it', next: 'Building',
  // Requests whose work has no progress of its own to name it, until it shows.
  setup: 'Setting up the test step', replay: 'Replaying the test', fixes: 'Checking your edits', 'address-prepare': 'Drafting your reply',
  repair: 'Repairing Flow’s setup', 'done-mark': 'Marking it done', 'done-merge': 'Merging the pull request',
  'change-match': 'Making the code match the plan', 'change-here': 'Making the change here', 'change-undo': 'Undoing your edit',
  'change-new-card': 'Setting it aside for a new change'
}
/** A command in the card's words; one it does not know is "Working on it", never its key. */
export const commandWords = (command: string) => COMMANDS[command] ?? 'Working on it'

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

/** Whether the estimate the step is timed against (its round's, in a round) is a median of earlier runs: "than
 * usual", else Flow's own default, "than expected". An older engine does not say, and is read as known. */
const knownEstimate = (w: Working) => (w.round && w.round.estimate != null ? w.round.estimateKnown : w.estimateKnown) !== false

/** The time part: "about 4 min left", "longer than usual", far past it (the engine's `late`) "much longer than
 * usual", or, stalled or stopped, what happened. No time left is given on a guess: when this step's estimate, or a
 * later step's, is Flow's own default (no earlier run to go by), there is no figure. */
export function whenWords(w: Working, now = Date.now()): string {
  const t = timing(w, now)
  if (w.state === 'stopped') return 'Stopped before it finished'
  // An engine that says what its agents do names the last one on the line under this one (stallLine).
  if (w.state === 'stalled') return tellsActivity(w) ? '' : `No output for ${duration(t.idle)}, still running`
  const than = knownEstimate(w) ? 'than usual' : 'than expected'
  if (w.late) return `much longer ${than}`
  if (t.left == null) return ''
  if (t.over) return `longer ${than}`
  if (!knownEstimate(w) || w.laterKnown === false) return ''
  return timeLeft(t.left)
}

/** A step far past its usual time (the engine's `late`, never guessed here), in a sentence under it: "Still running,
 * much longer than usual (usually about 5 min). You can let it finish or stop it." Flow never stops it for being late:
 * the person decides. Null for any other step. */
export function lateLine(w: Working): string | null {
  if (!w.late || w.state !== 'running') return null
  const known = knownEstimate(w)
  const usual = w.usual != null ? ` (${known ? 'usually' : 'expected'} about ${duration(w.usual)})` : ''
  return `Still running, much longer ${known ? 'than usual' : 'than expected'}${usual}. You can let it finish or stop it.`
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
export const scenarioName = (i: DetailItem) => (i.name ? `“${i.name}”` : 'a test')

/**
 * A review's or scenario's name as the person may see it, never its id ("T2" means nothing to them): its name (the
 * engine's, or the card's own title for that scenario, withItemNames in shared/running.ts); else an id that is a plain
 * word ("security" → "Security"); else "A test" or "A review".
 */
export function itemName(i: DetailItem, unit: Detail['unit']): string {
  if (i.name) return i.name
  if (/^[a-z][a-z]+(?:[-_ ][a-z]+)*$/.test(i.id)) return i.id.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase())
  return unit === 'reviews' ? 'A review' : 'A test'
}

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

/** What a running test pass is on, in a line: "Testing 4 of 19: Export members as CSV" (N of M only when the pass has
 * a list to work through), its setup, or its write-up. Null when this is no running test pass, or it has named no
 * scenario yet. */
export function testingWords(w: Working | null): string | null {
  const d = w?.detail
  if (!w || !d || d.unit !== 'scenarios' || (w.state !== 'running' && w.state !== 'stalled')) return null
  if (d.now === 'setup') return 'Setting up the app and its data'
  if (d.now === 'report') return 'Writing up what it found'
  const at = d.items.findIndex((i) => i.state === 'trying')
  if (at < 0 || !d.items[at].name) return null
  return `Testing${d.listed ? ` ${at + 1} of ${d.items.length}` : ''}: ${d.items[at].name}`
}

/** How many of the step's batch have finished, for one short line about it beside other work: "6 of 10 reviews done",
 * "4 of 12 scenarios"; null when the engine does not say. */
export function batchWords(w: Working): string | null {
  const ran = w.detail?.unit === 'reviews' ? w.detail.items.filter((i) => i.state !== 'skipped') : []
  if (ran.length) return `${ran.filter((i) => i.state === 'done' || i.state === 'failed').length} of ${plural(ran.length, 'review')} done`
  return w.count ? countWords(w.count) : null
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
    // A lane that could not run here (the second look with no second AI tool) is no review to wait for: said apart.
    const ran = d.items.filter((i) => i.state !== 'skipped')
    const notRun = d.items.filter((i) => i.state === 'skipped').map((i) => itemName(i, 'reviews'))
    const skipped = notRun.length ? `${names(notRun)} not run` : ''
    if (!ran.length) return skipped || null
    const done = ran.filter((i) => i.state === 'done' || i.state === 'failed').length
    const running = ran.filter((i) => i.state === 'running').map((i) => itemName(i, 'reviews'))
    if (done === ran.length) return [`All ${plural(done, 'review')} done`, skipped].filter(Boolean).join(' · ')
    const head = `${done} of ${plural(ran.length, 'review')} done`
    if (running.length) return [`${head} · ${names(running)} still running`, skipped].filter(Boolean).join(' · ')
    return [`${head} · ${ran.length - done} waiting to start`, skipped].filter(Boolean).join(' · ')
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
 * 2 min so far" (far past the step's usual time: "running, 4 h 35 min so far · usually about 5 min"), "waiting",
 * "not run" with why; "passed", "trying now". A review that ran on another tool than most of them did says which
 * ("done in 3 min on Claude Code": the second look's). */
export function insideList(w: Working, now = Date.now()): { id: string; name: string; state: string; words: string; doing: string | null; doingAt: string | null; why: string | null }[] {
  const d = w.detail
  if (!d) return []
  const tools = d.items.map((i) => i.runner).filter((r): r is string => Boolean(r))
  const count = (r: string) => tools.filter((x) => x === r).length
  const most = [...tools].sort((a, b) => count(b) - count(a))[0]
  const toolOf = (r: string) => AI_TOOLS.find((t) => t.id === r)?.title ?? r
  return d.items.map((i) => {
    // A review or scenario under way says its own latest action (0.4.1 on): "Reading orders.ts · 12 s ago".
    const going = i.state === 'running' || i.state === 'trying'
    const own = going && i.activity ? { doing: activityLine(i.activity, now), doingAt: i.activity.at } : { doing: null, doingAt: null }
    if (d.unit === 'scenarios') {
      const words = i.state === 'trying' ? 'trying now' : i.state === 'waiting' ? 'waiting' : SCENARIO_WORDS[i.state] ?? i.state
      return { id: i.id, name: itemName(i, 'scenarios'), state: i.state, words: words === 'need you' ? 'needs you' : words, ...own, why: null }
    }
    const began = at(i.started)
    // A review far past the step's usual time (the engine's per-review `late`) says what it is usually.
    const usual = i.late && w.estimate != null ? ` · ${w.estimateKnown === false ? 'expected' : 'usually'} about ${duration(w.estimate)}` : ''
    const on = i.runner && i.runner !== most ? ` on ${toolOf(i.runner)}` : ''
    const words = i.state === 'running' ? (Number.isFinite(began) ? `running, ${duration(Math.max(0, (now - began) / 1000))} so far${usual}` : 'running')
      : i.state === 'done' ? (i.took != null ? `done in ${duration(i.took)}${on}` : `done${on}`)
        : i.state === 'failed' ? `did not finish${on}` : i.state === 'skipped' ? 'not run' : 'waiting'
    return { id: i.id, name: itemName(i, 'reviews'), state: i.state, words, ...own, why: i.state === 'skipped' ? i.why ?? null : null }
  })
}

export type StepState = 'done' | 'current' | 'next' | 'skipped'

/** The steps with their state and how long each took: a done one in full, the current one so far. A step the command
 * did not do is `skipped`, with why, wherever the command is: never done, never the one running. */
export function stepList(w: Working, now = Date.now()): { label: string; state: StepState; took: number | null; why?: string }[] {
  const labels = (w.steps.length === w.of ? w.steps : Array.from({ length: w.of }, (_, i) => (i === w.step - 1 ? w.label : `Step ${i + 1}`))).map(stepLabel)
  const began = at(w.started)
  const r = w.round
  return labels.map((label, i) => {
    const skip = w.skipped.find((k) => k.step === i + 1)
    if (skip) return { label, state: 'skipped' as const, took: null, why: skip.why }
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
