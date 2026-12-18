// Replaying a browser test in the app (design.md section 41, "In the app"): the engine's replay view read tolerantly,
// what a test offers (Replay, or why it can't be replayed), and, for the pane's replay tab, where the replay is, the
// toolbar's words and the step list. Kept free of Electron and React so it is tested on its own. The engine's shapes
// are app/docs/shapes-replay.md; nothing here shows a test's id, a port, a host or a slot.
import { displayText, nameOf } from './display'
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
  /** The step that couldn't be done (`broke`). */
  stepName: string | null
  /** False once the test ran again since (a newer recording). */
  current: boolean
  /** The browser tab it left its page in: the main process shows that tab. Never shown. */
  page: string | null
}

export interface ReplayTest {
  name: string
  replayable: boolean
  /** Why it can't be replayed, in plain words (said after "Can't replay this test:"). */
  why: string | null
  steps: string[]
  last: ReplayLast | null
}

/** The card's replay in Flow's browser now. */
export interface ReplayNow {
  state: 'playing' | 'yours'
  scenario: string
  name: string
  step: number | null
  of: number | null
  /** The browser tab it plays in, once it has one. Never shown. */
  page: string | null
}

export interface ReplayView {
  /** False where this machine's Flow can't replay (no browser of its own): `whyNot` says why. */
  offered: boolean
  whyNot: string | null
  now: ReplayNow | null
  tests: Record<string, ReplayTest>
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
    reason: str(r.reason), stepName: state === 'broke' ? str(r.name) : null, current: r.current !== false, page: str(r.tab)
  }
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
    const steps = Array.isArray(t.steps) ? t.steps.filter((s): s is string => typeof s === 'string') : []
    tests[id] = { name, replayable, why: replayable ? null : str(t.why), steps, last: toLast(t.last) }
  }
  const n = r.now && typeof r.now === 'object' ? (r.now as Record<string, unknown>) : null
  const now: ReplayNow | null = n && (n.state === 'playing' || n.state === 'yours') && str(n.scenario)
    ? { state: n.state, scenario: n.scenario as string, name: str(n.name) ?? '', step: count(n.step), of: count(n.of), page: str(n.tab) }
    : null
  return { offered: r.offered !== false, whyNot: r.offered === false ? str(r.why_not) : null, now, tests }
}

// ------------------------------------------------------------------------------------------------ on a test

/** What a test shows beside its video: Replay (`playing`: a replay of it is in Flow's browser now), why it can't be
 * replayed, that this machine can't replay at all, or nothing (no recording). */
export type ReplayOffer =
  | { kind: 'replay'; name: string; playing: boolean }
  | { kind: 'cant'; why: string }
  | { kind: 'not-offered'; why: string }
  | null

export const CANT_REPLAY = 'Can’t replay this test'

export function replayOffer(view: ReplayView | null, scenario: string | null | undefined): ReplayOffer {
  const t = scenario ? view?.tests[scenario] : undefined
  if (!view || !t) return null
  if (!t.replayable) return { kind: 'cant', why: sentence(t.why ?? 'its recording has a step Flow can’t repeat') }
  if (!view.offered) return { kind: 'not-offered', why: sentence(view.whyNot ?? 'This machine’s Flow can’t replay a test.') }
  return { kind: 'replay', name: t.name, playing: view.now?.scenario === scenario && view.now?.state === 'playing' }
}

/** One sentence: capitalised, ended. */
function sentence(s: string): string {
  const t = displayText(s).trim()
  if (!t) return t
  const up = t[0].toUpperCase() + t.slice(1)
  return /[.!?…]$/.test(up) ? up : `${up}.`
}

/** POST /api/tasks/<t>/replay's answer: started, or refused in plain words (`reason` busy, not_replayable,
 * no_browser, no_recording, old: a Flow without the route, other). */
export type ReplayStart = { started: true } | { started: false; reason: string; message: string }

/** The refusal's words, as the engine gives them, made one plain sentence. */
export function refusalWords(start: ReplayStart): string | null {
  return start.started ? null : sentence(start.message || 'Flow couldn’t start the replay.')
}

// ------------------------------------------------------------------------------------------------ the replay tab

/** The replay a pane's tab follows: which test, its name, and how to tell its replay from an earlier one. */
export interface ReplayAsk {
  scenario: string
  name: string
  /** The test's last replay's `run` before this one was asked for (null: none): a different one is this one. */
  since: string | null
  /** When it was asked for (ms): until Flow shows it, the tab says it is starting. */
  at: number
}

