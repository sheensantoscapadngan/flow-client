// Replaying a test in the app (design.md section 41, "In the app"): the engine's replay view read tolerantly, what a
// test offers (Replay, or why it can't be replayed), and, for the pane's replay tab, where the replay is, the toolbar's
// words and the step list. A test's steps in a page play in Flow's browser, its commands in a terminal of the tab's own. Kept free of Electron and React so it is tested on its own. The engine's shapes
// are app/docs/shapes-replay.md; nothing here shows a test's id, a port, a host or a slot.
import { displayText, engineLine, nameOf } from './display'
import { runDay } from './earlier-run'
import type { Waits } from './intent'
import type { ReasonCode } from './reasons'
import { startingPhase, startingWords } from './starting'

export type ReplayEnding = 'done' | 'taken_over' | 'stopped' | 'broke' | 'setup'
const ENDINGS: ReplayEnding[] = ['done', 'taken_over', 'stopped', 'broke', 'setup']

/** A test's last replay (the engine's replays/<ID>.json, as GET …/replay gives it). */
export interface ReplayLast {
  state: 'playing' | ReplayEnding
  /** The step it was on: 0 before the first. */
  step: number
  of: number
  /** Which replay this is: the engine's `run`, else when it started (an engine before `run`, to the second). The app
   * tells one replay from the next by it. */
  run: string | null
  message: string | null
  reason: string | null
  /** Why it ended, where that has words of its own (a `setup` because the app didn't start). */
  code: CantReplayCode | null
  /** The step that couldn't be done (`broke`). */
  stepName: string | null
  /** False once the test ran again since (a newer recording). */
  current: boolean
  /** The browser tab it left its page in: the main process shows that tab. Never shown. */
  page: string | null
  /** How it had ended when the person took it over; null while it still played. */
  after: Exclude<ReplayEnding, 'taken_over'> | null
  /** When the run whose steps it played ended, when that was not the test's last one: how it went marks nothing. */
  earlier: string | null
  /** What went otherwise than when the test ran, though the replay played on, in a sentence. */
  differs: string | null
}

export interface ReplayTest {
  name: string
  replayable: boolean
  /** Why it can't be replayed: the engine's reason code (null from a Flow before the codes, which sent `why`). */
  reason: CantReplayCode | null
  /** An older Flow's own words for why (said after "Can't replay this test:"); never shown when there is a code. */
  why: string | null
  /** When the run ended whose steps a replay can still play, for a test whose last run left none (`replayable` false). */
  earlier: string | null
  /** The steps a replay plays: the last run's, else that earlier one's. */
  steps: string[]
  /** For each step, the command it runs, or null for one in a page; null when the test has no commands to play. */
  commands: (string | null)[] | null
  /** Whether any of it plays in Flow's browser. */
  page: boolean
  /** The part of the test this replay doesn't play, and why. */
  leftOut: { part: 'page' | 'commands'; reason: CantReplayCode } | null
  last: ReplayLast | null
}

/** The card's replay in Flow's browser now. */
export interface ReplayNow {
  state: 'playing' | 'yours'
  scenario: string
  name: string
  step: number | null
  of: number | null
  /** What it sets up before its first step, when that is the app: it wasn't running, and the replay starts it. */
  settingUp: 'app' | null
  /** What it waits its turn for, before anything starts. */
  waits: Waits | null
  /** The browser tab it plays in, once it has one. Never shown. */
  page: string | null
}

export interface ReplayView {
  /** False where this machine's Flow can't replay (no browser of its own): `reason` says why (`whyNot`, an older
   * Flow's words, without one). */
  offered: boolean
  reason: CantReplayCode | null
  whyNot: string | null
  /** Whether it lists every test of the card. A Flow from before that lists the ones that used a browser only. */
  every: boolean
  now: ReplayNow | null
  tests: Record<string, ReplayTest>
}

// ------------------------------------------------------------------------------------------------ why it can't

/** A reason a test can't be replayed, as the engine sends it (lib/flowreasons.json's cant_replay codes). */
export type CantReplayCode = Extract<ReasonCode, `cant_replay.${string}`>

/** What the person can do about it, as a button where Flow has one: Test again, which records the test anew. */
export type ReplayFix = 'test-again' | null

