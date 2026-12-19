// Who decided (design.md section 19): the record's `who` read as the person, a reviewer, Flow, the person picking
// Flow's recommendation, or not known, never a guess that it was the person.
import { describe, expect, it } from 'vitest'
import { deriveRecord, toDecision, toWho, whoLabel, WHO_LABEL } from '../../src/shared/record'
import type { TaskStatus } from '../../src/shared/types'

describe('who decided', () => {
  it('reads each value the engine writes', () => {
    expect(toWho('user', 'plan')).toBe('user')
    expect(toWho('reviewer', 'followup')).toBe('reviewer')
    // Answers to the plan review are the person's, though the engine stamps them `reviewer`.
    expect(toWho('reviewer', 'plan_review')).toBe('user')
    expect(toWho('claude', 'walkthrough')).toBe('claude')
    // The person picked Flow's recommendation (lib/flowrecord.py): theirs, said so.
    expect(toWho('claude-recommended', 'plan')).toBe('claude-recommended')
    // Evidence says Flow as `flow`; read the same where a decision does.
    expect(toWho('flow', null)).toBe('claude')
    expect(toWho(' User ', null)).toBe('user')
  })

  it('goes by where it came from when the record does not say', () => {
    expect(toWho(null, 'plan')).toBe('user')
    expect(toWho('', 'discuss')).toBe('user')
    expect(toWho(undefined, 'recorded')).toBe('user')
    // The person's own answers on findings are theirs, not a reviewer's.
    expect(toWho(null, 'triage')).toBe('user')
    expect(toWho(null, 'plan_review')).toBe('user')
    expect(toWho(null, 'followup')).toBe('reviewer')
    expect(toWho(null, 'review_fix_loop')).toBe('claude')
    expect(toWho(null, 'deviation')).toBe('claude')
    expect(toWho(null, 'walkthrough')).toBe('claude')
  })

  it('is unknown, never "You", when neither says', () => {
    expect(toWho(null, null)).toBe('unknown')
    expect(toWho('', 'somewhere-new')).toBe('unknown')
    expect(toWho('a-bot', 'plan')).toBe('unknown')
    expect(toWho('unknown', null)).toBe('unknown')
    expect(toDecision({ id: 'x', question: 'Pick one?', chosen: 'a' })).toMatchObject({ who: 'unknown' })
    expect(WHO_LABEL.unknown).not.toBe(WHO_LABEL.user)
  })

  it('labels picking Flow’s recommendation as the person’s', () => {
    expect(WHO_LABEL['claude-recommended']).toBe('You, as Flow recommended')
    expect(WHO_LABEL.user).toBe('You')
    expect(WHO_LABEL.claude).toBe('Flow')
  })

  it('reads the status the same way when there is no record', () => {
    const s = {
      task: { kind: 'build' },
      plan: { open_decisions: [
        { id: 'Q1', question: 'How long should a link last?', recommended: '24 hours', answer: '24 hours' },
        { id: 'Q2', question: 'Where does the button go?', recommended: 'Beside Invite', answer: 'In the menu' }
      ] },
      decisions: [
        { subject: 'plan:Q1', source: 'plan', question: 'How long should a link last?', answer: '24 hours', reason: '', ref: null, status: 'current' },
        { subject: 'plan:Q2', source: 'plan', question: 'Where does the button go?', answer: 'In the menu', reason: '', ref: null, status: 'current' },
        { subject: 'BUG-1', source: 'triage', question: '', answer: 'comment', reason: '', ref: null, status: 'current' },
        { subject: 'loop:1', source: 'review_fix_loop', question: 'Retry the upload', answer: 'deferred', reason: '', ref: null, status: 'current' },
        { subject: 'other:1', source: 'somewhere-new', question: 'Something', answer: 'yes', reason: '', ref: null, status: 'current' }
      ]
    } as unknown as TaskStatus
    const who = Object.fromEntries(deriveRecord(s).decisions.map((d) => [d.id, d.who]))
    expect(who).toEqual({ 'plan:Q1': 'claude-recommended', 'plan:Q2': 'user', 'BUG-1': 'user', 'loop:1': 'claude', 'other:1': 'unknown' })
  })
})

describe('who chose it, as a row says it', () => {
  it('says the PR author for a choice a review’s walkthrough inferred, Flow’s own words otherwise', () => {
    expect(whoLabel({ who: 'claude', chosenBy: 'author' })).toBe('The author')
    expect(whoLabel({ who: 'claude' })).toBe('Flow')
    expect(whoLabel({ who: 'claude-recommended' })).toBe('You, as Flow recommended')
  })
})