/** Where the tab's replay is. `yours`: `at`, the step it was on, and `from`, how it was when the person took it (still
 * playing, or ended: every step played, a step it couldn't do...). */
export type ReplayPhase =
  | { kind: 'starting'; ms: number }
  | { kind: 'setting-up' }
  | { kind: 'playing'; step: number; of: number }
  | { kind: 'yours'; at: number; of: number; from: 'playing' | Exclude<ReplayEnding, 'taken_over'> }
  | { kind: 'ended'; why: Exclude<ReplayEnding, 'taken_over'>; step: number; of: number; message: string; reason: string | null; stepName: string | null }

/**
 * Where the replay the tab asked for is, from the engine's view: playing (setting up before its first step), ended
 * and how, or the person's (they took over, here or anywhere). `takenHere`: the person pressed Pause and take over
 * (or Take over) in this tab, which is final whatever the view says next. Before the view shows it, it is starting.
 */
export function replayPhase(view: ReplayView | null, ask: ReplayAsk, now: number, takenHere = false): ReplayPhase {
  const t = view?.tests[ask.scenario]
  const playing = view?.now?.scenario === ask.scenario ? view.now : null
  const last = t?.last && t.last.run !== ask.since ? t.last : null
  const of = playing?.of ?? last?.of ?? t?.steps.length ?? 0
  const step = playing?.step ?? last?.step ?? 0
  if (takenHere || playing?.state === 'yours' || last?.state === 'taken_over') {
    const from = !last || last.state === 'playing' || last.state === 'taken_over' ? 'playing' : last.state
    return { kind: 'yours', at: step, of, from }
  }
  if (playing || last?.state === 'playing') return step > 0 ? { kind: 'playing', step, of } : { kind: 'setting-up' }
  if (last) {
    const why = last.state as Exclude<ReplayEnding, 'taken_over'>
    return { kind: 'ended', why, step: last.step, of: last.of, message: last.message ?? '', reason: last.reason, stepName: last.stepName }
  }
  return { kind: 'starting', ms: Math.max(0, now - ask.at) }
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
 * none while it starts, nor once it is the person's (taking over is final: there is no way back). */
export function replayControl(p: ReplayPhase): 'pause' | 'take' | null {
  if (p.kind === 'setting-up' || p.kind === 'playing') return 'pause'
  if (p.kind === 'ended') return 'take'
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
      return `Setting up: ${test}`
    case 'playing':
      return `Replaying: ${test} · step ${p.step} of ${p.of}`
    case 'yours':
      return 'Yours now'
    case 'ended':
      if (p.why === 'done') return 'Replay finished. Take over to use it.'
      if (p.why === 'stopped') return `${ended(p.message || 'Replay stopped.')} Take over to use it.`
      if (p.why === 'broke') return `Replay broke at step ${p.step} of ${p.of}`
      return 'Couldn’t set up this test'
  }
}

/** The line under the toolbar, for an ending that needs its reason in full: a step that couldn't be done (the page is
 * left where it broke), or a setup that didn't work (with what may help). Null for the others. */
export function replayNote(p: ReplayPhase): { text: string; hint: string } | null {
  if (p.kind !== 'ended') return null
  if (p.why === 'broke')
    return { text: ended(displayText(p.message) || `Couldn’t do step ${p.step}`), hint: 'The page is left where it broke. Take over to look around.' }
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

/** The call-out's words: "Replay broke at step 2", the step and why as a sentence ("Click Export CSV: no Export CSV
 * button on the page."), and what happens next (nothing, until the person chooses). */
export function brokeWords(c: ReplayBroke): { title: string; reason: string; hint: string } {
  const step = displayText(c.name).trim()
  const why = displayText(c.reason).trim()
  return {
    title: `Replay broke at step ${c.step}`,
    reason: sentence([step, why].filter(Boolean).join(': ') || 'It couldn’t do that step'),
    hint: 'The app no longer matches its recording: a regression, or a change made on purpose. Flow doesn’t test it again by itself.'
  }
}

export type ReplayStepState = 'done' | 'current' | 'here' | 'broke' | 'todo'

/** The step list beside the page: the done ones ticked, the current one marked, where the person took over or the
 * replay stopped (`here`), and the step that couldn't be done (`broke`). */
export function replaySteps(steps: string[], p: ReplayPhase): { n: number; name: string; state: ReplayStepState }[] {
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
    return { n, name: displayText(name) || `Step ${n}`, state }
  })
}