const TEST_AGAIN = 'Test again records it anew, avoiding that where the test allows.'
/** Never a promise: a run may record none again, and then says why. */
const MAY_RECORD = 'Testing it again may record them.'

/**
 * Each reason a test can't be replayed, in plain words: what it is (`say`, one sentence), what the person can do
 * about it (`then`), and the button for that (`fix`), or no fix, said plainly. Every code the engine can send has an
 * entry (typed against lib/flowreasons.json, and replay.test.ts), so a new reason never arrives unexplained.
 */
export const CANT_REPLAY: Record<CantReplayCode, { say: string; then: string; fix: ReplayFix }> = {
  'cant_replay.script': { say: 'Can’t replay this test: it runs a script that may change the page.', then: TEST_AGAIN, fix: 'test-again' },
  'cant_replay.mouse': { say: 'Can’t replay this test: it clicks or drags by screen position.', then: TEST_AGAIN, fix: 'test-again' },
  'cant_replay.dialog': { say: 'Can’t replay this test: it answers a dialog the page opened.', then: TEST_AGAIN, fix: 'test-again' },
  'cant_replay.tabs': { say: 'Can’t replay this test: it switches between browser tabs.', then: TEST_AGAIN, fix: 'test-again' },
  'cant_replay.file': { say: 'Can’t replay this test: it uploads a file from outside the test’s folder.', then: TEST_AGAIN, fix: 'test-again' },
  'cant_replay.password': { say: 'Can’t replay this test: it types a password from outside the test’s accounts.', then: TEST_AGAIN, fix: 'test-again' },
  'cant_replay.secret': { say: 'Can’t replay this test: it would keep a password Flow keeps private.', then: TEST_AGAIN, fix: 'test-again' },
  'cant_replay.other': { say: 'Can’t replay this test: it does something Flow can’t repeat step by step.', then: TEST_AGAIN, fix: 'test-again' },
  // A test that only looks at a page is replayed by opening it, so this is one whose page Flow doesn't know.
  'cant_replay.no_steps': { say: 'Can’t replay this test: Flow didn’t keep which page it looked at.', then: 'Testing it again may record it.', fix: 'test-again' },
  'cant_replay.not_kept': { say: 'No steps were recorded for this test.', then: MAY_RECORD, fix: 'test-again' },
  // Why its last run has none, kept with that run (lib/flowreplay.py write_none).
  'cant_replay.unclear': { say: 'Can’t replay this test: its steps couldn’t be told from another test’s.', then: MAY_RECORD, fix: 'test-again' },
  'cant_replay.terminal_run': { say: 'Can’t replay this test: its last run, in a terminal, recorded no steps.', then: MAY_RECORD, fix: 'test-again' },
  'cant_replay.final_check': { say: 'Can’t replay this test: its last run, in the final checks, recorded no steps.', then: MAY_RECORD, fix: 'test-again' },
  // Only an engine asked by an app with no terminal for a replay sends it.
  'cant_replay.not_browser': { say: 'Can’t replay this test: it needs a terminal, and this replay has none.', then: 'Updating the app adds it.', fix: null },
  'cant_replay.no_commands': { say: 'No commands were recorded for this test.', then: MAY_RECORD, fix: 'test-again' },
  'cant_replay.hidden': { say: 'Can’t replay this test: it ran with a password or token Flow doesn’t keep.', then: TEST_AGAIN, fix: 'test-again' },
  'cant_replay.input': { say: 'Can’t replay this test: Flow didn’t keep what was piped into its command.', then: TEST_AGAIN, fix: 'test-again' },
  'cant_replay.folder_gone': { say: 'Can’t replay this test: the folder it ran in is gone.', then: 'Test again makes it anew.', fix: 'test-again' },
  'cant_replay.script_gone': { say: 'Can’t replay this test: a file it runs is gone.', then: 'Test again makes it anew.', fix: 'test-again' },
  'cant_replay.requests': { say: 'Nothing to replay: this test only sends requests to the app.', then: 'Its requests and answers show what it checked.', fix: null },
  'cant_replay.not_run': { say: 'Nothing to replay yet: this test hasn’t run to its end.', then: 'Once it has, it can be replayed here.', fix: null },
  'cant_replay.no_browser': { say: 'Replay needs Flow’s own browser, which this machine’s Flow doesn’t run.', then: 'Nothing on this machine can change that.', fix: null },
  'cant_replay.chrome_extension': { say: 'Replay needs Flow’s own browser, and this machine uses Claude in Chrome.', then: 'Replay it in the app, which has Flow’s browser.', fix: null },
  // A replay that ended before its first step (its `last.code`), not a test that can't be replayed.
  'cant_replay.app_not_started': { say: 'Couldn’t replay this test: the app didn’t start.', then: 'This doesn’t mark the test. Try it starts the app and shows why.', fix: null }
}

