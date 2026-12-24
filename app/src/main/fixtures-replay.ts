// Demo replays for the fixture source (design.md section 41, app/docs/shapes-replay.md): "Export members as CSV" has
// a recording of its browser test "An admin exports 2,400 members and gets the link" (five steps), and its test "An
// export that fails says so" was recorded but can't be replayed: it answers a dialog the page opened (the engine's
// reason code, cant_replay.dialog, worded by shared/replay.ts CANT_REPLAY). Replay plays it through the engine's
// phases: its setup (no page yet), the sign-in (its page, still setting up), each step, then the end, with an invented
// page for each (standIn, shown by main/standin-browser.ts in place of a real browser). Every name and address is made
// up.
//
// Time: a phase every FLOW_APP_DEMO_REPLAY_MS (default 1600 ms, divided by the demo's speed), counted from the start.
// FLOW_APP_DEMO_REPLAY=manual: it moves only when a test says, with globalThis.flowDemoReplay(op) in the main
// process: 'next' (the next phase), 'break' (the step it is on can't be done), 'fail-setup' (its setup doesn't work),
// 'busy' / 'free' (a test pass uses Flow's browser, or not: a replay asked for meanwhile is saved, and starts once it
// is free), 'not-offered' (this Flow has no browser of its own), 'silent' / 'answers' (Flow doesn't answer what can be
// replayed, or does again);
// each answers where the replay is ({ playing, ended, yours }), so a test can see what closing its tab did.
//
// A replay that broke is called out on the test until the person acts (design.md section 41, "A replay that broke",
// lib/flowplay.py callout): `over` lays it on the card's status as the engine sends it, on the test, its evidence, the
// behaviours it proves (not proven, with why), the Next panel's stop and the open list. A test pass that ran the test
// since, or a later replay that played every step, clears it. FLOW_APP_DEMO_REPLAY_BROKE=<step>: the card starts with
// one, as if a replay broke before the app opened.
//
// FLOW_APP_DEMO_REPLAY_EARLIER=1: that test last ran in a terminal, which took no video, pictures or steps; the run
// before did, and they are still there, as that run's (lib/flowearlier.py). A replay of them marks nothing.

import type { CardIntent, IntentAnswer, IntentBody, Waits } from '../shared/intent'
import { CANT_REPLAY, type CantReplayCode, type ReplayStart } from '../shared/replay'
import type { NeedsYou, TaskStatus } from '../shared/types'
import { demoOpen } from './fixtures-open'
import { REMOVE_REPLAY, removePages, removeStage } from './fixtures-remove'

const CSV_REPLAY = {
  card: 'members-csv',
  test: 'T1',
  name: 'An admin exports 2,400 members and gets the link',
  steps: ['Open Members', 'Click Export CSV', 'Confirm the export', 'Wait for the file', 'Get the email'],
  missing: ['no Members link on the page', 'no Export CSV button on the page', 'no Export button in the dialog',
    'no text “Your export is ready” on the page', 'no email “Your members export” in the inbox']
}
/** The demo replays one card's test: with the README's change built (FLOW_APP_DEMO_REMOVE=built), that one's.
 * `missing` is what each step looks for, for the reason it can't be done (lib/flowplay.js names them the same way). */
const REMOVING = removeStage() === 'built'
const { card: CARD, test: TEST, name: NAME, steps: STEPS, missing: MISSING } = REMOVING ? REMOVE_REPLAY : CSV_REPLAY
const REFUSED = REMOVING ? null : { id: 'T2', name: 'An export that fails says so, and can be tried again', reason: 'cant_replay.dialog' as CantReplayCode }
/** When the run whose evidence is still there ended, in the demo where the last one took none. */
const EARLIER = process.env.FLOW_APP_DEMO_REPLAY_EARLIER === '1' && !REMOVING ? '2026-12-10T14:20:00' : null
/** A replay asked for while a test pass uses Flow's browser waits for it (lib/flowintent.py replay.start). */
const WAITS: Waits = { res: 'browser', what: { code: 'running.test' } }
/** Why this machine's Flow can't replay at all, when the demo says so ('not-offered'). */
const NOT_OFFERED: CantReplayCode = 'cant_replay.no_browser'
/** A reason as the engine sends it ({code, fields}), and a sentence for it in the engine's place (the app words the
 * code itself). */
