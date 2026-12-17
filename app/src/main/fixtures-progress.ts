// Demo progress for the fixture source (lib/flowprogress.py's shape, shared/progress.ts). Off unless
// FLOW_APP_DEMO_PROGRESS is set:
//   "1"        the building card runs `flow run` through its steps from the app's start, a step every few seconds,
//              Finish takes its three steps before the card is finished, and the plan-ready card's plan is not
//              reviewed yet: Send plan for review takes approve's two steps before it builds;
//   "stalled"  the building card has written nothing for 6 minutes while it runs (stalled), and the card ready to
//              test lost its `flow finish` partway (stopped).
//   "review"   the reviewing card's `flow review` is writing the walkthrough (step 3 of 3, 4 of 12 parts) and stays
//              there until a test moves it on;
//   "testing"  the building card's `flow run` is trying it end to end (step 5 of 5), one scenario passed, one failed
//              and the third being tried, and stays there.
// FLOW_APP_DEMO_STEP_MS: how long each demo step takes (default 4000).

type Step = [phase: string, label: string, estimate: number]

const RUN: Step[] = [['implement', 'Build it', 1200], ['simplicity', 'Check it is as simple as it can be', 300],
  ['reviews', 'Review it', 600], ['autofix', 'Fix what the reviews found', 900], ['test', 'Try it end to end', 900]]
const FINISH: Step[] = [['retest', 'Run the tests again', 600], ['verify', 'Check what changed', 300], ['pr', 'Write the PR description', 180]]
const DRAFT: Step[] = [['draft', 'Write a comment for each finding raised', 90]]
const REVIEW: Step[] = [['reviews', 'Review it', 600], ['test', 'Try it end to end', 900], ['doc', 'Write the walkthrough', 600]]
const APPROVE: Step[] = [['writing', "Tidy the plan's wording", 300], ['plan-review', 'Review the plan', 300]]
const STEPS: Record<DemoCommand, Step[]> = { run: RUN, finish: FINISH, 'draft-comments': DRAFT, review: REVIEW, approve: APPROVE }
type DemoCommand = 'run' | 'finish' | 'draft-comments' | 'review' | 'approve'

// The reviews and the scenarios inside the demo's steps (the engine's `detail`).
const LANES = ['Bugs', 'Second look at bugs', 'Simplicity', 'Security', 'Impact', 'Robustness', 'Conventions', 'Maintainability', 'Usability', 'Integrations']
const SCENARIOS = [['T1', 'Five wrong passwords lock the login for a minute'], ['T2', 'A right password after the lock still waits'],
  ['T3', 'Another account is not locked'], ['T4', 'The lock message says how long to wait']]

/** What is going on inside a demo step, `within` (0..1) of the way through it. */
function detail(phase: string, within: number, stepBegan: number): Record<string, unknown> | null {
  if (phase === 'reviews') {
    const done = Math.min(LANES.length, Math.floor(within * LANES.length))
    return { unit: 'reviews', items: LANES.map((name, i) => ({
      id: `review-${i}`, name, state: i < done ? 'done' : i < done + 2 ? 'running' : 'waiting',
      started: i >= done && i < done + 2 ? local(stepBegan) : null, took: i < done ? 140 + i * 25 : null })) }
  }
  if (phase === 'test') {
    const at = within * (SCENARIOS.length + 1) - 1
    if (at < 0) return { unit: 'scenarios', now: 'setup', listed: true, items: SCENARIOS.map(([id, name]) => ({ id, name, state: 'waiting' })) }
    const trying = Math.floor(at)
    return { unit: 'scenarios', now: 'trying', listed: true, items: SCENARIOS.map(([id, name], i) => ({
      id, name, state: i < trying ? (i === 1 ? 'fail' : 'pass') : i === trying ? 'trying' : 'waiting' })) }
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
  /** Stalled: frozen at this step, its last output long ago. Stopped: its process gone. */
  frozen?: { step: number; idle: number; state: 'running' | 'stopped'; within?: number }
  done?: () => void
  /** How long each step takes, when not FLOW_APP_DEMO_STEP_MS. */
  stepMs?: number
}

export class DemoProgress {
  private runs = new Map<string, Run>()
  readonly mode = process.env.FLOW_APP_DEMO_PROGRESS || ''
  private stepMs = Number(process.env.FLOW_APP_DEMO_STEP_MS) || 4000

  constructor() {
    const now = Date.now()
    if (this.mode === '1') this.runs.set('login-rate-limit', { command: 'run', steps: RUN, began: now })
    if (this.mode === 'stalled') {
      this.runs.set('login-rate-limit', { command: 'run', steps: RUN, began: now - 20 * 60_000, frozen: { step: 3, idle: 6 * 60, state: 'running' } })
      this.runs.set('members-csv', { command: 'finish', steps: FINISH, began: now - 9 * 60_000, frozen: { step: 2, idle: 4 * 60, state: 'stopped' } })
    }
    if (this.mode === 'testing') this.runs.set('login-rate-limit', { command: 'run', steps: RUN, began: now - 40 * 60_000, frozen: { step: 5, idle: 5, state: 'running', within: 0.6 } })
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
  working(card: string, now = Date.now()): Record<string, unknown> | null {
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
    const stepBegan = f ? now - 7 * 60_000 : r.began + i * ms
    const [phase, label, estimate] = r.steps[i]
    const within = f ? (f.within ?? 0.4) : at - i
    const count = phase === 'reviews' ? { done: Math.min(10, Math.floor(within * 10)), of: 10, unit: 'reviews' }
      : phase === 'doc' ? { done: Math.floor(within * 12), of: 12, unit: 'parts' } : null
    // The estimate scaled so the bar and the time left move as the demo does.
    const est = f ? estimate : Math.round(ms / 1000 * (estimate / 300))
    return {
      command: r.command, phase, step: i + 1, of, label, steps: r.steps.map((s) => s[1]), count, detail: detail(phase, within, stepBegan),
      started: local(stepBegan), command_started: local(r.began), estimate_s: est,
      later_s: r.steps.slice(i + 1).reduce((n, s) => n + (f ? s[2] : Math.round(ms / 1000 * (s[2] / 300))), 0),
      took: r.steps.slice(0, i).map((s) => (f ? Math.round(s[2] * 0.8) : Math.round(ms / 1000))),
      last_output: local(f ? now - f.idle * 1000 : now - 1000), pid: f?.state === 'stopped' ? 0 : process.pid,
      state: finished ? 'done' : f?.state === 'stopped' ? 'stopped' : f && f.idle >= 300 ? 'stalled' : 'running',
      output: ['Read src/auth/login.ts', 'Edited src/auth/login.ts', '$ npm test -- login', 'Tests: 14 passed'],
      at: local(now)
    }
  }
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
