// The Review board's inbox for the fixture source (design.md section 6), in the engine's shapes
// (docs/shapes-review-inbox.md). FLOW_APP_DEMO_INBOX: unset, nothing waits (every other demo is unchanged); "1", five
// PRs across three repositories wait on you (asked directly, through a team, assigned, re-requested); "signed-out", gh
// is not signed in; "sso", the only PR waiting is in an organization whose single sign-on gh has not passed, so
// GitHub's search shows just its title, and the board's banner says the organization hides its PRs; "reviewed", the
// five and two PRs you reviewed on GitHub (one the author pushed to twice since, one waiting on its author). A test
// switches `mode` at run time, and `arrive()` brings one more PR, as GitHub would.
import { DemoSteps, GLANCE_STEPS, REVIEW_START_STEPS } from './fixtures-progress'
import { thisMachine } from '../shared/platform'
import { toGlance, toInbox, toInboxPreview, UNDERNEATH, type Glance, type Inbox, type InboxPreview, type UnderneathArea } from '../shared/inbox'

type Mode = 'empty' | 'prs' | 'signed-out' | 'sso' | 'reviewed'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString().replace(/\.\d+Z$/, 'Z')

interface DemoPr {
  repo: string
  number: number
  title: string
  author: string
  why: string
  files: number
  additions: number
  deletions: number
  checks: 'passing' | 'failing' | 'pending' | 'none'
  labels: string[]
  re_requested?: boolean
  /** A PR you reviewed on GitHub (listed in "reviewed" mode only): commits pushed since, and whose turn it is. */
  newCommits?: number
  turn?: 'yours' | 'author'
  hours: number
  body: string
  paths: [string, number, number][]
  checkRuns: [string, string][]
  reviewers: [string, boolean, string][]
  conversation: number
  /** The glance (skills/glance-pr): its sentences, and what it changes underneath by area. */
  glance: string[]
  under?: Partial<Record<UnderneathArea, string[]>>
}