const reason = (code: CantReplayCode) => ({ code, fields: {} })
const said = (code: CantReplayCode) => CANT_REPLAY[code].say
const cant = (name: string, code: CantReplayCode) => ({ name, replayable: false, reason: reason(code), why: said(code) })

/** A test of the card, as its status lists it. */
type DemoTest = Pick<NonNullable<TaskStatus['test']>['scenarios'][number], 'id' | 'name' | 'via' | 'result' | 'exchanges'>

/** Why a test has no recording to replay, as lib/flowplay.py no_recording says it. */
function notKept(t: DemoTest): CantReplayCode {
  if (t.result !== 'pass' && t.result !== 'fail') return 'cant_replay.not_run'
  if (t.via === 'ui') return 'cant_replay.not_kept'
  const kinds = new Set((t.exchanges ?? []).map((x) => x.kind))
  if (kinds.has('cli') || t.via === 'cli' || t.via === 'suite') return 'cant_replay.no_commands'
  return kinds.has('http') || t.via === 'api' ? 'cant_replay.requests' : 'cant_replay.not_kept'
}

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

/** A replay that broke, kept until the person acts: as lib/flowplay.py callout gives it, with when, in ms. */
interface Callout {
  step: number
  of: number
  name: string
  reason: string
  message: string
  at: string
  ms: number
}

const brokeMessage = (step: number) => `Couldn't do step ${step}, ${STEPS[step - 1]}: ${MISSING[step - 1]}`

export class DemoReplay {
  private run: Run | null = null
  private n = 0
  private busy = false
  private offered = true
  private silent = false
  private breakNext = false
  private manual = process.env.FLOW_APP_DEMO_REPLAY === 'manual'
  private stepMs: number
  private callout: Callout | null = null
  /** The replay asked for while Flow's browser was busy: saved until it is free, then listed as running. */
  private saved: CardIntent | null = null

  private pages: { url: string; html: string }[]

  constructor(speed = 1, dir = '') {
    this.pages = REMOVING ? removePages(dir) : PAGES
    this.stepMs = Number(process.env.FLOW_APP_DEMO_REPLAY_MS || 1600) / Math.max(speed, 0.01)
    const at = Number(process.env.FLOW_APP_DEMO_REPLAY_BROKE)
    // Broke a while before the app opened: an hour ago, after the card's tests last ran.
    if (at >= 1 && at <= STEPS.length) this.callOut(Math.floor(at), Date.now() - 3600_000)
    ;(globalThis as { flowDemoReplay?: (op: string) => unknown }).flowDemoReplay = (op) => this.hook(op)
  }

  private hook(op: string) {
    if (op === 'busy' || op === 'free') {
      this.busy = op === 'busy'
      if (!this.busy && this.saved?.state === 'saved') {
        this.begin()
        this.saved = { ...this.saved, state: 'running', waits: null }
      }
    }
    else if (op === 'not-offered') this.offered = false
    else if (op === 'silent' || op === 'answers') this.silent = op === 'silent'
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
    // Broke: called out until the person acts; played every step: the call-out goes (lib/flowplay.py save_state).
    if (EARLIER) return
    if (why === 'broke') this.callOut(step, Date.now())
    if (why === 'done') this.callout = null
  }

  private callOut(step: number, ms: number) {
    this.callout = { step, of: STEPS.length, name: STEPS[step - 1], reason: MISSING[step - 1], message: brokeMessage(step), at: local(ms).slice(0, 19), ms }
  }

