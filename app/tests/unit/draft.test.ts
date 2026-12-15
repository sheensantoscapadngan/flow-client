// The record drafted from a conversation: the engine's proposals as the app shows them, what confirming one sends,
// and the demo's stand-in for the draft pass (src/main/fixtures-draft.ts).
import { describe, expect, it } from 'vitest'
import { proposalDecision, proposalOwn, proposalEvidence, proposalLine, toDraft, type DecisionProposal } from '../../src/shared/draft'
import { fixtureDraft } from '../../src/main/fixtures-draft'
import type { StreamLine } from '../../src/shared/types'

const engine = {
  proposals: [
    { id: 'p1', kind: 'decision', question: 'How long a download link lasts', chosen: 'Links expire after 7 days', why: 'downloads are shared outside the org',
      alternatives: ['Links never expire'], about: ['A2'], settles: 'rules', supersedes: null, quote: 'make them expire after 7 days', turn: 4,
      from: { conversation: 'discuss-s1', turn: 4, quote: 'make them expire after 7 days' } },
    { id: 'p2', kind: 'finding', title: 'Links never expire', detail: 'A forwarded link works for ever.', where: 'share.js', severity: 'huge', quote: 'this is wrong', turn: 2 },
    { id: 'p3', kind: 'evidence', about: 'A2', shows: 'The email says the link expires in 7 days', source: 'mock:mailpit', holds: true, result: 'holds' },
    { kind: 'decision', question: 'No choice' },
    { kind: 'plan', title: 'not a kind the app shows' }
  ],
  from_turn: 4,
  conversation: 'discuss-s1'
}

describe('proposals as the engine answers them', () => {
  const d = toDraft(engine)
  it('keeps decisions, findings and evidence, and drops what is not one', () => {
    expect(d.fromTurn).toBe(4)
    expect(d.conversation).toBe('discuss-s1')
    expect(d.proposals.map((p) => p.kind)).toEqual(['decision', 'finding', 'evidence'])
    expect(d.proposals[0]).toMatchObject({ chosen: 'Links expire after 7 days', settles: 'rules', from: { conversation: 'discuss-s1', turn: 4 } })
    expect(d.proposals[1]).toMatchObject({ severity: 'medium', from: { conversation: null, turn: 2, quote: 'this is wrong' } })
    expect(d.proposals[2]).toMatchObject({ about: ['A2'], result: 'holds' })
  })
  it('reads an empty or broken answer as nothing to propose', () => {
    expect(toDraft({ proposals: [], from_turn: 2 })).toEqual({ proposals: [], fromTurn: 2, conversation: null })
    expect(toDraft(null)).toEqual({ proposals: [], fromTurn: 0, conversation: null })
  })
  it('records a decision with its quote, the conversation it came from, and the behaviours asked about', () => {
    const p = d.proposals[0] as DecisionProposal
    const req = proposalDecision('t', 'discuss', p, { about: ['R1'] })
    expect(req).toMatchObject({ task: 't', question: 'How long a download link lasts', chosen: 'Links expire after 7 days', who: 'user',
      options: ['Links never expire', 'Links expire after 7 days'], about: ['A2', 'R1'], settles: 'rules',
      from: { conversation: 'discuss-s1', turn: 4, quote: 'make them expire after 7 days' } })
    // Settling a conflict: it replaces the decision it settles.
    expect(proposalDecision('t', 'thread:A2', { ...p, from: { conversation: null, turn: null, quote: 'q' } }, { supersedes: 'plan:Q2' }))
      .toMatchObject({ supersedes: 'plan:Q2', from: { conversation: 'thread-A2', turn: null } })
  })
  it('records evidence, and adds a finding as the person\'s own', () => {
    const e = d.proposals[2]
    expect(e.kind === 'evidence' && proposalEvidence('t', e, 'att1')).toEqual({ task: 't', proves: ['A2'], result: 'holds', observed: 'The email says the link expires in 7 days', screenshot: 'att1' })
    const f = d.proposals[1]
    expect(f.kind === 'finding' && proposalOwn(f)).toEqual({ text: 'Links never expire. A forwarded link works for ever.', file: 'share.js', line: null })
    expect(f.kind === 'finding' && proposalOwn({ ...f, where: 'src/share.js:12' })).toMatchObject({ file: 'src/share.js', line: 12 })
    expect(f.kind === 'finding' && proposalOwn({ ...f, where: 'the share page' })).toEqual({ text: 'Links never expire. A forwarded link works for ever.' })
  })
  it('words each suggestion as a question with the thing itself', () => {
    expect(proposalLine(d.proposals[0])).toEqual({ ask: 'Record this decision?', main: 'Links expire after 7 days', because: 'downloads are shared outside the org' })
    expect(proposalLine({ ...(d.proposals[0] as DecisionProposal), supersedes: 'rec:1' }).ask).toBe('Record this instead?')
    expect(proposalLine(d.proposals[2], (id) => (id === 'A2' ? 'A download link stops working after 7 days.' : null)))
      .toEqual({ ask: 'Add as evidence?', main: 'A download link stops working after 7 days holds', because: 'The email says the link expires in 7 days' })
  })
})

