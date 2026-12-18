// Demo replays for the fixture source (design.md section 41, app/docs/shapes-replay.md): "Export members as CSV" has
// a recording of its browser test "An admin exports 2,400 members and gets the link" (five steps), and its test "An
// export that fails says so" was recorded but can't be replayed. Replay plays it through the engine's phases: its
// setup (no page yet), the sign-in (its page, still setting up), each step, then the end, with an invented page for
// each (standIn, shown by main/standin-browser.ts in place of a real browser). Every name and address is made up.
//
// Time: a phase every FLOW_APP_DEMO_REPLAY_MS (default 1600 ms, divided by the demo's speed), counted from the start.
// FLOW_APP_DEMO_REPLAY=manual: it moves only when a test says, with globalThis.flowDemoReplay(op) in the main
// process: 'next' (the next phase), 'break' (the step it is on can't be done), 'fail-setup' (its setup doesn't work),
// 'busy' / 'free' (a test pass uses Flow's browser, or not), 'not-offered' (this Flow has no browser of its own);
// each answers where the replay is ({ playing, ended, yours }), so a test can see what closing its tab did.

const CARD = 'members-csv'
const TEST = 'T1'
const NAME = 'An admin exports 2,400 members and gets the link'
const STEPS = ['Open Members', 'Click Export CSV', 'Confirm the export', 'Wait for the file', 'Get the email']
/** What each step looks for, for the reason it can't be done (lib/flowplay.js names them the same way). */
const MISSING = ['no Members link on the page', 'no Export CSV button on the page', 'no Export button in the dialog',
  'no text “Your export is ready” on the page', 'no email “Your members export” in the inbox']
const REFUSED = { id: 'T2', name: 'An export that fails says so, and can be tried again', why: 'it answers a dialog the page opened' }
const BUSY = 'Flow is testing; replay when it\'s done.'
const NOT_OFFERED = 'Replay needs Flow\'s own browser, which this machine\'s Flow doesn\'t run.'

type Ending = 'done' | 'taken_over' | 'stopped' | 'broke' | 'setup'

interface Run {
  started: string
  at: number
  /** The made-up browser tab its page is in. */
  tab: string
  /** Phases moved on by hand (manual). */
  moved: number
  /** Its end, once it ended: where, how, and why. */
  end: { why: Ending; step: number; reason?: string; name?: string; ended: string } | null
  /** The person took it over (here, or after it ended) and has not closed it. */
  yours: boolean
}

const local = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 23)

export class DemoReplay {
  private run: Run | null = null
  private n = 0
  private busy = false
  private offered = true
  private breakNext = false
  private manual = process.env.FLOW_APP_DEMO_REPLAY === 'manual'
  private stepMs: number

  constructor(speed = 1) {
    this.stepMs = Number(process.env.FLOW_APP_DEMO_REPLAY_MS || 1600) / Math.max(speed, 0.01)
    ;(globalThis as { flowDemoReplay?: (op: string) => unknown }).flowDemoReplay = (op) => this.hook(op)
  }

  private hook(op: string) {
    if (op === 'busy' || op === 'free') this.busy = op === 'busy'
    else if (op === 'not-offered') this.offered = false
    else if (op === 'next' && this.run && !this.run.end) this.run.moved++
    else if (op === 'break') this.breakNext = true
    else if (op === 'fail-setup' && this.run && !this.run.end) this.finish('setup', 0, { reason: 'the sign-in didn’t work: no Sign in button on the page' })
    const r = this.run
    return { playing: Boolean(r && !r.end && this.phase() >= 0), ended: r?.end?.why ?? null, yours: Boolean(r?.yours) }
  }

  /** The phase it is in: 0 its setup, 1 the sign-in, 2.. its steps, past them done. */
  private phase(now = Date.now()): number {
    const r = this.run!
    if (r.end) return -1
    const p = this.manual ? r.moved : Math.floor((now - r.at) / this.stepMs)
    if (this.breakNext && p >= 1) {
      this.breakNext = false
      const step = Math.max(1, Math.min(STEPS.length, p - 1))
      this.finish('broke', step, { name: STEPS[step - 1], reason: MISSING[step - 1] })
      return -1
    }
    if (p >= STEPS.length + 2) {
      this.finish('done', STEPS.length)
      return -1
    }
    return p
  }

