// Replaying a test in the app (design.md section 41, shared/replay.ts): the engine's view read tolerantly, what a test
// offers, and for the pane's replay tab where the replay is, the toolbar's words, the note and the step list.
import { describe, expect, it } from 'vitest'
import {
  brokeWords, refusalWords, replayControl, replayGoing, replayNote, replayOffer, replayPage, replayPhase, replaySteps, replayWords, toReplayBroke,
  toReplayView, type ReplayAsk, type ReplayView
} from '../../src/shared/replay'

const STEPS = ['Open the invoices', 'Fill in the invoice', 'Save the invoice', 'See it listed']
const NAME = 'Save an invoice for acme'

/** The engine's view (shapes-replay.md) with test T4's last replay and the replay in the browser now. */
function view(last?: Record<string, unknown> | null, now?: Record<string, unknown> | null, extra: Record<string, unknown> = {}): ReplayView {
  return toReplayView({
    offered: true, why_not: null, now: now ?? null,
    tests: {
      T4: { name: NAME, replayable: true, steps: STEPS, ...(last ? { last: { recording: '2026-12-18T10:00:00', current: true, ...last } } : {}) },
      X1: { name: 'Open an order and come back', replayable: false, why: 'it does something in the browser Flow can’t repeat step by step' }
    },
    ...extra
  })!
}

const ask: ReplayAsk = { scenario: 'T4', name: NAME, since: '2026-12-18T09:00:00', at: 1_000 }

describe('toReplayView', () => {
  it('reads the view, leaving out what does not hold the shape', () => {
    const v = toReplayView({
      offered: true, now: { state: 'playing', scenario: 'T4', name: NAME, step: 2, of: 4, tab: 'TAB-1' },
      tests: { T4: { name: NAME, replayable: true, steps: STEPS, last: { state: 'broke', step: 3, of: 4, name: 'Save the invoice', tab: 'TAB-1' } },
        T5: { replayable: true }, T6: 'nonsense' }
    })!
    expect(Object.keys(v.tests)).toEqual(['T4'])
    expect(v.now).toEqual({ state: 'playing', scenario: 'T4', name: NAME, step: 2, of: 4, page: 'TAB-1' })
    expect(v.tests.T4.last).toMatchObject({ state: 'broke', step: 3, stepName: 'Save the invoice', page: 'TAB-1', current: true })
    expect(toReplayView(null)).toBeNull()
    expect(toReplayView({ offered: false, why_not: 'Replay needs Flow’s own browser.', tests: [] })).toEqual({ offered: false, whyNot: 'Replay needs Flow’s own browser.', now: null, tests: {} })
  })
})

describe('replayOffer: what a test shows beside its video', () => {
  it('Replay for a recorded test, why for a refused one, nothing for one without a recording', () => {
    expect(replayOffer(view(), 'T4')).toEqual({ kind: 'replay', name: NAME, playing: false })
    expect(replayOffer(view(null, { state: 'playing', scenario: 'T4', name: NAME, step: 1, of: 4 }), 'T4')).toMatchObject({ playing: true })
    expect(replayOffer(view(), 'X1')).toEqual({ kind: 'cant', why: 'It does something in the browser Flow can’t repeat step by step.' })
    expect(replayOffer(view(), 'T9')).toBeNull()
    expect(replayOffer(view(), null)).toBeNull()
    expect(replayOffer(null, 'T4')).toBeNull()
  })

  it('where this machine’s Flow can’t replay, the line why instead', () => {
    const v = view(null, null, { offered: false, why_not: "Replay needs Flow's own browser, which this machine's Flow doesn't run." })
    expect(replayOffer(v, 'T4')).toEqual({ kind: 'not-offered', why: "Replay needs Flow's own browser, which this machine's Flow doesn't run." })
  })

  it('a refusal is the engine’s own sentence', () => {
    expect(refusalWords({ started: false, reason: 'busy', message: "Flow is testing; replay when it's done." })).toBe("Flow is testing; replay when it's done.")
    expect(refusalWords({ started: true })).toBeNull()
  })
})

