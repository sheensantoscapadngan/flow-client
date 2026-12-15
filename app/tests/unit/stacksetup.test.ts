import { describe, expect, it } from 'vitest'
import { applyFlowStep, applyProgress, asksForData, leftForYou, progressCalls, setupFailed, setupLog, setupView, type StackSetup } from '../../src/shared/stacksetup'
import { describe as words } from '../../src/shared/checks'
import type { StreamLine } from '../../src/shared/types'

const EMPTY: StackSetup = { state: 'working', steps: [], question: null, summary: null }
const bash = (id: string, command: string): StreamLine =>
  ({ type: 'assistant', message: { id: `m-${id}`, content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } }) as StreamLine
const said = (id: string, text: string): StreamLine => ({ type: 'assistant', message: { id, content: [{ type: 'text', text }] } }) as StreamLine

describe('flow stack progress, read from the agent\'s commands', () => {
  it('takes the step and its flag, quoted either way, and several in one command', () => {
    expect(progressCalls('flow stack progress "Reading the repository"')).toEqual([{ text: 'Reading the repository', flag: null }])
    expect(progressCalls("cd /x && flow stack progress 'Writing the profile' --done; flow stack progress --ask \"Where is the env file?\""))
      .toEqual([{ text: 'Writing the profile', flag: '--done' }, { text: 'Where is the env file?', flag: '--ask' }])
    expect(progressCalls('flow stack up')).toEqual([])
    expect(progressCalls('flow stack progress --bogus "x"')).toEqual([])
  })

  it('follows lib/flowstack.py: a new step ends the running one; ask and ready end the turn', () => {
    let s = applyProgress(EMPTY, 'Reading', null)
    s = applyProgress(s, 'Writing', null)
    expect(s.steps).toEqual([{ step: 'Reading', state: 'done' }, { step: 'Writing', state: 'running' }])
    s = applyProgress(s, 'Where is the env file?', '--ask')
    expect(s).toMatchObject({ state: 'needs_you', question: 'Where is the env file?' })
    s = applyProgress(s, 'Proving it', null)
    expect(s).toMatchObject({ state: 'working', question: null })
    s = applyProgress(s, 'Proving it', '--failed')
    expect(s.state).toBe('failed')
    s = applyProgress(s, 'It runs', '--ready')
    expect(s).toMatchObject({ state: 'ready', summary: 'It runs' })
  })
})

describe('the setup view', () => {
  it('moves the steps live from the stream, then takes the turn\'s result as the word', () => {
    const turn: StreamLine[] = [
      { type: 'user_message', text: 'Set up how this repository runs' } as StreamLine,
      bash('t1', 'flow stack progress "Reading the repository"'),
      bash('t1', 'flow stack progress "Reading the repository"'), // the same message repeated whole
      bash('t2', 'flow stack progress "Starting a test slot"')
    ]
    const live = setupView(turn, true)
    expect(live.steps).toEqual([{ step: 'Reading the repository', state: 'done' }, { step: 'Starting a test slot', state: 'running' }])
    expect(live.state).toBe('working')

    const ended = setupView([...turn, said('m9', 'Two things only you know: the env file, and the baseline data.'),
      { type: 'flow', event: 'result', stack: false, setup: { state: 'needs_you', question: 'Env file and baseline data',
        steps: [{ step: 'Reading the repository', state: 'done' }, { step: 'Starting a test slot', state: 'done' }] } } as StreamLine], false)
    expect(ended).toMatchObject({ state: 'needs_you', question: 'Env file and baseline data', outcome: null })
    expect(ended.reply).toContain('Two things only you know')
    expect(asksForData(ended)).toBe(true)

    // The answer starts a new turn: working again; done says ready.
    const done = setupView([...turn, { type: 'user_message', text: 'Start empty' } as StreamLine,
      { type: 'flow', event: 'result', stack: true, setup: { state: 'ready', summary: 'It runs', steps: [] } } as StreamLine,
      { type: 'flow', event: 'done', outcome: 'ready', stack: true, setup: { state: 'ready', summary: 'It runs', steps: [] } } as StreamLine], false)
    expect(done).toMatchObject({ state: 'ready', outcome: 'ready', summary: 'It runs' })
  })

  it('says when a turn broke off, and is fresh with no lines', () => {
    expect(setupView([], false).fresh).toBe(true)
    const v = setupView([{ type: 'user_message', text: 'go' } as StreamLine, { type: 'flow', event: 'exit', code: 143, stopped: true } as StreamLine], false)
    expect(v.error).toBe('Stopped.')
    expect(asksForData({ question: 'Where the env file lives', reply: 'Paste the path.' })).toBe(false)
  })
})

