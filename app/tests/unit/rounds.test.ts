// Reviews as the back-and-forth they are (design.md section 29): each comment one conversation across rounds, the
// round line, what the Next panel says once the author pushed, the replies the round's Post sends, View changes'
// "since", and the build card's own threads. On the two-round demo (src/main/fixtures-rounds.ts) laid over the captured
// stand-in review.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { reviewPrimary, reviewView } from '@shared/review'
import { reviewNextView as nextReview } from '@shared/stages'
import { cardRecord, decisionsModel } from '@shared/record'
import { decisionReadItem, readState } from '@shared/readmarks'
import { toAddress } from '@shared/address'
import {
  addressConversation, commitLine, currentRound, pointState, replyToPost, reviewConversations, reviewerRound,
  reviewerSince, reviewSince, roundLine, sinceLine, stateCounts, toRepliesPosted
} from '@shared/rounds'
import type { FollowupPoint, TaskStatus } from '@shared/types'
import { findingsModel } from '@shared/findings'
import { DemoRounds, ROUND_FINDING_KEY, ROUND_REVIEWED } from '../../src/main/fixtures-rounds'

const snap = (n: string): TaskStatus =>
  JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'review', 'status', `${n}.json`), 'utf8'))
/** The demo card before Review what changed (`after` false) and after it, with priya as the PR's author. */
const demo = (after: boolean, rounds = new DemoRounds()) => {
  const s = snap(after ? '8-followup' : '7-author-pushed')
  s.pr = { ...s.pr!, author: 'priya' } as TaskStatus['pr']
  return rounds.over(s, after, 21)
}
const point = (over: Partial<FollowupPoint> = {}): FollowupPoint =>
  ({ id: 'P1', body: 'x', file: 'a.js', line: 1, raised: 0, status: 'open', history: [], thread_url: null, link: null, ...over }) as FollowupPoint

describe('where a comment stands', () => {
  it('puts what no round has read first, then the latest verdict, then GitHub', () => {
    const thread = (o: Partial<NonNullable<FollowupPoint['thread']>>) => ({ resolved: false, outdated: false, comments: [], new: 0, ...o })
    expect(pointState(point({ thread: thread({ new: 1 }) }), false)).toBe('new')
    expect(pointState(point({ thread: thread({ outdated: true }) }), true)).toBe('new')
    expect(pointState(point({ status: 'addressed', thread: thread({ outdated: true }) }), true)).toBe('fixed')
    expect(pointState(point({ status: 'pushed-back' }), false)).toBe('answered')
    expect(pointState(point({ thread: thread({ resolved: true }) }), false)).toBe('fixed')
    expect(pointState(point({ status: 'partly' }), false)).toBe('open')
    expect(pointState(point(), false)).toBe('open')
  })
})