describe('the replay tab', () => {
  it('starting until Flow shows this replay, then setting up, then step n of N', () => {
    const before = view({ started: ask.since, state: 'done', step: 4, of: 4, message: 'The replay played every step.' })
    expect(replayPhase(before, ask, 3_000)).toEqual({ kind: 'starting', ms: 2_000 })
    expect(replayWords(replayPhase(before, ask, 3_000), NAME)).toBe('Starting the replay…')
    expect(replayWords(replayPhase(before, ask, 20_000), NAME)).toBe('Still starting the replay · Flow hasn’t picked it up yet')
    expect(replayWords(replayPhase(before, ask, 70_000), NAME)).toBe('The replay didn’t start within a minute.')
    const settingUp = view({ started: '2026-12-18T11:00:00', state: 'playing', step: 0, of: 4 }, { state: 'playing', scenario: 'T4', name: NAME, step: 0, of: 4 })
    expect(replayPhase(settingUp, ask, 3_000)).toEqual({ kind: 'setting-up' })
    // Two replays of a test started in the same second: the engine's `run` tells them apart (found by the real check).
    const first = view({ started: '2026-12-18T11:00:00', run: 'a1', state: 'stopped', step: 0, of: 4, message: 'Replay stopped before the first step.' })
    const sameSecond = { ...ask, since: first.tests.T4.last!.run }
    expect(sameSecond.since).toBe('a1')
    expect(replayPhase(first, sameSecond, 3_000).kind).toBe('starting')
    const second = view({ started: '2026-12-18T11:00:00', run: 'b2', state: 'broke', step: 2, of: 4, name: 'Save the invoice', reason: 'no Save button on the page', message: "Couldn't do step 2, Save the invoice: no Save button on the page" })
    expect(replayPhase(second, sameSecond, 3_000)).toMatchObject({ kind: 'ended', why: 'broke', step: 2 })
    expect(replayWords({ kind: 'setting-up' }, NAME)).toBe(`Setting up: ${NAME}`)
    const playing = view({ started: '2026-12-18T11:00:00', state: 'playing', step: 2, of: 4 }, { state: 'playing', scenario: 'T4', name: NAME, step: 2, of: 4, tab: 'TAB-1' })
    const p = replayPhase(playing, ask, 3_000)
    expect(p).toEqual({ kind: 'playing', step: 2, of: 4 })
    expect(replayWords(p, NAME)).toBe(`Replaying: ${NAME} · step 2 of 4`)
    expect(replayPage(playing, ask)).toBe('TAB-1')
    expect(replayGoing(p)).toBe(true)
    expect(replayControl(p)).toBe('pause')
    expect(replaySteps(STEPS, p).map((s) => s.state)).toEqual(['done', 'current', 'todo', 'todo'])
  })

  it('Pause and take over: yours now, final, the step list showing where it was', () => {
    const playing = view({ started: '2026-12-18T11:00:00', state: 'playing', step: 3, of: 4 }, { state: 'playing', scenario: 'T4', name: NAME, step: 3, of: 4 })
    const p = replayPhase(playing, ask, 3_000, true)
    expect(p).toEqual({ kind: 'yours', at: 3, of: 4, from: 'playing' })
    expect(replayWords(p, NAME)).toBe('Yours now')
    expect(replayControl(p)).toBeNull()
    expect(replayGoing(p)).toBe(false)
    expect(replaySteps(STEPS, p).map((s) => s.state)).toEqual(['done', 'done', 'here', 'todo'])
    // Taken over elsewhere (the terminal, another window): the engine says it is the person's.
    const taken = view({ started: '2026-12-18T11:00:00', state: 'taken_over', step: 3, of: 4, message: 'You took over at step 3 of 4.' },
      { state: 'yours', scenario: 'T4', name: NAME, tab: 'TAB-1' })
    expect(replayPhase(taken, ask, 3_000)).toMatchObject({ kind: 'yours', at: 3 })
    expect(replayPage(taken, ask)).toBe('TAB-1')
  })

  it('the end: the page stays, Take over to use it, every step ticked; taken over after, still all ticked', () => {
    const done = view({ started: '2026-12-18T11:00:00', state: 'done', step: 4, of: 4, message: 'The replay played every step.', tab: 'TAB-1' })
    const p = replayPhase(done, ask, 3_000)
    expect(replayWords(p, NAME)).toBe('Replay finished. Take over to use it.')
    expect(replayControl(p)).toBe('take')
    expect(replayNote(p)).toBeNull()
    expect(replayPage(done, ask)).toBe('TAB-1')
    expect(replaySteps(STEPS, p).every((s) => s.state === 'done')).toBe(true)
    const yours = replayPhase(done, ask, 3_000, true)
    expect(yours).toEqual({ kind: 'yours', at: 4, of: 4, from: 'done' })
    expect(replaySteps(STEPS, yours).every((s) => s.state === 'done')).toBe(true)
  })

  it('a step it couldn’t do: where, and why in plain words; the page left there', () => {
    const broke = view({ started: '2026-12-18T11:00:00', state: 'broke', step: 3, of: 4, name: 'Save the invoice', reason: 'no Save button on the page',
      message: 'Couldn\'t do step 3, Save the invoice: no Save button on the page', tab: 'TAB-1' })
    const p = replayPhase(broke, ask, 3_000)
    expect(replayWords(p, NAME)).toBe('Replay broke at step 3 of 4')
    expect(replayNote(p)).toEqual({ text: 'Couldn\'t do step 3, Save the invoice: no Save button on the page.', hint: 'The page is left where it broke. Take over to look around.' })
    expect(replaySteps(STEPS, p).map((s) => s.state)).toEqual(['done', 'done', 'broke', 'todo'])
    expect(replayControl(p)).toBe('take')
    expect(replaySteps(STEPS, replayPhase(broke, ask, 3_000, true)).map((s) => s.state)).toEqual(['done', 'done', 'broke', 'todo'])
  })

  it('a setup that didn’t work: said on the replay only, with what may help', () => {
    const setup = view({ started: '2026-12-18T11:00:00', state: 'setup', step: 0, of: 4, reason: 'the sign-in didn\'t work: no Sign in button on the page',
      message: 'Couldn\'t set up this test: the sign-in didn\'t work: no Sign in button on the page' })
    const p = replayPhase(setup, ask, 3_000)
    expect(replayWords(p, NAME)).toBe('Couldn’t set up this test')
    expect(replayNote(p)?.text).toBe('Couldn\'t set up this test: the sign-in didn\'t work: no Sign in button on the page.')
    // Plain words: no command, port, host or slot number.
    expect(replayNote(p)?.hint).toBe('This doesn’t mark the test. Reset the app’s data and try again.')
    expect(replaySteps(STEPS, p).every((s) => s.state === 'todo')).toBe(true)
  })

  it('stopped: where, and Take over to use it', () => {
    const stopped = view({ started: '2026-12-18T11:00:00', state: 'stopped', step: 2, of: 4, message: 'Replay stopped at step 2 of 4.' })
    const p = replayPhase(stopped, ask, 3_000)
    expect(replayWords(p, NAME)).toBe('Replay stopped at step 2 of 4. Take over to use it.')
    expect(replaySteps(STEPS, p).map((s) => s.state)).toEqual(['done', 'here', 'todo', 'todo'])
  })

  it('never names the test by its id', () => {
    for (const p of [{ kind: 'setting-up' } as const, { kind: 'playing', step: 1, of: 4 } as const])
      expect(replayWords(p, 'T4')).not.toMatch(/T4/)
  })
})

