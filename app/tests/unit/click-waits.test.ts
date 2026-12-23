// Nothing is disabled because other work runs (design.md section 43): a click taken while something it needs is not
// ready waits, says for what in visible words where it was clicked (with Cancel beside it), then goes or says why not.
// These are the words and the decisions for the clicks that wait on the app's own reads and runs (shared/waiting.ts),
// the demo's Post of review replies, which waits for its fix as the card's owner does, and a review started on a
// machine whose Flow is being updated.
import { describe, expect, it } from 'vitest'
import { DemoAddress } from '../../src/main/fixtures-address'
import type { DeleteCheck, MergeReadiness } from '../../src/shared/done'
import { savedLine } from '../../src/shared/intent'
import { DELETE_CHECKING, DELETE_WAIT, deleteAfterCheck, MERGE_WAIT, mergeAfterCheck, queuedCommandLine, repairWaitLine, updateWaitLine } from '../../src/shared/waiting'
import { DemoInbox } from '../../src/main/fixtures-inbox'
import { toInbox } from '../../src/shared/inbox'
import { queuedLine } from '../../src/shared/machines'

const REFUSED = /\bbusy\b|already running|once it (ends|finishes)|stop it first|try again (when|once) it/i

describe('a repair click while Flow answers', () => {
  it('Undo stops the reply first; Try again goes when it ends', () => {
    expect(repairWaitLine('undo', 'reply')).toBe('Undo: stopping Flow’s reply first, then putting the settings back.')
    expect(repairWaitLine('try', 'reply')).toBe('Try again: goes when Flow’s reply ends.')
    expect(repairWaitLine('undo', 'checks')).toBe('Undo: goes when the checks end.')
    expect(repairWaitLine('try', 'checks')).toBe('Try again: goes when the checks end.')
  })
})

describe('Merge clicked while GitHub is asked', () => {
  const ready = (o: Partial<MergeReadiness>): MergeReadiness => ({ ready: true, why: null, canMerge: true, method: 'squash', methods: ['squash'], prs: [], ...o })
  it('says it merges as soon as GitHub says it can', () => {
    expect(MERGE_WAIT).toBe('Merging as soon as GitHub says it can.')
  })
  it('merges when the check says it can', () => {
    expect(mergeAfterCheck(ready({}), null, false)).toEqual({ go: true })
    expect(mergeAfterCheck(ready({ canMerge: false }), null, false)).toEqual({ go: true })
  })
  it('says plainly why not when it can’t', () => {
    expect(mergeAfterCheck(ready({ ready: false, why: 'It is waiting for an approval' }), null, false))
      .toEqual({ go: false, why: 'Not merged: it can’t merge yet. It is waiting for an approval.' })
    expect(mergeAfterCheck(ready({ canMerge: false }), null, true)).toEqual({ go: false, why: 'Not merged: it can’t merge yet.' })
    expect(mergeAfterCheck(null, 'GitHub did not answer.', false))
      .toEqual({ go: false, why: 'Not merged: GitHub didn’t say whether it can merge (GitHub did not answer.). Merge again to try anyway.' })
  })
})

describe('Delete clicked while Flow checks what it would lose', () => {
  const check = (pending: string | null): DeleteCheck => ({ kind: 'build', worktrees: [], kept: [], shared: [], pending, prs: [], running: [] })
  it('says what is being checked, and that the click waits for it', () => {
    expect(DELETE_CHECKING).toBe('Checking what deleting removes: work not committed or not pushed, and what Flow runs on it…')
    expect(DELETE_WAIT).toBe('Deleting as soon as Flow has checked what it would lose.')
  })
  it('deletes, asks first when work would be lost, or does nothing on a Flow that can’t delete', () => {
    expect(deleteAfterCheck(check(null))).toBe('delete')
    expect(deleteAfterCheck(check('2 commits not pushed'))).toBe('confirm')
    expect(deleteAfterCheck(null)).toBe('none')
  })
})

describe('a command typed while another runs', () => {
  it('says it runs next', () => {
    expect(queuedCommandLine(1)).toBe('Then, when this one ends:')
    expect(queuedCommandLine(2)).toBe('Then, in order, when this one ends:')
  })
})

describe('no wait line reads as a refusal', () => {
  it('none says busy, already running, or to wait until it ends', () => {
    for (const l of [repairWaitLine('undo', 'reply'), repairWaitLine('try', 'reply'), repairWaitLine('undo', 'checks'), MERGE_WAIT, DELETE_CHECKING,
      DELETE_WAIT, queuedCommandLine(1), savedLine('post.replies', { res: 'fixes', n: 2 })])
      expect(l).not.toMatch(REFUSED)
  })
})

