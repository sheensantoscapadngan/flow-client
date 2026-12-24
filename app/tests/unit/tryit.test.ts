import { describe, expect, it } from 'vitest'
import { toAppState } from '../../src/shared/browser'
import { heldNow, mayStart, paneControl, startsByItself, startsOnTry, toTryLine, tryButton, tryHeld, trySuggestions } from '../../src/shared/tryit'
import { ChatDemo, chatDraft, demoKind, DemoPending } from '../../src/main/fixtures-chat'
import { REPLAN_OPENING } from '../../src/shared/replan'
import type { StreamLine, TaskStatus } from '../../src/shared/types'

// Try it (design.md section 26): one labelled button that opens what fits the software.
describe('Try it', () => {
  it('reads what the software is from the stack profile, a web app when an older profile does not say', () => {
    expect(toAppState({ state: 'none' }).kind).toBe('web')
    expect(toAppState({ state: 'none', kind: 'cli', try_commands: ['./bin/acme --help', 7, ''] })).toMatchObject({ kind: 'cli', tryCommands: ['./bin/acme --help'] })
    expect(toAppState({ state: 'none', kind: 'robot' }).kind).toBe('web')
  })

  const app = (state: string, kind = 'web') => toAppState({ state, url: 'http://x', kind })

  it('says running, starting, not set up or that it did not start', () => {
    expect(tryButton(app('running'))).toEqual({ state: 'running', words: 'Running' })
    expect(tryButton(app('starting'))).toMatchObject({ state: 'starting', words: 'Starting' })
    expect(tryButton(app('no_setup'))).toMatchObject({ state: 'not_set_up', words: 'Not set up' })
    expect(tryButton(app('none'))).toMatchObject({ state: 'ready', words: null })
    expect(tryButton(app('running', 'cli')).words).toBeNull()
    expect(tryButton(null)).toEqual({ state: 'loading', words: null })
    // What the Browser button's dot said: Claude's browser in it.
    expect(tryButton(app('running'), true)).toMatchObject({ state: 'testing', words: 'Flow is testing' })
    expect(tryButton(app('failed'))).toMatchObject({ state: 'failed', words: "Didn't start" })
  })

  it('is the one control for the pane on every card that has not ended; after, a quiet Browser toggle only while the pane has a use', () => {
    expect(paneControl(true, false, false)).toBe('try')
    expect(paneControl(true, true, true)).toBe('try')
    // A finished card: Claude's browser still in the pane, or the pane left open.
    expect(paneControl(false, false, true)).toBe('browser')
    expect(paneControl(false, true, false)).toBe('browser')
    expect(paneControl(false, false, false)).toBeNull()
  })

  it('knows what is still missing: a change not built yet, a review whose code Flow may not run yet', () => {
    expect(tryHeld({ kind: 'build', stage: 'planning' })).toBe('not_built')
    expect(tryHeld({ kind: 'build', stage: 'building' })).toBe('not_built')
    expect(tryHeld({ kind: 'build', stage: 'building', firstSeen: true })).toBe('being_built')
    expect(tryHeld({ kind: 'build', stage: 'discussion', firstSeen: true })).toBeNull()
    expect(tryHeld({ kind: 'build', stage: 'discussion' })).toBeNull()
    expect(tryHeld({ kind: 'build', stage: 'in_review' })).toBeNull()
    expect(tryHeld({ kind: 'review', codeNotRun: true })).toBe('not_allowed')
    expect(tryHeld({ kind: 'review', codeNotRun: false })).toBeNull()
  })

  it('is never hidden for what is missing: it says which in a word or two', () => {
    // A PR's code Flow may not run: whatever the app could not do meanwhile.
    for (const state of ['none', 'stopped', 'failed', 'no_setup', 'busy']) {
      expect(tryButton(app(state), false, 'not_allowed'), state).toEqual({ state: 'not_allowed', words: 'Not allowed yet' })
      expect(heldNow('not_allowed', app(state)), state).toBe(true)
    }
    expect(tryButton(app('starting'), false, 'not_allowed')).toMatchObject({ state: 'starting' })
    expect(tryButton(app('running'), false, 'not_allowed')).toMatchObject({ state: 'running' })
    expect(heldNow('not_allowed', app('starting'))).toBe(false)
    // A change not built yet: while its app is idle. Started for a step to do in it, or by Flow's own test pass, the
    // app says how it is, with its own way on (Retry, setting it up).
    for (const state of ['none', 'stopped']) {
      expect(tryButton(app(state), false, 'not_built'), state).toEqual({ state: 'not_built', words: 'Not built yet' })
      expect(heldNow('not_built', app(state)), state).toBe(true)
    }
    expect(tryButton(app('running'), false, 'not_built')).toMatchObject({ state: 'running', words: 'Running' })
    expect(tryButton(app('running'), true, 'not_built')).toMatchObject({ state: 'testing' })
    expect(tryButton(app('failed'), false, 'not_built')).toMatchObject({ state: 'failed' })
    expect(tryButton(app('no_setup'), false, 'not_built')).toMatchObject({ state: 'not_set_up' })
    for (const state of ['running', 'starting', 'failed', 'no_setup', 'busy']) expect(heldNow('not_built', app(state)), state).toBe(false)
    expect(heldNow(null, app('none'))).toBe(false)
    // A change not built yet still starts its app for a step to do in it; a PR's code not allowed yet, for nothing.
    expect(mayStart('not_built')).toBe(true)
    expect(mayStart('not_allowed')).toBe(false)
    expect(mayStart(null)).toBe(true)
    // Nothing known of the app yet: loading, as ever, and nothing starts by the button meanwhile.
    expect(tryButton(null, false, 'not_allowed')).toEqual({ state: 'loading', words: null })
    expect(heldNow('not_built', null)).toBe(true)
    expect(heldNow('not_allowed', null)).toBe(true)
  })

  it("starts the software on Try it, except a CLI's, which its terminal runs", () => {
    expect(startsOnTry('web')).toBe(true)
    expect(startsOnTry('service')).toBe(true)
    expect(startsOnTry('job')).toBe(true)
    expect(startsOnTry('cli')).toBe(false)
  })

  it('starts the app of a review you started by itself, with no Run this PR to press', () => {
    const app = (state: string, kind = 'web') => toAppState({ state, kind })
    const yours = { runsItself: true, stoppedByYou: false, flowStarting: false }
    expect(startsByItself({ ...yours, app: app('none') })).toBe(true)
    expect(startsByItself({ ...yours, app: app('stopped') })).toBe(true)
    expect(startsByItself({ ...yours, app: app('stopped', 'service') })).toBe(true)
    // Already up or on its way, or a state that is a real blocker with its own words: no start of its own.
    for (const state of ['starting', 'running', 'failed', 'no_setup', 'busy']) expect(startsByItself({ ...yours, app: app(state) })).toBe(false)
    expect(startsByItself({ ...yours, app: null })).toBe(false)
    // A CLI's terminal runs it.
    expect(startsByItself({ ...yours, app: app('none', 'cli') })).toBe(false)
    // A change's pane, an ended review, or a PR whose code Flow may not run yet (Run their code first) still asks.
    expect(startsByItself({ ...yours, runsItself: false, app: app('none') })).toBe(false)
    // You stopped it on this card: it waits for you. Flow's own test pass starting it: not a second start beside it.
    expect(startsByItself({ ...yours, stoppedByYou: true, app: app('stopped') })).toBe(false)
    expect(startsByItself({ ...yours, flowStarting: true, app: app('none') })).toBe(false)
  })

  it("suggests the profile's commands, then the commands the plan's scenarios name", () => {
    const scenarios = [
      { how: 'Run `./bin/acme average` with no numbers, then `acme list --json`.' },
      { how: 'Call `average([])` and read `src/avg.js`; then `./bin/acme --help`.' },
      { how: null }
    ]
    expect(trySuggestions(scenarios, ['./bin/acme --help'])).toEqual(['./bin/acme --help', './bin/acme average', 'acme list --json'])
    expect(trySuggestions(undefined, [])).toEqual([])
  })

  it("reads the engine's lines", () => {
    expect(toTryLine({ type: 'flow', event: 'output', text: 'hi' })).toEqual({ event: 'output', text: 'hi' })
    expect(toTryLine({ type: 'flow', event: 'exit', code: 3 })).toEqual({ event: 'exit', code: 3, stopped: false })
    expect(toTryLine({ type: 'flow', event: 'slot' })).toBeNull()
  })
})

