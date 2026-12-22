// A request on its way is work under way from the moment it is asked for (shared/intent.ts asked, bin/flow
// task_asked): the card never says it needs the person while what they asked for starts.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { asked, withPending, withSaved } from '@shared/intent'
import { columnOf, nextView } from '@shared/stages'
import type { TaskStatus, TaskSummary } from '@shared/types'

const fixture = (name: string): TaskStatus =>
  JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'status', `${name}.json`), 'utf8'))

// The plan is ready to approve: the person's step, as the engine says it.
const ready = (): TaskStatus => ({ ...fixture('2-plan-ready'), next: { action: 'approve', why: 'plan ready', state: 'needs_you' } })
// The place the card's owner keeps for a request while its command starts (lib/flowowner.py), as the status lists it.
const reserve = (code: string, intent = 'c-1', by: 'you' | 'flow' = 'you') => ({ id: `r-${intent}`, what: { code }, intent, reserve: true, by })

describe('a request on its way', () => {
  it('is work under way from the click, while Flow starts it, and while it waits its turn', () => {
    expect(nextView(ready())).toMatchObject({ state: 'needs_you', primary: { action: 'approve' } })
    const clicked = withPending(ready(), 'start.approve', 'c-1')
    const starting = { ...ready(), entries: [reserve('running.approve')] }
    const saved = withSaved(ready(), 'test.again', 'c-2', { res: 'code', what: { code: 'running.run' } }, { scenarios: ['T1'] })
    for (const s of [clicked, starting]) {
      expect(asked(s)).toEqual([{ command: 'approve', intent: 'c-1' }])
      expect(nextView(s)).toMatchObject({ state: 'running', says: 'Reviewing the plan. Nothing needed from you.', working: null })
    }
    expect(nextView(saved)).toMatchObject({ state: 'running', says: 'Testing. Nothing needed from you.' })
  })

  it('never shows the last run’s progress as its own, whatever it ended on', () => {
    const s: TaskStatus = { ...ready(), entries: [reserve('running.run')],
      working: { command: 'run', phase: 'implement', step: 2, of: 4, label: 'Writing the code', state: 'stopped' } }
    expect(nextView(s)).toMatchObject({ state: 'running', says: 'Building. Nothing needed from you.', working: null })
  })

  it('is never Flow’s reply in a chat, which that chat shows', () => {
    const s = withPending(ready(), 'chat.card_send', 'c-3')
    expect(asked(s)).toEqual([])
    expect(nextView(s).state).toBe('needs_you')
  })

  it('leaves the walkthrough asked to be written aside, as one being written', () => {
    // Flow's own walkthrough rewrite, starting: the panel says what else there is to do, as while it is written.
    const s = { ...ready(), entries: [reserve('running.doc', 'c-4', 'flow')] }
    expect(nextView(s)).toMatchObject({ state: 'needs_you', primary: { action: 'approve' } })
  })

  it('leaves a stop that holds the card as the sentence while work is only asked for, on an engine without the one list', () => {
    // An older engine's stops hold nothing while its command runs. Work only asked for holds nothing yet, so the
    // findings to decide still lead the panel, with what runs and what waits listed under it.
    const busy = { ...fixture('5-needs-you'), entries: [{ id: 'w-1', what: { code: 'running.review.writeup' } }, { id: 'w-2', what: { code: 'running.test' } }] } as TaskStatus
    const before = nextView(busy)
    expect(before).toMatchObject({ state: 'needs_you', says: 'A serious finding needs your decision.' })
    const saved = withSaved(busy, 'test.again', 'c-5', { res: 'app', what: { code: 'running.test' } }, { scenarios: ['T1'] })
    const clicked = withPending(busy, 'test.again', 'c-6')
    for (const s of [saved, clicked]) {
      expect(asked(s)).toHaveLength(1)
      expect(nextView(s)).toMatchObject({ state: 'needs_you', says: before.says, primary: before.primary })
    }
    // Once a command holds the card, an older engine's stops wait for it to end.
    expect(nextView({ ...saved, running: [{ command: 'test', pid: 1, started: '2026-12-18T10:00:00' }] } as TaskStatus).state).toBe('running')
  })

  it('moves a review’s round to Reviewing from the moment the work is asked for', () => {
    const round = { kind: 'review', phase: 'round', running: false } as Pick<TaskSummary, 'kind' | 'phase' | 'running' | 'next'> as TaskSummary
    expect(columnOf(round)).toBe('your_turn')
    expect(columnOf({ ...round, next: { action: 'followup', why: '', state: 'running' } })).toBe('reviewing')
  })
})
