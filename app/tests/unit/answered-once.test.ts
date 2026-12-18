// Answered once in the app (design.md "Answered once"): a draft that adds to a decision says what was decided, a
// conflict the person settled without a new decision says so once and is no longer one to settle, and an open plan
// question the card already answered reads as answered. Invented demo data only.
import { describe, expect, it } from 'vitest'
import { decidedLine, toDraft } from '../../src/shared/draft'
import { answeredAlreadyLine, answeredLine, decisionsModel, keptLine, settleConflictRequest, toRecord } from '../../src/shared/record'

describe('drafts', () => {
  it('carries what was decided beside a proposal that adds to it, and says it in a line', () => {
    const d = toDraft({ from_turn: 3, conversation: 'chat-s1', proposals: [
      { id: '3-p1', kind: 'decision', question: 'Who may download an export?', chosen: 'Admins and shop owners may download exports',
        quote: 'owners too', turn: 3, decided: { id: 'rec:1', answer: 'Only admins can download exports', question: 'Who can download?' } },
      { id: '3-p2', kind: 'finding', title: 'Exports skip archived members', quote: 'archived ones are missing', turn: 3 }
    ] })
    expect(d.proposals.map((p) => ('decided' in p ? p.decided : undefined))).toEqual(['Only admins can download exports', undefined])
    expect(decidedLine('Only admins can download exports')).toBe('You decided this already: Only admins can download exports.')
  })
})

describe('conflicts', () => {
  const record = (kept: unknown[]) => toRecord({
    behaviours: [], evidence: [],
    decisions: [
      { id: 'rec:1', question: 'Empty export?', chosen: 'A file with only the header row', status: 'current', source: 'recorded', at: '2026-12-01T10:00:00' },
      { id: 'rec:2', question: 'Empty export?', chosen: 'An error that says nobody is there', status: 'current', source: 'recorded', at: '2026-12-02T10:00:00',
        conflicts: [], kept_conflicts: kept }
    ]
  })!

  it('a conflict kept both is no conflict to settle, and the decision says it once', () => {
    const r = record([{ with: 'rec:1', how: 'both', winner: null, at: '2026-12-03T10:00:00' }])
    const e = decisionsModel(r).current.find((x) => x.d.id === 'rec:2')!
    expect(e.conflicts).toEqual([])
    expect(e.kept.map((k) => keptLine(k, e.d))).toEqual(['You kept both: this and ‘A file with only the header row’ stand together.'])
  })

  it('says which side won', () => {
    const r = record([{ with: 'rec:1', how: 'wins', winner: 'rec:2', at: null }])
    const e = decisionsModel(r).current.find((x) => x.d.id === 'rec:2')!
    expect(keptLine(e.kept[0], e.d)).toBe('You chose this over ‘A file with only the header row’.')
  })

  it('asks the engine to keep both through the decisions route', () => {
    const d = record([]).decisions.find((x) => x.id === 'rec:2')!
    expect(settleConflictRequest('members-csv', d, 'rec:1', 'both').settle_conflict).toEqual({ decision: 'rec:2', with: 'rec:1', how: 'both' })
    expect(settleConflictRequest('members-csv', d, 'rec:1', 'wins').settle_conflict).toEqual({ decision: 'rec:2', with: 'rec:1', how: 'wins', winner: 'rec:2' })
  })
})

describe('plan questions', () => {
  it('an answered one reads as answered, with the answer and where it was decided', () => {
    expect(answeredLine({ question: 'How long are exports kept?', answer: '30 days', answered_by: { id: 'rec:3', kind: 'decision', question: 'Export lifetime', answer: '30 days' } }))
      .toBe('Answered already: how long are exports kept? 30 days (you decided it on this change).')
    expect(answeredLine({ question: 'CSV or JSON', answer: 'CSV', answered_by: { id: 'rec:4', kind: 'risk', question: 'Risk: …', answer: 'CSV' } }))
      .toBe('Answered already: CSV or JSON? CSV (you answered it on a risk).')
  })

  it('one alike an answer offers it', () => {
    expect(answeredAlreadyLine({ id: 'rec:3', kind: 'decision', question: 'Export lifetime', answer: '30 days' })).toBe('You answered this already: 30 days.')
  })
})
