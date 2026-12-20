import { describe, expect, it } from 'vitest'
import { postList, toAddress } from '@shared/address'
import { threadDecided, threadUndone } from '@shared/address-overlay'
import { replyMissing } from '@shared/address'

// As GET /api/tasks/<task>/address answers, with invented threads.
const thread = (n: number, over: Record<string, unknown> = {}) => ({
  key: `PRRT_${n}-${n}00`, id: `PRRT_${n}`, url: `https://github.com/acme/shop/pull/7#discussion_r${n}`, path: `src/f${n}.ts`, line: n * 10,
  outdated: false, diff_hunk: '@@ -1 +1 @@', comments: [{ author: 'lead', body: `comment ${n}`, url: null, created: null }],
  proposal: { action: 'reply', about: `about ${n}`, change: '', reply: `reply ${n}`, brief: 'b', same_as: null },
  decision: null, reply: null, posted: false, ...over
})
const view = (threads: unknown[], waiting: string[] = []) =>
  toAddress({ pr: { number: 7, url: 'https://github.com/acme/shop/pull/7' }, threads, answered: [], waiting, problems: [], held: null, push: null, preparing: false })

describe('a click on a review comment, shown at once', () => {
  it('decides the thread with its reply, which joins the replies to post', () => {
    const v = threadDecided(view([thread(1), thread(2)]), 'PRRT_1-100', 'reply', 'Thanks, fixed.')!
    expect(v.threads[0].decision).toMatchObject({ decision: 'reply', status: 'decided' })
    expect(v.threads[0].reply).toBe('Thanks, fixed.')
    expect(postList(v).map((p) => p.key)).toEqual(['PRRT_1-100'])
    expect(v.threads[1].decision).toBeNull()
  })
  it('a skip posts nothing, and a fix made is marked made', () => {
    const skipped = threadDecided(view([thread(1, { reply: 'old' })], ['PRRT_1-100']), 'PRRT_1-100', 'skip', '')!
    expect(skipped.waiting).toEqual([])
    expect(skipped.threads[0].reply).toBeNull()
    const made = threadDecided(view([thread(1)]), 'PRRT_1-100', 'fix', 'Done.', true)!
    expect(made.threads[0].decision?.status).toBe('applied')
  })
  it('takes back a decision: the thread waits on you, with nothing to post', () => {
    const v = threadUndone(view([thread(1, { decision: { decision: 'reply', status: 'decided' }, reply: 'Done.' })], ['PRRT_1-100']), 'PRRT_1-100')!
    expect(v.threads[0].decision).toBeNull()
    expect(v.waiting).toEqual([])
  })
  it('says a reply is missing on a fix or a reply with no words, never on a skip or a posted one', () => {
    const [a, b, c, d] = view([
      thread(1, { decision: { decision: 'fix', status: 'decided' }, reply: null }),
      thread(2, { decision: { decision: 'skip', status: 'decided' } }),
      thread(3, { decision: { decision: 'reply', status: 'decided' }, reply: 'Thanks.' }),
      thread(4, { decision: { decision: 'reply', status: 'decided' }, reply: '', posted: true })
    ]).threads
    expect([a, b, c, d].map(replyMissing)).toEqual([true, false, false, false])
  })
  it('a view that already shows the click comes back as it is, so the click lets go of it', () => {
    const v = view([thread(1, { decision: { decision: 'reply', status: 'decided', note: 'said by Flow' }, reply: 'Thanks.' }), thread(2)], ['PRRT_1-100'])
    expect(threadDecided(v, 'PRRT_1-100', 'reply', 'Thanks.')).toBe(v)
    expect(threadUndone(v, 'PRRT_2-200')).toBe(v)
    // What it does not show yet is laid: other words, a fix not made yet, a reply that now pushes back.
    expect(threadDecided(v, 'PRRT_1-100', 'reply', 'Thanks, fixed.')).not.toBe(v)
    expect(threadDecided(v, 'PRRT_1-100', 'fix', 'Thanks.', true)).not.toBe(v)
    expect(threadDecided(v, 'PRRT_1-100', 'reply', 'Thanks.', false, true)!.threads[0].decision?.status).toBe('pushed_back')
  })
  it('a fix an earlier Flow made: Keep makes it the person\'s, Take it out leaves the comment waiting with nothing to post', () => {
    const v = view([thread(1, { made: true, reply: 'Done.' })], ['PRRT_1-100'])
    const kept = threadDecided(v, 'PRRT_1-100', 'fix', 'Done.', true)!
    expect(kept.threads[0]).toMatchObject({ made: false, reply: 'Done.', decision: { decision: 'fix', status: 'applied' } })
    const out = threadUndone(v, 'PRRT_1-100')!
    expect(out.threads[0]).toMatchObject({ made: false, decision: null, reply: null })
    expect(out.waiting).toEqual([])
  })
  it('leaves no view alone', () => {
    expect(threadDecided(null, 'x', 'reply', 'y')).toBeNull()
  })
})
