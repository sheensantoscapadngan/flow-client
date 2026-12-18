// Fix it with Flow (design.md section 13): which of a card's stops offer it. Only a stop whose cause is Flow's own
// running (the app didn't start, reviews that didn't finish, a command that stopped on an error or because a sign-in
// ended); never one the person decides, never while Flow works, never on a command that was only interrupted.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { nextView, reviewNextView } from '@shared/stages'
import { reviewView } from '@shared/review'
import type { NeedsYou, TaskStatus } from '@shared/types'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))
const review = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'review', 'status', `${name}.json`), 'utf8'))

const NOT_STARTED: NeedsYou = { code: 'app_not_started', title: "It didn't start", action: 'test', action_label: 'Retry', blocks: true,
  cause: "web can't find date-fns, even after a rebuild" }
const REVIEWS_FAILED: NeedsYou = { code: 'review_failed', title: 'x', action: 'run',
  reviews: [{ lane: 'review-security', name: 'security review', line: 'API error', log: '/home/tester/work/acme-42/logs/review-security.log' }] }
const holding = (stop: NeedsYou): TaskStatus => {
  const s = status('6-ready-to-test')
  return { ...s, needs_you: [stop], next: { ...(s.next ?? { action: 'test', why: '' }), state: 'needs_you' } } as TaskStatus
}
const stopped = (st: Record<string, unknown>): TaskStatus => {
  const s = status('4-building')
  return { ...s, running: [], next: { action: 'run', why: '', state: 'stopped', stopped: st } } as unknown as TaskStatus
}

describe('Fix it with Flow', () => {
  it("is offered beside Try again when the app didn't start, and its Try again is the stop's own", () => {
    const v = nextView(holding(NOT_STARTED))
    expect(v.primary).toEqual({ kind: 'action', label: 'Try again', action: 'test' })
    expect(v.fix).toEqual({ code: 'app_not_started', title: "the app didn't start", retry: { kind: 'action', label: 'Try again', action: 'test' } })
  })

  it("is offered when reviews didn't finish, naming them, beside Try again and Show details", () => {
    const v = nextView(holding(REVIEWS_FAILED))
    expect(v.secondary).toEqual({ kind: 'details', label: 'Show details' })
    expect(v.fix).toMatchObject({ code: 'review_failed', title: "the security review didn't finish", retry: { action: 'run' } })
  })

  it('is offered when a command stopped on an error, or because a sign-in ended, but not when it was only interrupted', () => {
    const failed = nextView(stopped({ command: 'finish', why: 'failed', error: 'npm ERR! missing script: lint', action: 'finish' }))
    expect(failed.fix).toEqual({ code: 'failed', title: 'final checks stopped', retry: { kind: 'action', label: 'Try again', action: 'finish' } })
    // Beside Ask Flow, which stays.
    expect(failed.secondary).toMatchObject({ kind: 'tab', label: 'Ask Flow' })
    const signin = nextView(stopped({ command: 'run', why: 'signin_expired', tool: 'claude', error: null, action: 'run' }))
    expect(signin.fix).toEqual({ code: 'signin_expired', title: "Claude's sign-in expired", retry: { kind: 'action', label: 'Carry on', action: 'run' } })
    expect(nextView(stopped({ command: 'run', why: 'interrupted', error: null, action: 'run' })).fix).toBeUndefined()
  })

  it('is never offered on a stop the person decides, nor while nothing stopped', () => {
    const decides: NeedsYou[] = [
      { code: 'open_decisions', title: 'Questions', action: 'plan' },
      { code: 'high_findings', title: 'Findings', action: 'discuss', keys: ['k1'] },
      { code: 'plan_invalid', title: 'Plan', action: 'plan' },
      { code: 'decision_conflict', title: 'Conflict', action: 'discuss' },
      { code: 'test_needs_you', title: 'Your step', action: 'test', scenarios: ['T1'] },
      { code: 'verify_failed', title: 'Final checks failed', action: 'finish' },
      { code: 'added_test_failed', title: 'A case fails', action: 'discuss' },
      { code: 'merges_unchecked', title: 'Merge', action: 'merge-check' },
      { code: 'something_new', title: 'A stop the app has no words for', action: 'discuss' }
    ]
    for (const stop of decides) expect(nextView(holding(stop)).fix, stop.code).toBeUndefined()
    // No way to run it yet is set up by its own button, as a note.
    expect(nextView(holding({ code: 'no_stack', title: "Flow can't run this yet", action: 'stack_init', blocks: false })).fix).toBeUndefined()
    for (const name of ['1-planning-open-decision', '2-plan-ready', '4-building', '5-needs-you', '6-ready-to-test', '7-finished'])
      expect(nextView(status(name)).fix, name).toBeUndefined()
  })

  it("follows the stop the panel says: a decision first means the panel is about the decision", () => {
    const s = holding(NOT_STARTED)
    const first = { ...s, needs_you: [{ code: 'open_decisions', title: 'Questions', action: 'plan' }, NOT_STARTED] } as TaskStatus
    expect(nextView(first).fix).toBeUndefined()
  })

  it('is offered on a review whose reviews did not finish, or whose command stopped on an error', () => {
    const s = { ...review('3-triage'), needs_you: [{ ...REVIEWS_FAILED, action: 'review' }] }
    expect(reviewNextView(s, reviewView(s)).fix).toMatchObject({ code: 'review_failed', retry: { kind: 'action', label: 'Try again', action: 'review' } })
    const r = review('1-reviewing')
    const halted = { ...r, running: [], next: { action: 'review', why: '', state: 'stopped', stopped: { command: 'review', why: 'failed', error: 'gh: not found', action: 'review' } } } as TaskStatus
    expect(reviewNextView(halted, reviewView(halted)).fix).toMatchObject({ code: 'failed', title: 'reviewing stopped' })
    // A review whose app didn't start keeps its code-only results: a note, not a stop that holds it, so nothing to fix here.
    const note = { ...review('5-comments'), needs_you: [{ ...NOT_STARTED, blocks: false }] }
    expect(reviewNextView(note, reviewView(note)).fix).toBeUndefined()
  })
})
