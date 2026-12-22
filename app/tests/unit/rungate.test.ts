import { describe, expect, it } from 'vitest'
import { buildFindings, REVIEWING_LINE, runGate, UNCHECKED_LINE, unconfirmed, type GateTab } from '../../src/shared/rungate'
import type { TaskStatus } from '../../src/shared/types'
import { findingDecided } from '../../src/shared/decided'

const working = (command: string, phase: string, step: number, state = 'running') => ({
  command, phase, step, of: 3, label: phase, steps: [], count: null, started: null, command_started: null,
  estimate_s: null, later_s: 0, last_output: null, pid: 1, state, at: null, took: []
})
const finding = (key: string, verdict: string) => ({ key, id: key, severity: 'high', title: key, confirmation_verdict: verdict })
const review = (over: Partial<TaskStatus> & Record<string, unknown> = {}): TaskStatus => ({
  running: [{ lock: 'run', command: 'review', pid: 1 }],
  stages: [{ name: 'review-bugs', status: 'done' }],
  findings: { open: [] },
  comments: { drafts: [], posted: [], posted_keys: [], to_draft: [], pr_moved: false },
  followup: { rounds: [], points: [], author_pushed: false },
  ...over
}) as unknown as TaskStatus
const TABS: GateTab[] = ['behaviour', 'decisions', 'built']
const states = (s: TaskStatus) => Object.fromEntries(TABS.map((t) => [t, runGate(s, 'review', t).state]))

describe('a review still running: its record tabs wait for it', () => {
  it('waits on every record tab while the reviews write their raw candidates', () => {
    const s = review({ stages: [{ name: 'review-bugs', status: 'running' }], findings: { open: [finding('BUG-1@a', 'unconfirmed'), finding('CDX-1@b', 'unconfirmed')] } } as never)
    expect(unconfirmed(s)).toBe(true)
    expect(states(s)).toEqual({ behaviour: 'waiting', decisions: 'waiting', built: 'waiting' })
  })

  it('opens Decisions once the findings are checked, while the walkthrough still writes', () => {
    const raw = review({ working: working('review', 'doc', 3), findings: { open: [finding('BUG-1@a', 'unconfirmed')] } } as never)
    expect(runGate(raw, 'review', 'decisions').state).toBe('waiting')
    const checked = review({ working: working('review', 'doc', 3), findings: { open: [finding('BUG-1@a', 'valid'), finding('TEST-1@c', 'valid')] } } as never)
    expect(states(checked)).toEqual({ behaviour: 'waiting', decisions: 'open', built: 'waiting' })
    // The reviews themselves still running: nothing to decide yet, even with no candidate written.
    expect(runGate(review({ working: working('review', 'reviews', 1) } as never), 'review', 'decisions').state).toBe('waiting')
  })

  it('carries the run\'s progress for the line, only while it is this command\'s and going', () => {
    const g = runGate(review({ working: working('review', 'doc', 3) } as never), 'review', 'behaviour')
    expect(g).toMatchObject({ state: 'waiting', working: { command: 'review', step: 3 } })
    const other = runGate(review({ working: working('stack-init', 'stack-init', 1) } as never), 'review', 'behaviour')
    expect(other).toMatchObject({ state: 'waiting', working: null })
  })

  it('is open once the run ends, and for any other run (a setup, a test pass, drafting)', () => {
    expect(states(review({ running: [] }))).toEqual({ behaviour: 'open', decisions: 'open', built: 'open' })
    for (const command of ['stack-init', 'test', 'comments', 'discuss'])
      expect(states(review({ running: [{ lock: 'run', command, pid: 1 }], findings: { open: [finding('BUG-1@a', 'unconfirmed')] } } as never)).behaviour).toBe('open')
  })
})

describe('a later round keeps the last one in view', () => {
  it('a follow-up round: every tab keeps its content under the slim line', () => {
    const s = review({ running: [{ lock: 'doc', command: 'followup', pid: 1 }], followup: { rounds: [{ n: 1, at: null, needs: 1 }], points: [], author_pushed: true } } as never)
    for (const t of TABS) expect(runGate(s, 'review', t)).toMatchObject({ state: 'updating', again: 'followup' })
  })

  it('reviewing again after comments went up updates in place; the first review waits', () => {
    const posted = { drafts: [], posted: [{ ids: ['BUG-1'] }], posted_keys: [], to_draft: [], pr_moved: false }
    expect(runGate(review({ comments: posted } as never), 'review', 'behaviour')).toMatchObject({ state: 'updating', again: 'review' })
    expect(runGate(review(), 'review', 'behaviour').state).toBe('waiting')
  })
})

