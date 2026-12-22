// Let Flow set it up (shared/unblock.ts, design.md section 19): a blocked test's own chat, where Flow plans, the person
// says go ahead, and Flow sets it up and tests it again.
import { describe, expect, it } from 'vitest'
import { toChat } from '@shared/chat'
import { blockerOf, yourSteps, type YourStep } from '@shared/step'
import type { SelfSetup, StreamLine, TaskStatus } from '@shared/types'
import { canGoAhead, canSetUp, goAhead, selfSetupLine, selfSetupWorking, setupKey, setupLine, setupSession, setupState } from '@shared/unblock'

const step = (note: string): YourStep => ({
  id: 'T2', name: 'A refund marks the order refunded', want: null, tried: false, proves: ['A1'], blocker: blockerOf(note),
  unblock: null, summary: '', todo: null, start: '/orders/42', inApp: true, open: [], did: null, saw: null, done: [], shots: [],
  video: null, seen: null, note, standIn: null, selfSetup: null
})
const flow = (event: string, more: Record<string, unknown> = {}): StreamLine => ({ type: 'flow', event, ...more })
const planned = (feasible: string | null, more: Record<string, unknown> = {}) =>
  flow('result', { thread: 'step:T2', step: { phase: 'planned', scenario: 'T2', plan: { feasible, summary: 'A payments-worker container', needs: [] }, ...more } })

describe('Let Flow set it up', () => {
  it('is the thread step:<id> of the blocked test', () => {
    expect(setupKey('T2')).toBe('step:T2')
    expect(setupSession('H3')).toBe('thread:step:H3')
  })

  it('is offered on every step but a judgement only the person can make', () => {
    expect(canSetUp(step('Flow has no running payments-worker to check the refund through.'))).toBe(true)
    expect(canSetUp(step('Flow has no login for staging.'))).toBe(true)
    expect(canSetUp(step('This needs a code from your phone.'))).toBe(true)
    expect(canSetUp(step('Only you can judge whether it looks right to you.'))).toBe(false)
  })

  it('takes a go ahead as the engine does: an agreement that asks nothing', () => {
    for (const yes of ['Go ahead.', 'ok, go ahead', 'Yes, do it', 'go ahead, but use k3d', 'Sounds good, set it up!']) expect(goAhead(yes), yes).toBe(true)
    for (const no of ['go ahead?', 'What would you start?', 'no', "Don't go ahead yet", '', 'Going through the plan, step two looks wrong'])
      expect(goAhead(no), no).toBe(false)
  })

  it('has nothing to say before the chat starts', () => {
    const s = setupState([])
    expect(s.phase).toBe('none')
    expect(canGoAhead(s)).toBe(false)
    expect(setupLine(s)).toBeNull()
  })

  it('offers Go ahead after Flow’s plan, unless the plan says it can’t be done here', () => {
    const s = setupState([flow('turn_start', { text: 'Can you set it up?' }), flow('turn_end'), planned('yes')])
    expect(s.phase).toBe('planned')
    expect(s.plan?.summary).toBe('A payments-worker container')
    expect(canGoAhead(s)).toBe(true)
    expect(setupLine(s)).toMatch(/^Say go ahead/)
    const no = setupState([planned('no')])
    expect(canGoAhead(no)).toBe(false)
    expect(setupLine(no)).toMatch(/can’t set this up here/)
    // A later turn that wrote no plan keeps the one before.
    expect(setupState([planned('partly'), flow('result', { step: { phase: 'planned', plan: null } })]).plan?.feasible).toBe('partly')
  })

  it('follows a setup while it runs, then says how the test went', () => {
    const going = [planned('yes'), flow('step_setup', { state: 'setting-up', message: 'Setting it up for this change only…' })]
    expect(setupState(going).phase).toBe('setting-up')
    expect(canGoAhead(setupState(going))).toBe(false)
    const testing = [...going, flow('step_setup', { state: 'testing', message: 'Set up: payments-worker runs. Testing it again…' })]
    expect(setupLine(setupState(testing))).toBe('Testing it again…')
    const done = setupState([...testing, flow('step_setup', { state: 'tested', result: 'pass', message: 'Tested it again: it passed.' }),
      flow('result', { step: { phase: 'tested', result: 'pass', summary: 'payments-worker runs', remember: { summary: 'Run payments-worker in every slot', files: ['stack.json'] } } })])
    expect(done).toMatchObject({ phase: 'tested', result: 'pass', summary: 'payments-worker runs', remember: { files: ['stack.json'] } })
    expect(setupLine(done)).toBe('Set up and tested again: it passed.')
  })

  it('says plainly when it failed or was refused, and lets the person try again', () => {
    const failed = setupState([planned('yes'), flow('result', { step: { phase: 'failed', why: 'the payments-worker image would not start' } })])
    expect(failed.why).toBe('the payments-worker image would not start')
    expect(canGoAhead(failed)).toBe(true)
    expect(setupLine(failed)).toMatch(/Your other ways stay/)
    const why = 'outsider isn’t a member of this repository, so Flow hasn’t run their code. Run their code on the card to allow it.'
    expect(setupLine(setupState([flow('result', { step: { phase: 'refused', why } })]))).toBe(why)
  })

  it('shows each setup step as a note in the chat', () => {
    const turns = toChat([{ type: 'user_message', text: 'Go ahead.' }, flow('turn_start', { text: 'Go ahead.' }), flow('turn_end', { code: 0 }),
      flow('step_setup', { state: 'testing', message: 'Set up: payments-worker runs. Testing it again…' }),
      flow('step_setup', { state: 'tested', result: 'pass', message: 'Tested it again: it passed.' }),
      flow('step_setup', { state: 'failed', message: 'Flow couldn’t set it up: it did not start.' })])
    expect(turns.at(-1)?.notes.map((n) => (n.kind === 'status' ? [n.text, n.tone] : null))).toEqual([
      ['Set up: payments-worker runs. Testing it again…', 'info'], ['Tested it again: it passed.', 'good'], ['Flow couldn’t set it up: it did not start.', 'bad']])
  })
})

