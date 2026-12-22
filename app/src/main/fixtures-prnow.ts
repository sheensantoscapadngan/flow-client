// Open the PR now on the demo data (design.md section 24): FLOW_APP_DEMO_PR_NOW=1 adds the built card "Export orders as
// CSV", for the shop acme, its reviews still running and a checked finding undecided. Open the PR now opens a normal
// PR in a moment; the reviews carry on beside it with one quiet line, then their findings arrive on the card, to decide,
// with nothing stopped or counted. As bin/flow cmd_pr_now and `pr_now` in the status say it. FLOW_APP_DEMO_PR_NOW=replan:
// the same card with its plan open to change and changed since it was approved, so Open the PR now asks first (Open it
// anyway, or Approve the plan first, as bin/flow ask_while_replanning). FLOW_APP_DEMO_PR_NOW=refused: the same card on
// an engine with an owner, where the push is refused because the git host wants its sign-in renewed: the owner answers
// started, keeps the request's place while it starts, and lists it failed with its reason a moment later, before any
// work of it shows (lib/flowowner.py, bin/flow push_for_pr); Cancel before then takes it back. FLOW_APP_DEMO_PR_NOW=waiting:
// the same card with its run re-reviewing a round of fixes (6 of 10 reviews done) and an edit under way in the chat, on
// an engine whose registry lists each. Open the PR now waits for that edit, as bin/flow pr_now_code does, with no step
// and no clock (lib/flowprogress.py); once the edit ends, its own steps start, timed from then, and the run goes on
// beside it; Cancel while it waits takes it back. All of it invented.
import type { CardIntent, IntentAnswer, IntentBody, RegistryEntry } from '../shared/intent'
import type { ActionName, Finding, TaskStatus } from '../shared/types'

/** The demo card FLOW_APP_DEMO_PR_NOW=1 adds. */
export const PR_NOW_CARD = { name: 'orders-csv-early', title: 'Export orders as CSV' }
export const prNowCardOn = (): boolean => ['1', 'replan', 'refused', 'waiting'].includes(process.env.FLOW_APP_DEMO_PR_NOW ?? '')
const refusing = (): boolean => process.env.FLOW_APP_DEMO_PR_NOW === 'refused'
const queueing = (): boolean => process.env.FLOW_APP_DEMO_PR_NOW === 'waiting'
/** How long the edit the pull request waits for goes on, when nothing ends it sooner (the e2e does). */
const EDIT_MS = 60_000
/** How long the refused push takes to fail: a command's start and git's answer. */
const REFUSED_MS = 1500

const URL = 'https://github.com/acme/shop/pull/42'
const RUNNING = ['review-impact', 'review-robustness']

const CHECKED: Finding = {
  key: 'IMP-1@7c41d2', id: 'IMP-1', review: 'review-impact', severity: 'medium', kind: 'defect', question: 'behaves',
  title: 'A customer name with a comma splits into two columns',
  context: 'Shop staff export the orders list as a CSV file to open in a spreadsheet.',
  failure_scenario: 'An order for “Lee, Sam” puts “Sam” in the Total column, so the totals in the spreadsheet are wrong.',
  who: 'Any shop with a customer whose name has a comma',
  fix: 'Quote every field that holds a comma, a quote or a line break, as CSV does.',
  file: 'src/orders/export.ts', line: 31, confirmation_verdict: 'confirmed', verified: 'confirmed', confirmation_reach: 'realistic',
  confirmation_evidence: 'export.ts joins the fields with commas and never quotes them.'
}

// What the reviews still running find once they end: on the card to decide, like any finding.
const LATER: Finding = {
  key: 'ROB-1@9e0a17', id: 'ROB-1', review: 'review-robustness', severity: 'low', kind: 'defect', question: 'behaves',
  title: 'A very large export holds every order in memory',
  context: 'The export builds the whole file before it sends it.',
  failure_scenario: 'A shop with 200,000 orders waits a long time for the file, and the server uses a lot of memory meanwhile.',
  who: 'Shops with many years of orders',
  fix: 'Write the rows to the response as they are read.',
  file: 'src/orders/export.ts', line: 18, confirmation_verdict: 'confirmed', verified: 'confirmed', confirmation_reach: 'rare',
  confirmation_evidence: 'exportOrders reads every order into one array before writing.'
}

const stamp = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, '+00:00')
const RUN = { pid: 4242, steps: ['Build it', 'Check it is as simple as it can be', 'Review it', 'Fix what the reviews found', 'Try it end to end'] }
const PR = { pid: 4243, steps: ['Write the PR description', 'Commit the change', 'Push and open the PR'] }
const EDIT = 'w-edit'
const LANES = ['Bugs', 'Conventions', 'Security', 'Usability', 'Simplicity', 'Writing', 'Impact', 'Robustness', 'Maintainability', 'Integration']

type Step = 'running' | 'waiting' | 'opening' | 'opened' | 'settled'