describe('the steps in the order they ran, as lib/flowstack.py keeps them', () => {
  it('starting an earlier step again after a fix adds it anew; --ready ends the step still running', () => {
    let s = EMPTY
    for (const [t, f] of [['Proving it', null], ['Proving it', '--failed'], ['Fixing the compose file', null], ['Proving it', null]] as const)
      s = applyProgress(s, t, f)
    expect(s.steps.map((x) => `${x.step}:${x.state}`)).toEqual(['Proving it:failed', 'Fixing the compose file:done', 'Proving it:running'])
    s = applyProgress(s, 'Proving it', null)
    expect(s.steps).toHaveLength(3)
    s = applyProgress(s, 'Runs here', '--ready')
    expect(s.steps.map((x) => x.state)).toEqual(['failed', 'done', 'done'])
  })
})

describe('what a finished setup left for the person', () => {
  it('reads as one quiet line, and as the detail under the app on This Mac', () => {
    expect(leftForYou(['Social sign-in needs real keys.', ' ', 'Stripe needs a test key;'])).toBe('Left for you: Social sign-in needs real keys; Stripe needs a test key.')
    expect(leftForYou([])).toBeNull()
    expect(leftForYou(undefined)).toBeNull()
    const app = { level: 'ok', area: 'stacks', message: 'shop: stack profile valid', fix: null, id: 'stacks.shop' } as const
    expect(words({ ...app, notes: ['Social sign-in needs real keys'] })).toMatchObject({ title: 'shop app', text: 'Ready.', detail: 'Left for you: Social sign-in needs real keys.' })
    expect(words(app).detail).toBeUndefined()
  })
})

describe("flow's own build step, live from the turn's stream", () => {
  const flowLine = (step: string, replaces?: string): StreamLine =>
    ({ type: 'flow', event: 'stack_setup', state: 'running', step, by: 'flow', replaces, since: '2026-12-12T05:00:00Z' }) as StreamLine
  it("rewords the agent's running build step, which still answers to the agent's words", () => {
    const v = setupView([bash('t1', 'flow stack progress "Building the app image"'), flowLine('Building the app image, about 4 min', 'Building the app image')], true)
    expect(v.steps).toEqual([{ step: 'Building the app image, about 4 min', state: 'running', since: '2026-12-12T05:00:00Z', was: 'Building the app image' }])
    const done = applyProgress(v, 'Building the app image', '--done')
    expect(done.steps.map((s) => `${s.step}:${s.state}`)).toEqual(['Building the app image, about 4 min:done'])
  })
  it('starts a step of its own when the agent reported none, and ends the one running', () => {
    const s = applyFlowStep(applyProgress(EMPTY, 'Writing the profile', null), { step: 'Building the app image, about 4 min', since: '2026-12-12T05:00:00Z' })
    expect(s.steps).toEqual([{ step: 'Writing the profile', state: 'done' }, { step: 'Building the app image, about 4 min', state: 'running', since: '2026-12-12T05:00:00Z' }])
  })
})

describe('a failed setup: why in a line, what it ran under Details', () => {
  const result = (id: string, content: string, error = false): StreamLine =>
    ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: error }] } }) as StreamLine
  const turn: StreamLine[] = [
    { type: 'user_message', text: 'Set up how this repository runs, so Flow can start its app here.' } as StreamLine,
    bash('t1', 'flow stack progress "Building the app image"'),
    result('t1', 'Building the app image'),
    bash('t2', 'docker compose build api'),
    bash('t2', 'docker compose build api'), // the same message repeated whole
    result('t2', 'npm ERR! network registry.example.test unreachable', true),
    bash('t3', 'flow stack progress "Building the app image" --failed'),
    said('m9', "The app image didn't build."),
    { type: 'flow', event: 'exit', code: 1, error: 'the turn ended with an error' } as StreamLine
  ]

  it('is the commands and what they said, never the request that started it nor its own progress reports', () => {
    const log = setupLog(turn)
    expect(log).toBe("$ docker compose build api\nnpm ERR! network registry.example.test unreachable\nThe app image didn't build.\nthe turn ended with an error")
    expect(log).not.toContain('Set up how this repository runs')
    expect(log).not.toContain('flow stack progress')
    expect(setupLog(turn, 2).split('\n')).toHaveLength(2)
    // Only the turn that failed: an earlier one's work is not why.
    const earlier: StreamLine[] = [{ type: 'user_message', text: 'Start empty' } as StreamLine, bash('t0', 'ls'), said('m0', 'Reading it.')]
    expect(setupLog([...earlier, ...turn])).toBe(log)
  })

  it('is offered only on a failure: not while it works, not on a question, not after Stop', () => {
    const v = setupView(turn, false)
    expect(setupFailed(v)).toBe(true)
    expect(setupFailed({ ...v, running: true })).toBe(false)
    expect(setupFailed({ ...v, state: 'needs_you', error: null })).toBe(false)
    const stopped = setupView([...turn.slice(0, 3), { type: 'flow', event: 'exit', code: 143, stopped: true } as StreamLine], false)
    expect(stopped.error).toBe('Stopped.')
    expect(setupFailed(stopped)).toBe(false)
    expect(setupFailed({ ...stopped, error: null, state: 'working', outcome: 'no_stack' })).toBe(true)
  })
})