const PRS: DemoPr[] = [
  { repo: 'acme/app', number: 31, title: 'Cache the pricing table', author: 'devon', why: 'asked you', files: 6, additions: 148, deletions: 22,
    checks: 'passing', labels: ['performance'], hours: 2,
    body: 'The pricing page asks the billing service for every plan on each load. This keeps the table in memory for five minutes and clears it when a plan changes.\n\n- `PricingCache` wraps the billing client\n- a plan update clears the cache\n- the page reads through the cache',
    paths: [['src/billing/pricing-cache.ts', 84, 0], ['src/billing/client.ts', 6, 4], ['src/pages/pricing/Table.tsx', 12, 9],
      ['src/pages/pricing/load.ts', 8, 6], ['tests/billing/pricing-cache.test.ts', 36, 0], ['README.md', 2, 3]],
    checkRuns: [['unit', 'success'], ['lint', 'success'], ['e2e', 'success']], reviewers: [['tess', false, 'requested'], ['ana', false, 'approved']], conversation: 3,
    glance: ['The pricing page keeps the plan table for five minutes instead of asking the billing service on every load.',
      'Changing a plan clears the table, so a new price shows at once.'],
    under: { config: ['reads PRICING_CACHE_TTL, default 300 seconds'] } },
  { repo: 'acme/web', number: 44, title: 'New export page for reports', author: 'priya', why: 'asked Frontend', files: 11, additions: 412, deletions: 87,
    checks: 'failing', labels: ['frontend', 'reports'], hours: 5,
    body: 'Moves the export out of the reports menu onto its own page, with the formats and the date range up front.',
    paths: [['src/reports/export/Page.tsx', 180, 0], ['src/reports/export/Formats.tsx', 64, 0], ['src/reports/menu.tsx', 4, 38],
      ['src/reports/api.ts', 22, 10], ['src/routes.tsx', 3, 0], ['src/ui/DateRange.tsx', 40, 21], ['src/ui/Select.tsx', 6, 2],
      ['tests/reports/export.test.tsx', 78, 0], ['tests/reports/menu.test.tsx', 4, 12], ['docs/reports.md', 9, 4], ['package.json', 2, 0]],
    checkRuns: [['unit', 'failure'], ['lint', 'success'], ['typecheck', 'success']], reviewers: [['Frontend', true, 'requested']], conversation: 1,
    glance: ['Exporting a report moves from the reports menu to its own page, where the format and date range are chosen before it starts.',
      'The menu no longer has an Export item.', 'An export now runs in the background and the page shows when it is ready.'],
    under: { api: ['POST /api/reports/:id/exports added', 'GET /api/reports/:id/export removed'] } },
  { repo: 'acme/app', number: 27, title: 'Retry failed webhook deliveries', author: 'devon', why: 'asked you', files: 5, additions: 96, deletions: 18,
    checks: 'pending', labels: [], re_requested: true, hours: 9,
    body: 'Failed deliveries are retried three times with backoff before they are marked failed. Addressed the review: the retry count is now a setting.',
    paths: [['src/webhooks/deliver.ts', 44, 14], ['src/webhooks/settings.ts', 8, 0], ['src/webhooks/retry.ts', 30, 0],
      ['db/migrations/20261211_delivery_attempts.sql', 8, 0], ['tests/webhooks/deliver.test.ts', 6, 4]],
    checkRuns: [['unit', 'in_progress'], ['lint', 'success']], reviewers: [['tess', false, 'requested'], ['tess', false, 'changes_requested']], conversation: 6,
    glance: ['A webhook delivery that fails is tried again up to three times, waiting longer each time, before it is marked failed.',
      'How many times is a setting per workspace.'],
    under: { database: ['new column webhook_deliveries.attempts', 'migration 20261211_delivery_attempts.sql'],
      config: ['reads WEBHOOK_MAX_RETRIES, default 3'] } },
  { repo: 'acme/billing', number: 102, title: 'Bump the Stripe client to v14', author: 'renovate', why: 'assigned to you', files: 2, additions: 14, deletions: 14,
    checks: 'passing', labels: ['dependencies'], hours: 30,
    body: 'Updates stripe from 13.11.0 to 14.2.0.',
    paths: [['package.json', 1, 1], ['package-lock.json', 13, 13]], checkRuns: [['unit', 'success']], reviewers: [], conversation: 0,
    glance: ['No behaviour changes: it upgrades the Stripe client to version 14.'], under: { dependencies: ['stripe 13.11.0 → 14.2.0'] } },
  { repo: 'acme/app', number: 33, title: 'Retry failed exports', author: 'priya', why: 'asked you', files: 3, additions: 41, deletions: 7,
    checks: 'none', labels: [], hours: 52,
    body: 'An export that fails is tried again once before the person is told.',
    paths: [['src/exports/run.ts', 30, 5], ['src/exports/notify.ts', 5, 2], ['tests/exports/run.test.ts', 6, 0]], checkRuns: [], reviewers: [['tess', false, 'requested']], conversation: 0,
    glance: ['An export that fails is tried once more before the person is told it failed.'] }
]

/** PRs you reviewed on GitHub, not asked of you again: the author pushed to one since, the other waits on its author. */
const REVIEWED: DemoPr[] = [
  { repo: 'acme/app', number: 29, title: 'Move invoices to the new queue', author: 'priya', why: 'you asked for changes', files: 4, additions: 120, deletions: 64,
    checks: 'passing', labels: ['billing'], newCommits: 2, turn: 'yours', hours: 1,
    body: 'Invoices are sent from the job queue instead of the request. Addressed the review: retries keep their order now.',
    paths: [['src/billing/invoices.ts', 60, 50], ['src/jobs/queue.ts', 40, 10], ['tests/billing/invoices.test.ts', 18, 4], ['README.md', 2, 0]],
    checkRuns: [['unit', 'success']], reviewers: [['tess', false, 'changes_requested']], conversation: 4,
    glance: ['Invoices are sent by a background job instead of while the page waits.'] },
  { repo: 'acme/web', number: 40, title: 'Tidy the settings page', author: 'devon', why: 'you approved', files: 2, additions: 30, deletions: 41,
    checks: 'passing', labels: [], turn: 'author', hours: 20,
    body: 'Groups the settings into sections.', paths: [['src/settings/Page.tsx', 28, 40], ['src/settings/Section.tsx', 2, 1]],
    checkRuns: [['unit', 'success']], reviewers: [['tess', false, 'approved']], conversation: 0,
    glance: ['The settings page groups its options into sections.'] }
]

