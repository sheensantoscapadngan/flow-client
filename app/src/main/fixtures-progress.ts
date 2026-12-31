// Demo progress for the fixture source (lib/flowprogress.py's shape, shared/progress.ts). Off unless
// FLOW_APP_DEMO_PROGRESS is set:
//   "1"        the building card runs `flow run` through its steps from the app's start, a step every few seconds,
//              Finish takes its three steps before the card is finished, and the plan-ready card's plan is not
//              reviewed yet: Send plan for review takes approve's two steps before it builds;
//   "stalled"  the building card has written nothing for 6 minutes while it runs (stalled), and the card ready to
//              test lost its `flow finish` partway (stopped).
//   "review"   the reviewing card's `flow review` is writing the walkthrough (step 3 of 3, 4 of 12 parts) and stays
//              there until a test moves it on;
//   "round"    the reviewing card's follow-up round (`flow followup`) is checking the walkthrough (step 6 of 6): it
//              skipped its end-to-end pass because Flow may not run the author's code, and no earlier round gives
//              an estimate to go by;
//   "quick"    as "1" for the building card, whose build runs the Quick preset's lanes: it lists four steps, with no
//              simplicity check, and its one review is Bugs (lib/flowprogress.py steps_for);
//   "simple"   the same with Simplicity as its only lane: four steps, with no "Review it";
//   "testing"  the building card's `flow run` is trying it end to end (step 5 of 5), one scenario passed, one failed
//              and the third being tried, and stays there.
//   "late"     the building card's reviews have run 4 h 35 min, against a usual 10 min: the engine calls the step and
//              its two running reviews `late` (lib/flowprogress.py judge), and the card says so, with Stop.
//   "activity" the building card is 4 min 12 s into building it, its last action 12 s ago, and the reviewing card's
//              reviews are under way, each running one with its own latest action; every time is counted from
//              FLOW_APP_DEMO_NOW (ms), so a test that fixes the window's clock there reads exact ages. A test adds an action
//              with globalThis.flowDemoAct(card, { text, kind, open, ago }) in the main process.
// Every mode carries what the agents are doing (`activity`, `actions`, `last_activity`, and a running review's or a
// scenario's own `activity`), as lib/flowprogress.py writes it since 0.4.1; FLOW_APP_DEMO_OLD_ENGINE leaves them out,
// as an older engine does.
// FLOW_APP_DEMO_STEP_MS: how long each demo step takes (default 4000).

type Step = [phase: string, label: string, estimate: number]

const RUN: Step[] = [['implement', 'Build it', 1200], ['simplicity', 'Check it is as simple as it can be', 300],
  ['reviews', 'Review it', 600], ['autofix', 'Fix what the reviews found', 900], ['test', 'Try it end to end', 900]]
// A build lists only the steps its lanes make it run: Quick has no simplicity check, Simplicity alone no reviews.
const RUN_QUICK = RUN.filter((s) => s[0] !== 'simplicity')
const RUN_SIMPLE = RUN.filter((s) => s[0] !== 'reviews')
const FINISH: Step[] = [['retest', 'Run the tests again', 600], ['verify', 'Check what changed', 300], ['pr', 'Write the PR description', 180]]
const DRAFT: Step[] = [['draft', 'Write a comment for each finding raised', 90]]
const REVIEW: Step[] = [['reviews', 'Review it', 600], ['test', 'Try it end to end', 900], ['doc', 'Write the walkthrough', 600]]
const ROUND: Step[] = [['check', 'Check your comments', 300], ['reviews', 'Review the new commits', 600], ['confirm', 'Confirm findings', 300],
  ['doc', 'Update the walkthrough', 300], ['test', 'Try it end to end', 900], ['doc-check', 'Check the walkthrough', 300]]
const APPROVE: Step[] = [['writing', "Tidy the plan's wording", 300], ['plan-review', 'Review the plan', 300]]
const STEPS: Record<DemoCommand, Step[]> = { run: RUN, finish: FINISH, 'draft-comments': DRAFT, review: REVIEW, approve: APPROVE }
type DemoCommand = 'run' | 'finish' | 'draft-comments' | 'review' | 'approve'

