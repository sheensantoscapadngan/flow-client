// Flow's own ways reached from a chat (design.md section 52; src/shared/chatsteps.ts): the steps a reply offers and until
// when, the button each is on the card as it is now, and the edits a chat keeps until the code is free.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { editsUnderWay, editsWaiting, FLOW_STEPS, offeredSteps, stepButton, withoutEditsOf } from '../../src/shared/chatsteps'
import { changeAnswerRequest, changeSession } from '../../src/shared/changethis'
import { threadDecision } from '../../src/shared/deciding'
import type { StreamLine, TaskStatus } from '../../src/shared/types'

const flow = (event: string, more: Record<string, unknown> = {}, at = '2026-01-05T10:00:00Z') => ({ type: 'flow', event, at, ...more }) as StreamLine
const said = (text: string) => ({ type: 'user_message', text }) as StreamLine
const turn = (...lines: StreamLine[]) => [said('Push it'), flow('turn_start', { text: 'Push it' }), { type: 'assistant' } as StreamLine, flow('turn_end', { code: 0 }), ...lines]
const steps = (lines: StreamLine[]) => offeredSteps(lines).map((o) => [o.step, o.then])
const card = (over: Record<string, unknown> = {}) => ({ task: { kind: 'build' }, phase: 'ready_to_test', stages: [{ name: 'implement', status: 'done' }], plan: { exists: true, valid: true, approved: true }, ...over }) as unknown as TaskStatus
const PR = { url: 'https://github.com/acme/shop/pull/42' }

describe('the steps a reply offers', () => {
  it('are the last reply’s, in its order, each once, until anything is said after it', () => {
    const lines = turn(flow('step_offered', { step: 'run_tests' }), flow('step_offered', { step: 'push' }), flow('step_offered', { step: 'push' }, '2026-01-05T10:00:01Z'))
    expect(steps(lines)).toEqual([['run_tests', null], ['push', null]])
    expect(steps([...lines, said('Wait')])).toEqual([])
    // A turn nobody typed here (a kept edit Flow makes) ends them too.
    expect(steps([...lines, flow('turn_start', { text: 'The code is free now' })])).toEqual([])
    expect(steps(turn(flow('step_offered', { step: 'deploy' })))).toEqual([])
  })
  it('the check a push waits for leaves the push once it is clean, and nothing when it is not', () => {
    const lines = turn(flow('step_offered', { step: 'done_discussing', then: 'push' }))
    expect(steps(lines)).toEqual([['done_discussing', 'push']])
    expect(steps([...lines, flow('check_started')])).toEqual([['done_discussing', 'push']])
    expect(steps([...lines, flow('check_started'), flow('done', { outcome: 'checked' })])).toEqual([['push', null]])
    expect(steps([...lines, flow('check_started'), flow('done', { outcome: 'check_pending' })])).toEqual([])
    expect(steps([...turn(flow('step_offered', { step: 'done_discussing' })), flow('done', { outcome: 'checked' })])).toEqual([])
  })
  it('knows every step the engine can offer', () => {
    const py = readFileSync(join(__dirname, '..', '..', '..', 'lib', 'flowdecidemcp.py'), 'utf8')
    const names = [...(/^STEPS = \{\n([\s\S]*?)\}/m.exec(py)![1]).matchAll(/^ {4}"(\w+)":/gm)].map((m) => m[1])
    expect([...names].sort()).toEqual([...FLOW_STEPS].sort())
  })
})