/** The PR `arrive()` brings: asked of you a moment ago. */
const ARRIVING: DemoPr = {
  repo: 'acme/app', number: 36, title: 'Show the plan name on invoices', author: 'ana', why: 'asked you', files: 2, additions: 18, deletions: 3,
  checks: 'pending', labels: [], hours: 0,
  body: 'Invoices now say which plan they are for.', paths: [['src/billing/invoice.ts', 12, 3], ['tests/billing/invoice.test.ts', 6, 0]],
  checkRuns: [['unit', 'queued']], reviewers: [['tess', false, 'requested']], conversation: 0,
  glance: ['Invoices say which plan they are for.']
}

/** Single sign-on: what GitHub's search shows of a PR in an organization gh has not signed in to, and the line for
 * that organization, as flowinbox.sso_fallback gives them. */
const SSO_URL = 'https://github.com/orgs/northwind/sso?authorization_request=A1b2C3'
const SSO_PR = { key: 'northwind/gateway#5977', repo: 'northwind/gateway', number: 5977, title: 'Document turning off strict host checks for local SSH',
  url: 'https://github.com/northwind/gateway/pull/5977', author: 'docs-bot[bot]', updated: ago(3), draft: false,
  why: 'assigned to you', files: null, additions: null, deletions: null, checks: 'none', labels: ['docs'], re_requested: false,
  requested_at: ago(3), card: null, head: null, underneath: null, sso: { org: 'northwind', url: SSO_URL } }
const SSO_ERROR = { org: 'northwind', error: "northwind uses single sign-on, so gh sees only the titles of its PRs. Sign in there once; no gh command can do it.",
  fix: null, url: SSO_URL, sso: true }

const headOf = (p: { number: number }) => (0xa3f9c2e0 + p.number).toString(16)
const url = (p: { repo: string; number: number }) => `https://github.com/${p.repo}/pull/${p.number}`
const keyOf = (p: { repo: string; number: number }) => `${p.repo}#${p.number}`

export class DemoInbox {
  mode: Mode
  private prs: (DemoPr & { at: string })[]
  private hidden = new Set<string>()
  /** The card each started PR became. */
  private started = new Map<string, string | null>()
  private seq = 1
  /** Each answer's number, in the order they were given (the engine's `rev`). */
  private rev = 0
  private waiters: (() => void)[] = []
  /** Each start's and each glance's progress, as the engine says it (shared/progress.ts). */
  private starts = new Map<string, DemoSteps>()
  private reading = new Map<string, { steps: DemoSteps; at: number }>()
  /** Starts waiting for their machine's Flow update, by PR, with that machine (the engine's `start_waits`). */
  private waits = new Map<string, string>()
  /** Each start's machine as asked, which Runs on can change until it is handed over (the engine's `asked`), and
   * where the ones handed over are being made (`going`). */
  private asked = new Map<string, string | undefined>()
  private going = new Map<string, string>()
  /** Whether a machine's Flow is being updated now (fixtures-machines.ts), so a start there waits for it. */
  updatingNow: (machine: string) => boolean = () => false
  /** With FLOW_APP_DEMO_PROGRESS, starts and glances take a few seconds, so their progress shows. */
  private slow = process.env.FLOW_APP_DEMO_PROGRESS === '1' ? Number(process.env.FLOW_APP_DEMO_STEP_MS) || 4000 : 0

  constructor(mode: Mode, private speed: number, private start: (url: string, title: string, author: string) => Promise<string>) {
    this.mode = mode
    this.prs = [...PRS, ...REVIEWED].map((p) => ({ ...p, at: ago(p.hours) }))
  }

  static fromEnv(speed: number, start: (url: string, title: string, author: string) => Promise<string>) {
    const v = process.env.FLOW_APP_DEMO_INBOX
    return new DemoInbox(v === 'signed-out' || v === 'sso' || v === 'reviewed' ? v : v === '1' ? 'prs' : 'empty', speed, start)
  }

  /** One more PR waits on you, as when a teammate asks for your review; a waiting `inbox()` answers. */
  arrive() {
    if (this.prs.some((p) => p.number === ARRIVING.number)) return
    this.prs.unshift({ ...ARRIVING, at: ago(0) })
    this.seq++
    for (const w of this.waiters.splice(0)) w()
  }

