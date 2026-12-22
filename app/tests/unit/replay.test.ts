// Replaying a test in the app (design.md section 41, shared/replay.ts): the engine's view read tolerantly, what a test
// offers, and for the pane's replay tab where the replay is, the toolbar's words, the note and the step list.
import { describe, expect, it } from 'vitest'
import REASONS from '../../../lib/flowreasons.json'
import { engineWords } from '../../src/shared/display'
import { reasonLine } from '../../src/shared/reasons'
import {
  CANT_REPLAY, replayControl, replayGoing, replayNote, replayOffer, replayOffers, replayPage, replayPhase, replaySteps, replayWords, toReplayBroke,
  toReplayView, type ReplayAsk, type ReplayRead, type ReplayView
} from '../../src/shared/replay'

const STEPS = ['Open the invoices', 'Fill in the invoice', 'Save the invoice', 'See it listed']
const NAME = 'Save an invoice for acme'

/** The engine's view (shapes-replay.md) with test T4's last replay and the replay in the browser now. */
function view(last?: Record<string, unknown> | null, now?: Record<string, unknown> | null, extra: Record<string, unknown> = {}): ReplayView {
  return toReplayView({
    offered: true, why_not: null, every: true, now: now ?? null,
    tests: {
      T4: { name: NAME, replayable: true, steps: STEPS, ...(last ? { last: { recording: '2026-12-18T10:00:00', current: true, ...last } } : {}) },
      X1: { name: 'Open an order and come back', replayable: false, why: 'it does something in the browser Flow can’t repeat step by step' },
      X2: { name: 'Delete an order', replayable: false, reason: { code: 'cant_replay.dialog', fields: {} }, why: 'it answers a dialog the page opened' }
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
    expect(v.now).toEqual({ state: 'playing', scenario: 'T4', name: NAME, step: 2, of: 4, settingUp: null, page: 'TAB-1' })
    expect(v.tests.T4.last).toMatchObject({ state: 'broke', step: 3, stepName: 'Save the invoice', page: 'TAB-1', current: true })
    expect(toReplayView(null)).toBeNull()
    expect(toReplayView({ offered: false, why_not: 'Replay needs Flow’s own browser.', tests: [] })).toEqual({ offered: false, reason: null, whyNot: 'Replay needs Flow’s own browser.', every: false, now: null, tests: {} })
    // The reason as a code; one the app has no words for is read as none (the engine's words say it).
    expect(toReplayView({ offered: false, reason: { code: 'cant_replay.no_browser', fields: {} }, tests: {} })!.reason).toBe('cant_replay.no_browser')
    expect(toReplayView({ tests: { X: { name: 'A', replayable: false, reason: { code: 'cant_replay.nonsense' }, why: 'its words' } } })!.tests.X)
      .toMatchObject({ reason: null, why: 'its words' })
  })
})

/** What the window has read of the card's replays. */
const read = (v: ReplayView | null | undefined, error: string | null = null): ReplayRead => ({ view: v, error })