describe('a review in its second round', () => {
  it('before Review what changed: what GitHub says, and the one action', () => {
    const s = demo(false)
    const v = reviewView(s)
    expect(v.stage).toBe('round')
    expect(currentRound(v)).toBe(1)
    const list = reviewConversations(v)
    expect(list.map((c) => [c.id, c.state])).toEqual([['BUG-1', 'new'], ['CDX-1', 'new'], ['IMP-1', 'open']])
    // priya's reply joins the thread, marked as not read yet.
    expect(list[0].turns.map((t) => [t.name, t.kind, t.fresh ?? false])).toEqual([['You', 'said', false], ['priya', 'said', true]])
    expect(roundLine(v, list)).toBe('Round 1 · you: 3 comments · priya: 2 new, 1 open')
    expect(sinceLine(v)).toBe('priya pushed 2 new commits since your review: 1 of your 3 comments looks addressed.')
    expect(reviewPrimary(s, v)).toMatchObject({ label: 'Review what changed', action: 'followup' })
    expect(nextReview(s, v, {})).toMatchObject({ says: sinceLine(v), primary: { label: 'Review what changed' } })
    expect(reviewSince(v)).toEqual({ label: 'Since your last review', since: ROUND_REVIEWED, commits: 2 })
  })

  it('after it: each comment one conversation, its state, and the reply Claude drafted', () => {
    const s = demo(true)
    const v = reviewView(s)
    const list = reviewConversations(v)
    expect(currentRound(v)).toBe(2)
    // Only your threads with the author: the round's new finding is on Findings, in round 2.
    expect(list.map((c) => [c.id, c.state])).toEqual([['BUG-1', 'fixed'], ['CDX-1', 'answered'], ['IMP-1', 'open']])
    const bug = list[0]
    expect(bug.turns.map((t) => [t.name, t.kind, t.round])).toEqual([['You', 'said', 1], ['priya', 'said', 2], ['priya', 'changed', 2]])
    expect(commitLine(bug.turns[2].commits![0])).toBe('9c1e2a7 Return 0 for an empty list and show a dash')
    expect(bug.draft).toEqual({ text: 'Thanks, the dash reads well.', resolve: true })
    expect(list[1].draft?.resolve).toBe(false)
    expect(stateCounts(list)).toEqual({ fixed: 1, answered: 1, open: 1, new: 0 })
    expect(roundLine(v, list)).toBe('Round 2 · you: 3 comments · priya: 1 fixed, 1 answered, 1 open')
    // Replies to look at: the stage holds until each is posted or let be, and its button leads to them.
    expect(v.stage).toBe('round')
    expect(reviewPrimary(s, v)).toMatchObject({ kind: 'tab', label: 'Read them', tab: 'comments' })
    expect(reviewSince(v)).toEqual({ label: 'Since your last review', since: ROUND_REVIEWED, commits: 2 })
  })

  it('posts one reply at a time: as drafted, as changed, or none (let be); nothing for a thread with no draft', () => {
    const list = reviewConversations(reviewView(demo(true)))
    const [bug, cdx, imp] = list
    expect(replyToPost(bug, bug.draft!.text)).toEqual({ id: 'BUG-1', text: 'Thanks, the dash reads well.', resolve: true })
    expect(replyToPost(cdx, '  Thanks, makes sense.  ')).toEqual({ id: 'CDX-1', text: 'Thanks, makes sense.', resolve: false })
    expect(replyToPost(imp, null)).toEqual({ id: 'IMP-1', text: '', resolve: false })
    expect(replyToPost(cdx, '   ')).toBeNull()
    expect(replyToPost({ ...bug, draft: null }, 'Hi')).toBeNull()
  })

  it('once posted, your replies are turns of round 2 and the round waits on the author', () => {
    const rounds = new DemoRounds()
    globalThis.__flowRoundPosts = []
    rounds.postReplies([{ id: 'BUG-1', text: 'Thanks, the dash reads well.', resolve: true }, { id: 'CDX-1', text: 'Thanks.', resolve: false }, { id: 'IMP-1', text: '', resolve: false }])
    expect(globalThis.__flowRoundPosts).toHaveLength(1)
    const s = demo(true, rounds)
    const v = reviewView(s)
    const list = reviewConversations(v)
    expect(list[0].turns.at(-1)).toMatchObject({ you: true, round: 2, text: 'Thanks, the dash reads well.' })
    expect(list.every((c) => !c.draft)).toBe(true)
    // Each thread says what became of its reply: posted with its link, or let be.
    expect(list.map((c) => c.answered)).toEqual([
      { text: 'Thanks, the dash reads well.', url: expect.stringContaining('github.com'), resolved: true },
      { text: 'Thanks.', url: expect.stringContaining('github.com'), resolved: false },
      { text: '', url: null, resolved: false }])
    // The round's own finding is not decided yet: still the person's turn, never "waiting" over it.
    expect(v.stage).toBe('triage')
    expect(nextReview(s, v, {})).toMatchObject({ says: '1 new finding since you posted.', primary: { label: 'Go through them', tab: 'decisions' } })
    rounds.decide(ROUND_FINDING_KEY, 'drop')
    expect(reviewView(demo(true, rounds)).stage).toBe('waiting_on_author')
  })

  it('the round’s new finding is a whole row of Findings in round 2, decided as any other', () => {
    const rounds = new DemoRounds()
    const v = reviewView(demo(true, rounds))
    const m = findingsModel({ v })
    const row = m.rows.find((r) => r.key === ROUND_FINDING_KEY)!
    expect(row).toMatchObject({ round: 2, state: 'open', source: 'found', likelihood: 'everyday' })
    expect(row.what).toContain('hovering a legend item')
    expect(row.who).toContain('dark mode')
    expect(row.finding?.fix).toContain('theme’s text colour')
    expect(m.tally.left).toBe(1)
    // With replies drafted and a finding to decide, the finding comes first; the replies are a click away.
    expect(nextReview(demo(true, rounds), v, { findings: m.tally })).toMatchObject({
      says: 'Round 2 is read: 1 fixed, 1 answered, 1 still open. 1 new finding to go through, then 3 drafted replies to look at.',
      primary: { label: 'Go through them', tab: 'decisions' }, secondary: { label: 'Read them', tab: 'comments' } })
    rounds.decide(ROUND_FINDING_KEY, 'comment', 'Could the hovered item use the theme’s text colour?')
    const after = reviewView(demo(true, rounds))
    const kept = findingsModel({ v: after }).rows.find((r) => r.key === ROUND_FINDING_KEY)!
    expect(kept).toMatchObject({ state: 'comment', draftId: 'D1', comment: { drafted: true, posted: false } })
    expect(after.stage).toBe('round')
    expect(reviewPrimary(demo(true, rounds), after)).toMatchObject({ kind: 'tab', label: 'Read them', tab: 'comments' })
    expect(nextReview(demo(true, rounds), after, {})).toMatchObject({
      says: 'Round 2 is read: 1 fixed, 1 answered, 1 still open. 3 drafted replies and 1 new comment to look at.', secondary: null })
  })

  it('reads what the engine posted', () => {
    expect(toRepliesPosted({ posted: [{ id: 'BUG-1', url: 'u', resolved: true }, { id: 3 }], failed: { id: 'CDX-1' } }))
      .toEqual({ posted: [{ id: 'BUG-1', url: 'u', resolved: true }], failed: { id: 'CDX-1', error: 'GitHub did not take it.' } })
    expect(toRepliesPosted(null)).toEqual({ posted: [], failed: null })
  })
})

