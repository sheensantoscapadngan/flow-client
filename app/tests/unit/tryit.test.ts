import { describe, expect, it } from 'vitest'
import { toAppState } from '../../src/shared/browser'
import { offersTry, paneControl, startsByItself, startsOnTry, toTryLine, tryButton, trySuggestions } from '../../src/shared/tryit'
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

  it('says running, starting or not set up, and is hidden on finished work', () => {
    const app = (state: string, kind = 'web') => toAppState({ state, url: 'http://x', kind })
    expect(tryButton(app('running'), false)).toMatchObject({ hidden: false, state: 'running', words: 'Running' })
    expect(tryButton(app('starting'), false)).toMatchObject({ state: 'starting', words: 'Starting' })
    expect(tryButton(app('no_setup'), false)).toMatchObject({ state: 'not_set_up', words: 'Not set up' })
    expect(tryButton(app('none'), false)).toMatchObject({ state: 'ready', words: null })
    expect(tryButton(app('running', 'cli'), false).words).toBeNull()
    expect(tryButton(app('running'), true).hidden).toBe(true)
    // What the Browser button's dot said: Claude's browser in it.
    expect(tryButton(app('running'), false, true)).toMatchObject({ state: 'testing', words: 'Flow is testing' })
    expect(tryButton(app('failed'), false)).toMatchObject({ state: 'failed', words: "Didn't start" })
  })

  it('is the one control for the pane: a quiet Browser toggle only while the pane has a use without Try it', () => {
    expect(paneControl(true, false, false)).toBe('try')
    expect(paneControl(true, true, true)).toBe('try')
    // Planned or being built: Claude's browser testing, or a step to do in the app left the pane open.
    expect(paneControl(false, false, true)).toBe('browser')
    expect(paneControl(false, true, false)).toBe('browser')
    expect(paneControl(false, false, false)).toBeNull()
  })

  it('is offered once the change is built, until it is merged: Discussion and In review, never before the build', () => {
    expect(offersTry('planning')).toBe(false)
    expect(offersTry('building')).toBe(false)
    expect(offersTry('discussion')).toBe(true)
    expect(offersTry('in_review')).toBe(true)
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