export class DemoPrNow {
  private step: Step = 'running'
  private opened: string | null = null
  /** The plan open to change, with changes not approved ("replan"); approving it closes it. */
  private replan = process.env.FLOW_APP_DEMO_PR_NOW === 'replan'
  /** "refused": the card's requests as its owner keeps them, and its revision. */
  private intents: CardIntent[] = []
  private rev = 1
  /** "waiting": when the run and the edit began, whether the edit goes on, and when the pull request's work began. */
  private began = Date.now()
  private editing = true
  private wrote = 0
  /** "waiting": the request the pull request's entry carries out. */
  private asked: string | null = null

  constructor(private speed = 1) {}

  has(name: string): boolean {
    return prNowCardOn() && name === PR_NOW_CARD.name
  }

  /** The card as `flow status --json` says it at each step. */
  status(name: string, s: TaskStatus): TaskStatus {
    if (!this.has(name)) return s
    if (refusing()) return this.owned(this.statusAt(s))
    if (queueing()) return this.queued(this.statusAt(s))
    return this.statusAt(s)
  }

  /** "refused": the owner's live sections over the card's status: what runs (the place it keeps for a request that
   * starts), the requests it lists (open ones, and failed ones), and `rev`. */
  private owned(s: TaskStatus): TaskStatus {
    const entries: RegistryEntry[] = this.intents.filter((i) => i.state === 'running')
      .map((i) => ({ id: `r-${i.id}`, intent: i.id, reserve: true, by: 'you', what: { code: 'running.pr' }, where: { kind: 'service' } }))
    return { ...s, rev: this.rev, entries, applied: [], intents: this.intents.filter((i) => i.state === 'running' || i.state === 'failed').map((i) => ({ ...i })) }
  }

  /** "waiting": the registry's entries over the card's status, each with its own progress, as lib/flowowner.py lists
   * them: the run in its second round of fixes, the edit in the chat, and the pull request behind it, then at work. */
  private queued(s: TaskStatus): TaskStatus {
    const step = { count: null, detail: null, last_output: stamp(Date.now() - 4000), state: 'running' }
    const run = { ...step, command: 'run', pid: RUN.pid, phase: 'autofix', step: 4, of: 5, label: RUN.steps[3], steps: RUN.steps, took: [1260, 290, 610],
      started: stamp(this.began - 14 * 60_000), command_started: stamp(this.began - 50 * 60_000), estimate_s: 1500, later_s: 240,
      round: { kind: 'fix', n: 2, of: 3, why: null, doing: 'reviewing', count: 3, started: stamp(this.began - 3 * 60_000), estimate_s: 420 },
      detail: { unit: 'reviews', items: LANES.map((name, i) => ({ id: `review-${name.toLowerCase()}`, name, state: i < 6 ? 'done' : 'running',
        started: i < 6 ? null : stamp(this.began - 2 * 60_000), took: i < 6 ? 80 + i * 9 : null })) } }
    const waits = this.step === 'waiting' ? { res: 'code', behind: EDIT, what: { code: 'running.discuss' }, eta_s: 240 } : null
    const pr = waits
      ? { ...step, command: 'pr-now', pid: PR.pid, phase: null, step: null, of: 3, label: null, steps: PR.steps, started: null, command_started: null, estimate_s: null, state: 'waiting', waits }
      : { ...step, command: 'pr-now', pid: PR.pid, phase: 'draft', step: 1, of: 3, label: PR.steps[0], steps: PR.steps, started: stamp(this.wrote), command_started: stamp(this.wrote), estimate_s: 90, later_s: 20 }
    const entry = (id: string, code: string, pid: number, more: Partial<RegistryEntry>): RegistryEntry =>
      ({ id, what: { code }, pid, by: 'you', where: { kind: 'service' }, stop: { how: 'signal', confirm: false }, waits: null, ...more })
    const settled = this.step === 'settled'
    return { ...s, rev: this.rev, applied: [], working: settled ? null : run, drafting: this.step === 'waiting' || this.step === 'opening' ? pr : null, intents: [],
      pr_now: { ...s.pr_now!, waiting: waits ? 'Waiting for Flow’s reply to finish' : null },
      entries: settled ? [] : [
        entry('w-run', 'running.run.fixes', RUN.pid, { command: 'run', holds: { 'conversation:build': 'turn' }, working: run }),
        ...(this.editing ? [entry(EDIT, 'running.discuss', 4244, { command: 'discuss', holds: { code: 'write', 'conversation:discuss': 'turn' } })] : []),
        ...(waits || this.step === 'opening' ? [entry('w-pr', 'running.pr', PR.pid, { command: 'pr', intent: this.asked, holds: { 'conversation:pr': 'turn' }, waits, working: pr })] : [])
      ] } as TaskStatus
  }

  /** "waiting": Cancel on the pull request while it waits. True when it was that. */
  stop(name: string, entry: string): boolean {
    if (!queueing() || !this.has(name) || entry !== 'w-pr' || this.step !== 'waiting') return false
    this.step = 'running'
    this.rev++
    return true
  }