describe('a build: only its unchecked findings wait', () => {
  const build = (over: Record<string, unknown>) => ({ running: [{ lock: 'run', command: 'run', pid: 1 }], findings: { open: [] }, ...over }) as unknown as TaskStatus
  it('waits on the findings the run has not checked, and never on the approved plan, behaviours or evidence', () => {
    const s = build({ working: working('run', 'reviews', 3), findings: { open: [finding('BUG-1@a', 'unconfirmed')] } })
    expect(runGate(s, 'build', 'findings')).toMatchObject({ state: 'waiting', working: { command: 'run' } })
    for (const t of TABS) expect(runGate(s, 'build', t).state).toBe('open')
  })
  it('shows the findings once checked, or when no run holds them (a run that stopped)', () => {
    expect(runGate(build({ findings: { open: [finding('BUG-1@a', 'valid')] } }), 'build', 'findings').state).toBe('open')
    expect(runGate(build({ running: [], findings: { open: [finding('BUG-1@a', 'unconfirmed')] } }), 'build', 'findings').state).toBe('open')
  })
})

describe('a build lists only the findings checked against the code', () => {
  const build = (over: Record<string, unknown>) => ({ running: [{ lock: 'run', command: 'run', pid: 1 }], findings: { open: [] }, ...over }) as unknown as TaskStatus
  const ledger = (decision: string) => ({ loop: { rounds: 1, max: 3, history: [], ledger: [{ key: 'IMP-1@aaa111', round: 1, decision, reason: '', title: 'Orders list skips the last page' }] } })

  it('waits whichever command started the run: Next and Approve go on to it under their own name', () => {
    for (const command of ['next', 'approve']) {
      const s = build({ running: [{ lock: 'run', command, pid: 1 }], working: working('run', 'reviews', 3), findings: { open: [finding('BUG-1@a', 'unconfirmed')] } })
      expect(runGate(s, 'build', 'findings')).toMatchObject({ state: 'waiting', working: { command: 'run' } })
    }
  })

  it('with something checked to show, lists only that, and one line for the candidates still being checked', () => {
    const s = build({ working: working('run', 'autofix', 4), findings: { open: [finding('BUG-1@a', 'unconfirmed'), finding('CDX-2@b', 'valid'), finding('SEC-3@c', 'unconfirmed')] } })
    expect(runGate(s, 'build', 'findings').state).toBe('open')
    expect(buildFindings(s)).toEqual({ open: [finding('CDX-2@b', 'valid')], unchecked: 2, line: REVIEWING_LINE, early: false, carried: [], decided: [] })
    // Only what an earlier round did, from its checked findings: shown, with the line.
    const earlier = build({ working: working('run', 'reviews', 3), findings: { open: [finding('BUG-1@a', 'unconfirmed')] }, run: ledger('applied') })
    expect(runGate(earlier, 'build', 'findings').state).toBe('open')
    expect(buildFindings(earlier)).toMatchObject({ open: [], unchecked: 1, line: REVIEWING_LINE })
    // A ledger of only thrown-out candidates is nothing to show: the tab waits.
    expect(runGate(build({ working: working('run', 'reviews', 3), findings: { open: [finding('BUG-1@a', 'unconfirmed')] }, run: ledger('screened') }), 'build', 'findings').state).toBe('waiting')
  })

  it('says the review is running while its reviews write, before any candidate is in', () => {
    const s = build({ running: [{ lock: 'run', command: 'next', pid: 1 }], stages: [{ name: 'review-security', status: 'running' }], findings: { open: [finding('CDX-2@b', 'valid')] } })
    expect(buildFindings(s)).toEqual({ open: [finding('CDX-2@b', 'valid')], unchecked: 0, line: REVIEWING_LINE, early: false, carried: [], decided: [] })
    expect(buildFindings(build({ working: working('run', 'test', 5), findings: { open: [finding('CDX-2@b', 'valid')] } })).line).toBeNull()
  })

  it('with no run, keeps unchecked candidates out and says so; a merge check\'s findings, never confirmed, are listed', () => {
    const merge = { key: 'merge:MRG-1@d', id: 'MRG-1', severity: 'medium', title: 'The merge drops a guard' }
    const s = build({ running: [], findings: { open: [finding('BUG-1@a', 'unconfirmed'), merge] } })
    expect(buildFindings(s)).toEqual({ open: [merge], unchecked: 1, line: UNCHECKED_LINE, early: false, carried: [], decided: [] })
    expect(buildFindings(build({ running: [], findings: { open: [merge] } })).line).toBeNull()
    expect(UNCHECKED_LINE + REVIEWING_LINE).not.toMatch(/unconfirmed|candidate|confirm-findings/i)
  })

  it('lists the decided ones apart, a fix made never: the record has it, and a failing test that showed it', () => {
    const dropped = { ...finding('BUG-2@b', 'valid'), decided: { choice: 'drop', reason: null } }
    const made = { ...finding('BUG-3@c', 'valid'), decided: { choice: 'fix', reason: null, made: true } }
    const s = build({ running: [], findings: { open: [], decided: [dropped, made] } })
    expect(buildFindings(s).decided).toEqual([dropped])
    expect(findingDecided(made.decided as never)).toBe('Changed in the code')
    expect(findingDecided(dropped.decided as never)).toBe('Won’t fix')
  })
})
