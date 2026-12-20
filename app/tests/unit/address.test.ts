import { describe, expect, it } from 'vitest'
import {
  autoLine, commentsNeed, decidedLine, decisionsFor, handledByFlow, handledLine, fixesToMake, fixMessage, groupsOf, postList, postNote, reviewersChip, reviewersLine, toAddress, toPosted, whereOf
} from '../../src/shared/address'
import { mineFor, toInbox } from '../../src/shared/inbox'

// As GET /api/tasks/<task>/address answers (bin/flow address_view, docs/shapes-record.md "Reviewers said").
const thread = (n: number, over: Record<string, unknown> = {}) => ({
  key: `PRRT_${n}-${n}00`, id: `PRRT_${n}`, url: `https://github.com/a/b/pull/7#discussion_r${n}`, path: `src/f${n}.ts`, line: n * 10,
  outdated: false, diff_hunk: '@@ -1 +1 @@', comments: [{ author: n % 2 ? 'lead' : 'sam', body: `comment ${n}`, url: null, created: null }],
  proposal: { action: n % 2 ? 'fix' : 'reply', about: `about ${n}`, change: n % 2 ? `change ${n}` : '', reply: `reply ${n}`, brief: 'b', same_as: null },
  decision: null, reply: null, posted: false, ...over
})
const raw = (threads: unknown[], over: Record<string, unknown> = {}) =>
  ({ pr: { number: 7, url: 'https://github.com/a/b/pull/7' }, threads, answered: [], waiting: [], problems: [], held: null, push: null, preparing: false, ...over })