describe('replayOffer: what a test shows beside its recording', () => {
  it('Replay for a recorded test, why and what to do for one that can’t be', () => {
    expect(replayOffer(read(view()), 'T4')).toEqual({ kind: 'replay', name: NAME, playing: false })
    expect(replayOffer(read(view(null, { state: 'playing', scenario: 'T4', name: NAME, step: 1, of: 4 })), 'T4')).toMatchObject({ playing: true })
    // The engine's reason code, in the app's words, with Test again as its fix.
    expect(replayOffer(read(view()), 'X2')).toEqual({ kind: 'cant', name: 'Delete an order', code: 'cant_replay.dialog', ...CANT_REPLAY['cant_replay.dialog'] })
    expect(replayOffer(read(view()), 'X2')).toMatchObject({ say: 'Can’t replay this test: it answers a dialog the page opened.', fix: 'test-again' })
    // An older Flow sent only its words: said as they are, with no fix the app can't stand behind.
    expect(replayOffer(read(view()), 'X1')).toEqual({ kind: 'cant', name: 'Open an order and come back', code: null,
      say: 'Can’t replay this test: it does something in the browser Flow can’t repeat step by step.', then: null, fix: null })
  })

  it('never nothing: being asked, couldn’t be asked, a Flow with no replays, one that lists browser tests only, a test it doesn’t know', () => {
    expect(replayOffer(read(undefined), 'T4')).toEqual({ kind: 'checking' })
    expect(replayOffer(read(undefined, 'Flow did not answer.'), 'T4')).toEqual({ kind: 'unread' })
    // A read that failed after a good one keeps what the good one said.
    expect(replayOffer(read(view(), 'Flow did not answer.'), 'T4')).toMatchObject({ kind: 'replay' })
    expect(replayOffer(read(null), 'T4')).toMatchObject({ kind: 'cant', say: 'Can’t replay this test: this machine’s Flow is too old to replay one.' })
    expect(replayOffer(read(view(null, null, { every: undefined })), 'T9')).toMatchObject({ kind: 'cant', say: 'Can’t replay this test: this machine’s Flow replays browser tests only.' })
    expect(replayOffer(read(view()), 'T9')).toMatchObject({ kind: 'cant', code: 'cant_replay.not_run' })
  })

  it('a row’s tests: each Replay, and each reason once however many share it', () => {
    const v = view(null, null, { tests: {
      T1: { name: 'Export the orders', replayable: true, steps: ['Export'] },
      T2: { name: 'List the orders', replayable: false, reason: { code: 'cant_replay.requests', fields: {} } },
      T3: { name: 'Read one order', replayable: false, reason: { code: 'cant_replay.requests', fields: {} } },
      T4: { name: 'Delete an order', replayable: false, reason: { code: 'cant_replay.dialog', fields: {} } }
    } })
    expect(replayOffers(read(v), ['T1', 'T2', 'T3', 'T4']).map((x) => [x.id, x.offer.kind, x.more])).toEqual([['T1', 'replay', 0], ['T2', 'cant', 1], ['T4', 'cant', 0]])
    expect(replayOffers(read(undefined), ['T1', 'T2']).map((x) => x.more)).toEqual([1])
  })

  it('where this machine’s Flow can’t replay, why, and that nothing here changes it', () => {
    const v = view(null, null, { offered: false, reason: { code: 'cant_replay.no_browser', fields: {} }, why_not: "Replay needs Flow's own browser, which this machine's Flow doesn't run." })
    expect(replayOffer(read(v), 'T4')).toEqual({ kind: 'cant', name: NAME, code: 'cant_replay.no_browser', ...CANT_REPLAY['cant_replay.no_browser'] })
    expect(replayOffer(read(v), 'T4')).toMatchObject({ fix: null, then: 'Nothing on this machine can change that.' })
    // An older Flow: its own line.
    const older = view(null, null, { offered: false, why_not: "Replay needs Flow's own browser, which this machine's Flow doesn't run." })
    expect(replayOffer(read(older), 'T4')).toMatchObject({ kind: 'cant', code: null, say: "Replay needs Flow's own browser, which this machine's Flow doesn't run.", fix: null })
  })
})

