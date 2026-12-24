// Replaying a test in the app (design.md section 41, shared/replay.ts): the engine's view read tolerantly, what a test
// offers, and for the pane's replay tab where the replay is, the toolbar's words, the note and the step list.
import { describe, expect, it } from 'vitest'
import REASONS from '../../../lib/flowreasons.json'
import { engineWords } from '../../src/shared/display'
import { reasonLine } from '../../src/shared/reasons'
import {
  CANT_REPLAY, earlierRunLine, leftOutLine, replayControl, replayGoing, replayNote, replayOffer, replayOffers, replayPage, replayPhase, replayPlace, replayPress, replayRefusal, replaySteps, replayWords, toReplayBroke,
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

const ask: ReplayAsk = { scenario: 'T4', name: NAME, since: '2026-12-18T09:00:00', at: 1_000, term: null }

describe('toReplayView', () => {
  it('reads the view, leaving out what does not hold the shape', () => {
    const v = toReplayView({
      offered: true, now: { state: 'playing', scenario: 'T4', name: NAME, step: 2, of: 4, tab: 'TAB-1' },
      tests: { T4: { name: NAME, replayable: true, steps: STEPS, last: { state: 'broke', step: 3, of: 4, name: 'Save the invoice', tab: 'TAB-1' } },
        T5: { replayable: true }, T6: 'nonsense' }
    })!
    expect(Object.keys(v.tests)).toEqual(['T4'])
    expect(v.now).toEqual({ state: 'playing', scenario: 'T4', name: NAME, step: 2, of: 4, settingUp: null, waits: null, page: 'TAB-1' })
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
    expect(replayOffer(read(view()), 'T4')).toEqual({ kind: 'replay', name: NAME, playing: false, terminal: false })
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
      if (c.fix === 'test-again') expect(c.then, code).toMatch(/Test(ing it)? again/)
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
    expect(replayPhase(settingUp, ask, 3_000)).toEqual({ kind: 'setting-up', app: false, waits: null })
    // The app wasn't running: the replay starts it first, and says so.
    const startingApp = view({ started: '2026-12-18T11:00:00', state: 'playing', step: 0, of: 4 }, { state: 'playing', scenario: 'T4', name: NAME, step: 0, of: 4, setting_up: 'app' })
    expect(replayPhase(startingApp, ask, 3_000)).toEqual({ kind: 'setting-up', app: true, waits: null })
    expect(replayWords({ kind: 'setting-up', app: true, waits: null }, NAME)).toBe(`Starting the app: ${NAME}`)
    // Two replays of a test started in the same second: the engine's `run` tells them apart (found by the real check).
    const first = view({ started: '2026-12-18T11:00:00', run: 'a1', state: 'stopped', step: 0, of: 4, message: 'Replay stopped before the first step.' })
    const sameSecond = { ...ask, since: first.tests.T4.last!.run }
    expect(sameSecond.since).toBe('a1')
    expect(replayPhase(first, sameSecond, 3_000).kind).toBe('starting')
    const second = view({ started: '2026-12-18T11:00:00', run: 'b2', state: 'broke', step: 2, of: 4, name: 'Save the invoice', reason: 'no Save button on the page', message: "Couldn't do step 2, Save the invoice: no Save button on the page" })
    expect(replayPhase(second, sameSecond, 3_000)).toMatchObject({ kind: 'ended', why: 'broke', step: 2 })
    expect(replayWords({ kind: 'setting-up', app: false, waits: null }, NAME)).toBe(`Setting up: ${NAME}`)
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
    expect(p).toEqual({ kind: 'yours', at: 3, of: 4, from: 'playing', over: false })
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
    expect(yours).toEqual({ kind: 'yours', at: 4, of: 4, from: 'done', over: false })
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
    for (const p of [{ kind: 'setting-up', app: true, waits: null } as const, { kind: 'playing', step: 1, of: 4 } as const])
      expect(replayWords(p, 'T4')).not.toMatch(/T4/)
  })
})

describe('a test whose last run left no steps, with an earlier run’s still there', () => {
  const EARLIER = { at: '2026-12-10T14:20:00', steps: STEPS }
  const none = (last?: Record<string, unknown> | null, now: Record<string, unknown> | null = null, extra: Record<string, unknown> = {}) => toReplayView({
    offered: true, every: true, now, ...extra,
    tests: {
      T4: { name: NAME, replayable: false, reason: { code: 'cant_replay.terminal_run', fields: {} }, why: 'x', earlier: EARLIER, ...(last ? { last: { earlier: EARLIER.at, ...last } } : {}) },
      T5: { name: 'Cancel an invoice', replayable: false, reason: { code: 'cant_replay.terminal_run', fields: {} } },
      T6: { name: 'Print an invoice', replayable: false, reason: { code: 'cant_replay.terminal_run', fields: {} } }
    }
  })!

  it('says why its last run can’t be replayed, and offers that run, never as if it were the last', () => {
    const offer = replayOffer(read(none()), 'T4')
    expect(offer).toMatchObject({ kind: 'cant', code: 'cant_replay.terminal_run', earlier: { at: EARLIER.at, playing: false } })
    expect(replayPress(offer)).toEqual({ name: NAME, playing: false, terminal: false })
    expect(replayPress(replayOffer(read(none()), 'T5'))).toBeNull()
    expect(replayOffer(read(none(null, { state: 'playing', scenario: 'T4', name: NAME })), 'T4')).toMatchObject({ earlier: { playing: true } })
    // A machine with no browser of Flow's has nothing to play it in.
    expect(replayPress(replayOffer(read(none(null, null, { offered: false, reason: { code: 'cant_replay.no_browser', fields: {} } })), 'T4'))).toBeNull()
  })

  it('keeps its own line beside tests with the same reason, so its press is never folded away', () => {
    expect(replayOffers(read(none()), ['T5', 'T4', 'T6']).map((x) => [x.id, x.more])).toEqual([['T5', 1], ['T4', 0]])
    expect(replayOffers(read(none()), ['T4', 'T5', 'T6']).map((x) => [x.id, x.more])).toEqual([['T4', 0], ['T5', 1]])
  })

  it('plays its steps, says whose they are, and one that no longer works marks nothing', () => {
    const v = none({ run: 'b', started: '2026-12-18T11:00:00', state: 'broke', step: 2, of: 4, name: STEPS[1], message: 'Couldn\'t do step 2' })
    expect(v.tests.T4.steps).toEqual(STEPS)
    expect(earlierRunLine(v.tests.T4)).toMatch(/^This plays the test’s run of Dec 10(, 2026)?: its last run left no steps to replay\.$/)
    expect(earlierRunLine(view().tests.T4)).toBeNull()
    const p = replayPhase(v, ask, 3_000)
    expect(replayNote(p, 'page', Boolean(v.tests.T4.last?.earlier))?.hint).toBe('These are an earlier run’s steps, so this doesn’t mark the test. Take over to look around.')
  })
})

describe('a test that ran commands, played in a terminal', () => {
  const COMMANDS = ['./bin/shop orders export', './bin/shop orders export --format xml']
  const test = (more: Record<string, unknown> = {}) => ({ name: NAME, replayable: true, steps: ['Every order is printed', 'An unknown format is refused'], commands: COMMANDS, page: false, ...more })
  const cli = (last?: Record<string, unknown> | null, now: Record<string, unknown> | null = null, more: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
    toReplayView({ offered: true, every: true, now, tests: { T4: test({ ...more, ...(last ? { last } : {}) }) }, ...extra })!
  const inTerm: ReplayAsk = { ...ask, term: 'term-1' }
  const there = { gone: false, error: null }
  const gone = { gone: true, error: null }

  it('offers Replay, on a machine with no browser of Flow’s too; one with page steps needs that browser', () => {
    expect(replayOffer(read(cli()), 'T4')).toEqual({ kind: 'replay', name: NAME, playing: false, terminal: true })
    const off = { offered: false, reason: { code: 'cant_replay.no_browser', fields: {} } }
    expect(replayOffer(read(cli(null, null, {}, off)), 'T4')).toMatchObject({ kind: 'replay', terminal: true })
    expect(replayOffer(read(cli(null, null, { commands: [null, COMMANDS[1]], page: true }, off)), 'T4')).toMatchObject({ kind: 'cant', code: 'cant_replay.no_browser' })
  })

  it('each command stands under its step’s name, once where the name is the command itself', () => {
    const v = cli()
    expect(replaySteps(v.tests.T4.steps, { kind: 'playing', step: 2, of: 2 }, v.tests.T4.commands)).toEqual([
      { n: 1, name: 'Every order is printed', command: COMMANDS[0], state: 'done' }, { n: 2, name: 'An unknown format is refused', command: COMMANDS[1], state: 'current' }])
    expect(replaySteps([COMMANDS[0]], { kind: 'playing', step: 1, of: 1 }, [COMMANDS[0]])[0].command).toBeNull()
  })

  it('waits its turn: says so, and starts by itself', () => {
    const waits = { res: 'app', what: { code: 'running.test' } }
    const p = replayPhase(cli({ run: 'b', state: 'playing', step: 0, of: 2 }, { state: 'playing', scenario: 'T4', step: 0, of: 2, waits }), inTerm, 3_000, false, there)
    expect(p).toEqual({ kind: 'setting-up', app: false, waits })
    // Nothing runs yet: Cancel, in the tab, is what there is to press.
    expect(replayControl(p)).toBeNull()
    expect(replayWords(p, NAME)).toBe(`Waiting its turn: ${NAME}`)
  })

  it('a terminal that is gone ends the replay, whatever Flow last said', () => {
    // It never started: why, with nothing to take over.
    const never = replayPhase(cli(), inTerm, 3_000, false, { gone: true, error: 'Can’t reach build-box.' })
    expect(replayWords(never, NAME)).toBe('The replay didn’t start')
    expect(replayNote(never, 'terminal')).toEqual({ text: 'Can’t reach build-box.', hint: 'This doesn’t mark the test.' })
    expect(replayControl(never)).toBeNull()
    // It closed while a command ran.
    const now = { state: 'playing', scenario: 'T4', step: 1, of: 2 }
    const cut = replayPhase(cli({ run: 'b', state: 'playing', step: 1, of: 2 }, now), inTerm, 3_000, false, gone)
    expect(replayWords(cut, NAME)).toBe('Replay stopped at step 1 of 2.')
    expect([replayControl(cut), replayGoing(cut)]).toEqual([null, false])
    // Taken over once every step had played: they stay ticked.
    const after = replayPhase(cli({ run: 'b', state: 'taken_over', after: 'done', step: 2, of: 2, message: 'You took over.' }), inTerm, 3_000, true, there)
    expect(replaySteps(['a', 'b'], after).map((s) => s.state)).toEqual(['done', 'done'])
    // The person's own, once they left its shell.
    const left = replayPhase(cli({ run: 'b', state: 'taken_over', step: 1, of: 2 }), inTerm, 3_000, true, gone)
    expect(replayWords(left, NAME)).toBe('This terminal has ended')
  })

  it('a command that ended otherwise is said at the end, and changes no result; one that failed ends it there', () => {
    const differs = 'Step 2 ended differently: it works now, and it failed when the test ran.'
    const done = replayPhase(cli({ run: 'b', state: 'done', step: 2, of: 2, message: `The replay played every step. ${differs}`, differs }), inTerm, 3_000, false, there)
    expect(replayWords(done, NAME)).toBe('Replay finished. Take over to use it.')
    expect(replayNote(done, 'terminal')).toEqual({ text: differs, hint: 'A replay changes no result. Test again to check it.' })
    const broke = replayPhase(cli({ run: 'b', state: 'broke', step: 1, of: 2, name: 'Every order is printed', message: 'Couldn\'t do step 1, Every order is printed: it failed (exit 1), and it worked when the test ran' }), inTerm, 3_000, false, there)
    expect(replayNote(broke, 'terminal')?.hint).toBe('The terminal is left where it broke. Take over to look around.')
  })

  it('a test with both shows the one its step is in, and says which part it leaves out', () => {
    const both = cli(null, null, { commands: [null, COMMANDS[1]], page: true }).tests.T4
    const at = (step: number) => replayPlace(both, { kind: 'playing', step, of: 2 })
    expect([at(1), at(2), replayPlace(cli().tests.T4, { kind: 'playing', step: 1, of: 2 }), replayPlace(view().tests.T4, { kind: 'playing', step: 1, of: 4 })])
      .toEqual(['page', 'terminal', 'terminal', 'page'])
    expect(leftOutLine(both)).toBeNull()
    const part = (p: string, code: string) => leftOutLine(cli(null, null, { left_out: { part: p, reason: { code, fields: {} } } }).tests.T4)
    expect(part('page', 'cant_replay.script')).toBe('This plays the test’s commands only. What it did in the page can’t be replayed: it runs a script that may change the page.')
    expect(part('commands', 'cant_replay.hidden')).toBe('This plays what the test did in the page only. Its commands can’t be replayed: it ran with a password or token Flow doesn’t keep.')
  })

  it('a test that only looked at a page has no steps: its page opens, to take over at once', () => {
    const look = toReplayView({ offered: true, every: true, now: null, tests: { T4: { name: NAME, replayable: true, steps: [], last: { run: 'b', state: 'done', step: 0, of: 0, tab: 'TAB-1' } } } })!
    const p = replayPhase(look, ask, 3_000)
    expect(replayWords(p, NAME)).toBe('This is the page the test looked at. Take over to use it.')
    expect([replayControl(p), replayPage(look, ask), replaySteps([], p)]).toEqual(['take', 'TAB-1', []])
  })

  it('Flow’s refusal in the app’s words, from its code', () => {
    expect(replayRefusal(409, JSON.stringify({ error: 'Can\'t replay this test: a file it runs is gone.', reason: 'cant_replay.script_gone' }))).toBe('Can’t replay this test: a file it runs is gone.')
    expect(replayRefusal(404, 'no such endpoint')).toBe('Can’t replay this test: this machine’s Flow is too old to replay one.')
    expect([replayRefusal(500, 'broken'), replayRefusal(409, '{"reason":"busy"}')]).toEqual([null, null])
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