describe('Reviewers said', () => {
  it('reads the view, leaving out what is not a thread', () => {
    const v = toAddress(raw([thread(1), { nothing: 1 }, thread(2, { proposal: null, decision: { decision: 'fix', status: 'applied', note: 'x' } })],
      { push: { files: ['a.ts', 3], commits: null, needs: [{ problem: 'gh is not signed in to GitHub.', fix: 'gh auth login' }, {}] }, preparing: true }))
    expect(v.threads.map((t) => t.key)).toEqual(['PRRT_1-100', 'PRRT_2-200'])
    expect(v.threads[0].proposal).toMatchObject({ action: 'fix', sameAs: null, change: 'change 1' })
    expect(v.threads[1]).toMatchObject({ proposal: null, decision: { decision: 'fix', status: 'applied' } })
    expect(v.push).toEqual({ files: ['a.ts'], commits: null, needs: [{ problem: 'gh is not signed in to GitHub.', fix: 'gh auth login' }] })
    expect(v.preparing).toBe(true)
    expect(toAddress(null)).toMatchObject({ pr: null, threads: [], push: null })
    expect(whereOf(v.threads[0])).toBe('f1.ts:10')
  })

  it('reads a thread restating a finding you decided, and says it in a line', () => {
    const d = { key: 'BUG-3@4f2a9c', choice: 'drop', note: 'Admins still export them', read: 'Archived accounts still appear in the export list', tier: 'carried', why: null }
    const v = toAddress(raw([thread(1, { decided: d }), thread(2, { decided: { ...d, tier: 'earlier', why: 'changed' } }),
      thread(3, { decided: { ...d, choice: 'fix', made: true } }), thread(4, { decided: { ...d, tier: 'maybe' } }), thread(5)]))
    const [one, two, three, four, five] = v.threads
    expect(one.decided).toEqual({ key: 'BUG-3@4f2a9c', choice: 'drop', note: 'Admins still export them', read: d.read, tier: 'carried', why: null, made: false })
    expect(decidedLine(one.decided!)).toBe('You dropped this as “Archived accounts still appear in the export list”.')
    expect(decidedLine(two.decided!)).toBe('Close to “Archived accounts still appear in the export list”, which you dropped. The code there changed since.')
    expect(decidedLine(three.decided!)).toBe('You fixed this as “Archived accounts still appear in the export list”.')
    expect(decidedLine({ ...three.decided!, made: false })).toBe('You decided to fix this as “Archived accounts still appear in the export list”.')
    // An unknown tier, or none, is no match: the thread reads as any other.
    expect(four.decided).toBeNull()
    expect(five.decided).toBeNull()
  })

  it('handles threads asking the same thing as one, each answered with its own draft', () => {
    const v = toAddress(raw([thread(1), thread(2), thread(3, { proposal: { ...thread(3).proposal, same_as: 'PRRT_1-100', reply: '' } }),
      thread(4, { proposal: { ...thread(4).proposal, same_as: 'PRRT_9-900' } })]))
    const g = groupsOf(v)
    expect(g.map((x) => [x.lead.key, x.also.map((t) => t.key)])).toEqual([['PRRT_1-100', ['PRRT_3-300']], ['PRRT_2-200', []], ['PRRT_4-400', []]])
    // The lead's reply as edited; the other thread's empty draft falls back to the lead's.
    expect(decisionsFor(g[0], 'fix', 'Done.')).toEqual([{ key: 'PRRT_1-100', action: 'fix', reply: 'Done.' }, { key: 'PRRT_3-300', action: 'fix', reply: 'reply 1' }])
    expect(decisionsFor(g[0], 'skip').map((d) => d.reply)).toEqual(['', ''])
    // Four comments, three of them to go through: the line says both.
    expect(reviewersLine(v)).toBe('4 comments in 3 threads from lead and sam')
    expect(reviewersLine(toAddress(raw([thread(1), thread(2)])))).toBe('2 comments from lead and sam')
  })

  it('never refuses Post: says what a click does first or waits for', () => {
    const fix = { decision: { decision: 'fix', status: 'decided', note: null }, reply: 'Done.' }
    let v = toAddress(raw([thread(1, fix), thread(2, { decision: { decision: 'reply', status: null }, reply: 'Kept.' })], { waiting: ['PRRT_1-100', 'PRRT_2-200'] }))
    expect(fixesToMake(v).map((t) => t.key)).toEqual(['PRRT_1-100'])
    expect(postNote(v, 0)).toBe('Posting makes the fix first: its reply describes it')
    expect(postNote(v, 2)).toBe('Posts once the 2 fixes are made')
    // What the engine says runs is named as it said it (bin/flow post_wait).
    v = toAddress(raw([thread(1, { ...fix, decision: { decision: 'fix', status: 'applied' } })],
      { waiting: ['PRRT_1-100'], held: 'Waiting for Flow’s reply to finish changing the code' }))
    expect(v.checkOffer).toBe(false)
    expect(postNote(v, 0)).toBe('Waiting for Flow’s reply to finish changing the code: posting waits for it')
    v = toAddress(raw([thread(1, { ...fix, decision: { decision: 'fix', status: 'applied' } }), thread(2)], { waiting: ['PRRT_1-100', 'PRRT_2-200'] }))
    expect(postNote(v, 0)).toBeNull()
    // Exactly the drafts shown: a thread with no draft is not posted.
    expect(postList(v).map((p) => [p.key, p.text])).toEqual([['PRRT_1-100', 'Done.']])
  })

  it('reads edits owed their check, which Post checks first', () => {
    const applied = { decision: { decision: 'fix', status: 'applied', note: null }, reply: 'Done.' }
    const v = toAddress(raw([thread(1, applied)], { waiting: ['PRRT_1-100'], held: 'Your edits haven\'t been checked yet', check_offer: true }))
    expect(v.checkOffer).toBe(true)
    expect(postNote(v, 0)).toBe('Your edits haven’t been checked yet: posting checks them first')
    expect(toAddress(raw([thread(1, applied)], { check_offer: 'yes' })).checkOffer).toBe(false)
  })

  it('tells the discussion each reviewer\'s words and the agreed change, and not to push or post', () => {
    const v = toAddress(raw([thread(1)]))
    const m = fixMessage(v.threads)
    expect(m).toContain('1. src/f1.ts:10, lead’s comment. The reviewer said: "comment 1". The change: change 1')
    // Named by who and where, never by its link or GitHub id: the discussion may write what it is told on the record.
    expect(m).not.toMatch(/discussion_r|https:/)
    expect(m).toContain('do not commit, push or post anything')
  })

  it('reads what was posted', () => {
    expect(toPosted({ posted: [{ key: 'k', url: 'u' }, {}], failed: { key: 'j' }, stale: ['s', 1] }))
      .toEqual({ posted: [{ key: 'k', url: 'u' }], failed: { key: 'j', error: 'GitHub did not take it.' }, stale: ['s'] })
  })

  it('puts your own PR with reviewers waiting on the Build board', () => {
    const i = toInbox({ prs: [], mine: [{ url: 'https://github.com/A/B/pull/7', waiting: 3, changes_requested: false }, { url: 'https://github.com/a/b/pull/8', waiting: 0, changes_requested: true }] })
    expect(mineFor(i, 'https://github.com/a/b/pull/7')).toEqual({ url: 'https://github.com/A/B/pull/7', waiting: 3, changesRequested: false })
    expect(mineFor(i, null)).toBeNull()
    expect(toInbox({}).mine).toEqual([])
    expect(reviewersChip(3, false)).toBe('3 comments to address')
    expect(reviewersChip(1, false)).toBe('1 comment to address')
    expect(reviewersChip(0, true)).toBe('Changes requested')
    expect(reviewersChip(0, false)).toBeNull()
  })

  it('reads what Flow handled alone, why the rest need you, and its round', () => {
    const flowFix = { decision: 'fix', status: 'applied', note: 'Flow decided alone: change 1', by: 'flow' }
    const v = toAddress(raw([thread(1, { decision: flowFix, reply: 'Done.' }), thread(2, { needs_you: 'Goes against your decision to keep the old name' }),
      thread(3, { decision: { decision: 'reply', note: 'decided in the app' }, reply: 'It stays.' }), thread(4, { decision: { decision: 'skip', by: 'someone' } })],
    { auto: { status: 'done', running: false, reason: null, finished: '2026-12-15T10:00:00Z' } }))
    expect(v.threads[0].decision).toMatchObject({ by: 'flow' })
    expect(v.threads[1].needsYou).toBe('Goes against your decision to keep the old name')
    // Only "flow" counts as Flow's: anything else is the person's own decision.
    expect(v.threads[3].decision?.by).toBeNull()
    expect(handledByFlow(v).map((g) => g.lead.key)).toEqual(['PRRT_1-100'])
    expect(autoLine(v)).toBeNull()
  })

  it('needs the person only for what waits on their decision, or their own batch still to make or post', () => {
    const flowFix = { decision: 'fix', status: 'applied', note: 'Flow decided alone', by: 'flow' }
    const flowReply = { decision: 'reply', note: 'Flow decided alone', by: 'flow' }
    const same = (lead: number) => ({ proposal: { action: 'fix', about: 'a', change: 'c', reply: 'r', brief: 'b', same_as: `PRRT_${lead}-${lead}00` } })
    // Two groups need you (one of two comments asking the same thing), one Flow settled alone.
    const some = commentsNeed(toAddress(raw([thread(1), thread(2, same(1)), thread(3), thread(4, { decision: flowFix, reply: 'r' })],
      { waiting: ['PRRT_4-400'], auto: { status: 'done', running: false } })))
    expect(some.needs.map((g) => g.lead.key)).toEqual(['PRRT_1-100', 'PRRT_3-300'])
    expect([some.comments, some.handledComments, some.section]).toEqual([3, 1, true])
    // Every comment handled by Flow, its replies waiting to post: nothing needs you, so no section; one quiet line.
    const all = commentsNeed(toAddress(raw([thread(1, { decision: flowFix, reply: 'r1' }), thread(2, { decision: flowReply, reply: 'r2' })],
      { waiting: ['PRRT_1-100', 'PRRT_2-200'], auto: { status: 'done', running: false } })))
    expect([all.comments, all.handledComments, all.section]).toEqual([0, 2, false])
    expect(handledLine(all.handledComments)).toBe('Flow handled 2 comments on the PR')
    expect(handledLine(1)).toBe('Flow handled 1 comment on the PR')
    // Your own decisions with a reply still to post keep the section (the batch's Post); skipped ones do not.
    const mine = { decision: 'reply', note: 'decided in the app' }
    expect(commentsNeed(toAddress(raw([thread(1, { decision: mine, reply: 'r' })], { waiting: ['PRRT_1-100'] }))).section).toBe(true)
    expect(commentsNeed(toAddress(raw([thread(1, { decision: { decision: 'skip', note: 'x' } })]))).section).toBe(false)
    // A fix you decided and not made yet keeps it too.
    expect(commentsNeed(toAddress(raw([thread(1, { decision: { decision: 'fix', status: 'decided', note: 'x' }, reply: 'r' })]))).section).toBe(true)
    // While Flow's round runs, only what it already left to you needs you.
    const running = commentsNeed(toAddress(raw([thread(1), thread(2, { needs_you: 'Asks why' })], { auto: { status: 'reading', running: true } })))
    expect(running.needs.map((g) => g.lead.key)).toEqual(['PRRT_2-200'])
    // Decided with no words to post: nothing would go up for it, so it needs the person (in Flow's list, where it shows).
    const bare = commentsNeed(toAddress(raw([thread(1, { decision: flowFix })], { auto: { status: 'done', running: false } })))
    expect([bare.comments, bare.handledComments, bare.section]).toEqual([1, 1, true])
    expect(commentsNeed(null)).toEqual({ needs: [], comments: 0, handled: [], handledComments: 0, section: false })
  })

  it('says the round\'s step while it runs, and nothing before the first round', () => {
    const at = (status: string) => autoLine(toAddress(raw([thread(1)], { auto: { status, running: true, reason: null } })))
    expect(at('reading')).toBe('Flow is reading the comments')
    expect(at('fixing')).toBe('Flow is making the fixes')
    expect(at('checking')).toBe('Flow is checking the fixes')
    expect(autoLine(toAddress(raw([thread(1)])))).toBeNull()
    // A status flow does not know yet reads as no round.
    expect(toAddress(raw([thread(1)], { auto: { status: 'dreaming' } })).auto).toBeNull()
    const waiting = toAddress(raw([thread(1)], { auto: { status: 'waiting', running: false, reason: 'Flow waits for you to commit or stash your own edits first (a.ts).' } }))
    expect(waiting.auto).toEqual({ status: 'waiting', running: false, reason: 'Flow waits for you to commit or stash your own edits first (a.ts).' })
  })
})