describe('every reason a test can’t be replayed is explained (the guard)', () => {
  const ENGINE = Object.keys(REASONS).filter((c) => c.startsWith('cant_replay.'))

  it('has words, what to do, and a fix where there is one, for every reason the engine can send, and no others', () => {
    expect(ENGINE.length).toBeGreaterThan(0)
    expect(Object.keys(CANT_REPLAY).sort()).toEqual([...ENGINE].sort())
    for (const code of ENGINE) {
      const c = CANT_REPLAY[code as keyof typeof CANT_REPLAY]
      expect(c, code).toBeDefined()
      for (const text of [c.say, c.then]) {
        expect(text.trim(), code).toBe(text)
        expect(text, code).toMatch(/^[A-Z].*[.]$/)
        expect(engineWords(text), code).toEqual([])
        expect(text, code).not.toMatch(/cant_replay|\bT\d+\b|\{|\}/)
      }
      expect([null, 'test-again'], code).toContain(c.fix)
      // A fix is offered as Test again, so the words say it; with none, the words still say what there is.
      if (c.fix === 'test-again') expect(c.then, code).toContain('Test again')
      // A refused Replay says the same sentence as the test shows (shared/reasons.ts).
      expect(reasonLine({ code }), code).toBe(c.say)
    }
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
    expect(replayPhase(settingUp, ask, 3_000)).toEqual({ kind: 'setting-up', app: false })
    // The app wasn't running: the replay starts it first, and says so.
    const startingApp = view({ started: '2026-12-18T11:00:00', state: 'playing', step: 0, of: 4 }, { state: 'playing', scenario: 'T4', name: NAME, step: 0, of: 4, setting_up: 'app' })
    expect(replayPhase(startingApp, ask, 3_000)).toEqual({ kind: 'setting-up', app: true })
    expect(replayWords({ kind: 'setting-up', app: true }, NAME)).toBe(`Starting the app: ${NAME}`)
    // Two replays of a test started in the same second: the engine's `run` tells them apart (found by the real check).
    const first = view({ started: '2026-12-18T11:00:00', run: 'a1', state: 'stopped', step: 0, of: 4, message: 'Replay stopped before the first step.' })
    const sameSecond = { ...ask, since: first.tests.T4.last!.run }
    expect(sameSecond.since).toBe('a1')
    expect(replayPhase(first, sameSecond, 3_000).kind).toBe('starting')
    const second = view({ started: '2026-12-18T11:00:00', run: 'b2', state: 'broke', step: 2, of: 4, name: 'Save the invoice', reason: 'no Save button on the page', message: "Couldn't do step 2, Save the invoice: no Save button on the page" })
    expect(replayPhase(second, sameSecond, 3_000)).toMatchObject({ kind: 'ended', why: 'broke', step: 2 })
    expect(replayWords({ kind: 'setting-up', app: false }, NAME)).toBe(`Setting up: ${NAME}`)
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

  it('the app didn’t start: says so, with what helps, never a setup’s “reset the app’s data” (its own code)', () => {
    const down = view({ started: '2026-12-18T11:00:00', state: 'setup', step: 0, of: 4, reason: 'the app didn\'t start. Try it starts it and shows why',
      code: { code: 'cant_replay.app_not_started', fields: {} }, message: 'Couldn\'t set up this test: the app didn\'t start. Try it starts it and shows why' })
    const p = replayPhase(down, ask, 3_000)
    expect(p).toMatchObject({ kind: 'ended', why: 'setup', code: 'cant_replay.app_not_started' })
    expect(replayNote(p)).toEqual({ text: 'Couldn’t replay this test: the app didn’t start.', hint: 'This doesn’t mark the test. Try it starts the app and shows why.' })
    expect(replayNote(p)?.hint).not.toMatch(/reset/i)
    // A code the app has no words for is a setup like any other.
    const other = replayPhase(view({ started: '2026-12-18T11:00:00', state: 'setup', step: 0, of: 4, reason: 'it broke', code: { code: 'cant_replay.nope' }, message: 'Couldn\'t set up this test: it broke' }), ask, 3_000)
    expect(replayNote(other)).toEqual({ text: 'Couldn\'t set up this test: it broke.', hint: 'This doesn’t mark the test. Reset the app’s data and try again.' })
  })

  it('stopped: where, and Take over to use it', () => {
    const stopped = view({ started: '2026-12-18T11:00:00', state: 'stopped', step: 2, of: 4, message: 'Replay stopped at step 2 of 4.' })
    const p = replayPhase(stopped, ask, 3_000)
    expect(replayWords(p, NAME)).toBe('Replay stopped at step 2 of 4. Take over to use it.')
    expect(replaySteps(STEPS, p).map((s) => s.state)).toEqual(['done', 'here', 'todo', 'todo'])
  })

  it('never names the test by its id', () => {
    for (const p of [{ kind: 'setting-up', app: true } as const, { kind: 'playing', step: 1, of: 4 } as const])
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
})