describe('read marks across rounds', () => {
  it('keeps the mark on what did not change and takes it off what round 2 changed', () => {
    const rounds = new DemoRounds()
    const items = (after: boolean) => {
      const r = cardRecord({ ...demo(after, rounds), record: rounds.record(after) } as TaskStatus)
      return decisionsModel(r).current.filter((e) => e.d.source === 'discuss').map((e) => decisionReadItem(e.d, r))
    }
    const first = items(false)
    expect(first.map((i) => i.key)).toEqual(['d:discuss:D8', 'd:discuss:D9'])
    const marks = Object.fromEntries(first.map((i) => [i.key, i.hash]))
    expect(items(true).map((i) => readState(marks, i))).toEqual(['read', 'changed'])
  })
})

describe('View changes since a review', () => {
  it('offers the latest review behind the head, by who left it', () => {
    const reviews = [{ login: 'sam', commit: 'aaaaaaa', submitted: '2026-12-12' }, { login: 'lee', commit: 'bbbbbbb', submitted: '2026-12-13' }, { login: 'kim' }]
    expect(reviewerSince(reviews, 'ccccccc')).toEqual({ label: 'Since lee’s review', since: 'bbbbbbb', commits: null })
    // A review on the head itself has nothing since.
    expect(reviewerSince(reviews, 'bbbbbbbbbb')).toEqual({ label: 'Since sam’s review', since: 'aaaaaaa', commits: null })
    expect(reviewerSince([{ login: 'kim' }], 'ccc')).toBeNull()
  })
  it('has nothing before the author pushed after your review', () => {
    expect(reviewSince(reviewView(snap('6-waiting')))).toBeNull()
  })
})

describe('your own PR, thread by thread', () => {
  const view = (comments: { author: string; body: string }[]) => toAddress({ pr: { number: 42, url: 'u' }, threads: [{ key: 'K', id: 'K', url: 'u', path: 'a.ts', line: 3, outdated: false,
    diff_hunk: '', comments: comments.map((c, i) => ({ ...c, url: `u${i}`, created: '' })), proposal: null, decision: null, reply: null, posted: false }],
  answered: [], waiting: [], problems: [], held: null, push: null, preparing: false })
  it('numbers the reviewer\'s rounds and says when they came back after your reply', () => {
    const t = view([{ author: 'lead', body: 'Why?' }, { author: 'me', body: 'Because.' }, { author: 'lead', body: 'Say so in the description.' }]).threads[0]
    const c = addressConversation(t, 'me')
    expect(c.turns.map((x) => [x.name, x.round, x.fresh ?? false])).toEqual([['lead', 1, false], ['You', 1, false], ['lead', 2, true]])
    expect(c.state).toBe('new')
    expect(reviewerRound(c)).toBe('Round 2')
  })
  it('a thread still on its first round, or answered by you last', () => {
    expect(reviewerRound(addressConversation(view([{ author: 'lead', body: 'Why?' }]).threads[0], 'me'))).toBeNull()
    expect(addressConversation(view([{ author: 'lead', body: 'Why?' }, { author: 'me', body: 'Because.' }]).threads[0], 'me').state).toBe('answered')
  })
})