  private finish(why: Ending, step: number, more: { reason?: string; name?: string } = {}) {
    this.run!.end = { why, step, ended: local(Date.now()), ...more }
    if (why === 'taken_over') this.run!.yours = true
  }

  private step(): number {
    const r = this.run
    if (!r) return 0
    if (r.end) return r.end.step
    const p = this.phase()
    return p < 0 ? (r.end as Run['end'])!.step : Math.max(0, Math.min(STEPS.length, p - 1))
  }

  private message(): string {
    const e = this.run!.end!
    const of = STEPS.length
    if (e.why === 'done') return 'The replay played every step.'
    if (e.why === 'taken_over') return e.step ? `You took over at step ${e.step} of ${of}.` : 'You took over before the first step.'
    if (e.why === 'stopped') return e.step ? `Replay stopped at step ${e.step} of ${of}.` : 'Replay stopped before the first step.'
    if (e.why === 'broke') return `Couldn't do step ${e.step}, ${e.name}: ${e.reason}`
    return `Couldn't set up this test: ${e.reason}`
  }

  /** As GET /api/tasks/<t>/replay. */
  view(name: string) {
    if (name !== CARD) return { offered: this.offered, why_not: this.offered ? null : NOT_OFFERED, now: null, tests: {} }
    const r = this.run
    const playing = r && !r.end && this.phase() >= 0
    const page = r && (r.end || this.phase() >= 1) ? r.tab : null
    const last = r ? {
      recording: '2026-12-12T09:42:00', started: r.started, run: `demo-${this.n}`, state: r.end ? r.end.why : 'playing', step: this.step(), of: STEPS.length,
      ...(r.end ? { ended: r.end.ended, message: this.message(), ...(r.end.reason ? { reason: r.end.reason } : {}), ...(r.end.name ? { name: r.end.name } : {}) } : {}),
      ...(page ? { tab: page } : {}), current: true
    } : null
    return {
      offered: this.offered, why_not: this.offered ? null : NOT_OFFERED,
      now: playing ? { state: 'playing', scenario: TEST, name: NAME, step: this.step(), of: STEPS.length, ...(page ? { tab: page } : {}) }
        : r?.yours ? { state: 'yours', scenario: TEST, name: NAME, tab: r.tab } : null,
      tests: {
        [TEST]: { name: NAME, replayable: true, steps: STEPS, ...(last ? { last } : {}) },
        [REFUSED.id]: { name: REFUSED.name, replayable: false, why: REFUSED.why }
      }
    }
  }

  /** As POST /api/tasks/<t>/replay: refused in the engine's words, or started (a replay playing is replaced). */
  start(name: string, scenario: string): { started: true } | { started: false; reason: string; message: string } {
    if (name !== CARD || (scenario !== TEST && scenario !== REFUSED.id)) return { started: false, reason: 'no_recording', message: 'This test has no recording to replay.' }
    if (scenario === REFUSED.id) return { started: false, reason: 'not_replayable', message: `Can't replay this test: ${REFUSED.why}.` }
    if (!this.offered) return { started: false, reason: 'no_browser', message: NOT_OFFERED }
    if (this.busy) return { started: false, reason: 'busy', message: BUSY }
    const now = Date.now()
    this.run = { started: local(now), at: now, tab: `demo-replay-${++this.n}`, moved: 0, end: null, yours: false }
    return { started: true }
  }

  /** As POST /api/tasks/<t>/replay/stop. */
  stop(name: string, takeOver: boolean): { result: string } {
    const r = this.run
    if (name !== CARD || !r) return { result: 'not running' }
    if (!r.end && this.phase() >= 0) {
      this.finish(takeOver ? 'taken_over' : 'stopped', this.step())
      return { result: takeOver ? 'taken_over' : 'stopped' }
    }
    if (r.yours) {
      r.yours = false
      return { result: 'closed' }
    }
    if (takeOver && !this.busy) {
      r.yours = true
      return { result: 'taken_over' }
    }
    return { result: 'not running' }
  }

  /** The invented page a demo replay's tab shows now; null for a tab that is not its own. */
  standIn(name: string, tab: string): { url: string; html: string } | null {
    const r = this.run
    if (name !== CARD || !r || r.tab !== tab) return null
    // Where it ended: the sign-in for a setup that didn't work, the page before the step that couldn't be done.
    const p = r.end ? (r.end.why === 'setup' ? 1 : r.end.why === 'broke' ? r.end.step : r.end.step + 1) : this.phase()
    if (p < 0) return this.standIn(name, tab)
    return PAGES[Math.max(1, Math.min(PAGES.length - 1, p))]
  }
}

