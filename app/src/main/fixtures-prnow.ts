// Open the PR now on the demo data (design.md section 24): FLOW_APP_DEMO_PR_NOW=1 adds the built card "Export orders as
// CSV", for the shop acme, its reviews still running and a checked finding undecided. Open the PR now opens a normal
// PR in a moment; the reviews carry on beside it with one quiet line, then their findings arrive on the card, to decide,
// with nothing stopped or counted. As bin/flow cmd_pr_now and `pr_now` in the status say it. FLOW_APP_DEMO_PR_NOW=replan:
// the same card with its plan open to change and changed since it was approved, so Open the PR now asks first (Open it
// anyway, or Approve the plan first, as bin/flow ask_while_replanning). FLOW_APP_DEMO_PR_NOW=refused: the same card on
// an engine with an owner, where the push is refused because the git host wants its sign-in renewed: the owner answers
// started, keeps the request's place while it starts, and lists it failed with its reason a moment later, before any
// work of it shows (lib/flowowner.py, bin/flow push_for_pr); Cancel before then takes it back. All of it invented.
import type { CardIntent, IntentAnswer, IntentBody, RegistryEntry } from '../shared/intent'
import type { ActionName, Finding, TaskStatus } from '../shared/types'

/** The demo card FLOW_APP_DEMO_PR_NOW=1 adds. */
export const PR_NOW_CARD = { name: 'orders-csv-early', title: 'Export orders as CSV' }
export const prNowCardOn = (): boolean => ['1', 'replan', 'refused'].includes(process.env.FLOW_APP_DEMO_PR_NOW ?? '')
const refusing = (): boolean => process.env.FLOW_APP_DEMO_PR_NOW === 'refused'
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

type Step = 'running' | 'opening' | 'opened' | 'settled'

export class DemoPrNow {
  private step: Step = 'running'
  private opened: string | null = null
  /** The plan open to change, with changes not approved ("replan"); approving it closes it. */
  private replan = process.env.FLOW_APP_DEMO_PR_NOW === 'replan'
  /** "refused": the card's requests as its owner keeps them, and its revision. */
  private intents: CardIntent[] = []
  private rev = 1

  constructor(private speed = 1) {}

  has(name: string): boolean {
    return prNowCardOn() && name === PR_NOW_CARD.name
  }

  /** The card as `flow status --json` says it at each step. */
  status(name: string, s: TaskStatus): TaskStatus {
    if (!this.has(name)) return s
    if (refusing()) return this.owned(this.statusAt(s))
    return this.statusAt(s)
  }

  /** "refused": the owner's live sections over the card's status: what runs (the place it keeps for a request that
   * starts), the requests it lists (open ones, and failed ones), and `rev`. */
  private owned(s: TaskStatus): TaskStatus {
    const entries: RegistryEntry[] = this.intents.filter((i) => i.state === 'running')
      .map((i) => ({ id: `r-${i.id}`, intent: i.id, reserve: true, by: 'you', what: { code: 'running.pr' }, where: { kind: 'service' } }))
    return { ...s, rev: this.rev, entries, applied: [], intents: this.intents.filter((i) => i.state === 'running' || i.state === 'failed').map((i) => ({ ...i })) }
  }

  /** "refused": Open the PR now as the owner takes it: started at once, failed a moment later with why. */
  intent(name: string, body: IntentBody): IntentAnswer | null {
    if (!refusing() || !this.has(name) || body.kind !== 'start.pr-now') return null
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
    const running = this.step === 'opening' ? [...run, { lock: 'pr', command: 'pr', pid: 4243 }] : run
    const findings = { open: settled ? [CHECKED, LATER] : [CHECKED], blocking: [], early: !settled, error: null }
    const left = ['2 reviews still running', '1 checked finding undecided', 'tests not run']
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
        : { left: this.step === 'opening' ? [] : left, running: ['reviews'], waiting: null, opened: null, url: null, from: null }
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
    this.step = 'opening'
    // Not scaled below a moment: the card's poll has to see it opening. The reviews then run on for a while.
    setTimeout(() => {
      this.step = 'opened'
      this.opened = new Date().toISOString().slice(0, 19)
      setTimeout(() => (this.step = 'settled'), Math.max(4000, 30000 / this.speed))
    }, Math.max(1200, 2000 / this.speed))
    return true
  }
}