// What the agents do in each demo step, in the engine's plain words (lib/flowactivity.py), in order.
const ACTS: Record<string, [text: string, kind: string][]> = {
  implement: [['Reading login.ts', 'read'], ['Searching the code', 'search'], ['Editing login.ts', 'edit'], ['Editing rate-limit.ts', 'edit'], ['Running the tests', 'run']],
  simplicity: [['Reading login.ts', 'read'], ['Checking it is as simple as it can be', 'say']],
  reviews: [['Reading the changes', 'read'], ['Searching the code', 'search'], ['Reading the tests', 'read']],
  autofix: [['Editing login.ts', 'edit'], ['Running the tests', 'run']],
  test: [['Starting the app', 'run'], ['Using the app in the browser', 'browser']],
  retest: [['Running the tests', 'run']], verify: [['Reading the changes', 'read']], pr: [['Writing the description', 'say']],
  doc: [['Writing the walkthrough', 'say']], writing: [['Reading the plan', 'read']], 'plan-review': [['Reading the plan', 'read']],
  draft: [['Writing the comments', 'say']]
}
type Act = { text: string; at: string; kind: string; open?: boolean; since?: string | null }

// The reviews and the scenarios inside the demo's steps (the engine's `detail`).
const LANES = ['Bugs', 'Second look at bugs', 'Simplicity', 'Security', 'Impact', 'Robustness', 'Conventions', 'Maintainability', 'Usability', 'Integrations']
const SCENARIOS = [['T1', 'Five wrong passwords lock the login for a minute'], ['T2', 'A right password after the lock still waits'],
  ['T3', 'Another account is not locked'], ['T4', 'The lock message says how long to wait']]

/** What is going on inside a demo step, `within` (0..1) of the way through it. */
function detail(phase: string, within: number, stepBegan: number, lanes = LANES): Record<string, unknown> | null {
  if (phase === 'reviews') {
    const done = Math.min(lanes.length, Math.floor(within * lanes.length))
    return { unit: 'reviews', items: lanes.map((name, i) => ({
      id: `review-${i}`, name, state: i < done ? 'done' : i < done + 2 ? 'running' : 'waiting',
      started: i >= done && i < done + 2 ? local(stepBegan) : null, took: i < done ? 140 + i * 25 : null })) }
  }
  if (phase === 'test') {
    const at = within * (SCENARIOS.length + 1) - 1
    if (at < 0) return { unit: 'scenarios', now: 'setup', listed: true, items: SCENARIOS.map(([id, name]) => ({ id, name, state: 'waiting' })) }
    const trying = Math.floor(at)
    // T2 comes without its name, as an engine sometimes sends it: the card never shows the bare id.
    return { unit: 'scenarios', now: 'trying', listed: true, items: SCENARIOS.map(([id, name], i) => ({
      id, ...(id === 'T2' ? {} : { name }), state: i < trying ? (i === 1 ? 'fail' : 'pass') : i === trying ? 'trying' : 'waiting' })) }
  }
  return null
}