// ------------------------------------------------------------------------------------------------ the stand-in pages

function page(path: string, title: string, body: string): { url: string; html: string } {
  return {
    url: `http://acme.example${path}`,
    html: `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>
body{font:15px/1.45 -apple-system,system-ui,sans-serif;margin:0;background:#f6f6f4;color:#1d1d1f}
header{background:#1f2430;color:#fff;padding:14px 28px;display:flex;gap:20px;align-items:center}header b{margin-right:14px}
header a{color:#cfd3dc;text-decoration:none}main{padding:28px;max-width:860px}h1{font-size:22px;margin:0 0 16px}
.card{background:#fff;border:1px solid #e3e3df;border-radius:10px;padding:18px 20px;margin-bottom:14px}
table{border-collapse:collapse;width:100%}td,th{padding:9px 12px 9px 0;border-bottom:1px solid #eee;text-align:left}th{font-size:13px;color:#6b6b68;font-weight:500}
button{font:inherit;padding:8px 14px;border-radius:8px;border:1px solid #c9c9c4;background:#fff}button.go{background:#2b59c3;color:#fff;border-color:#2b59c3}
.bar{display:flex;align-items:center;justify-content:space-between;margin-bottom:16px}.note{padding:12px 14px;border-radius:8px;background:#e9f0fd;color:#1d3f8f}
.ok{background:#e9f7ef;color:#155c33}.dim{position:fixed;inset:0;background:rgb(0 0 0/.28);display:flex;align-items:center;justify-content:center}
.dialog{background:#fff;border-radius:12px;padding:22px 24px;width:380px;box-shadow:0 18px 40px rgb(0 0 0/.25)}input{font:inherit;padding:8px 10px;border:1px solid #c9c9c4;border-radius:8px;width:280px}
label{display:block;font-size:13px;color:#6b6b68;margin:12px 0 4px}a{color:#2b59c3}
</style></head><body><header><b>Acme</b><a href="#">Projects</a><a href="#">Members</a><a href="#">Billing</a></header><main>${body}</main></body></html>`
  }
}

const MEMBERS = `<table><tr><th>Name</th><th>Email</th><th>Role</th></tr>
<tr><td>Ada Example</td><td>ada@example.com</td><td>Owner</td></tr><tr><td>Sam Example</td><td>sam@example.com</td><td>Admin</td></tr>
<tr><td>Kim Example</td><td>kim@example.com</td><td>Member</td></tr><tr><td>Lee Example</td><td>lee@example.com</td><td>Member</td></tr></table>`
const membersPage = (extra: string, top = '') => page('/settings/members', 'Members · Acme',
  `<div class="bar"><h1 style="margin:0">Members</h1><button>Export CSV</button></div>${top}<div class="card"><p style="margin:0 0 10px;color:#6b6b68">2,400 members</p>${MEMBERS}</div>${extra}`)

/** Index 1 the sign-in, then one per step after it is done. */
const PAGES = [
  page('/login', 'Sign in · Acme', ''),
  page('/login', 'Sign in · Acme', `<h1>Sign in</h1><div class="card"><label>Email</label><input value="tester@example.com"><label>Password</label>
<input type="password" value="example-pass"><p><button class="go">Sign in</button></p></div>`),
  membersPage(''),
  membersPage(`<div class="dim"><div class="dialog"><h1 style="font-size:18px">Export 2,400 members?</h1><p>We’ll email you a link to members.csv when it’s ready.</p>
<p style="display:flex;gap:8px;justify-content:flex-end"><button>Cancel</button><button class="go">Export</button></p></div></div>`),
  membersPage('', '<div class="card note">Export queued. We’ll email you a link when it’s ready.</div>'),
  membersPage('', '<div class="card note ok">Your export is ready: members.csv, 2,400 rows.</div>'),
  page('/mail', 'Mail inbox', `<h1>Mail inbox</h1><div class="card"><b>Your members export</b><p style="color:#6b6b68;margin:4px 0 10px">To tester@example.com</p>
<p>Your export of 2,400 members is ready. <a href="#">Download members.csv</a></p></div>`)
]
