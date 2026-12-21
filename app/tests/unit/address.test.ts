import { describe, expect, it } from 'vitest'
import {
  answeredState, commentsNeed, commentState, decidedLine, decisionsFor, fileOf, fixesToMake, fixMessage, groupsOf, postedElsewhere, postFailures, postList, postNote,
  pushBackHolds, pushFile, reviewersChip, reviewersLine, STATE_WORDS, toAddress, toPosted, whereOf
} from '../../src/shared/address'
import { cardPrUrls, mineFor, toInbox } from '../../src/shared/inbox'

// As GET /api/tasks/<task>/address answers (bin/flow address_view, docs/shapes-record.md "Review comments").
const thread = (n: number, over: Record<string, unknown> = {}) => ({
  key: `PRRT_${n}-${n}00`, id: `PRRT_${n}`, url: `https://github.com/a/b/pull/7#discussion_r${n}`, path: `src/f${n}.ts`, line: n * 10,
  outdated: false, diff_hunk: '@@ -1 +1 @@', comments: [{ author: n % 2 ? 'lead' : 'sam', body: `comment ${n}`, url: null, created: null }],
  proposal: { action: n % 2 ? 'fix' : 'reply', about: `about ${n}`, change: n % 2 ? `change ${n}` : '', reply: `reply ${n}`, brief: 'b', same_as: null },
  decision: null, reply: null, posted: false, ...over
})
const raw = (threads: unknown[], over: Record<string, unknown> = {}) =>
  ({ pr: { number: 7, url: 'https://github.com/a/b/pull/7' }, threads, answered: [], waiting: [], problems: [], held: null, push: null, preparing: false, ...over })