const isCant = (v: unknown): v is CantReplayCode => typeof v === 'string' && Object.prototype.hasOwnProperty.call(CANT_REPLAY, v)

/** A reason as the engine sends it ({code, fields}), when it is one the app has words for. */
const toCant = (v: unknown): CantReplayCode | null => {
  const code = v && typeof v === 'object' ? (v as { code?: unknown }).code : null
  return isCant(code) ? code : null
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null)

function toLast(raw: unknown): ReplayLast | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const state = r.state === 'playing' || ENDINGS.includes(r.state as ReplayEnding) ? (r.state as ReplayLast['state']) : null
  if (!state) return null
  return {
    state, step: count(r.step) ?? 0, of: count(r.of) ?? 0, run: str(r.run) ?? str(r.started), message: str(r.message),
    reason: str(r.reason), code: toCant(r.code), stepName: state === 'broke' ? str(r.name) : null, current: r.current !== false, page: str(r.tab),
    after: ENDINGS.includes(r.after as ReplayEnding) && r.after !== 'taken_over' ? (r.after as ReplayLast['after']) : null, differs: str(r.differs),
    earlier: str(r.earlier)
  }
}

function toLeftOut(raw: unknown): ReplayTest['leftOut'] {
  const r = raw && typeof raw === 'object' ? (raw as { part?: unknown; reason?: unknown }) : null
  const reason = toCant(r?.reason)
  return r && reason && (r.part === 'page' || r.part === 'commands') ? { part: r.part, reason } : null
}

/** GET /api/tasks/<t>/replay, read tolerantly: a test without a name or steps is left out; null for no answer. */
export function toReplayView(raw: unknown): ReplayView | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const tests: Record<string, ReplayTest> = {}
  const listed = r.tests && typeof r.tests === 'object' ? (r.tests as Record<string, unknown>) : {}
  for (const [id, v] of Object.entries(listed)) {
    if (!v || typeof v !== 'object') continue
    const t = v as Record<string, unknown>
    const name = str(t.name)
    if (!name) continue
    const replayable = t.replayable === true
    const older = !replayable && t.earlier && typeof t.earlier === 'object' ? (t.earlier as Record<string, unknown>) : null
    const played = replayable ? t.steps : older?.steps
    const steps = Array.isArray(played) ? played.filter((s): s is string => typeof s === 'string') : []
    const commands = Array.isArray(t.commands) && t.commands.some((c) => typeof c === 'string') ? steps.map((_, i) => str((t.commands as unknown[])[i])) : null
    tests[id] = { name, replayable, reason: replayable ? null : toCant(t.reason), why: replayable ? null : str(t.why), earlier: str(older?.at), steps, commands,
      page: commands ? t.page === true : true, leftOut: toLeftOut(t.left_out), last: toLast(t.last) }
  }
  const n = r.now && typeof r.now === 'object' ? (r.now as Record<string, unknown>) : null
  const now: ReplayNow | null = n && (n.state === 'playing' || n.state === 'yours') && str(n.scenario)
    ? { state: n.state, scenario: n.scenario as string, name: str(n.name) ?? '', step: count(n.step), of: count(n.of),
        settingUp: n.setting_up === 'app' ? 'app' : null, waits: n.waits && typeof n.waits === 'object' ? (n.waits as Waits) : null, page: str(n.tab) }
    : null
  const offered = r.offered !== false
  return { offered, reason: offered ? null : toCant(r.reason), whyNot: offered ? null : str(r.why_not), every: r.every === true, now, tests }
}

// ------------------------------------------------------------------------------------------------ on a test

/** Why a test can't be replayed, as the person reads it: the reason (`code`, null for an older Flow's own words), what
 * it is in a sentence, what they can do (`then`) and the button for it (`fix`). */
export interface CantReplay {
  code: CantReplayCode | null
  say: string
  then: string | null
  fix: ReplayFix
}