  /**
   * The card's status with the call-out laid over, as the engine sends it (bin/flow test_view, open_items,
   * needs_you_view; lib/flowrecord.py): on the test and its evidence, the behaviours only it proved not proven with
   * why, a stop that holds nothing, and an item in the open list where the card has one. A test pass that ran the
   * test since clears it.
   */
  over(name: string, s: TaskStatus): TaskStatus {
    if (name === CARD && EARLIER) s = earlierRun(s, EARLIER)
    if (name === CARD && this.saved) s = { ...s, intents: [...(s.intents ?? []).filter((i) => i.id !== this.saved!.id), { ...this.saved }] }
    const c = this.callout
    if (name !== CARD || !c || !s.test) return s
    const ran = s.test.scenarios.find((x) => x.id === TEST)?.ran_at
    if (ran && Date.parse(ran) > c.ms) {
      this.callout = null
      return s
    }
    const broke = { step: c.step, of: c.of, name: c.name, reason: c.reason, message: c.message, at: c.at }
    const scenarios = s.test.scenarios.map((x) => (x.id === TEST ? { ...x, replay_broke: broke } : x))
    const stop = { code: 'replay_broke', blocks: false, action: 'test', title: "A replay couldn't do a step", detail: TEST, label: NAME,
      scenarios: [TEST], items: [{ key: TEST, label: NAME }] } as NeedsYou
    const out = { ...s, test: { ...s.test, scenarios }, needs_you: [...(s.needs_you ?? []), stop], record: brokeRecord((s as { record?: unknown }).record, broke) } as TaskStatus
    return s.open ? { ...out, open: demoOpen(out) } : out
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

  /** As GET /api/tasks/<t>/replay: every test of the card (`all`, its status's tests), each with Replay or why not. */
  view(name: string, all: DemoTest[]) {
    if (this.silent) throw new Error('Flow did not answer.')
    const off = this.offered ? { why_not: null, reason: null } : { why_not: said(NOT_OFFERED), reason: reason(NOT_OFFERED) }
    const others = Object.fromEntries(all.map((t) => [t.id, cant(t.name ?? '', notKept(t))]))
    if (name !== CARD) return { offered: this.offered, ...off, every: true, now: null, tests: others }
    const r = this.run
    const playing = r && !r.end && this.phase() >= 0
    const page = r && (r.end || this.phase() >= 1) ? r.tab : null
    const last = r ? {
      recording: '2026-12-12T09:42:00', started: r.started, run: `demo-${this.n}`, state: r.end ? r.end.why : 'playing', step: this.step(), of: STEPS.length,
      ...(r.end ? { ended: r.end.ended, message: this.message(), ...(r.end.reason ? { reason: r.end.reason } : {}), ...(r.end.name ? { name: r.end.name } : {}) } : {}),
      ...(page ? { tab: page } : {}), ...(EARLIER ? { earlier: EARLIER } : {}), current: true
    } : null
    return {
      offered: this.offered, ...off, every: true,
      now: playing ? { state: 'playing', scenario: TEST, name: NAME, step: this.step(), of: STEPS.length, ...(page ? { tab: page } : {}) }
        : r?.yours ? { state: 'yours', scenario: TEST, name: NAME, tab: r.tab } : null,
      tests: {
        ...others,
        [TEST]: { ...(EARLIER ? { ...cant(NAME, 'cant_replay.terminal_run'), earlier: { at: EARLIER, steps: STEPS } } : { name: NAME, replayable: true, steps: STEPS }), ...(last ? { last } : {}) },
        ...(REFUSED ? { [REFUSED.id]: cant(REFUSED.name, REFUSED.reason) } : {})
      }
    }
  }

  /** A replay asked for while a test pass uses Flow's browser, as the card's owner answers it: saved until the
   * browser is free (one saved replay: a later ask replaces it). Null: asked as usual (start). */
  intent(name: string, body: IntentBody): IntentAnswer | null {
    if (body.kind !== 'replay.start' || name !== CARD || !this.busy || !this.offered || body.args.scenario !== TEST) return null
    this.saved = { id: body.id, kind: body.kind, args: body.args, by: 'you', from: 'app', created: local(Date.now()), state: 'saved', waits: WAITS }
    return { id: body.id, state: 'saved', waits: WAITS }
  }

  /** Takes back the saved replay; null for any other request. */
  cancel(name: string, id: string): IntentAnswer | null {
    if (name !== CARD || this.saved?.id !== id) return null
    const was = this.saved.state
    this.saved = was === 'saved' ? null : this.saved
    return { id, state: was === 'saved' ? 'cancelled' : 'done' }
  }

  /** As POST /api/tasks/<t>/replay: refused with the engine's reason code and words, or started (a replay playing is
   * replaced). */
  start(name: string, scenario: string): ReplayStart {
    const no = (code: CantReplayCode, word: string): ReplayStart => ({ started: false, reason: word, code, message: said(code) })
    if (name !== CARD || (scenario !== TEST && scenario !== REFUSED?.id)) return no('cant_replay.not_kept', 'no_recording')
    if (REFUSED && scenario === REFUSED.id) return no(REFUSED.reason, 'not_replayable')
    if (!this.offered) return no(NOT_OFFERED, 'no_browser')
    this.begin()
    return { started: true }
  }

  private begin() {
    const now = Date.now()
    this.run = { started: local(now), at: now, tab: `demo-replay-${++this.n}`, moved: 0, end: null, yours: false }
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
    return this.pages[Math.max(1, Math.min(this.pages.length - 1, p))] ?? null
  }
}

// ------------------------------------------------------------------------------------------------ the record

type Rec = Record<string, unknown>

/** The card once the test ran again without a video or pictures: its evidence from the run before is on the test as an
 * earlier run's (bin/flow test_view `earlier`), and nowhere its last result's proof is read from. */
function earlierRun(s: TaskStatus, at: string): TaskStatus {
  const was = s.test?.scenarios.find((x) => x.id === TEST)
  if (!s.test || !was || was.earlier) return s
  const earlier = [{ at, ...(was.video ? { video: was.video } : {}), ...(was.screenshots.length ? { screenshots: was.screenshots } : {}) }]
  const scenarios = s.test.scenarios.map((x) => (x.id === TEST ? { ...x, video: null, screenshots: [], earlier } : x))
  const record = (s as { record?: Rec }).record
  const pg = record?.page as Rec | undefined
  const observations = pg?.observations as Record<string, Rec> | undefined
  const mine = (id: unknown) => observations?.[String(id)]?.scenario === TEST
  const rows = (v: unknown) => (v as Rec[] | undefined)?.map((r) => ({ ...r, frames: ((r.frames ?? []) as Rec[]).filter((f) => !mine(f.obs)) }))
  const page = pg && observations ? {
    ...pg, working: rows(pg.working), broken: rows(pg.broken), ...(mine((pg.action as Rec | undefined)?.obs) || (pg.action as Rec | undefined)?.video ? { action: null } : {}),
    observations: Object.fromEntries(Object.entries(observations).map(([id, o]) => [id, o.scenario === TEST ? { ...o, frames: [], video: null } : o]))
  } : pg
  return { ...s, test: { ...s.test, scenarios }, ...(record ? { record: { ...record, page } } : {}) } as TaskStatus
}

/** The test's evidence with the call-out on it, and the behaviours it proved no longer proven, with why in the
 * engine's words (lib/flowrecord.py evidence_state, why_not): what else holds first, then the replay. */
function brokeRecord(record: unknown, c: { step: number; reason: string }): unknown {
  const r = record as { behaviours?: Rec[]; evidence?: Rec[]; summary?: unknown } | null | undefined
  if (!r?.evidence) return record
  const id = `test:${TEST}`
  const evidence = r.evidence.map((e) => (e.id === id ? { ...e, replay_broke: c } : e))
  const byId = new Map(evidence.map((e) => [e.id, e]))
  const behaviours = (r.behaviours ?? []).map((b) => {
    const ids = (b.evidence as string[] | undefined) ?? []
    if (!ids.includes(id) || b.status !== 'proven') return b
    const holds = ids.filter((x) => x !== id).map((x) => byId.get(x)).filter((e): e is Rec => Boolean(e && e.fresh && e.result === 'holds'))
    const first = holds.length ? [`${words(holds[0])} holds${holds.length > 1 ? `, and ${holds.length - 1} more hold${holds.length > 2 ? '' : 's'}` : ''}`] : []
    const parts = [...first, `the replay of the test “${NAME}” broke at step ${c.step}: ${c.reason}`]
    return { ...b, status: 'built', why_not: parts.map((p) => `${p[0].toUpperCase()}${p.slice(1)}.`).join(' '), why_not_refs: [...holds.map((e) => e.id), id] }
  })
  // The file's counts no longer hold: left out, the app counts for itself.
  const { summary: _summary, ...rest } = r
  return { ...rest, behaviours, evidence }
}

const words = (e: Rec): string =>
  e.kind === 'test' ? `the test “${String(e.name ?? '')}”` : e.kind === 'observation' ? 'what you saw' : e.kind === 'codex' ? `the code check of “${String(e.name ?? '')}”` : 'a check'

// ------------------------------------------------------------------------------------------------ the stand-in pages

export function page(path: string, title: string, body: string): { url: string; html: string } {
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