  async inbox(opts: { fresh?: boolean; after?: number; wait?: number } = {}): Promise<Inbox> {
    if (opts.after != null && opts.wait && this.seq <= opts.after)
      await Promise.race([new Promise<void>((r) => this.waiters.push(r)), sleep(opts.wait * 1000)])
    if (this.mode === 'signed-out')
      return toInbox({ signed_in: false, error: 'gh is not signed in to GitHub.', fix: 'gh auth login', prs: [], errors: [], count: 0, seq: this.seq, rev: ++this.rev })
    if (this.mode === 'sso')
      return toInbox({ signed_in: true, error: null, fix: null, errors: [SSO_ERROR], prs: [SSO_PR], count: 1, seq: this.seq, rev: ++this.rev, checked: ago(0) })
    const shown = this.mode === 'prs' || this.mode === 'reviewed'
      ? this.prs.filter((p) => !this.hidden.has(keyOf(p)) && (this.mode === 'reviewed' || !p.turn)) : []
    const prs = shown.map((p) => {
      const k = keyOf(p)
      const card = this.started.get(k) ?? null
      return { key: k, repo: p.repo, number: p.number, title: p.title, url: url(p), author: p.author, updated: p.at, draft: false,
        why: p.why, files: p.files, additions: p.additions, deletions: p.deletions, checks: p.checks, labels: p.labels,
        re_requested: Boolean(p.re_requested), new_commits: p.newCommits ?? 0, turn: p.turn ?? 'yours', requested_at: p.at, card, starting: this.started.has(k) && !card, head: headOf(p),
        working: this.started.has(k) && !card ? this.starts.get(k)?.event() ?? null : null,
        start_waits: this.waits.has(k) ? { machine: this.waits.get(k), to: null } : null,
        underneath: this.glanced.has(k) ? Object.fromEntries(UNDERNEATH.map((a) => [a, Boolean(p.under?.[a]?.length)])) : null }
    })
    return toInbox({ signed_in: true, error: null, fix: null, errors: [], prs, hidden: this.hidden.size,
      count: prs.filter((p) => !p.card && p.turn === 'yours').length, seq: this.seq, rev: ++this.rev, checked: ago(0) })
  }

  async preview(key: string): Promise<InboxPreview> {
    await sleep(250 / this.speed)
    const p = this.prs.find((x) => keyOf(x) === key)
    if (!p) throw new Error(`GitHub has no PR ${key} that gh can read.`)
    const by = new Map<string, { area: string; files: number; changed: number }>()
    for (const [path, a, d] of p.paths) {
      const parts = path.split('/')
      const area = parts.length > 2 ? `${parts.slice(0, 2).join('/')}/` : parts.length === 2 ? `${parts[0]}/` : '(top level)'
      const x = by.get(area) ?? { area, files: 0, changed: 0 }
      by.set(area, { area, files: x.files + 1, changed: x.changed + a + d })
    }
    return toInboxPreview({
      key, head: headOf(p), repo: p.repo, number: p.number, title: p.title, url: url(p), body: p.body, author: p.author, draft: false, state: 'open',
      additions: p.additions, deletions: p.deletions, files_total: p.files,
      files: p.paths.map(([path, additions, deletions]) => ({ path, additions, deletions })),
      areas: [...by.values()].sort((a, b) => b.changed - a.changed || a.area.localeCompare(b.area)),
      checks: p.checkRuns.map(([name, state]) => ({ name, state, url: `https://github.com/${p.repo}/actions` })),
      checks_state: p.checks, reviewers: p.reviewers.map(([login, team, state]) => ({ login, team, state })),
      conversation: p.conversation, card: this.started.get(key) ?? null
    })
  }