  /** "refused": Open the PR now as the owner takes it: started at once, failed a moment later with why. */
  intent(name: string, body: IntentBody): IntentAnswer | null {
    if (!this.has(name) || body.kind !== 'start.pr-now') return null
    if (queueing()) {
      this.action(name, 'pr-now')
      this.asked = body.id
      return { id: body.id, state: 'started', rev: ++this.rev, entry: 'w-pr' }
    }
    if (!refusing()) return null
    // Counted for the e2e's eyes: one press, one request.
    const g = globalThis as { __flowPrNowSent?: number }
    g.__flowPrNowSent = (g.__flowPrNowSent ?? 0) + 1
    const i: CardIntent = { id: body.id, kind: body.kind, args: body.args, by: 'you', from: 'app', created: new Date().toISOString(), state: 'running', entry: `r-${body.id}` }
    this.intents.push(i)
    this.rev++
    setTimeout(() => {
      if (i.state !== 'running') return
      i.state = 'failed'
      i.reason = { code: 'failed.push_refused', fields: { why: 'signin', forge: 'github' } }
      this.rev++
    }, REFUSED_MS)
    return { id: i.id, state: 'started', rev: this.rev, entry: i.entry }
  }

  /** "refused": Cancel on a request still starting takes it back; it ends cancelled, no longer listed. */
  cancel(name: string, id: string): IntentAnswer | null {
    const i = refusing() && this.has(name) ? this.intents.find((x) => x.id === id) : undefined
    if (!i) return null
    if (i.state === 'running') {
      i.state = 'cancelled'
      this.rev++
    }
    return { id, state: i.state === 'cancelled' ? 'cancelled' : 'failed', rev: this.rev }
  }

  private statusAt(s: TaskStatus): TaskStatus {
    const settled = this.step === 'settled'
    const open = this.step === 'opened' || settled
    const stages = (s.stages ?? []).map((st) =>
      RUNNING.includes(st.name) && !settled ? { ...st, status: 'running' }
        : st.name === 'test' && !settled ? { ...st, status: 'pending' }
        : st.name === 'pr' && open ? { ...st, status: 'done', url: URL }
        : st)
    const run = settled ? [] : [{ lock: 'run', command: 'run', pid: 4242 }]
    const running = this.step === 'opening' || this.step === 'waiting' ? [...run, { lock: 'pr', command: 'pr', pid: 4243 }] : run
    const findings = { open: settled ? [CHECKED, LATER] : [CHECKED], blocking: [], early: !settled, error: null }
    const left = [queueing() ? '4 reviews still running' : '2 reviews still running', '1 checked finding undecided', 'tests not run']
    return {
      ...s,
      stages,
      running,
      working: null,
      needs_you: [],
      findings,
      phase: open ? 'finished' : 'building',
      next: open ? { action: 'done', why: `PR opened: ${URL}`, state: settled ? 'ready' : 'running' }
        : { action: 'run', why: 'reviews to run: review-impact, review-robustness', state: 'running' },
      reached: { stage: open ? 'in_review' : 'discussion' },
      pr: open ? { ...(s.pr ?? {}), url: URL, number: 42, title: 'feat(orders): export orders as CSV', state: 'OPEN' } : s.pr,
      replan: this.replan ? { open: true, at: '2026-12-18T09:00:00', why: null, changed: true } : s.replan,
      pr_now: open
        ? { left: [], running: settled ? [] : ['reviews'], waiting: null, opened: this.opened, url: URL, from: 'discussion' }
        : { left: this.step === 'opening' || this.step === 'waiting' ? [] : left, running: ['reviews'], waiting: null, opened: null, url: null, from: null }
    } as TaskStatus
  }

  /** Open the PR now: true when it was this card's. With the plan changed and not approved, it asks first unless
   * `anyway`; Approve closes the plan. */
  action(name: string, action: ActionName, anyway = false): boolean {
    if (this.has(name) && action === 'approve' && this.replan) {
      this.replan = false
      return true
    }
    if (!this.has(name) || action !== 'pr-now') return false
    if (this.replan && !anyway)
      throw new Error("The plan has changes you haven't approved. To go on with what's built, run `flow pr --now --anyway`; to approve the plan first, run `flow approve`.")
    if (this.step !== 'running') throw new Error('the pull request is already open')
    if (queueing() && this.editing) {
      this.step = 'waiting'
      const ends = () => {
        this.editing = false
        if (this.step === 'waiting') this.open(6000)
      }
      ;(globalThis as { __flowPrNowEditEnds?: () => void }).__flowPrNowEditEnds = ends
      setTimeout(() => this.editing && ends(), EDIT_MS / this.speed)
      return true
    }
    this.open(Math.max(1200, 2000 / this.speed))
    return true
  }

  private open(ms: number): void {
    this.step = 'opening'
    this.wrote = Date.now()
    // Not scaled below a moment: the card's poll has to see it opening. The reviews then run on for a while.
    setTimeout(() => {
      this.step = 'opened'
      this.opened = new Date().toISOString().slice(0, 19)
      setTimeout(() => (this.step = 'settled'), Math.max(4000, 30000 / this.speed))
    }, ms)
  }
}