describe('the demo draft pass', () => {
  const turn = (text: string): StreamLine => ({ type: 'flow', event: 'turn_start', text })
  const known = { behaviours: [{ id: 'A8', statement: 'A download link stops working after 24 hours.' }, { id: 'A1', statement: 'Admins can export members.' }], decisions: [] }
  it('proposes a decision the person settled, quoting them, and nothing when they only asked', () => {
    const said = "Let's make download links expire after 7 days, because downloads are shared outside the org"
    const d = toDraft(fixtureDraft('build', [turn('How long should links last?'), turn(said)], known, { session: 'discuss' }))
    expect(d.fromTurn).toBe(2)
    expect(d.proposals[0]).toMatchObject({ kind: 'decision', question: 'How long a download link lasts', chosen: 'Links expire after 7 days',
      why: 'downloads are shared outside the org', about: ['A8'], from: { turn: 2, quote: said } })
    expect(toDraft(fixtureDraft('build', [turn('How long should links last?')], known, { session: 'discuss' })).proposals).toEqual([])
  })
  it('changes a proposal from a one-line hint', () => {
    const p = toDraft(fixtureDraft('build', [turn("Let's make download links expire after 7 days, because downloads are shared outside the org")], known, { session: 'discuss' })).proposals[0]
    const longer = toDraft(fixtureDraft('build', [], known, { session: 'discuss', hint: 'make it 30 days', proposal: p })).proposals[0]
    expect(longer).toMatchObject({ chosen: 'Links expire after 30 days', from: { quote: 'make it 30 days', turn: null } })
    const moved = toDraft(fixtureDraft('build', [], known, { session: 'discuss', hint: 'this is about the share link, not downloads', proposal: p })).proposals[0]
    expect(moved).toMatchObject({ why: 'share link are shared outside the org' })
  })
  it('structures words typed into Record a decision, finds what a mock shows, and raises a finding on a review', () => {
    expect(toDraft(fixtureDraft('build', [], known, { session: 'discuss', said: 'Only the admin who asked gets the export email, because others did not ask' })).proposals[0])
      .toMatchObject({ kind: 'decision', chosen: 'Only the admin who asked gets the export email', why: 'others did not ask', about: ['A1'] })
    expect(toDraft(fixtureDraft('build', [], known, { session: 'discuss', item: { observed: 'It sent an email: your download link works for 24 hours', source: 'mock:mailpit' } })).proposals[0])
      .toMatchObject({ kind: 'evidence', about: ['A8'], result: 'holds', source: 'mock:mailpit' })
    expect(toDraft(fixtureDraft('review', [turn('The average is wrong for an empty list.')], known, { session: 'discuss' })).proposals[0])
      .toMatchObject({ kind: 'finding', title: 'The average is wrong for an empty list', severity: 'medium' })
  })
})