describe("the demo's stand-ins", () => {
  it('answers the demo CLI, stops a long command, and never refuses a new one while one runs', async () => {
    const demo = new ChatDemo(100)
    const lines: StreamLine[] = []
    await demo.tryRun('c1', { command: './bin/acme --help' }, (l) => lines.push(l))
    expect(lines[0]).toMatchObject({ event: 'started', command: './bin/acme --help' })
    expect(lines.some((l) => String(l.text).startsWith('Usage: acme'))).toBe(true)
    expect(lines.at(-1)).toMatchObject({ event: 'exit', code: 0 })
    const long: StreamLine[] = []
    let run = demo.tryRun('c1', { command: 'acme serve' }, (l) => long.push(l))
    expect(demo.tryStop('c1')).toEqual({ result: 'stopped' })
    await run
    expect(long.at(-1)).toMatchObject({ event: 'exit', stopped: true })
    expect(demo.tryStop('c1')).toEqual({ result: 'not running' })
    // A new command while one runs ends that one, as Ctrl+C would, and runs: never "stop it first".
    const again: StreamLine[] = []
    run = demo.tryRun('c1', { command: 'acme serve' }, (l) => again.push(l))
    const next: StreamLine[] = []
    await demo.tryRun('c1', { command: './bin/acme --help' }, (l) => next.push(l))
    await run
    expect(again.at(-1)).toMatchObject({ event: 'exit', stopped: true })
    expect(next.at(-1)).toMatchObject({ event: 'exit', code: 0 })
  })

  it('reopens an approved plan, keeps it, or approves the new one', () => {
    const demo = new ChatDemo()
    const built = { phase: 'ready_to_test', plan: { exists: true, approved: true, review: { verdict: 'approve', findings: [] } } } as unknown as TaskStatus
    expect(() => demo.action('c1', 'reopen-plan', { ...built, phase: 'planning' } as TaskStatus)).toThrow(/not approved/)
    expect(demo.refuses('c1', 'plan', built)).toMatch(/plan --reopen/)
    expect(demo.action('c1', 'reopen-plan', built)).toBe(true)
    expect(demo.status('c1', built)).toMatchObject({ phase: 'planning', replan: { open: true }, next: { action: 'plan' } })
    expect(() => demo.action('c1', 'run', built)).toThrow(/waits/)
    expect(() => demo.action('c1', 'approve', built)).toThrow(/has not changed/)
    // Change the plan's opening: Claude says what the plan does now and asks what should change; nothing changed yet.
    demo.turned('c1', 'plan', REPLAN_OPENING)
    expect(demo.status('c1', built).replan?.changed).toBe(false)
    expect(JSON.stringify(demo.opening('c1', 'plan', REPLAN_OPENING, built))).toContain('What should change?')
    expect(demo.opening('c1', 'plan', 'drop the column', built)).toBeNull()
    demo.turned('c1', 'plan')
    expect(demo.status('c1', built).next?.action).toBe('approve')
    expect(demo.action('c1', 'approve', built)).toBe(true)
    expect(demo.status('c1', built).replan).toBeUndefined()
    demo.action('c1', 'reopen-plan', built)
    expect(demo.action('c1', 'keep-plan', built)).toBe(true)
    expect(() => demo.action('c1', 'keep-plan', built)).toThrow(/not open/)
  })

  it('keeps what is added for the pull request until it is removed', () => {
    const demo = new ChatDemo()
    const a = demo.prAdd('c1', { where: 'description', body: ' Links expire after 7 days. ' })
    expect(a).toMatchObject({ id: 'N1', where: 'description', body: 'Links expire after 7 days.' })
    expect(() => demo.prAdd('c1', { where: 'comment', body: ' ' })).toThrow()
    expect(demo.status('c1', {} as TaskStatus).pr_additions).toHaveLength(1)
    demo.prDrop('c1', 'N1')
    expect(demo.status('c1', {} as TaskStatus).pr_additions).toBeUndefined()
  })

  it('drafts a plan change and something for the pull request from the newest words', () => {
    expect(chatDraft('build', 'discuss', "Let's drop v2 and keep v1 only", 3)).toMatchObject({ kind: 'plan_change', summary: 'Drop v2 and keep v1 only.', quote: "Let's drop v2 and keep v1 only" })
    expect(chatDraft('build', 'plan', "Let's drop v2", 3)).toBeNull()
    expect(chatDraft('build', 'discuss', 'Tell reviewers that links expire after 7 days in the PR description', 4))
      .toMatchObject({ kind: 'pull_request', where: 'description', body: 'Links expire after 7 days.' })
    expect(chatDraft('review', 'discuss', 'Tell reviewers', 4)).toBeNull()
    expect(demoKind('nobody')).toEqual({})
  })

  it('keeps a proposal until it is answered, as flow does', () => {
    const pending = new DemoPending()
    const draft = { proposals: [{ id: 'p1', kind: 'plan_change', summary: 'Drop v2.' }], from_turn: 3, conversation: 'discuss-x' }
    expect((pending.keep('c1', 'discuss', draft).proposals as { id: string }[])[0].id).toBe('3-p1')
    expect(pending.answer('c1', { session: 'discuss', pending: true })).toMatchObject({ proposals: [{ id: '3-p1' }], from_turn: 3 })
    // The same conversation drafted again is the same proposal, not a second one.
    pending.keep('c1', 'discuss', draft)
    expect((pending.answer('c1', { session: 'discuss', pending: true })!.proposals as unknown[]).length).toBe(1)
    expect(pending.answer('c1', { session: 'discuss', answered: '3-p1' })!.proposals).toEqual([])
    expect(pending.keep('c1', 'discuss', draft).proposals).toEqual([])
    expect(pending.answer('c1', { session: 'discuss' })).toBeNull()
  })
})