/** What a test shows beside Test again: Replay (`playing`: a replay of it is in Flow's browser now), why it can't be
 * replayed (the test's reason, or this machine's when it can't replay at all), that Flow is being asked (`checking`),
 * or that it couldn't be (`unread`, with Try again). Never nothing: a test always says one of these. `earlier`: its
 * last run left no steps, and an earlier one's can still be played: when that ran, and whether its replay plays now. */
export type ReplayOffer =
  | { kind: 'replay'; name: string; playing: boolean; terminal: boolean }
  | ({ kind: 'cant'; name: string | null; earlier?: { at: string; playing: boolean } } & CantReplay)
  | { kind: 'checking' }
  | { kind: 'unread' }

/** The card's replay view as the window has it: undefined before the first answer, null from a Flow with no replays;
 * `error`, why the last read failed. */
export interface ReplayRead {
  view: ReplayView | null | undefined
  error: string | null
}

/** A Flow that has no replays, or lists only the tests that used a browser: said, with what adds the rest. */
const OLD_FLOW: CantReplay = { code: null, say: 'Can’t replay this test: this machine’s Flow is too old to replay one.', then: 'Updating Flow there adds it.', fix: null }
const BROWSER_ONLY: CantReplay = { code: null, say: 'Can’t replay this test: this machine’s Flow replays browser tests only.', then: 'Updating Flow there adds the others.', fix: null }

/** A reason in the person's words, from its code; an older Flow's own words when it sent no code. */
export function cantReplay(code: CantReplayCode | null, older: string | null, test = true): CantReplay {
  if (code) return { code, ...CANT_REPLAY[code] }
  const why = displayText(older ?? '').trim()
  return { code: null, say: test ? `Can’t replay this test${why ? `: ${why.replace(/[.!?…]$/, '')}` : ''}.` : sentence(why || 'This machine’s Flow can’t replay a test.'), then: null, fix: null }
}

/** What test `scenario` offers. Every test gets an answer, whatever its kind and whatever came of asking Flow. */
export function replayOffer({ view, error }: ReplayRead, scenario: string): ReplayOffer {
  if (view === undefined) return { kind: error ? 'unread' : 'checking' }
  if (view === null) return { kind: 'cant', name: null, ...OLD_FLOW }
  const t = view.tests[scenario]
  if (!t) return { kind: 'cant', name: null, ...(view.every ? cantReplay('cant_replay.not_run', null) : BROWSER_ONLY) }
  const playing = view.now?.scenario === scenario && view.now?.state === 'playing'
  if (!t.replayable) return { kind: 'cant', name: t.name, ...cantReplay(t.reason, t.why), ...(t.earlier && view.offered ? { earlier: { at: t.earlier, playing } } : {}) }
  // A machine with no browser of Flow's still replays a test's commands: they need a terminal only.
  if (!view.offered && t.page) return { kind: 'cant', name: t.name, ...cantReplay(view.reason, view.whyNot, false) }
  return { kind: 'replay', name: t.name, playing, terminal: t.commands !== null }
}

/** What a test's press plays: its last run's steps, else the ones of an earlier run it still has; null for neither. */
export function replayPress(o: ReplayOffer): { name: string; playing: boolean; terminal: boolean } | null {
  if (o.kind === 'replay') return o
  return o.kind === 'cant' && o.earlier ? { name: o.name ?? '', playing: o.earlier.playing, terminal: false } : null
}

/** What a row's tests offer: each that can be replayed, and each reason once, however many of its tests share it
 * (`more`: how many others; one with an earlier run to play keeps its own line, for its press). A line per test that says the same would only repeat it. */
export function replayOffers(read: ReplayRead, scenarios: string[]): { id: string; offer: ReplayOffer; more: number }[] {
  const out: { id: string; offer: ReplayOffer; more: number }[] = []
  for (const id of scenarios) {
    const offer = replayOffer(read, id)
    const same = replayPress(offer) ? null : out.find((x) => x.offer.kind === offer.kind && (offer.kind !== 'cant' || (!replayPress(x.offer) && (x.offer as typeof offer).say === offer.say)))
    if (same) same.more += 1
    else out.push({ id, offer, more: 0 })
  }
  return out
}

