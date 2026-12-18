import { describe, expect, it } from 'vitest'
import { changingSteps, changingView, REPLAN_START, replanStarts } from '@shared/replan'
import { BUILD_STAGES } from '@shared/stages'
import type { Finding, TaskStatus } from '@shared/types'

const stages = (done: string[], stale: string[] = []) =>
  ['plan', 'approve', 'implement', 'test', 'finish'].map((name) => ({ name, status: done.includes(name) ? 'done' : stale.includes(name) ? 'stale' : 'pending' }))
const shown = (s: Pick<TaskStatus, 'stages'>) => changingSteps(BUILD_STAGES, s).map((x) => `${x.label}:${x.status}${x.kept ? ':kept' : ''}${x.note ? `:${x.note}` : ''}`)

describe('the stepper while the plan is being changed', () => {
  it('keeps what was built ticked: changing the plan is an adjustment, not starting over', () => {
    expect(shown({ stages: stages(['plan', 'implement', 'test']) }))
      .toEqual(['Planning:needs:Changing', 'Building:done:kept', 'Discussion:done:kept', 'In review:later'])
    // Once the new plan differs, the engine calls the built stages stale: they are still what was built.
    expect(shown({ stages: stages(['plan'], ['implement', 'test']) }))
      .toEqual(['Planning:needs:Changing', 'Building:done:kept', 'Discussion:done:kept', 'In review:later'])
  })

  it('ticks only what was done: code built but not tested yet, or nothing built', () => {
    expect(shown({ stages: stages(['plan', 'implement']) })).toEqual(['Planning:needs:Changing', 'Building:done:kept', 'Discussion:later', 'In review:later'])
    expect(shown({ stages: stages(['plan', 'approve']) })).toEqual(['Planning:needs:Changing', 'Building:later', 'Discussion:later', 'In review:later'])
  })
})

describe('the banner while the plan is being changed', () => {
  const plan = { exists: true, valid: true, ready: true, plan_review_enabled: true, open_decisions: [], unanswered: [], review: { verdict: null, findings: [] } }
  const at = (replan: Partial<NonNullable<TaskStatus['replan']>>, p: Partial<typeof plan> | Record<string, unknown> = {}, action = 'approve') =>
    changingView({ plan: { ...plan, ...p }, replan: { open: true, at: null, why: null, ...replan }, next: { action, why: '' } } as unknown as TaskStatus)

  it('asks what should change, and holds Done changing until the plan has changed', () => {
    const v = at({ changed: false }, {}, 'plan')
    expect(v.says).toBe(REPLAN_START)
    expect(v.primary).toBeNull()
    expect(v.secondary).toEqual({ kind: 'keep', label: 'Cancel' })
  })

  it('reads an older engine without `changed` from its next step', () => {
    expect(at({}, {}, 'plan').primary).toBeNull()
    expect(at({}, {}, 'approve').primary?.label).toBe('Done changing')
  })

  it('waits for open questions, an unfinished plan, or the plan review asking for changes', () => {
    expect(at({ changed: true }, { unanswered: ['Q2'] }).says).toBe('Flow needs your answer to a question before the new plan is ready.')
    expect(at({ changed: true }, { unanswered: ['Q2', 'Q3'] }).primary).toBeNull()
    expect(at({ changed: true }, { valid: false }).says).toBe('Flow is still updating the plan. Answer in the chat.')
    expect(at({ changed: true }, { review: { verdict: 'revise', findings: [{ id: 'PLAN-1', severity: 'high', status: 'open' }] } }).says).toMatch(/^The plan review asked for changes/)
  })

  it('offers Done changing once the new plan is ready, saying the plan review checks it first', () => {
    const v = at({ changed: true })
    expect(v.primary).toEqual({ kind: 'action', label: 'Done changing', action: 'approve' })
    expect(v.says).toMatch(/the plan review checks it, then Flow redoes only the parts it changes\.$/)
    expect(at({ changed: true }, { review: { verdict: 'approve', findings: [] } }).says).toMatch(/^The new plan is ready\. Read it/)
  })
})

describe('places to start changing the plan', () => {
  const finding = (title: string, severity: string) => ({ key: title, id: title, severity, title }) as Finding
  it('offers agreed fixes not made yet, then open findings by severity, at most three', () => {
    const starts = replanStarts({
      discuss: { points: [{ decision: 'change', status: 'pending', summary: 'Rename the column.' }, { decision: 'drop', note: 'not this' }, { decision: 'change', status: 'applied', summary: 'done already' }] },
      findings: { open: [finding('A low one', 'low'), finding('Empty list returns NaN', 'high'), finding('Rename the column', 'medium'), finding('Another', 'medium')] }
    })
    expect(starts.map((x) => x.label)).toEqual(['Rename the column', 'Empty list returns NaN', 'Another'])
    expect(starts[1].message).toBe('Change the plan for this: Empty list returns NaN. ')
  })

  it('offers nothing when nothing is open, and keeps a long title short on its chip', () => {
    expect(replanStarts({})).toEqual([])
    const long = 'x'.repeat(80)
    expect(replanStarts({ findings: { open: [finding(long, 'high')] } })[0].label).toHaveLength(56)
  })
})
