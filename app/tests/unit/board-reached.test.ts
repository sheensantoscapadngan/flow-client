// A board tile from GET /api/tasks (lib/flowapi.py tasks) places the card by the furthest stage it reached, as a full
// status does (shared/logic.ts summarize): a re-check of a change in Discussion is never the Building column.
import { describe, expect, it } from 'vitest'
import { boardItem } from '../../src/main/service'
import { columnOf } from '@shared/stages'
import { runWords } from '@shared/progress'

const item = (extra: Record<string, unknown> = {}) => ({
  name: 'ABC-123', kind: 'build', branch: 'ABC-123', worktree: '/w/shop', title: 'Export orders', phase: 'building',
  running: [{ lock: 'run', command: 'run', pid: 4 }], needs_you: [], next: { action: 'run', why: 'reviews to run', state: 'running' },
  working: { command: 'run', step: 3, of: 6, label: 'Reviewing' }, ...extra
})

describe('a board tile from the task list', () => {
  it('stays in Discussion while a change there is re-checked, and says so', () => {
    const t = boardItem(item({ reached: { stage: 'discussion' } }))
    expect(t.reached).toEqual({ stage: 'discussion' })
    expect(columnOf(t)).toBe('discussion')
    expect(t.working?.rework).toBe('edits')
    expect(runWords(t.working)).not.toBe('Building')
  })

  it('an engine that does not say what it reached keeps where the work is', () => {
    const t = boardItem(item())
    expect(t.reached).toBeUndefined()
    expect(columnOf(t)).toBe('building')
    expect(runWords(t.working)).toBe('Building')
  })

  it('a review card never takes a build stage', () => {
    const t = boardItem(item({ kind: 'review', phase: 'reviewing', reached: { stage: 'discussion' } }))
    expect(t.reached).toBeUndefined()
  })
})