/** Why Flow refused to replay a test, in the app's words, from its answer; null for any other failure. */
export function replayRefusal(status: number, body: string): string | null {
  if (status === 404 && /no such endpoint/.test(body)) return OLD_FLOW.say
  try {
    const code = (JSON.parse(body) as { reason?: unknown } | null)?.reason
    return isCant(code) ? CANT_REPLAY[code].say : null
  } catch {
    return null
  }
}

/** One sentence: capitalised, ended. */
function sentence(s: string): string {
  const t = displayText(s).trim()
  if (!t) return t
  const up = t[0].toUpperCase() + t.slice(1)
  return /[.!?…]$/.test(up) ? up : `${up}.`
}

/** POST /api/tasks/<t>/replay's answer: started, or refused (`reason` busy, not_replayable, no_browser,
 * no_recording, old: a Flow without the route, other), with why it can't be replayed (`code`) where there is one: the
 * app says that in its own words (CANT_REPLAY), and the engine's `message` only without it. */
export type ReplayStart = { started: true } | { started: false; reason: string; message: string; code?: CantReplayCode }

// ------------------------------------------------------------------------------------------------ the replay tab

/** The replay a pane's tab follows: which test, its name, and how to tell its replay from an earlier one. */
export interface ReplayAsk {
  scenario: string
  name: string
  /** The test's last replay's `run` before this one was asked for (null: none): a different one is this one. */
  since: string | null
  /** When it was asked for (ms): until Flow shows it, the tab says it is starting. */
  at: number
  /** The terminal its commands run in (shared/terminal.ts TermInfo id); null for a test that plays in a page only. */
  term: string | null
}

/** Whether a replay's terminal is still there: `gone` once what ran in it ended, or it couldn't be started (`error`). */
export interface ReplayTerm {
  gone: boolean
  error: string | null
}

/** Where the tab's replay is. `yours`: `at`, the step it was on, and `from`, how it was when the person took it (still
 * playing, or ended: every step played, a step it couldn't do...). */
export type ReplayPhase =
  | { kind: 'starting'; ms: number }
  | { kind: 'setting-up'; app: boolean; waits: Waits | null }
  | { kind: 'playing'; step: number; of: number }
  | { kind: 'yours'; at: number; of: number; from: 'playing' | Exclude<ReplayEnding, 'taken_over'>; over: boolean }
  | { kind: 'ended'; why: Exclude<ReplayEnding, 'taken_over'>; step: number; of: number; message: string; reason: string | null; code: CantReplayCode | null; stepName: string | null; differs: string | null; gone: boolean }

/**
 * Where the replay the tab asked for is, from the engine's view: playing (setting up before its first step), ended
 * and how, or the person's (they took over, here or anywhere). `takenHere`: the person pressed Pause and take over
 * (or Take over) in this tab, which is final whatever the view says next. Before the view shows it, it is starting.
 * `term`: its terminal, for a test with commands. One that is gone ends the replay, whatever the view still says: a
 * replay that never started says why, one that was playing stopped there, and the person's own is over.
 */
export function replayPhase(view: ReplayView | null, ask: ReplayAsk, now: number, takenHere = false, term: ReplayTerm | null = null): ReplayPhase {
  const t = view?.tests[ask.scenario]
  const playing = view?.now?.scenario === ask.scenario ? view.now : null
  const last = t?.last && t.last.run !== ask.since ? t.last : null
  const of = playing?.of ?? last?.of ?? t?.steps.length ?? 0
  const step = playing?.step ?? last?.step ?? 0
  if (takenHere || playing?.state === 'yours' || last?.state === 'taken_over') {
    const from = !last || last.state === 'playing' ? 'playing' : last.state === 'taken_over' ? last.after ?? 'playing' : last.state
    return { kind: 'yours', at: step, of, from, over: Boolean(term?.gone) }
  }
  const gone = Boolean(term?.gone)
  const cut = { step, of, reason: null, code: null, stepName: null, differs: null, gone }
  if (gone && !last) return { kind: 'ended', why: 'setup', message: (term?.error && engineLine(term.error)) || 'What it said is in the terminal.', ...cut }
  if (gone && last?.state === 'playing') return { kind: 'ended', why: 'stopped', message: step ? `Replay stopped at step ${step} of ${of}.` : 'Replay stopped before the first step.', ...cut }
  if (playing || last?.state === 'playing') return step > 0 ? { kind: 'playing', step, of } : { kind: 'setting-up', app: playing?.settingUp === 'app', waits: playing?.waits ?? null }
  if (last) {
    const why = last.state as Exclude<ReplayEnding, 'taken_over'>
    return { kind: 'ended', why, step: last.step, of: last.of, message: last.message ?? '', reason: last.reason, code: last.code, stepName: last.stepName, differs: last.differs, gone }
  }
  return { kind: 'starting', ms: Math.max(0, now - ask.at) }
}

