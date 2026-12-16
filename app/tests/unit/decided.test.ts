import { describe, expect, it } from 'vitest'
import { followedWhy, outcomeOf, outcomeTitle, restates, rowReason } from '@shared/decided'
import { wasLine, type FollowedView, type RecDecision } from '@shared/record'

const decision = (over: Partial<RecDecision> = {}): RecDecision => ({
  id: 'D1', title: 'How long does a link last?', question: null, options: [], chosen: '1 day', recommended: null, why: '',
  who: 'user', at: '2026-12-10T10:00:00Z', from: null, about: [], supersedes: null, superseded_by: null, conflicts: [], conflictsWith: [], source: 'plan', card: null,
  ...over
}) as RecDecision

// The rows of issue #11: a finding dropped in the discussion after the review-fix loop left it for later.
const silent = 'Silent switch to the active project is accepted: the linked page is gone everywhere and Applications only works in the active project; no handoff screen.'
const dropped = decision({ id: 'R1-IMP-1', title: silent, chosen: 'drop', why: silent, source: 'discuss' })
const deferred = decision({ id: 'R1-IMP-1#1', title: silent, chosen: 'deferred', why: 'needs a product call', source: 'review_fix_loop', superseded_by: 'R1-IMP-1' })

describe('a decided row says what happens, once', () => {
  it('says what each answer on a finding does, not the engine’s one word', () => {
    const label = (source: string, chosen: string, over: Partial<RecDecision> = {}, kind?: 'build' | 'review') =>
      outcomeOf(decision({ source, chosen, ...over }), kind)?.label ?? null
    expect(label('discuss', 'drop')).toBe('Won’t fix')
    expect(label('discuss', 'change')).toBe('Changed in the code')
    expect(label('discuss', 'change', { pending: true })).toBe('Not changed yet')
    expect(label('discuss', 'note')).toBe('Noted, no change')
    // `flow decide … defer` keeps a note for later work.
    expect(label('discuss', 'note', { title: 'deferred to later work: A slow export' })).toBe('Left for later')
    // On someone else's PR, dropping a point is not raising it.
    expect(label('discuss', 'drop', {}, 'review')).toBe('Not raising it')
    expect(label('triage', 'comment')).toBe('Will comment')
    expect(label('triage', 'Ask the author')).toBe('Will ask the author')
    expect(label('triage', 'Drop')).toBe('Not raising it')
    expect(label('review_fix_loop', 'deferred')).toBe('Left for later')
    expect(label('review_fix_loop', 'rejected')).toBe('Won’t fix')
    expect(label('review_fix_loop', 'out_of_scope')).toBe('Out of scope')
    expect(label('plan_review', 'kept')).toBe('Plan kept')
    expect(label('deviation', 'deviated')).toBe('Built differently from the plan')
    expect(label('followup', 'pushed-back')).toBe('Author disagreed')
    expect(outcomeOf(decision({ source: 'discuss', chosen: 'change' }))?.tone).toBe('ready')
  })

  it('leaves an answer that already says it as it is', () => {
    expect(outcomeOf(decision({ source: 'plan', chosen: 'drop' }))).toBeNull()
    // A plan question answered in the discussion: its answer is the words.
    expect(outcomeOf(decision({ source: 'discuss', chosen: 'half even' }))).toBeNull()
    expect(outcomeOf(decision({ source: 'discuss', chosen: null }))).toBeNull()
    expect(outcomeOf(decision({ source: null, chosen: 'drop' }))).toBeNull()
  })

  it('takes off the words `flow decide` put before a title, which the chip says', () => {
    expect(outcomeTitle({ title: 'not worth acting on: a slow export' })).toBe('A slow export')
    expect(outcomeTitle({ title: 'Noted: the old wording stays' })).toBe('The old wording stays')
    expect(outcomeTitle({ title: 'Show a toast when an old link falls back' })).toBe('Show a toast when an old link falls back')
  })

  it('leaves out a reason that only says the title again', () => {
    expect(rowReason(dropped)).toBe('')
    expect(restates(silent.replace(/\.$/, ''), silent)).toBe(true)
    // A part of the title, or nearly all its words.
    expect(restates('the linked page is gone everywhere', silent)).toBe(true)
    expect(restates('Not worth acting on: no handoff screen', silent)).toBe(true)
    expect(restates('Silent switch to the active project is accepted: the linked page is gone everywhere and Applications only works in the active project, with no handoff screen', silent)).toBe(true)
    // A reason of its own shows.
    const change = decision({ source: 'discuss', chosen: 'change', title: 'Show a notice when an old link falls back to the dashboard', why: 'openOldLink calls showNotice before it returns the dashboard.' })
    expect(rowReason(change)).toBe(change.why)
    expect(rowReason(decision({ title: 'How long should a download link last?', why: 'member lists hold personal data' }))).toBe('member lists hold personal data')
    expect(restates('', silent)).toBe(false)
    expect(restates('no', 'nothing changes')).toBe(false)
  })

  it('says what a finding’s answer replaced without saying its reason again', () => {
    expect(wasLine(deferred, dropped)).toBe('Before: Left for later')
    const change = decision({ ...dropped, chosen: 'change', why: 'Removed the handoff screen in the router.' })
    expect(wasLine(deferred, change)).toBe('Before: Left for later')
    // A plan answer keeps its "changed because", unless the reason only says the title again.
    const was = decision({ chosen: '7 days', superseded_by: 'D1' })
    expect(wasLine(was, decision({ chosen: '24 hours', why: 'member lists hold personal data' }))).toBe('Was 7 days, changed because member lists hold personal data')
    expect(wasLine(was, decision({ chosen: '24 hours', why: 'How long does a link last' }))).toBe('Was 7 days')
  })

  it('says nothing under “Not seen yet” when nothing names what to look for', () => {
    const f = (over: Partial<FollowedView>): FollowedView => ({ state: 'unseen', why: 'Nothing says yet what you would see if this is followed.', codeOnly: false, instead: null, expect: [], failed: null, tests: [], ...over })
    expect(followedWhy(f({}))).toBeNull()
    expect(followedWhy(f({ codeOnly: true, why: 'Only checked in the code, not seen running.' }))).toBe('Only checked in the code, not seen running.')
    expect(followedWhy(f({ why: 'No test has opened a link after 24 hours yet.', expect: [{ id: 'E1', what: 'x', via: 'test', state: 'unseen', refs: [], seen: 'unseen', shownBy: [], codeOnly: false } as never] }))).toBe('No test has opened a link after 24 hours yet.')
    expect(followedWhy(f({ state: 'stale', why: 'The code changed after the test saw it.' }))).toBe('The code changed after the test saw it.')
  })
})
