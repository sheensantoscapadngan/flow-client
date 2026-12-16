// Let Flow set it up (shared/unblock.ts, design.md section 19): a blocked test's own chat, where Flow plans, the person
// says go ahead, and Flow sets it up and tests it again.
import { describe, expect, it } from 'vitest'
import { toChat } from '@shared/chat'
import { blockerOf, type YourStep } from '@shared/step'
import type { StreamLine } from '@shared/types'
import { canGoAhead, canSetUp, goAhead, setupKey, setupLine, setupSession, setupState } from '@shared/unblock'

const step = (note: string): YourStep => ({
  id: 'T2', name: 'A refund marks the order refunded', want: null, tried: false, proves: ['A1'], blocker: blockerOf(note),
  unblock: null, summary: '', todo: null, start: '/orders/42', inApp: true, open: [], did: null, saw: null, done: [], shots: [],
  video: null, note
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