/** What a replay leaves out, when it can't play all of a test: said while it plays, so nothing is missing unsaid. */
export function leftOutLine(t: ReplayTest | null | undefined): string | null {
  if (!t?.leftOut) return null
  const why = CANT_REPLAY[t.leftOut.reason].say.replace(/^(Can’t replay this test|Nothing to replay): /, '')
  const reason = `${why[0].toLowerCase()}${why.slice(1)}`
  return t.leftOut.part === 'page' ? `This plays the test’s commands only. What it did in the page can’t be replayed: ${reason}`
    : `This plays what the test did in the page only. Its commands can’t be replayed: ${reason}`
}

/** Said while the steps of an earlier run play, so they never pass for the last one's. */
export function earlierRunLine(t: ReplayTest | null | undefined): string | null {
  if (!t?.earlier) return null
  const day = runDay(t.earlier)
  return `This plays the test’s run of ${day || 'before'}: its last run left no steps to replay.`
}

/** Whether the step the replay is on (else the last one) is in a page or in the terminal, for a test that has both:
 * the tab shows that one. */
export function replayPlace(t: ReplayTest | null | undefined, p: ReplayPhase): 'page' | 'terminal' {
  if (!t?.commands) return 'page'
  if (!t.page) return 'terminal'
  const at = p.kind === 'playing' || p.kind === 'ended' ? p.step : p.kind === 'yours' ? p.at : 1
  return t.commands[Math.max(1, Math.min(t.commands.length, at)) - 1] ? 'terminal' : 'page'
}

/** The browser tab the replay's page is in, once it has one. */
export function replayPage(view: ReplayView | null, ask: ReplayAsk): string | null {
  const playing = view?.now?.scenario === ask.scenario ? view.now : null
  const last = view?.tests[ask.scenario]?.last
  return playing?.page ?? (last && last.run !== ask.since ? last.page : null)
}

/** Whether the tab still needs the engine's view every second: until the replay ends or is the person's. */
export const replayGoing = (p: ReplayPhase) => p.kind === 'starting' || p.kind === 'setting-up' || p.kind === 'playing'

/** The one control: Pause and take over while it plays (or sets up), Take over once it ended with a page to use;
 * none while it starts or waits its turn (nothing runs yet: its Cancel is in the tab), nor once it is the person's (taking
 * over is final: there is no way back) or its terminal is gone. */
export function replayControl(p: ReplayPhase): 'pause' | 'take' | null {
  if (p.kind === 'playing' || (p.kind === 'setting-up' && !p.waits)) return 'pause'
  if (p.kind === 'ended') return p.gone ? null : 'take'
  return null
}

const ended = (s: string) => (/[.!?…]$/.test(s) ? s : `${s}.`)

/** The toolbar's words: what the replay is doing, said honestly (setting up while its setup and sign-in run). */
export function replayWords(p: ReplayPhase, name: string): string {
  const test = nameOf(name, 'the test')
  switch (p.kind) {
    case 'starting':
      return startingWords('replay', startingPhase(p.ms)) ?? 'Starting the replay…'
    case 'setting-up':
      if (p.waits) return `Waiting its turn: ${test}`
      // The app wasn't running: the replay starts it first, which can take minutes, so it says so.
      return p.app ? `Starting the app: ${test}` : `Setting up: ${test}`
    case 'playing':
      return `Replaying: ${test} · step ${p.step} of ${p.of}`
    case 'yours':
      return p.over ? 'This terminal has ended' : 'Yours now'
    case 'ended': {
      const take = p.gone ? '' : ' Take over to use it.'
      // A test that only looked at a page has no steps: its replay opens that page.
      if (p.why === 'done') return `${p.of === 0 ? 'This is the page the test looked at.' : 'Replay finished.'}${take}`
      if (p.why === 'stopped') return `${ended(p.message || 'Replay stopped.')}${take}`
      if (p.why === 'broke') return `Replay broke at step ${p.step} of ${p.of}`
      return p.gone ? 'The replay didn’t start' : 'Couldn’t set up this test'
    }
  }
}