describe('a replay that broke, called out on the test (design.md section 41)', () => {
  const raw = { step: 2, of: 4, name: 'Fill in the invoice', reason: 'no Amount field on the page', at: '2026-12-18T11:02:00',
    message: 'Couldn\'t do step 2, Fill in the invoice: no Amount field on the page' }

  it('reads the engine’s replay_broke tolerantly', () => {
    expect(toReplayBroke(raw)).toEqual({ step: 2, of: 4, name: 'Fill in the invoice', reason: 'no Amount field on the page', at: '2026-12-18T11:02:00' })
    for (const bad of [null, undefined, 'broke', 3, {}, { step: 0 }, { step: 'two' }, { step: -1 }]) expect(toReplayBroke(bad)).toBeNull()
    expect(toReplayBroke({ step: 3 })).toEqual({ step: 3, of: 0, name: '', reason: '', at: null })
  })

  it('says which step and why in plain words, and that nothing is retried by itself', () => {
    const w = brokeWords(toReplayBroke(raw)!)
    expect(w.title).toBe('Replay broke at step 2')
    expect(w.reason).toBe('Fill in the invoice: no Amount field on the page.')
    expect(w.hint).toMatch(/regression, or a change made on purpose/)
    expect(w.hint).toMatch(/doesn’t test it again by itself/)
    // Without a step name or reason it still says something whole.
    expect(brokeWords(toReplayBroke({ step: 1 })!).reason).toBe('It couldn’t do that step.')
    for (const t of Object.values(w)) expect(t).not.toMatch(/T\d|replay_broke|flow /)
  })
})