describe('Review comments', () => {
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
      .toEqual({ posted: [{ key: 'k', url: 'u' }], failed: { key: 'j', error: 'GitHub did not take it.' }, stale: ['s'], prs: [] })
  })

  it('puts your own PR with reviewers waiting on the Build board', () => {
    const i = toInbox({ prs: [], mine: [{ url: 'https://github.com/A/B/pull/7', waiting: 3, changes_requested: false }, { url: 'https://github.com/a/b/pull/8', waiting: 0, changes_requested: true }] })
    expect(mineFor(i, { pr: { url: 'https://github.com/a/b/pull/7' } })).toEqual({ url: 'https://github.com/A/B/pull/7', waiting: 3, changesRequested: false })
    expect(mineFor(i, { pr: null })).toBeNull()
    expect(mineFor(i, null)).toBeNull()
    expect(toInbox({}).mine).toEqual([])
    expect(reviewersChip(3, false)).toBe('3 comments to address')
    expect(reviewersChip(1, false)).toBe('1 comment to address')
    expect(reviewersChip(0, true)).toBe('Changes requested')
    expect(reviewersChip(0, false)).toBeNull()
  })

  it('reads Flow\'s read of a comment: whether the reviewer is right, its evidence, and a push back checked against the code', () => {
    const v = toAddress(raw([thread(1, { proposal: { action: 'fix', about: 'Rounds the total', change: 'Round once', reply: 'Done.', brief: '', right: true,
      evidence: 'cart.ts:12 rounds each line, so the total drifts' } }),
    thread(2, { proposal: { action: 'reply', about: 'Asks for a cache', change: '', reply: 'It is read once per order, so a cache buys nothing.', brief: '', right: false,
      evidence: 'orders.ts:30 reads it once', push_back: { reason: 'read once per order', holds: true, objection: null } } }),
    thread(3, { proposal: { action: 'reply', about: 'Asks for a guard', change: '', reply: 'It cannot be empty.', brief: '', right: true, evidence: '',
      push_back: { reason: 'it cannot be empty', holds: false, objection: 'checkout.ts:8 passes an empty list when the cart is cleared' } } }),
    thread(4, { proposal: { action: 'skip', about: 'A thanks', change: '', reply: '', brief: '', right: 'maybe' } })]))
    const [a, b, c, d] = v.threads.map((t) => t.proposal!)
    expect([a.right, a.evidence, a.pushBack]).toEqual([true, 'cart.ts:12 rounds each line, so the total drifts', null])
    expect(b.pushBack).toEqual({ reason: 'read once per order', holds: true, objection: null })
    expect([pushBackHolds(a), pushBackHolds(b), pushBackHolds(c)]).toEqual([true, true, false])
    expect(c.pushBack?.objection).toBe('checkout.ts:8 passes an empty list when the cart is cleared')
    // Anything but a yes or a no reads as "could not tell".
    expect(d.right).toBeNull()
  })

  it('says each comment\'s state from what the person chose, never from Flow alone', () => {
    const at = (over: Record<string, unknown>, fixing = false) => commentState(toAddress(raw([thread(1, over)])).threads[0], fixing)
    expect(at({})).toBe('waiting')
    expect(at({ decision: { decision: 'fix', status: 'decided' } })).toBe('to_fix')
    expect(at({ decision: { decision: 'fix', status: 'decided' } }, true)).toBe('fixing')
    expect(at({ decision: { decision: 'fix', status: 'applied' } })).toBe('fixed')
    expect(at({ decision: { decision: 'reply', status: 'pushed_back' }, reply: 'No.' })).toBe('pushed_back')
    expect(at({ decision: { decision: 'reply', status: 'decided' }, reply: 'Yes.' })).toBe('answered')
    expect(at({ decision: { decision: 'skip' } })).toBe('skipped')
    // A fix an earlier Flow made by itself, before it stopped deciding alone: it waits on the person to keep or take out.
    expect(at({ made: true, reply: 'Done.' })).toBe('fix_made')
    // An old decision "by Flow" the engine still sends is not trusted as the person's: only `decision` counts.
    expect(toAddress(raw([thread(1, { decision: { decision: 'fix', status: 'applied', by: 'flow' } })])).threads[0].decision).not.toHaveProperty('by')
    const answered = (over: Record<string, unknown>) => answeredState(toAddress(raw([], { answered: [{ key: 'k', text: 'Done.', url: null, ...over }] })).answered[0])
    expect(answered({ by: 'github' })).toBe('answered_github')
    expect(answered({ by: 'flow', decision: 'fix', status: 'applied' })).toBe('fixed')
    expect(answered({ by: 'flow', decision: 'reply', status: 'pushed_back' })).toBe('pushed_back')
    expect(answered({ by: 'flow', decision: 'reply' })).toBe('answered')
    expect(Object.keys(STATE_WORDS)).toHaveLength(9)
    expect([STATE_WORDS.to_fix, STATE_WORDS.fixing, STATE_WORDS.fixed, STATE_WORDS.pushed_back, STATE_WORDS.answered, STATE_WORDS.skipped, STATE_WORDS.answered_github])
      .toEqual(['To fix', 'Fixing', 'Fixed', 'Pushed back', 'Answered', 'Skipped', 'Answered on GitHub'])
  })

  it('reads the answered comments with what they were, for their folded rows', () => {
    const v = toAddress(raw([], { answered: [{ key: 'PRRT_9-900', url: 'https://example.com/r9', text: 'Done.', by: 'flow', author: 'lead', path: 'src/cart.ts',
      line: 12, said: 'Round once', about: 'Rounds the total', decision: 'fix', status: 'applied' }, { key: 'PRRT_8-800', text: 'Thanks', url: null }] }))
    expect(v.answered[0]).toMatchObject({ author: 'lead', path: 'src/cart.ts', line: 12, said: 'Round once', about: 'Rounds the total', decision: 'fix', status: 'applied' })
    expect(v.answered[1]).toMatchObject({ author: null, path: null, line: null, decision: null })
  })

  it('needs the person for every comment not chosen on, a fix an earlier Flow made, and a reply chosen with no words', () => {
    const same = (lead: number) => ({ proposal: { action: 'fix', about: 'a', change: 'c', reply: 'r', brief: 'b', same_as: `PRRT_${lead}-${lead}00` } })
    const some = commentsNeed(toAddress(raw([thread(1), thread(2, same(1)), thread(3), thread(4, { decision: { decision: 'reply', status: 'decided' }, reply: 'r' })],
      { waiting: ['PRRT_4-400'] })))
    expect(some.needs.map((g) => g.lead.key)).toEqual(['PRRT_1-100', 'PRRT_3-300'])
    expect(some.comments).toBe(3)
    // A fix an earlier Flow made by itself waits on the person, its reply kept for when they keep it.
    expect(commentsNeed(toAddress(raw([thread(1, { made: true, reply: 'Done.' })]))).comments).toBe(1)
    // Decided with no words to post: nothing would go up for it, so it needs the person.
    expect(commentsNeed(toAddress(raw([thread(1, { decision: { decision: 'fix', status: 'applied' } })]))).comments).toBe(1)
    // Skipped, or answered: nothing waits on them.
    expect(commentsNeed(toAddress(raw([thread(1, { decision: { decision: 'skip' } })]))).comments).toBe(0)
    expect(commentsNeed(null)).toEqual({ needs: [], comments: 0 })
  })
})