describe('the demo’s Post of replies on a fix not made yet', () => {
  const ON = 'report-timezones'
  const KEYS = ['PRRT_kwDOa9101-59101', 'PRRT_kwDOa9102-59102']
  const demo = () => {
    process.env.FLOW_APP_DEMO_REVIEWERS = '1'
    const d = new DemoAddress(1000)
    delete process.env.FLOW_APP_DEMO_REVIEWERS
    return d
  }
  const reply = 'Done. The CSV export now writes dates in the viewer’s timezone.'
  const body = (id: string) => ({ id, kind: 'post.replies' as const, args: { replies: KEYS.map((key) => ({ key, text: reply })), push: true } })
  const posts = () => (globalThis.__flowAddressPosts ?? []).length

  it('waits for the fix, as the owner keeps it, then posts once it is made', async () => {
    const d = demo()
    for (const key of KEYS) await d.decide(key, { action: 'fix', reply })
    const before = posts()
    const a = d.intent(ON, body('c-1'))
    expect(a).toEqual({ id: 'c-1', state: 'saved', waits: { res: 'fixes', behind: null, what: null, n: 2 } })
    expect(savedLine('post.replies', a!.waits)).toBe('Making the 2 fixes first, then posting.')
    expect(d.over(ON, {} as never).intents?.map((i) => [i.id, i.state])).toEqual([['c-1', 'saved']])
    // A second Post while it waits joins it.
    expect(d.intent(ON, body('c-2'))).toMatchObject({ id: 'c-1', state: 'saved', merged: true })
    // One fix made: it still waits for the other.
    await d.decide(KEYS[0], { action: 'fix', reply, applied: true })
    expect(d.over(ON, {} as never).intents?.[0]).toMatchObject({ state: 'saved', waits: { n: 2 } })
    await d.decide(KEYS[1], { action: 'fix', reply, applied: true })
    const s = d.over(ON, {} as never)
    expect(s.intents?.[0].state).toBe('running')
    expect(s.entries?.[0]).toMatchObject({ intent: 'c-1', what: { code: 'running.post' } })
    await new Promise((r) => setTimeout(r, 20))
    expect(posts()).toBe(before + 1)
    expect(d.over(ON, {} as never).intents).toBeUndefined()
  })

  it('Cancel takes it back: nothing is posted', async () => {
    const d = demo()
    for (const key of KEYS) await d.decide(key, { action: 'fix', reply })
    const before = posts()
    d.intent(ON, body('c-3'))
    expect(d.cancel(ON, 'c-3')).toEqual({ id: 'c-3', state: 'cancelled' })
    for (const key of KEYS) await d.decide(key, { action: 'fix', reply, applied: true })
    await new Promise((r) => setTimeout(r, 20))
    expect(posts()).toBe(before)
  })

  it('a Post with every fix made goes at once, by its call', async () => {
    const d = demo()
    for (const key of KEYS) await d.decide(key, { action: 'fix', reply, applied: true })
    expect(d.intent(ON, body('c-4'))).toBeNull()
  })
})

describe('a review started on a machine whose Flow is being updated', () => {
  it('says what it waits for, in the words a queued change uses', () => {
    expect(updateWaitLine('build-box')).toBe('Waiting for build-box to finish updating Flow.')
    expect(queuedLine('build-box is updating its Flow to 0.5.8')).toBe(`${updateWaitLine('build-box')} It starts there by itself then.`)
    const i = toInbox({ prs: [
      { repo: 'acme/app', number: 7, starting: true, start_waits: { machine: 'build-box', to: '0.5.8' } },
      { repo: 'acme/app', number: 8, starting: true, start_waits: null },
      { repo: 'acme/app', number: 9, starting: false, start_waits: { machine: 'build-box', to: '0.5.8' } }] })
    expect(i.prs.map((p) => p.startWaits)).toEqual(['build-box', null, null])
  })

  it('waits there, never silently, until the update ends or Cancel takes it back', async () => {
    let updating = true
    const made: string[] = []
    const demo = Object.assign(new DemoInbox('prs', 50, async (url) => (made.push(url), 'review-x')), { updatingNow: (m: string) => m === 'build-box' && updating })
    const [first, second] = (await demo.inbox()).prs
    await demo.startReview(first.key, 'build-box')
    await demo.startReview(second.key, 'build-box')
    await new Promise((r) => setTimeout(r, 50))
    const shown = (await demo.inbox()).prs
    expect(shown.filter((p) => p.starting).map((p) => p.startWaits)).toEqual(['build-box', 'build-box'])
    expect(await demo.cancelStart(first.key)).toEqual({ cancelled: true })
    expect((await demo.inbox()).prs.find((p) => p.key === first.key)).toMatchObject({ starting: false, startWaits: null })
    expect(await demo.cancelStart(first.key)).toEqual({ cancelled: false })
    updating = false
    await new Promise((r) => setTimeout(r, 400))
    expect(made).toEqual([second.url])
    expect((await demo.inbox()).prs.find((p) => p.key === second.key)).toMatchObject({ card: 'review-x', startWaits: null })
  })
})