describe('a step as its button', () => {
  it('pushes only to an open pull request, and opens one only when there is none', () => {
    expect(stepButton('push', card())).toBeNull()
    expect(stepButton('push', card({ pr: PR }))).toMatchObject({ act: 'finish', label: 'Push it' })
    expect(stepButton('open_pr', card({ pr: PR }))).toBeNull()
    expect(stepButton('open_pr', card())).toMatchObject({ act: 'finish', label: 'Open the pull request' })
    expect(stepButton('open_pr', card({ next: { action: 'pr' } }))).toMatchObject({ act: 'pr' })
    // What isn't done yet is said, as on the card's own Open the PR now.
    expect(stepButton('open_pr', card({ pr_now: { left: ['tests not run'] } }))).toEqual({ act: 'pr-now', label: 'Open the PR now', says: 'Not done yet: tests not run.' })
  })
  it('builds the plan as the card’s own button would, or leads to what is left to answer', () => {
    const planning = (plan: Record<string, unknown>) => card({ phase: 'planning', stages: [{ name: 'implement', status: 'pending' }], plan: { exists: true, valid: true, approved: false, ...plan } })
    expect(stepButton('approve_plan', planning({ review: { verdict: 'approve' } }))).toEqual({ act: 'approve', label: 'Build', says: 'Flow builds, reviews and tests it.' })
    expect(stepButton('approve_plan', planning({ ready: true, plan_review_enabled: true }))).toEqual({ act: 'approve', label: 'Build', says: 'Flow has the plan reviewed, then builds it.' })
    expect(stepButton('approve_plan', planning({ unanswered: ['Q1', 'Q2'] }))).toEqual({ act: 'questions', label: 'Answer the questions', says: 'The plan has 2 questions to answer first.' })
    expect(stepButton('approve_plan', card())).toBeNull()
  })
  it('steps aside while its work is under way or asked for: the card says how it goes', () => {
    const asked = { entries: [{ id: 'pending-1', what: { code: 'running.finish' }, pending: true, intent: 'c-1', kind: 'start.finish' }] }
    expect(stepButton('push', card({ pr: PR, ...asked }))).toBeNull()
    expect(stepButton('open_pr', card(asked))).toBeNull()
    expect(stepButton('run_tests', card())).toMatchObject({ act: 'test' })
    expect(stepButton('run_tests', card({ running: [{ command: 'test', lock: 'run', pid: 1 }] }))).toBeNull()
  })
})

describe('an edit asked for while Flow works on the code', () => {
  const kept = (over: Record<string, unknown> = {}) => ({ id: 'i-1', kind: 'chat.edit', state: 'saved', args: { chat: 'c1', edits: ['Rename the total column to Amount. It is in src/report.ts, and its test names it.'] },
    waits: { res: 'code', what: { code: 'running.test' }, eta_s: 360 }, ...over })
  it('waits in its own chat, in their words, saying when it is made', () => {
    const s = card({ intents: [kept()] })
    expect(editsWaiting(s, 'chat:c1')).toEqual({ id: 'i-1', edits: ['Rename the total column to Amount.'], when: 'Flow makes it here when the test pass finishes (about 6 min).' })
    expect(editsWaiting(s, 'chat:c2')).toBeNull()
    expect(editsWaiting(card({ intents: [kept({ args: { chat: 'discuss', edits: ['Sort by date'] } })] }), 'discuss')!.edits).toEqual(['Sort by date'])
    // The reply that kept it is still ending: never named as what it waits for.
    expect(editsWaiting(card({ intents: [kept({ waits: { res: 'conversation:chat-c1', what: { code: 'running.chat' } } })] }), 'chat:c1')!.when).toBe('Flow makes it here as soon as the code is free.')
  })
  it('is followed once Flow makes it, and no longer waits', () => {
    const s = card({ intents: [kept({ state: 'running' })] })
    expect([editsWaiting(s, 'chat:c1'), editsUnderWay(s, 'chat:c1'), editsUnderWay(s, 'chat:c2')]).toEqual([null, true, false])
  })
  it('is listed once: by its chat while that is on screen, else by the panel', () => {
    const other = { id: 'i-2', kind: 'start.test', state: 'saved', args: {} }
    const s = card({ intents: [kept(), other] })
    expect(withoutEditsOf(s, 'chat:c1').intents!.map((i) => i.id)).toEqual(['i-2'])
    expect(withoutEditsOf(s, 'chat:c2')).toBe(s)
    expect(withoutEditsOf(s, null)).toBe(s)
  })
})

describe('what a chat records', () => {
  it('a change keeps the chat it was worked out in; an item’s its own conversation', () => {
    expect([changeSession('chat:c1'), changeSession('discuss'), changeSession('ask:one')]).toEqual(['chat:c1', 'discuss', 'thread:ask:one'])
    const req = (key: string) => changeAnswerRequest('shop', { id: 'ch-1', key, summary: 'x' }, 'make', card({ phase: 'discussion' })).from?.conversation
    expect([req('chat:c1'), req('ask:one')]).toEqual(['chat-c1', 'thread-ask-one'])
  })
  it('a finding decided in a chat says nothing of a conversation of its own', () => {
    const line = (finding: Record<string, unknown>) => threadDecision({ type: 'flow', event: 'recorded', review: false, finding: { key: 'BUG-1@a', decision: 'drop', note: 'the links are private', ...finding } })
    expect(line({})!.decidedIn).toBeUndefined()
    expect(line({ decided_in: 'thread' })!.decidedIn).toBe('thread')
  })
})