// A card across repositories (design.md sections 20 and 21): its linked repositories' PRs are its PRs too, their
// comments listed with the card's own, each named by its repository, counted together, and posted to PR by PR.
describe('Review comments on a card across repositories', () => {
  const api = (n: number, over: Record<string, unknown> = {}) =>
    thread(n, { key: `PRRT_kwapi_${n}-${n}00`, id: `PRRT_kwapi_${n}`, url: `https://github.com/acme/api/pull/12#discussion_r${n}`, repo: 'api', path: 'handlers/orders.go', ...over })

  it('names a linked repository\'s thread by its repository, as findings name its files, and the card\'s own as before', () => {
    const v = toAddress(raw([thread(1), api(3)], { prs: [{ name: 'shop', primary: true, url: 'https://github.com/acme/shop/pull/7', error: null },
      { name: 'api', primary: false, url: 'https://github.com/acme/api/pull/12', error: 'acme/api\'s PR 12 could not be read' }, 'x'] }))
    expect(v.threads.map((t) => t.repo)).toEqual([null, 'api'])
    expect(whereOf(v.threads[0])).toBe('f1.ts:10')
    expect(whereOf(v.threads[1])).toBe('api:orders.go:30')
    expect(fileOf(v.threads[1])).toBe('api:handlers/orders.go')
    // What a post pushes, named the same way on the confirm sheet.
    expect(['src/reports/format.ts', 'api:handlers/orders.go', 'README.md', 'api:go.mod'].map(pushFile)).toEqual(['format.ts', 'api:orders.go', 'README.md', 'api:go.mod'])
    expect(v.prs.map((p) => [p.name, p.primary, Boolean(p.error)])).toEqual([['shop', true, false], ['api', false, true]])
    // An engine before PRs were listed: one card's own PR, nothing named by a repository.
    expect(toAddress(raw([thread(1)])).prs).toEqual([])
    expect(toAddress(raw([thread(1)])).threads[0].repo).toBeNull()
    // A reply already posted keeps its repository on its row.
    expect(whereOf(toAddress(raw([], { answered: [{ key: 'k', text: 't', repo: 'api', path: 'handlers/orders.go', line: 4 }] })).answered[0])).toBe('api:orders.go:4')
  })

  it('tells the discussion which fix is in the linked repository, to make it in that worktree', () => {
    const v = toAddress(raw([thread(1), api(3)]))
    const m = fixMessage(v.threads)
    expect(m).toContain('2. api:handlers/orders.go:30, lead’s comment.')
    expect(m).toContain('A file named `<repository>:<path>` is in that linked repository: make its fix in its own worktree.')
    expect(fixMessage([v.threads[0]])).not.toContain('linked repository')
  })

  it('counts the comments waiting on you on every PR of the card, once each', () => {
    const i = toInbox({ prs: [], mine: [{ url: 'https://github.com/acme/shop/pull/7', waiting: 4, changes_requested: false },
      { url: 'https://github.com/acme/api/pull/12', waiting: 2, changes_requested: true }, { url: 'https://github.com/acme/web/pull/3', waiting: 5, changes_requested: false }] })
    // As status has them (each repository's PR in full) and as a tile has them (toCardRepos): either reads.
    const card = { pr: { url: 'https://github.com/acme/shop/pull/7' }, repos: [{ name: 'shop', pr: { url: 'https://github.com/acme/shop/pull/7' } },
      { name: 'api', pr: { url: 'https://github.com/ACME/api/pull/12' } }, { name: 'docs', pr: null }] }
    expect(cardPrUrls(card)).toEqual(['https://github.com/acme/shop/pull/7', 'https://github.com/ACME/api/pull/12'])
    expect(mineFor(i, card)).toEqual({ url: 'https://github.com/acme/shop/pull/7', waiting: 6, changesRequested: true })
    // Only the linked PR has comments: the card still counts them.
    expect(mineFor(i, { pr: { url: 'https://github.com/acme/shop/pull/9' }, repos: card.repos.slice(1) })?.waiting).toBe(2)
    expect(reviewersChip(mineFor(i, card)!.waiting, false)).toBe('6 comments to address')
  })

  it('says per PR what a post did: what GitHub refused on one, and what went up on the other', () => {
    const p = toPosted({ posted: [{ key: 'PRRT_1-100', url: 'u' }], failed: { key: 'PRRT_kwapi_3-300', error: 'GitHub did not take it.' }, stale: [],
      prs: [{ name: 'shop', primary: true, posted: [{ key: 'PRRT_1-100', url: 'u' }], failed: null },
        { name: 'api', primary: false, posted: [], failed: { key: 'PRRT_kwapi_3-300', error: 'GitHub did not take it.' } }] })
    expect(p.prs.map((x) => [x.name, x.posted.length, x.failed?.key ?? null])).toEqual([['shop', 1, null], ['api', 0, 'PRRT_kwapi_3-300']])
    expect(postFailures(p)).toEqual([{ key: 'PRRT_kwapi_3-300', error: 'GitHub did not take it.' }])
    expect(postedElsewhere(p)).toBe('1 reply on shop’s PR went up.')
    // Each PR that stopped says so, and what went up before it stopped is said too.
    const both = toPosted({ ...p, prs: [{ ...p.prs[0], posted: [{ key: 'a' }, { key: 'b' }] }, { ...p.prs[1], posted: [{ key: 'c' }] }]
      .map((x) => ({ ...x, failed: { key: `${x.name}-k`, error: 'no' } })) })
    expect(postFailures(both).map((f) => f.key)).toEqual(['shop-k', 'api-k'])
    expect(postedElsewhere(both)).toBe('2 replies on shop’s PR and 1 on api’s PR went up.')
    expect(postedElsewhere(toPosted({ ...p, prs: p.prs.map((x) => ({ ...x, posted: [] })) }))).toBeNull()
    expect(postedElsewhere(toPosted({ posted: [], failed: null, stale: [], prs: [{ name: 'shop', posted: [{ key: 'k' }] }] }))).toBeNull()
    // An engine before posting PR by PR: its one failure still reads.
    expect(postFailures(toPosted({ posted: [], failed: { key: 'k', error: 'e' }, stale: [] }))).toEqual([{ key: 'k', error: 'e' }])
  })

  it('says a PR whose comments GitHub would not give in the app’s words, never the command it ran', () => {
    const raw = 'gh api graphql -f query=query($owner: String!) -f repo=api failed: HTTP 502'
    const unread = (why: string) => ({ key: 'k', error: raw, reason: { code: 'failed.threads_unread', fields: { why } } })
    const said = (why: string) => postFailures(toPosted({ posted: [], failed: null, stale: [], prs: [{ name: 'api', failed: unread(why) }] }))[0].error
    expect(said('network')).toBe('GitHub couldn’t be reached to read the review comments. Try again.')
    expect(said('signin')).toContain('sign in to GitHub again')
    for (const why of ['network', 'signin', 'limit', 'other']) expect(said(why)).not.toMatch(/graphql|query|repo=/)
    // A reason this app does not know keeps the engine's sentence.
    expect(toPosted({ failed: { key: 'k', error: 'Not posting yet.', reason: { code: 'failed.something_new' } } }).failed?.error).toBe('Not posting yet.')
  })
})