const local = (ms: number) => {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

interface Run {
  command: string
  steps: Step[]
  began: number
  /** Stalled: frozen at this step, its last output long ago. Stopped: its process gone. `stepAgo`: how long ago the
   * step started, in seconds (default 7 min). */
  frozen?: { step: number; idle: number; state: 'running' | 'stopped'; within?: number; stepAgo?: number; late?: boolean }
  /** Actions a test added (globalThis.flowDemoAct), newest last. */
  acts?: Act[]
  done?: () => void
  /** How long each step takes, when not FLOW_APP_DEMO_STEP_MS. */
  stepMs?: number
  /** Steps the command did not do, with why (lib/flowprogress.py Progress.skip). */
  skipped?: { step: number; why: string }[]
  /** No earlier run to go by: the estimates are Flow's own defaults (`estimate_known`, `later_known` false). */
  guessed?: boolean
  /** The reviews its reviews step runs, when not every one (LANES). */
  lanes?: string[]
}

export class DemoProgress {
  private runs = new Map<string, Run>()
  readonly mode = process.env.FLOW_APP_DEMO_PROGRESS || ''
  private stepMs = Number(process.env.FLOW_APP_DEMO_STEP_MS) || 4000
  /** "activity": every time counted from here, so a test with the window's clock fixed reads exact ages. */
  private anchor = this.mode === 'activity' ? Number(process.env.FLOW_APP_DEMO_NOW) || Date.now() : null
  private old = Boolean(process.env.FLOW_APP_DEMO_OLD_ENGINE)
  private clock = () => this.anchor ?? Date.now()

  constructor() {
    const now = this.clock()
    if (this.mode === 'activity') {
      this.runs.set('login-rate-limit', { command: 'run', steps: RUN, began: now - 252_000, frozen: { step: 1, idle: 12, state: 'running', within: 0.6, stepAgo: 252 } })
      this.runs.set('review-search-filters', { command: 'review', steps: REVIEW, began: now - 7 * 60_000, frozen: { step: 1, idle: 3, state: 'running', within: 0.4 } })
      // A test adds an action as the engine would write it: `ago` seconds before the anchor (negative: after it).
      ;(globalThis as { flowDemoAct?: (card: string, a: { text: string; kind?: string; open?: boolean; ago?: number }) => void }).flowDemoAct = (card, a) => {
        const r = this.runs.get(card)
        if (!r) return
        const at = local(now - (a.ago ?? 0) * 1000)
        r.acts = [...(r.acts ?? []), { text: a.text, kind: a.kind ?? 'say', at, open: Boolean(a.open), since: a.open ? at : null }]
      }
    }
    if (this.mode === '1') this.runs.set('login-rate-limit', { command: 'run', steps: RUN, began: now })
    if (this.mode === 'quick') this.runs.set('login-rate-limit', { command: 'run', steps: RUN_QUICK, began: now, lanes: ['Bugs'] })
    if (this.mode === 'simple') this.runs.set('login-rate-limit', { command: 'run', steps: RUN_SIMPLE, began: now })
    if (this.mode === 'stalled') {
      this.runs.set('login-rate-limit', { command: 'run', steps: RUN, began: now - 20 * 60_000, frozen: { step: 3, idle: 6 * 60, state: 'running' } })
      this.runs.set('members-csv', { command: 'finish', steps: FINISH, began: now - 9 * 60_000, frozen: { step: 2, idle: 4 * 60, state: 'stopped' } })
    }
    if (this.mode === 'testing') this.runs.set('login-rate-limit', { command: 'run', steps: RUN, began: now - 40 * 60_000, frozen: { step: 5, idle: 5, state: 'running', within: 0.6 } })
    if (this.mode === 'late')
      this.runs.set('login-rate-limit', { command: 'run', steps: RUN, began: now - 5 * 3600_000, frozen: { step: 3, idle: 5, state: 'running', within: 0.4, stepAgo: 16_500, late: true } })
    if (this.mode === 'round')
      this.runs.set('review-search-filters', { command: 'followup', steps: ROUND, began: now - 14 * 60_000, guessed: true,
        frozen: { step: 6, idle: 5, state: 'running', stepAgo: 60 },
        skipped: [{ step: 5, why: "priya isn't a member of this repository, so Flow hasn't run their code." }] })
    if (this.mode === 'review') this.runs.set('review-search-filters', { command: 'review', steps: REVIEW, began: now - 12 * 60_000, frozen: { step: 3, idle: 5, state: 'running' } })
  }

  /** Ends a card's demo command at once (a test moving the card on). */
  end(card: string) {
    this.runs.delete(card)
  }

  get on() {
    return this.mode === '1'
  }

  /** Starts a demo command on a card; `done` runs when its last step ends. Approve's run ends with it: the card's plan
   * is reviewed, and the run it goes on to is the card's own. */
  start(card: string, command: DemoCommand, done?: () => void, stepMs?: number) {
    const end = command === 'approve' ? () => (this.unreviewedCards.delete(card), this.runs.delete(card), done?.()) : done
    this.runs.set(card, { command, steps: STEPS[command], began: Date.now(), done: end, stepMs })
  }

  /** The plan-ready card, in mode "1", until approve has run on it: its plan review has not run yet. */
  private unreviewedCards = new Set(this.mode === '1' ? ['webhook-retries'] : [])
  unreviewed(card: string): boolean {
    return this.unreviewedCards.has(card)
  }

  /** The card's progress as `flow status` has it (`working`), or null. */
  working(card: string, now = this.clock()): Record<string, unknown> | null {
    const r = this.runs.get(card)
    if (!r) return null
    const of = r.steps.length
    const ms = r.stepMs ?? this.stepMs
    const f = r.frozen
    const at = f ? f.step - 1 + (f.within ?? 0.4) : (now - r.began) / ms
    const finished = !f && at >= of
    if (finished && r.done) {
      const done = r.done
      r.done = undefined
      done()
    }
    const i = Math.min(Math.floor(at), of - 1)
    const stepBegan = f ? now - (f.stepAgo ?? 420) * 1000 : r.began + i * ms
    const [phase, label, estimate] = r.steps[i]
    const within = f ? (f.within ?? 0.4) : at - i
    const lanes = r.lanes ?? LANES
    const count = phase === 'reviews' ? { done: Math.min(lanes.length, Math.floor(within * lanes.length)), of: lanes.length, unit: 'reviews' }
      : phase === 'doc' ? { done: Math.floor(within * 12), of: 12, unit: 'parts' } : null
    // The estimate scaled so the bar and the time left move as the demo does.
    const est = f ? estimate : Math.round(ms / 1000 * (estimate / 300))
    const inside = detail(phase, within, stepBegan, lanes)
    // Far past its usual time, as the engine judges it: the step, and each review still running.
    if (f?.late && Array.isArray(inside?.items))
      for (const x of inside.items as Record<string, unknown>[]) if (x.state === 'running') x.late = true
    const late = f?.late ? { late: true, usual_s: est, estimate_known: true } : {}
    const acts = this.old ? null : activity(r, phase, within, stepBegan, now, ms, inside)
    return {
      command: r.command, phase, step: i + 1, of, label, steps: r.steps.map((s) => s[1]), count, detail: inside, ...acts,
      started: local(stepBegan), command_started: local(r.began), estimate_s: est, ...late,
      ...(r.guessed ? { estimate_known: false, later_known: false } : {}), skipped: r.skipped ?? [],
      later_s: r.steps.slice(i + 1).reduce((n, s) => n + (f ? s[2] : Math.round(ms / 1000 * (s[2] / 300))), 0),
      took: r.steps.slice(0, i).map((s) => (f ? Math.round(s[2] * 0.8) : Math.round(ms / 1000))),
      last_output: local(f ? now - f.idle * 1000 : now - 1000), pid: f?.state === 'stopped' ? 0 : process.pid,
      state: finished ? 'done' : f?.state === 'stopped' ? 'stopped' : f && f.idle >= 300 ? 'stalled' : 'running',
      at: local(now)
    }
  }
}

/**
 * What the step's agents are doing, as lib/flowprogress.py writes it (0.4.1): the actions so far (newest last, at most
 * 12), the latest (`activity`, open while it is still going), when they last did anything, and each running review's or
 * trying scenario's own latest action (in `inside`, which it fills). A frozen step's last action is `idle` seconds old;
 * a moving one's go by as the step does.
 */
function activity(r: Run, phase: string, within: number, stepBegan: number, now: number, ms: number, inside: Record<string, unknown> | null) {
  const list = ACTS[phase] ?? [['Working on it', 'say']]
  const f = r.frozen
  const last = f ? now - f.idle * 1000 : now
  const span = Math.max(1, last - stepBegan)
  const upto = f ? list.length : Math.max(1, Math.min(list.length, Math.ceil(within * list.length)))
  const acts: Act[] = list.slice(0, upto).map(([text, kind], i, all) =>
    ({ text, kind, at: local(f ? last - (all.length - 1 - i) * Math.min(60_000, span / all.length) : stepBegan + (i * ms) / list.length) }))
  acts.push(...(r.acts ?? []))
  const latest = acts[acts.length - 1]
  // Each review under way, or the scenario being tried, says its own latest action.
  const items = Array.isArray(inside?.items) ? (inside.items as Record<string, unknown>[]) : []
  const going = items.filter((x) => x.state === 'running' || x.state === 'trying')
  const OWN = ['Searching the code', 'Reading the tests', 'Reading the changes']
  going.forEach((x, k) => {
    const ago = f && f.idle >= 300 ? f.idle : going.length - 1 - k === 0 ? (f?.idle ?? 0) : 12
    x.activity = x.state === 'trying' ? { text: 'Using the app in the browser', kind: 'browser', at: local(now - 40_000), open: true, since: local(now - 40_000) }
      : { text: OWN[k % OWN.length], kind: k ? 'read' : 'search', at: local(now - ago * 1000), open: false, since: null }
  })
  const own = going.map((x) => x.activity as Act).filter((a) => a.open)
  const top = own[0] && !r.acts?.length ? own[0] : { ...latest, open: Boolean(latest.open), since: latest.since ?? null }
  return { activity: top, actions: acts.slice(-12).map(({ text, at, kind }) => ({ text, at, kind })), last_activity: top.open ? local(now) : top.at }
}

/**
 * One demo command's progress, moved by the demo itself, as lib/flowprogress.py's Progress is by the engine:
 * `step(n)`, `end(state)`, and `event()` for a stream line or a status field.
 */
export class DemoSteps {
  private n = 0
  private began = Date.now()
  private stepBegan = this.began
  private took: number[] = []
  private state: 'running' | 'done' | 'failed' | 'stopped' = 'running'
  constructor(readonly command: string, private steps: Step[], first = 1) {
    this.step(first)
  }

  step(n: number) {
    if (n <= this.n || this.state !== 'running') return
    const now = Date.now()
    if (this.n) this.took.push(Math.round((now - this.stepBegan) / 1000), ...Array(n - this.n - 1).fill(0))
    this.n = n
    this.stepBegan = now
  }

  end(state: 'done' | 'failed' | 'stopped' = 'done') {
    if (this.state !== 'running') return
    if (state === 'done') this.took.push(Math.round((Date.now() - this.stepBegan) / 1000))
    this.state = state
  }

  event(): Record<string, unknown> {
    const [phase, label, estimate] = this.steps[this.n - 1]
    return {
      command: this.command, phase, step: this.n, of: this.steps.length, label, steps: this.steps.map((s) => s[1]), count: null,
      started: local(this.stepBegan), command_started: local(this.began), estimate_s: estimate,
      later_s: this.steps.slice(this.n).reduce((t, s) => t + s[2], 0), took: [...this.took], last_output: local(Date.now()),
      pid: process.pid, state: this.state, at: local(Date.now())
    }
  }
}

/** The steps of the home server's own long work (lib/flowprogress.py STEPS), for the demo. */
export const APP_STEPS: Step[] = [['building', 'Get the app image', 30], ['restoring', 'Restore its data', 60], ['starting', 'Start it', 60],
  ['waiting', 'Wait for it to answer', 60]]
export const GLANCE_STEPS: Step[] = [['read', 'Read the PR and its diff', 10], ['glance', 'Say what it changes', 45]]
export const REVIEW_START_STEPS: Step[] = [['clone', 'Get the code', 120], ['card', 'Make the review card', 20]]