// Flow sets it up by itself (2026-12-17): after a pass, for a test whose blocker it can build.
const CLIENT = 'Flow has no client that checks the server’s signed replies, so it couldn’t poll /orders/42 from a test device. Poll /orders/42 and check it says shipped.'
const self = (state: SelfSetup['state'], more: Partial<SelfSetup> = {}): SelfSetup => ({ state, summary: null, why: null, went_ahead: false, at: null, ...more })

describe('Flow sets it up by itself', () => {
  it('says what was missing when it was a client Flow lacked, never a device only the person has', () => {
    expect(blockerOf(CLIENT).kind).toBe('device')
    const b = blockerOf(CLIENT, true)
    expect(b.kind).toBe('other')
    expect(b.why).toMatch(/^Flow has no client that checks the server’s signed replies/)
    expect(blockerOf('This needs a code from your phone.', false).kind).toBe('code')
  })

  it('carries status’s self_setup onto the step', () => {
    const test = { status: 'done', scenarios: [{ id: 'T2', name: 'Shipping', result: 'needs-you', note: CLIENT, buildable: true, screenshots: [], video: null,
      proves: ['A1'], fresh: true, self_setup: self('setting-up', { summary: 'A small client of its own', went_ahead: true }) }] } as unknown as TaskStatus['test']
    const [st] = yourSteps(test, ['T2'])
    expect(st.selfSetup?.state).toBe('setting-up')
    expect(st.blocker.kind).toBe('other')
  })

  it('says plainly what Flow is doing by itself, what it built, and why a step is still the person’s', () => {
    expect(selfSetupLine(null)).toBeNull()
    expect(selfSetupLine(self('planning'))).toBe('Flow is working out how to set this up by itself…')
    expect(selfSetupLine(self('setting-up', { summary: 'A small client of its own that checks the signature.' })))
      .toBe('Flow is setting this up by itself: a small client of its own that checks the signature…')
    // Set up, and stopped there: Flow never tests it again by itself; Test again is the person's.
    expect(selfSetupLine(self('set-up', { went_ahead: true, summary: 'A stand-in inbox.' }))).toBe('Flow set up a stand-in inbox. Test again to check it.')
    expect(selfSetupLine(self('set-up', { went_ahead: true, summary: null }))).toBe('Flow set it up. Test again to check it.')
    // An older Flow's: it tested it again once set up.
    expect(selfSetupLine(self('done', { went_ahead: true, summary: 'A stand-in inbox' }))).toBe('Flow set this up (a stand-in inbox) and tested it again. It still needs you.')
    expect(selfSetupLine(self('waiting', { why: 'it needs a test key for the shop provider from you' })))
      .toBe('Flow worked out a plan to set this up, but it needs a test key for the shop provider from you. Open its chat to go ahead.')
    expect(selfSetupLine(self('failed', { why: 'it took longer than 45 minutes' }))).toBe('Flow tried to set this up by itself and couldn’t: it took longer than 45 minutes.')
    expect(selfSetupLine(self('stopped'))).toMatch(/^You stopped Flow setting this up/)
    expect(['queued', 'planning', 'setting-up', 'testing'].every((x) => selfSetupWorking(self(x as SelfSetup['state'])))).toBe(true)
    expect(['set-up', 'waiting', 'done', 'failed', 'stopped'].some((x) => selfSetupWorking(self(x as SelfSetup['state'])))).toBe(false)
  })

  it('reads Flow’s own turns in the chat as its own, until the person says something', () => {
    const lines = [flow('step_setup', { state: 'planning', auto: true, message: 'Flow couldn’t finish this test in its pass…' }), flow('turn_start', { text: '' }),
      flow('turn_end'), flow('step_setup', { state: 'going-ahead', auto: true, summary: 'A stand-in inbox' }),
      flow('step_setup', { state: 'setting-up', auto: true })]
    expect(setupLine(setupState(lines.slice(0, 1)))).toBe('Flow is working out how to set this up by itself…')
    const going = setupState(lines)
    expect(going).toMatchObject({ phase: 'setting-up', byItself: true, summary: 'A stand-in inbox' })
    expect(setupLine(going)).toBe('Setting it up by itself: A stand-in inbox…')
    // Set up by itself, it stops there: the person's Test again checks it.
    const setUp = setupState([...lines, flow('step_setup', { state: 'set-up', auto: true, summary: 'A stand-in inbox', message: 'Set up: A stand-in inbox. Test again to check it.' }),
      flow('result', { step: { phase: 'set-up', summary: 'A stand-in inbox', auto: true } })])
    expect(setUp).toMatchObject({ phase: 'set-up', byItself: true, summary: 'A stand-in inbox' })
    expect(setupLine(setUp)).toBe('Set up. Test again to check it.')
    const theirs = setupState([...lines, flow('result', { step: { phase: 'failed', auto: true } }), flow('turn_start', { text: 'Go ahead.' }),
      flow('step_setup', { state: 'setting-up' })])
    expect(theirs.byItself).toBe(false)
    expect(setupLine(theirs)).toBe('Setting it up…')
  })

  it('waits for the person’s go ahead on a plan that needs them, and after Stop', () => {
    const waits = setupState([flow('step_setup', { state: 'planning', auto: true }), planned('yes', { auto: true, waiting: true })])
    expect(waits.phase).toBe('planned')
    expect(canGoAhead(waits)).toBe(true)
    const stopped = setupState([flow('step_setup', { state: 'planning', auto: true }), planned('yes', { auto: true }),
      flow('result', { step: { phase: 'stopped', auto: true } })])
    expect(stopped.phase).toBe('stopped')
    expect(canGoAhead(stopped)).toBe(true)
    expect(canGoAhead(setupState([flow('result', { step: { phase: 'stopped', auto: true } })]))).toBe(true)
    expect(canGoAhead(setupState([planned('no', { auto: true }), flow('result', { step: { phase: 'stopped', auto: true } })]))).toBe(false)
  })
})
