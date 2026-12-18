// Who decided (design.md section 19): the record's `who` read as the person, a reviewer, Flow, the person picking
// Flow's recommendation, or not known, never a guess that it was the person; and the Decisions tab's decided list
// grouped by it, Flow's own first.
import { describe, expect, it } from 'vitest'
import { codeChoicesLine } from '../../src/shared/built'
import { decidedBy, decidedGroups, deriveRecord, toDecision, toWho, WHO_LABEL, type Who } from '../../src/shared/record'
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

describe('the decided list, grouped by who decided', () => {
  const e = (id: string, who: Who) => ({ d: { id, who } })

  it('puts Flow’s first, then yours (picking its recommendation included), then reviewers’, then any not known', () => {
    const groups = decidedGroups([e('a', 'user'), e('b', 'unknown'), e('c', 'reviewer'), e('d', 'claude'), e('f', 'claude-recommended'), e('g', 'claude')])
    expect(groups.map((g) => [g.label, g.entries.map((x) => x.d.id)])).toEqual([
      ['Flow decided', ['d', 'g']],
      ['You decided', ['a', 'f']],
      ['Reviewers', ['c']],
      ['Who decided isn’t recorded', ['b']]
    ])
  })

  it('leaves out an empty group, and keeps the order given within each', () => {
    expect(decidedGroups([e('b', 'user'), e('a', 'claude-recommended')]).map((g) => [g.by, g.entries.map((x) => x.d.id)])).toEqual([['user', ['b', 'a']]])
    expect(decidedGroups([])).toEqual([])
  })

  it('files each who in one group', () => {
    expect((['user', 'claude-recommended', 'claude', 'reviewer', 'unknown'] as Who[]).map(decidedBy)).toEqual(['user', 'user', 'claude', 'reviewer', 'unknown'])
  })
})

describe('the line pointing to How it’s built', () => {
  it('says how many of the choices about the code Flow made', () => {
    expect(codeChoicesLine(4, 3)).toBe('Flow made 3 of the 4 choices about the code, which change nothing people see. They are on')
    expect(codeChoicesLine(4, 4)).toBe('Flow made all 4 choices about the code, which change nothing people see. They are on')
    expect(codeChoicesLine(2, 2)).toBe('Flow made both choices about the code, which change nothing people see. They are on')
    expect(codeChoicesLine(1, 1)).toBe('Flow made the one choice about the code, which changes nothing people see. It is on')
    expect(codeChoicesLine(3, 0)).toBe('Flow made none of the 3 choices about the code, which change nothing people see. They are on')
    expect(codeChoicesLine(1, 0)).toBe('Flow didn’t make the one choice about the code, which changes nothing people see. It is on')
  })
})