  /** The glance: none until the person asks, then running for a moment, then ready (and the tile's marks show). */
  private glanced = new Set<string>()
  async glance(key: string, start?: boolean): Promise<Glance> {
    const p = this.prs.find((x) => keyOf(x) === key)
    if (!p) throw new Error(`GitHub has no PR ${key} that gh can read.`)
    const head = headOf(p)
    if (!this.glanced.has(key) && !start) return toGlance({ state: 'none', head })
    if (!this.glanced.has(key)) {
      this.glanced.add(key)
      const steps = new DemoSteps('glance', GLANCE_STEPS)
      this.reading.set(key, { steps, at: Date.now() })
      setTimeout(() => steps.step(2), this.slow / 2)
      return toGlance({ state: 'running', head, working: steps.event() })
    }
    const r = this.reading.get(key)
    if (r && Date.now() - r.at < this.slow * 2) return toGlance({ state: 'running', head, working: r.steps.event() })
    return toGlance({ state: 'ready', head, summary: p.glance,
      underneath: Object.fromEntries(UNDERNEATH.map((a) => [a, { changed: Boolean(p.under?.[a]?.length), what: p.under?.[a] ?? [] }])) })
  }

  has(key: string): boolean {
    return this.prs.some((x) => keyOf(x) === key)
  }

  /** Being started: its card not made yet. */
  starting(key: string): boolean {
    return this.started.has(key) && !this.started.get(key)
  }

  cardOf(key: string): string | null {
    return this.started.get(key) ?? null
  }

  /** The machine whose Flow update its start waits for, if it waits. */
  waitsFor(key: string): string | null {
    return this.waits.get(key) ?? null
  }

  async hide(key: string) {
    this.hidden.add(key)
  }

  /** A review card deleted (`flow delete`): its PR shows as waiting again, never as already started. */
  forget(card: string) {
    for (const [key, name] of this.started) if (name === card) (this.started.delete(key), this.starts.delete(key))
  }

  /** Start review: the card is made in the background (a clone and a worktree in the real engine), then replaces the
   * PR's tile. Asked again naming another machine while it waits, it goes there instead (`move`). */
  async startReview(key: string, machine?: string): Promise<{ card: string | null }> {
    if (this.started.get(key)) return { card: this.started.get(key)! }
    if (this.starting(key)) return this.move(key, machine)
    const p = this.prs.find((x) => keyOf(x) === key)
    if (!p) throw new Error(`GitHub has no PR ${key} that gh can read.`)
    this.started.set(key, null)
    this.asked.set(key, machine)
    const steps = new DemoSteps('review-start', REVIEW_START_STEPS)
    this.starts.set(key, steps)
    void this.afterUpdate(key).then((go) => {
      if (!go) return
      const took = this.slow ? this.slow * 2 : 1200 / this.speed
      setTimeout(() => steps.step(2), took / 2)
      setTimeout(() => {
        void this.start(url(p), p.title, p.author).then((card) => this.started.set(key, card), () => this.started.delete(key))
          .finally(() => (this.asked.delete(key), this.going.delete(key)))
      }, took)
    })
    return { card: null }
  }

  /** Runs on changed while a start waits: it goes where it was asked now, as flow home does (lib/flowapi.py
   * inbox_start); once handed over it can't move. */
  private move(key: string, machine?: string): { card: null } {
    if (machine === undefined || machine === this.asked.get(key)) return { card: null }
    const going = this.going.get(key)
    if (going) throw new Error(`it is already being made on ${going === 'local' ? thisMachine : going}`)
    this.asked.set(key, machine)
    this.waits.delete(key)
    return { card: null }
  }

  /** A start on a machine whose Flow is being updated waits for the update to end, as flow home does
   * (flowmachines.Updates.card_start), on whichever machine it is asked for now; false when it was cancelled
   * meanwhile. */
  private async afterUpdate(key: string): Promise<boolean> {
    for (;;) {
      if (!this.asked.has(key)) return false
      const machine = this.asked.get(key)
      if (!machine || !this.updatingNow(machine)) {
        this.waits.delete(key)
        this.going.set(key, machine ?? 'local')
        return true
      }
      this.waits.set(key, machine)
      await sleep(100)
    }
  }

  /** Cancel on a start that waits for its machine's Flow update: nothing made, and the PR waits for you again. */
  async cancelStart(key: string): Promise<{ cancelled: boolean }> {
    if (!this.starting(key)) return { cancelled: false }
    if (this.going.has(key)) throw new Error("it is being made there already, so it can't be taken back now")
    this.asked.delete(key)
    this.waits.delete(key)
    this.started.delete(key)
    this.starts.delete(key)
    return { cancelled: true }
  }
}
