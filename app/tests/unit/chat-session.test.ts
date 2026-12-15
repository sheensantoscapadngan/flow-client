import { describe, expect, it } from 'vitest'
import { chatSession } from '../../src/shared/logic'
import type { TaskStatus } from '../../src/shared/types'

const card = (phase: string, implement?: string, discuss = false, more: Partial<TaskStatus> = {}) => ({
  phase, stages: implement ? [{ name: 'plan', status: 'done' }, { name: 'implement', status: implement }] : [{ name: 'plan', status: 'running' }],
  needs_you: discuss ? [{ action: 'discuss' }] : [], ...more
}) as unknown as TaskStatus

// One chat per change (design.md section 25): each message goes to the plan's conversation while the plan is open,
// and to the discussion once it is approved.
describe('which engine session the change chat sends to', () => {
  it('is the plan while the plan is not approved', () => {
    expect(chatSession(card('planning'))).toBe('plan')
    expect(chatSession(card('needs_you', undefined, false, { plan: { exists: true, approved: false } as TaskStatus['plan'] }))).toBe('plan')
  })

  it('is the discussion once the plan is approved, built or not', () => {
    expect(chatSession(card('approved', 'pending', false, { plan: { exists: true, approved: true } as TaskStatus['plan'] }))).toBe('discuss')
    expect(chatSession(card('building', 'running'))).toBe('discuss')
    expect(chatSession(card('building', 'done'))).toBe('discuss')
    expect(chatSession(card('ready_to_test', 'done'))).toBe('discuss')
    // A card known only by its phase (Ask about this from the board).
    expect(chatSession({ phase: 'ready_to_test' })).toBe('discuss')
  })

  it('is the plan again while the approved plan is reopened to change it', () => {
    expect(chatSession(card('planning', 'done', false, { replan: { open: true, at: null, why: null } }))).toBe('plan')
    // Even with a stop that asks to discuss: the plan's conversation is where the change happens until it ends.
    expect(chatSession(card('planning', 'done', true, { replan: { open: true, at: null, why: null } }))).toBe('plan')
  })

  it('is the discussion when a stop asks to discuss', () => {
    expect(chatSession(card('planning', undefined, true))).toBe('discuss')
  })
})
