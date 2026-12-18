// A step that stopped on the person while its command goes on (bin/flow run_test, next_state): the card shows the stop
// and Retry, never "Building. Nothing needed from you" with a test step still counting up.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { nextView, nextState } from '@shared/stages'
import type { TaskStatus } from '@shared/types'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))

const stop = {
  code: 'app_not_started', title: "It didn't start", action: 'test', action_label: 'Retry', blocks: true,
  detail: "backend is missing @acme/widgets, even after its image was built again from this worktree. Its log says: Error: Cannot find module '@acme/widgets'",
  cause: "backend can't find @acme/widgets, even after a rebuild"
}
const progress = (state: string) => ({
  command: 'run', phase: 'test', step: 5, of: 5, label: 'Try it end to end',
  steps: ['Build it', 'Check it is as simple as it can be', 'Review it', 'Fix what the reviews found', 'Try it end to end'],
  started: '2026-12-18T09:00:00+00:00', command_started: '2026-12-18T08:00:00+00:00', estimate_s: 900, later_s: 0,
  last_output: '2026-12-18T09:00:05+00:00', pid: 4242, state, took: [600, 60, 300, 120]
})
const card = (state: string, next?: 'running' | 'needs_you'): TaskStatus => {
  const s = status('4-building')
  return { ...s, running: [{ lock: 'run', command: 'run', pid: 4242 }], working: progress(state), needs_you: [stop],
    next: { ...(s.next ?? { action: 'run', why: '' }), ...(next ? { state: next } : { state: undefined }) } } as TaskStatus
}

describe('a step that stopped on the person while its command goes on', () => {
  it('shows the stop with Retry and its cause, not the running sentence, even when an older engine says running', () => {
    for (const s of [card('failed', 'running'), card('failed', 'needs_you'), card('failed')]) {
      expect(nextState(s)).toBe('needs_you')
      const v = nextView(s)
      expect(v.state).toBe('needs_you')
      expect(v.says).toBe("It didn't start for the tests: backend can't find @acme/widgets, even after a rebuild.")
      expect(v.says).not.toContain('Nothing needed from you')
      expect(v.primary).toEqual({ kind: 'action', label: 'Try again', action: 'test' })
      expect(v.working).toBeNull()
    }
  })
  it('keeps a step still running as running (Retry under way), whatever stop is left from the last pass', () => {
    for (const s of [card('running', 'running'), card('running')]) {
      expect(nextState(s)).toBe('running')
      expect(nextView(s).says).toContain('Nothing needed from you')
    }
  })
  it('says only that it didn\'t start when Flow could not tell why', () => {
    const s = { ...card('failed'), needs_you: [{ ...stop, cause: undefined, detail: 'every slot is in use' }] }
    expect(nextView(s).says).toBe("It didn't start for the tests.")
  })
  it('shows the stop while only the walkthrough is still being written', () => {
    const s = { ...card('failed', 'running'), running: [{ lock: 'doc', command: 'doc', pid: 4242 }] }
    const v = nextView(s)
    expect(v.state).toBe('needs_you')
    expect(v.primary).toEqual({ kind: 'action', label: 'Try again', action: 'test' })
  })
})