/** The line under the toolbar, for an ending that needs its reason in full: a step that couldn't be done (the page is
 * left where it broke), a setup that didn't work (with what may help), or a command that ended otherwise than when the
 * test ran. Null for the others. `where`: what shows, the page or the terminal. `earlier`: it played the steps of an
 * earlier run, so one that no longer works marks nothing. */
export function replayNote(p: ReplayPhase, where: 'page' | 'terminal' = 'page', earlier = false): { text: string; hint: string } | null {
  if (p.kind !== 'ended') return null
  if (p.why === 'done' && p.differs) return { text: ended(displayText(p.differs)), hint: 'A replay changes no result. Test again to check it.' }
  if (p.why === 'broke')
    return { text: ended(displayText(p.message) || `Couldn’t do step ${p.step}`), hint: earlier ? 'These are an earlier run’s steps, so this doesn’t mark the test. Take over to look around.' : `The ${where} is left where it broke. Take over to look around.` }
  // Its terminal never got as far as the replay: why, from the app or from what the terminal shows.
  if (p.why === 'setup' && p.gone) return { text: ended(displayText(p.message)), hint: 'This doesn’t mark the test.' }
  // Why it ended, where that has words of its own (the app didn't start: Try it helps, not resetting its data).
  if (p.why === 'setup' && p.code) return { text: CANT_REPLAY[p.code].say, hint: CANT_REPLAY[p.code].then }
  // No command, port, host or slot: the app has no button that resets the app's data, so the hint says it in words.
  if (p.why === 'setup')
    return { text: ended(displayText(p.message) || 'Couldn’t set up this test'),
      hint: 'This doesn’t mark the test. Reset the app’s data and try again.' }
  return null
}

// ------------------------------------------------------------------------------------------------ a replay that broke

/**
 * A test whose replay couldn't do a step, called out until the person acts (design.md section 41, "A replay that
 * broke"): on the test, on the behaviour rows it proves and in what needs the person. It is not a failure: the
 * recording no longer matches the app, which may be a regression or a change made on purpose. The engine keeps it
 * (lib/flowplay.py callout) and sends it on the test (`test.scenarios[].replay_broke`) and on its evidence.
 */
export interface ReplayBroke {
  step: number
  of: number
  /** The step it couldn't do, by its name. */
  name: string
  /** Why, in plain words ("no Export CSV button on the page"). */
  reason: string
  /** When it broke, as Flow's other stamps. */
  at: string | null
}

/** The engine's `replay_broke`, read tolerantly: null without a step. */
export function toReplayBroke(raw: unknown): ReplayBroke | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const step = count(r.step)
  if (!step) return null
  return { step, of: count(r.of) ?? 0, name: str(r.name) ?? '', reason: str(r.reason) ?? '', at: str(r.at) }
}

export type ReplayStepState = 'done' | 'current' | 'here' | 'broke' | 'todo'

/** The step list beside the page: the done ones ticked, the current one marked, where the person took over or the
 * replay stopped (`here`), and the step that couldn't be done (`broke`); each command under its step's name. */
export function replaySteps(steps: string[], p: ReplayPhase, commands: (string | null)[] | null = null): { n: number; name: string; command: string | null; state: ReplayStepState }[] {
  const at = p.kind === 'playing' || p.kind === 'ended' ? p.step : p.kind === 'yours' ? p.at : 0
  // How it went: still playing, or how it ended (for the person's, how it was when they took it).
  const how = p.kind === 'ended' ? p.why : p.kind === 'yours' ? p.from : p.kind === 'playing' ? 'playing' : null
  return steps.map((name, i) => {
    const n = i + 1
    const state: ReplayStepState = how === 'done' ? 'done'
      : how === null || how === 'setup' ? 'todo'
        : n < at ? 'done'
          : n > at ? 'todo'
            : how === 'broke' ? 'broke' : p.kind === 'playing' ? 'current' : 'here'
    // A command with no name of its own is its own name: said once.
    const command = commands?.[i] ?? null
    return { n, name: displayText(name) || `Step ${n}`, command: command && command !== name ? command : null, state }
  })
}
