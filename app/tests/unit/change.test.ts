// Change what it does (design.md section 25): after a change is built, a change in what it does is a decision made as a
// fix, never a change of the plan. shared/change.ts and its demo stand-in (src/main/fixtures-change.ts).
import { describe, expect, it } from 'vitest'
import { canChangeWhatItDoes, CHANGE_QUESTION, changeFixOf, changeRequest, changesAfterBuild, isBuilt, recordedLine } from '@shared/change'
import type { TaskStatus } from '@shared/types'
import { DemoChange } from '../../src/main/fixtures-change'

const stages = (implement: string) => [{ name: 'approve', status: 'done' }, { name: 'implement', status: implement }]

describe('Change what it does', () => {
  it('is offered once the change is built, and not while it is planned, re-planned or finished', () => {
    expect(isBuilt({ stages: stages('done') })).toBe(true)
    expect(isBuilt({ stages: stages('stale') })).toBe(true)
    expect(isBuilt({ stages: stages('pending') })).toBe(false)
    expect(isBuilt({ stages: stages('running') })).toBe(false)
    // Re-planning from scratch (the ⋯ menu's rare way): the plan is open again, so it is planned, not changed.
    expect(isBuilt({ stages: stages('done'), replan: { open: true, at: null, why: null, changed: false } })).toBe(false)
    expect(canChangeWhatItDoes({ stages: stages('done'), phase: 'ready_to_test' })).toBe(true)
    expect(canChangeWhatItDoes({ stages: stages('done'), phase: 'finished' })).toBe(false)
    expect(canChangeWhatItDoes({ stages: stages('pending'), phase: 'approved' })).toBe(false)
  })

  it('sends the person’s words as a decision made after the build', () => {
    expect(changeRequest('orders-csv', '  leave out   archived orders ')).toEqual({
      task: 'orders-csv', question: CHANGE_QUESTION, settles: null, options: [], chosen: 'leave out archived orders', why: '', who: 'user',
      about: [], kind: 'behaviour', from: { conversation: 'discuss', turn: null, quote: 'leave out archived orders' }, after_build: 'asked' })
    expect(changeRequest('orders-csv', '   ')).toBeNull()
    // From Claude's "This changes what it does", the person's own words are the quote.
    expect(changeRequest('orders-csv', 'Leave out archived orders', { quote: 'skip the archived ones', turn: 3 })?.from).toEqual({ conversation: 'discuss', turn: 3, quote: 'skip the archived ones' })
  })

  it('says how its fix goes, from the engine’s answer and the card’s notes', () => {
    expect(changeFixOf({ id: 'rec:3', fix: 'pending' })).toBe('pending')
    expect(changeFixOf({ id: 'rec:3', fix: 'made' })).toBeNull()
    expect(changeFixOf(undefined)).toBeNull()
    expect(recordedLine('pending', false)).toBe('Recorded. Flow is making the code do it, and bringing the plan in line.')
    expect(recordedLine('pending', true)).toBe('Done: the code does it now, and the plan says so.')
    expect(recordedLine('waiting', false)).toBe('Recorded. Flow makes the code do it once its current work ends.')
    expect(recordedLine('held', false)).toMatch(/^This changes what the change is for\. Start a new card/)
    // A Flow that took it as a plain decision (no `fix`) never says Flow is making it.
    expect(recordedLine(null, false)).not.toMatch(/Flow is making/)
    expect(recordedLine(null, false)).toMatch(/update Flow to use this/)
    const s = { discuss: { points: [{ id: 'D1', decision: 'drop', finding: 'BUG-1@8bcf29' },
      { id: 'D2', decision: 'change', status: 'pending', change_of: 'rec:3', summary: 'leave out archived orders' }] } } as Pick<TaskStatus, 'discuss'>
    expect(changesAfterBuild(s)).toEqual([{ point: 'D2', decision: 'rec:3', text: 'leave out archived orders', made: false }])
  })

  it('the demo makes it a fix to make, then made; words that name invoices change what the change is for', async () => {
    const demo = new DemoChange()
    const base = { phase: 'ready_to_test', needs_you: [], findings: { open: [], blocking: [] }, discuss: { points: [] } } as unknown as TaskStatus
    const req = changeRequest('orders-csv', 'leave out archived orders')!
    const d = demo.record('orders-csv', req, { id: 'rec:1', check: { verdict: 'clear' } }, 0)
    expect(d).toMatchObject({ id: 'rec:1', after_build: 'asked', fix: 'pending' })
    let s = demo.over('orders-csv', base)
    expect(s.needs_you?.map((n) => n.code)).toEqual(['fixes_pending'])
    expect(s.findings?.fixes_due).toBe(true)
    expect(s.discuss?.points[0]).toMatchObject({ change_of: 'rec:1', status: 'pending' })
    demo.make('orders-csv')
    s = demo.over('orders-csv', base)
    expect(s.needs_you).toEqual([])
    expect(changesAfterBuild(s)[0].made).toBe(true)
    const held = demo.record('orders-csv', changeRequest('orders-csv', 'Export invoices instead of orders')!, { id: 'rec:2', check: { verdict: 'clear' } }, 0)
    expect(held).toMatchObject({ fix: 'held', check: { direction: expect.any(String) } })
    expect(demo.over('orders-csv', base).needs_you?.map((n) => n.code)).toEqual(['change_of_direction'])
    expect(demo.action('orders-csv', 'change-new-card')).toBe(true)
    expect(demo.over('orders-csv', base).needs_you).toEqual([])
  })
})
