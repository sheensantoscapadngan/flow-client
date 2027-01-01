// When a notification comes (main/notices.ts, design.md "Notifications"), on a fake clock with made-up cards: each kind
// once per need, across a restart, a flicker and other words; after the card has stood still; never for the card in
// front, or what was there before; several at once as one; and gone when settled. The number on the icon is the
// sidebar's on the same data.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BURST_MS, CLICK_MS, Notices, SETTLE_MS, WAKE_MS } from '../../src/main/notices'
import type { Notifier } from '../../src/main/notifier'
import type { Inbox, InboxPr } from '@shared/inbox'
import type { Asked } from '@shared/askdock'
import { whatNeedsYou } from '@shared/needsyou'
import { NOTICE_DEFAULTS, type CardAsk, type InFront, type NoticePlace, type NoticeSettings, type Words } from '@shared/notice'
import type { TaskSummary } from '@shared/types'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const card = (name: string, over: Partial<TaskSummary> = {}): TaskSummary => ({
  name, kind: 'build', pr: null, title: `About ${name}`, branch: name, worktree: '', phase: 'building', needsYou: 0, running: false, progress: 0, ...over
})
const working = (name: string, over: Partial<TaskSummary> = {}) => card(name, { running: true, ...over })
const waits = (name: string, needsYou = 1, over: Partial<TaskSummary> = {}) => card(name, { needsYou, phase: 'needs_you', next: { action: 'needs-you', why: '', state: 'needs_you' }, ...over })
const ready = (name: string) => card(name, { phase: 'ready_to_test', reached: { stage: 'discussion' }, next: { action: 'finish', why: '', state: 'ready' } })
const pr = (n: number, over: Partial<InboxPr> = {}) => ({ key: `acme/shop#${n}`, repo: 'acme/shop', number: n, title: `Change ${n}`, url: `https://github.com/acme/shop/pull/${n}`,
  author: 'robin', turn: 'yours', card: null, newCommits: 0, reRequested: false, starting: false, ...over }) as InboxPr
const inbox = (over: Partial<Inbox> = {}) => ({ signedIn: true, error: null, stale: false, prs: [], mine: [], seq: 1, ...over }) as unknown as Inbox

/** The app around it: the cards as last listed, what each asks, and what was shown. */
function world(settings: Partial<NoticeSettings> = {}) {
  const w = {
    settings: { ...NOTICE_DEFAULTS, ...settings } as NoticeSettings,
    front: null as InFront | null,
    asks: new Map<string, CardAsk | null>(),
    reads: [] as string[],
    shown: [] as (Words & { id: string; sound: boolean })[],
    there: new Map<string, () => void>(),
    badge: null as number | null,
    prepared: 0,
    counts: [] as number[],
    opened: [] as (NoticePlace | null)[],
    notices: null as unknown as Notices
  }
  const notifier: Notifier = {
    prepare: () => void w.prepared++,
    show: (id, words, { sound, click }) => (w.shown.push({ id, ...words, sound }), void w.there.set(id, click)),
    remove: (id) => void w.there.delete(id),
    badge: (n) => void (w.badge = n),
    health: () => 'unknown'
  }
  const start = () => new Notices({
    read: async (t) => (w.reads.push(t.name), w.asks.get(t.name) ?? null),
    notifier, settings: () => w.settings, front: () => w.front, open: (p) => void w.opened.push(p), counted: (n) => void w.counts.push(n)
  })
  w.notices = start()
  return Object.assign(w, {
    restart: () => (w.notices.dispose(), (w.notices = start())),
    asksFor: (name: string, says: string, ...keys: (string | [string, string])[]) => w.asks.set(name, { state: 'needs_you', says,
      asks: keys.map((k) => (typeof k === 'string' ? { key: k } : { key: k[0], words: k[1] })) }),
    pass: (ms = SETTLE_MS + BURST_MS + 100) => vi.advanceTimersByTimeAsync(ms),
    click: (id = [...w.there.keys()].at(-1)!) => w.there.get(id)!()
  })
}

/** A world past its first listing, with these cards at work. */
async function going(names: string[], settings: Partial<NoticeSettings> = {}) {
  const w = world(settings)
  w.notices.listed(names.map((n) => working(n)))
  await w.pass()
  return w
}

describe('a change whose first tests are in while it is still being built', () => {
  const FIRST = { at: '2026-01-02T10:00:00+00:00', worked: 2, failed: 1 }
  const tested = (name: string, over: Partial<TaskSummary> = {}) => working(name, { firstTests: FIRST, ...over })

  it('is told once, though it needs nobody, and opens on Behavior', async () => {
    const w = await going(['cart'])
    w.notices.listed([tested('cart')])
    await w.pass()
    expect(w.shown).toEqual([{ id: 'first:cart', title: 'About cart', body: "The first tests are in: 2 worked, 1 didn't yet.", sound: true }])
    expect([w.reads, w.badge]).toEqual([[], 0])
    for (let i = 0; i < 3; i++) (w.notices.listed([tested('cart', { progress: i / 3 })]), await w.pass())
    expect(w.shown).toHaveLength(1)
    w.click()
    expect(w.opened).toEqual([{ at: 'card', name: 'cart', kind: 'build', go: false, tab: 'behaviour' }])
  })

  it('is not told of what was in before Flow opened, of the card in front, nor when cards are switched off', async () => {
    const w = world()
    w.notices.listed([tested('cart')])
    await w.pass()
    w.notices.listed([tested('cart'), working('search')])
    await w.pass()
    w.front = { at: 'card', name: 'search' }
    w.notices.listed([tested('cart'), tested('search')])
    await w.pass()
    w.front = null
    w.notices.listed([tested('cart'), tested('search')])
    await w.pass()
    expect(w.shown).toEqual([])
    const off = await going(['cart'], { cards: false })
    off.notices.listed([tested('cart')])
    await off.pass()
    expect(off.shown).toEqual([])
  })

  it('goes when the card comes to rest, whose own news follows, and is not told when the build is picked up again', async () => {
    const w = await going(['cart', 'search'])
    w.notices.listed([tested('cart'), working('search')])
    await w.pass()
    expect([...w.there.keys()]).toEqual(['first:cart'])
    w.asksFor('cart', '3 findings need your decision.', 'finding:F1')
    // Search's come in as it stops: its own words say more.
    w.asksFor('search', 'Run stopped before finishing.', 'stopped:run')
    w.notices.listed([waits('cart', 1, { firstTests: FIRST }), waits('search', 1, { firstTests: FIRST })])
    await w.pass()
    expect(w.there.has('first:cart')).toBe(false)
    expect(w.shown.map((x) => x.title)).toEqual(['About cart', '2 cards need you'])
    w.notices.listed([tested('cart'), tested('search')])
    await w.pass()
    expect(w.shown).toHaveLength(2)
  })

  it('is said by itself, never counted among the cards that need someone', async () => {
    const w = await going(['cart', 'search', 'login'])
    w.asksFor('search', 'Approve the plan.', 'turn:planning')
    w.asksFor('login', 'Approve the plan.', 'turn:planning')
    w.notices.listed([working('cart'), waits('search'), waits('login')])
    await w.pass(SETTLE_MS + 100)
    w.notices.listed([tested('cart'), waits('search'), waits('login')])
    await w.pass()
    expect(w.shown.map((x) => x.title).sort()).toEqual(['2 cards need you', 'About cart'])
  })
})

describe('a card that comes to need the person', () => {
  it('is told once, in its Next panel’s words, after it has stood still', async () => {
    const w = await going(['cart'])
    w.asksFor('cart', '3 findings need your decision.', 'finding:F1', 'finding:F2', 'finding:F3')
    w.notices.listed([waits('cart', 3)])
    await w.pass(SETTLE_MS - 100)
    expect(w.shown).toEqual([])
    await w.pass(200 + BURST_MS)
    expect(w.shown).toEqual([{ id: 'card:cart', title: 'About cart', body: '3 findings need your decision.', sound: true }])
    // Listed again and again as it is: nothing more, and it isn't read again.
    for (let i = 0; i < 5; i++) (w.notices.listed([waits('cart', 3)]), await w.pass())
    expect(w.shown).toHaveLength(1)
    expect(w.reads).toEqual(['cart'])
  })

  it('is told for each kind of need: a stopped run, a plan to approve, a review in your turn, a change ready to look at', async () => {
    const states: Record<string, TaskSummary> = {
      stopped: card('stopped', { next: { action: 'run', why: '', state: 'stopped' } }),
      plan: card('plan', { phase: 'planning', next: { action: 'approve', why: '', state: 'needs_you' } }),
      review: card('review', { kind: 'review', phase: 'ready_to_read' as TaskSummary['phase'] }),
      built: ready('built')
    }
    for (const [name, t] of Object.entries(states)) {
      const w = await going([name])
      w.asksFor(name, `Words of ${name}.`, `turn:${name}`)
      w.notices.listed([t])
      await w.pass()
      expect(w.shown.map((s) => s.body), name).toEqual([`Words of ${name}.`])
    }
  })

  it('is not told for progress, for what asks nothing, or for what Flow is about to do by itself', async () => {
    const w = await going(['a', 'b', 'c'])
    // Its pull request is open and waits on others; its page says Flow is on it (asks null); it goes on within seconds.
    w.notices.listed([card('a', { phase: 'finished', next: { action: 'done', why: '', state: 'ready' } }), waits('b'), waits('c')])
    w.asksFor('c', 'Fixes you decided on are waiting to be made.', 'stop:x')
    await w.pass(SETTLE_MS / 2)
    w.notices.listed([card('a', { phase: 'finished', next: { action: 'done', why: '', state: 'ready' } }), waits('b'), working('c')])
    await w.pass(60_000)
    expect(w.shown).toEqual([])
    expect(w.reads).not.toContain('a')
    expect(w.reads).not.toContain('c')
  })

  it('that waits only a moment between two runs is told when it stays, not once for each', async () => {
    const w = await going(['cart'])
    w.asksFor('cart', '1 finding needs your decision.', 'finding:F1')
    for (let i = 0; i < 4; i++) {
      w.notices.listed([waits('cart')])
      await w.pass(1000)
      w.notices.listed([working('cart')])
      await w.pass(1000)
    }
    expect(w.shown).toEqual([])
    w.notices.listed([waits('cart')])
    await w.pass()
    expect(w.shown).toHaveLength(1)
    // The status flickers after: not again.
    w.notices.listed([working('cart')])
    await w.pass(30_000)
    w.notices.listed([waits('cart')])
    await w.pass()
    expect(w.shown).toHaveLength(1)
  })

  it('that never stands still is told all the same, after a while', async () => {
    const w = await going(['cart'])
    w.asksFor('cart', 'Findings to go through.', 'finding:F1')
    for (let i = 1; i < 12; i++) {
      w.notices.listed([waits('cart', i)])
      await w.pass(3000)
    }
    expect(w.shown).toHaveLength(1)
  })
})

describe('once per need', () => {
  it('a new need on the same card is told; the same one in other words is not', async () => {
    const w = await going(['cart'])
    w.asksFor('cart', '1 finding needs your decision.', ['finding:BUG-1@aa', 'The cart total is wrong with an empty coupon'])
    w.notices.listed([waits('cart')])
    await w.pass()
    // A later review words it anew, so its key moved.
    w.asksFor('cart', '1 finding needs your decision.', ['finding:BUG-2@bb', 'The total of the cart is wrong when the coupon is empty'])
    w.notices.listed([waits('cart', 1, { next: { action: 'needs-you', why: 'again', state: 'needs_you' } })])
    await w.pass()
    expect(w.shown).toHaveLength(1)
    w.asksFor('cart', '2 findings need your decision.', ['finding:BUG-2@bb', 'The total of the cart is wrong when the coupon is empty'], ['finding:BUG-3@cc', 'Orders export without a header row'])
    w.notices.listed([waits('cart', 2)])
    await w.pass()
    expect(w.shown.map((s) => s.body)).toEqual(['1 finding needs your decision.', '2 findings need your decision.'])
  })

  it('answered one by one, what is left is not told again', async () => {
    const w = await going(['cart'])
    w.asksFor('cart', '2 findings need your decision.', 'finding:F1', 'finding:F2')
    w.notices.listed([waits('cart', 2)])
    await w.pass()
    w.asksFor('cart', '1 finding needs your decision.', 'finding:F2')
    w.notices.listed([waits('cart', 1)])
    await w.pass()
    expect(w.shown).toHaveLength(1)
  })

  it('settled and asked again later is a new need', async () => {
    const w = await going(['cart'])
    w.asksFor('cart', "The app didn't start for the tests.", 'stop:app')
    w.notices.listed([waits('cart')])
    await w.pass()
    w.notices.listed([card('cart', { phase: 'finished', next: { action: 'done', why: '', state: 'ready' } })])
    await w.pass()
    w.notices.listed([waits('cart')])
    await w.pass()
    expect(w.shown).toHaveLength(2)
  })

  it('work the person started here is told when it ends, whatever waited before', async () => {
    const w = await going(['cart'])
    w.asksFor('cart', '1 finding needs your decision.', 'finding:F1')
    w.notices.listed([waits('cart')])
    await w.pass()
    w.notices.clicked('cart', 'starts')
    w.notices.listed([working('cart')])
    await w.pass(60_000)
    w.notices.listed([waits('cart')])
    await w.pass()
    expect(w.shown).toHaveLength(2)
  })

  it('a restart tells nothing of what was told, or of what came while the app was closed', async () => {
    const w = await going(['cart', 'export'])
    w.asksFor('cart', '1 finding needs your decision.', 'finding:F1')
    w.asksFor('export', 'The plan is ready.', 'turn:planning')
    w.notices.listed([waits('cart'), working('export')])
    await w.pass()
    w.restart()
    w.notices.listed([waits('cart'), waits('export')])
    await w.pass(60_000)
    expect(w.shown).toHaveLength(1)
    expect(w.badge).toBe(2)
    // What comes after the restart is told, on the same card too.
    w.asksFor('cart', '2 findings need your decision.', 'finding:F1', 'finding:F2')
    w.notices.listed([waits('cart', 2), waits('export')])
    await w.pass()
    expect(w.shown.at(-1)?.body).toBe('2 findings need your decision.')
  })
})

describe('what the person is looking at', () => {
  it('nothing for the card in front of them; another card is told', async () => {
    const w = await going(['cart', 'export'])
    w.front = { at: 'card', name: 'cart' }
    w.asksFor('cart', 'A.', 'finding:F1')
    w.asksFor('export', 'B.', 'finding:F1')
    w.notices.listed([waits('cart'), waits('export')])
    await w.pass()
    expect(w.shown.map((s) => s.id)).toEqual(['card:export'])
    // Seen there, so not told once they leave.
    w.front = null
    w.notices.listed([waits('cart'), waits('export')])
    await w.pass()
    expect(w.shown).toHaveLength(1)
  })

  it('nothing for what their own click just did, though they went to the board since', async () => {
    const w = await going(['cart'])
    w.asksFor('cart', '1 finding needs your decision.', 'finding:F1')
    w.notices.listed([waits('cart')])
    await w.pass()
    w.front = { at: 'card', name: 'cart' }
    w.notices.clicked('cart', 'other')
    w.front = { at: 'board', kind: 'build' }
    w.asksFor('cart', 'Built and tested.', 'ready')
    await w.pass(1000)
    w.notices.listed([ready('cart')])
    await w.pass(CLICK_MS + SETTLE_MS)
    expect(w.shown).toHaveLength(1)
  })

  it('nothing for a run they stopped themselves', async () => {
    const w = await going(['cart'])
    w.asksFor('cart', "Flow's review isn't finished yet.", 'turn:reviewing')
    w.notices.clicked('cart', 'stops')
    w.notices.listed([working('cart')])
    w.notices.listed([waits('cart')])
    await w.pass()
    expect(w.shown).toEqual([])
  })

  it('opening a card takes its notification away', async () => {
    const w = await going(['cart'])
    w.asksFor('cart', 'A.', 'finding:F1')
    w.notices.listed([waits('cart')])
    await w.pass()
    expect(w.there.size).toBe(1)
    w.front = { at: 'card', name: 'cart' }
    w.notices.fronted()
    expect(w.there.size).toBe(0)
  })
})

describe('never a storm', () => {
  it('what already waited when Flow opens is not told, and the icon says how many', async () => {
    const w = world()
    for (const n of ['a', 'b', 'c']) w.asksFor(n, 'A.', 'finding:F1')
    w.notices.listed([waits('a'), waits('b'), waits('c')])
    w.notices.inboxRead(inbox({ prs: [pr(1), pr(2)] }))
    await w.pass(60_000)
    expect(w.shown).toEqual([])
    expect(w.badge).toBe(5)
  })

  it('a card at work when Flow opens is told when it comes to need them', async () => {
    const w = world()
    w.asksFor('a', 'A.', 'finding:F1')
    w.notices.listed([working('a')])
    w.notices.listed([waits('a')])
    await w.pass()
    expect(w.shown).toHaveLength(1)
  })

  it('several at nearly the same time are one, which opens the board', async () => {
    const w = await going(['cart', 'export', 'login', 'search'])
    for (const n of ['cart', 'export', 'login', 'search']) w.asksFor(n, `Of ${n}.`, 'finding:F1')
    w.notices.listed([waits('cart'), working('export'), working('login'), working('search')])
    await w.pass(1000)
    w.notices.listed([waits('cart'), waits('export'), waits('login'), waits('search')])
    await w.pass()
    expect(w.shown).toHaveLength(1)
    expect(w.shown[0]).toMatchObject({ title: '4 cards need you', body: 'About cart, About export, About login and 1 more' })
    w.click()
    expect(w.opened).toEqual([{ at: 'board', kind: 'build' }])
  })

  it('after a sleep, what arrived meanwhile is one, as the machines answer one by one', async () => {
    const w = await going(['cart'])
    w.notices.listed([working('cart'), working('inference-2:export', { machine: 'inference-2' })])
    await w.pass()
    w.asksFor('cart', 'A.', 'finding:F1')
    w.asksFor('inference-2:export', 'B.', 'finding:F1')
    w.notices.woke()
    w.notices.listed([waits('cart'), working('inference-2:export', { machine: 'inference-2', offline: true, running: false })])
    await w.pass(SETTLE_MS + BURST_MS + 1000)
    expect(w.shown).toEqual([])
    w.notices.listed([waits('cart'), waits('inference-2:export', 1, { machine: 'inference-2' })])
    await w.pass(WAKE_MS)
    expect(w.shown.map((s) => s.title)).toEqual(['2 cards need you'])
  })
})

describe('two machines', () => {
  const there = (over: Partial<TaskSummary> = {}) => ({ ...waits('inference-2:export', 1, { machine: 'inference-2' }), ...over })

  it('a machine that answers for the first time brings nothing to tell; what comes after is told', async () => {
    const w = await going(['cart'])
    w.asksFor('inference-2:export', 'The plan is ready.', 'turn:planning')
    w.notices.listed([working('cart'), there()])
    await w.pass()
    expect(w.shown).toEqual([])
    w.asksFor('inference-2:export', '1 finding needs your decision.', 'finding:F1')
    w.notices.listed([working('cart'), there({ needsYou: 2 })])
    await w.pass()
    expect(w.shown.map((s) => s.id)).toEqual(['card:inference-2:export'])
  })

  it('one that went away says nothing new by going, and what came meanwhile is told once it is back', async () => {
    const w = await going(['cart'])
    w.asksFor('inference-2:export', 'A.', 'finding:F1')
    w.notices.listed([working('cart'), working('inference-2:export', { machine: 'inference-2' })])
    await w.pass()
    w.notices.listed([working('cart'), working('inference-2:export', { machine: 'inference-2', running: false, offline: true })])
    await w.pass(60_000)
    expect(w.shown).toEqual([])
    w.notices.listed([working('cart'), there()])
    await w.pass()
    expect(w.shown).toHaveLength(1)
    // Away and back as it was: not again.
    w.notices.listed([working('cart'), there({ offline: true })])
    await w.pass(60_000)
    w.notices.listed([working('cart'), there()])
    await w.pass()
    expect(w.shown).toHaveLength(1)
  })
})

describe('pull requests', () => {
  it('a new one waiting for their review is told once, opens its preview, and goes when it no longer waits', async () => {
    const w = await going([])
    w.notices.inboxRead(inbox({ prs: [pr(1)] }))
    await w.pass()
    w.notices.inboxRead(inbox({ prs: [pr(1), pr(2)], seq: 2 }))
    await w.pass()
    w.notices.inboxRead(inbox({ prs: [pr(1), pr(2)], seq: 2 }))
    await w.pass()
    expect(w.shown).toEqual([{ id: 'pr:acme/shop#2', title: 'Change 2', body: "robin's pull request waits for your review.", sound: true }])
    // GitHub not answering says nothing of what is there.
    w.notices.inboxRead(inbox({ prs: [], stale: true, error: 'offline' }))
    expect(w.there.size).toBe(1)
    w.notices.inboxRead(inbox({ prs: [pr(1), pr(2, { turn: 'author' })] }))
    expect(w.there.size).toBe(0)
    // Pushed to since the review: asked again.
    w.notices.inboxRead(inbox({ prs: [pr(1), pr(2, { newCommits: 2 })] }))
    await w.pass()
    expect(w.shown.at(-1)?.body).toBe('2 new commits since your review.')
    w.click()
    expect(w.opened).toEqual([{ at: 'pr', key: 'acme/shop#2' }])
  })

  it("reviewers' comments on their own pull request are the card's need, and those there first are not told", async () => {
    const mine = (waiting: number) => inbox({ mine: [{ url: 'https://github.com/acme/shop/pull/7', waiting, changesRequested: false }] })
    const own = card('cart', { phase: 'finished', next: { action: 'done', why: '', state: 'ready' }, pr: { url: 'https://github.com/acme/shop/pull/7' } as TaskSummary['pr'] })
    const w = world()
    w.asksFor('cart', '1 review comment waits on you.', 'comment:#1')
    w.notices.listed([own])
    await w.pass()
    w.notices.inboxRead(mine(1))
    await w.pass()
    expect(w.shown).toEqual([])
    w.asksFor('cart', '3 review comments wait on you.', 'comment:#1', 'comment:#2', 'comment:#3')
    w.notices.inboxRead(mine(3))
    await w.pass()
    expect(w.shown.map((s) => s.body)).toEqual(['3 review comments wait on you.'])
  })
})

const inCart = (session = 'plan', asked: Asked | null = null) => ({ card: 'cart', session, asked })
const threadIn = (key: string, text: string): Asked => ({ ask: { key, task: 'cart', quote: { text, where: 'A decision' } }, place: { view: 'card', name: 'cart', tab: 'decisions', label: 'Decisions' } })

describe('chat replies', () => {
  it('a reply is told when Flow is not in front, and opens its chat', async () => {
    const w = await going(['cart'])
    w.notices.replied(inCart(), true)
    await w.pass()
    w.notices.replied({ chat: 'c1', title: 'Faster search' }, true)
    await w.pass()
    expect(w.shown.map((s) => [s.title, s.body])).toEqual([['About cart', 'Flow replied in the chat.'], ['Faster search', 'Flow replied in the chat.']])
    w.click()
    w.click('reply:cart')
    expect(w.opened).toEqual([{ at: 'chat', id: 'c1' }, { at: 'reply', name: 'cart', kind: 'build', session: 'plan', asked: null }])
  })

  it('one in a thread says what it is about, and its click carries that very thread; the card keeps one, the newest', async () => {
    const w = await going(['cart'])
    const [tax, stock] = [threadIn('cart/D1', 'How is tax shown?\n→ In **its own** line'), threadIn('ask:stock123', 'Stock is `held` for ten minutes')]
    w.notices.replied(inCart('thread:cart/D1', tax), true)
    await w.pass()
    w.notices.replied(inCart('thread:ask:stock123', stock), false)
    await w.pass()
    expect(w.shown.map((s) => s.body)).toEqual(['Flow replied about “How is tax shown?”.', "Flow couldn't finish its reply about “Stock is held for ten minutes”."])
    expect([...w.there.keys()]).toEqual(['reply:cart'])
    w.click('reply:cart')
    expect(w.opened).toEqual([{ at: 'reply', name: 'cart', kind: 'build', session: 'thread:ask:stock123', asked: stock }])
  })

  it('opening the card takes its reply away', async () => {
    const w = await going(['cart'])
    w.notices.replied(inCart(), true)
    await w.pass()
    expect([...w.there.keys()]).toEqual(['reply:cart'])
    w.front = { at: 'card', name: 'cart' }
    w.notices.fronted()
    expect(w.there.size).toBe(0)
  })

  it('not with Flow in front, nor once they are back in it before it is told', async () => {
    const w = await going(['cart'])
    w.front = { at: 'board', kind: 'build' }
    w.notices.replied(inCart(), true)
    await w.pass()
    w.front = null
    w.notices.replied(inCart(), true)
    await w.pass(1000)
    w.front = { at: 'board', kind: 'build' }
    await w.pass()
    expect(w.shown).toEqual([])
  })

  it('a reply that leaves the card needing them is one notification, the card’s', async () => {
    const w = await going(['cart'])
    w.asksFor('cart', 'Flow needs your answer to 2 questions before the plan can go on.', 'question:Q1', 'question:Q2')
    w.notices.replied(inCart(), true)
    await w.pass(800)
    w.notices.listed([waits('cart', 2)])
    await w.pass()
    expect(w.shown.map((s) => s.body)).toEqual(['Flow needs your answer to 2 questions before the plan can go on.'])
  })
})

describe('settled, switched off, and the icon', () => {
  it('a notification goes once its need is gone, and one for several with the last of them', async () => {
    const w = await going(['cart', 'export'])
    w.asksFor('cart', 'A.', 'finding:F1')
    w.asksFor('export', 'B.', 'finding:F1')
    w.notices.listed([waits('cart'), waits('export')])
    await w.pass()
    const settled = (n: string) => card(n, { phase: 'finished', next: { action: 'done', why: '', state: 'ready' } })
    w.notices.listed([settled('cart'), waits('export')])
    await w.pass()
    expect(w.there.size).toBe(1)
    w.notices.listed([settled('cart'), settled('export')])
    await w.pass()
    expect(w.there.size).toBe(0)
  })

  // A run that stopped, as the card's tile carries it and as its page asks it (shared/notice.ts stopKey).
  const STOP = { command: 'run', why: 'failed' }
  const at = (commandStarted: string, command = 'run') => ({ command, commandStarted }) as TaskSummary['working']
  const stoppedAt = (name: string, over: Partial<TaskSummary> = {}) =>
    card(name, { needsYou: 1, next: { action: 'run', why: '', state: 'stopped', stopped: STOP }, working: at('10:00'), ...over })
  const saysStopped = (w: ReturnType<typeof world>, name: string, ...more: string[]) =>
    w.asks.set(name, { state: 'stopped', says: 'The build stopped: the tool could not start.', asks: [...more.map((key) => ({ key })), { key: 'stopped:run:failed@10:00' }] })

  it('one that told of a run that stopped stays, said once, while other work runs on the card and the stop still stands', async () => {
    const w = await going(['cart'])
    saysStopped(w, 'cart')
    w.notices.listed([stoppedAt('cart')])
    await w.pass()
    // Flow sets a test up by itself, then a command that says nothing of its own runs: the stop is still the card's.
    const during = [
      stoppedAt('cart', { settingUp: 1 }),
      stoppedAt('cart', { next: { action: 'run', why: '', state: 'running', stopped: STOP } }),
      card('cart', { running: true, next: { action: 'run', why: '', state: 'running', stopped: null }, working: at('10:00') }),
      card('cart', { running: true, next: { action: 'run', why: '', state: 'running', stopped: null }, working: at('10:20', 'doc') })
    ]
    for (const tile of during) {
      w.notices.listed([tile])
      await w.pass(30_000)
      expect([...w.there.keys()], JSON.stringify(tile.next)).toEqual(['card:cart'])
      w.notices.listed([stoppedAt('cart')])
      await w.pass()
    }
    expect(w.shown.map((s) => s.body)).toEqual(['The build stopped: the tool could not start.'])
    expect([...w.there.keys()]).toEqual(['card:cart'])
  })

  it('and goes once that stop is gone from the card, at work or at rest, whoever started that; where the card comes to rest is told', async () => {
    const w = await going(['cart'])
    saysStopped(w, 'cart', 'finding:F1')
    w.notices.listed([stoppedAt('cart')])
    await w.pass()
    expect([...w.there.keys()]).toEqual(['card:cart'])
    // Built again from a terminal, or from another computer: no click here, and a new attempt of it runs.
    w.notices.listed([card('cart', { running: true, next: { action: 'run', why: '', state: 'running', stopped: null }, working: at('11:00') })])
    expect(w.there.size).toBe(0)
    // It went through this time. The finding still waits, and is said in the card's words now.
    w.asksFor('cart', '1 finding needs your decision.', 'finding:F1')
    w.notices.listed([waits('cart', 1, { next: { action: 'needs-you', why: '', state: 'needs_you', stopped: null } })])
    await w.pass()
    expect(w.shown.map((s) => s.body)).toEqual(['The build stopped: the tool could not start.', '1 finding needs your decision.'])
    // What asks something else stays through a run: only a stop can be over while the card works.
    w.notices.listed([working('cart')])
    expect([...w.there.keys()]).toEqual(['card:cart'])
    // Gone at rest too, with nothing run in between (the stop was settled elsewhere); the same one back later is new.
    const again = await going(['export'])
    saysStopped(again, 'export')
    again.notices.listed([stoppedAt('export')])
    await again.pass()
    again.notices.listed([card('export', { phase: 'finished', next: { action: 'done', why: '', state: 'ready', stopped: null }, working: at('10:00') })])
    expect(again.there.size).toBe(0)
    await again.pass()
    again.notices.listed([stoppedAt('export')])
    await again.pass()
    expect(again.shown.map((s) => s.body)).toEqual(['The build stopped: the tool could not start.', 'The build stopped: the tool could not start.'])
  })

  it('nor does it stay when the run was never seen: at rest without that stop, the card says what it asks now', async () => {
    const w = await going(['cart'])
    w.asks.set('cart', { state: 'stopped', says: 'The build stopped: the tool could not start.', asks: [{ key: 'finding:F1' }, { key: 'stopped:run:failed@10:00' }] })
    w.notices.listed([card('cart', { needsYou: 1, next: { action: 'run', why: '', state: 'stopped' } })])
    await w.pass()
    // Built again while this computer slept: the next list has it at rest, its finding still to decide.
    w.asksFor('cart', '1 finding needs your decision.', 'finding:F1')
    w.notices.listed([waits('cart')])
    await w.pass()
    expect(w.shown.map((s) => s.body)).toEqual(['The build stopped: the tool could not start.', '1 finding needs your decision.'])
    expect([...w.there.keys()]).toEqual(['card:cart'])
    // The same stop, still there after a look at it elsewhere: said once.
    const again = world()
    again.notices.listed([working('cart')])
    await again.pass()
    again.asks.set('cart', { state: 'stopped', says: 'The build stopped: the tool could not start.', asks: [{ key: 'stopped:run:failed@10:00' }] })
    for (const why of ['', 'again']) {
      again.notices.listed([card('cart', { needsYou: 1, next: { action: 'run', why, state: 'stopped' } })])
      await again.pass()
    }
    expect(again.shown).toHaveLength(1)
  })

  it('a click goes on to the thing while it still waits, else just to the card', async () => {
    const w = await going(['cart'])
    w.asksFor('cart', 'A.', 'finding:F1')
    w.notices.listed([waits('cart')])
    await w.pass()
    const click = w.there.get('card:cart')!
    click()
    expect(w.opened).toEqual([{ at: 'card', name: 'cart', kind: 'build', go: true }])
    w.asksFor('cart', 'B.', 'finding:F2')
    w.notices.listed([waits('cart', 2)])
    await w.pass()
    w.notices.listed([working('cart')])
    w.click()
    expect(w.opened.at(-1)).toMatchObject({ name: 'cart', go: false })
  })

  it('off is off at once: what is there goes, nothing comes, the icon is clear; back on, only what is new is told', async () => {
    const w = await going(['cart', 'export'])
    w.asksFor('cart', 'A.', 'finding:F1')
    w.asksFor('export', 'B.', 'finding:F1')
    w.notices.listed([waits('cart'), working('export')])
    await w.pass()
    w.notices.listed([waits('cart'), waits('export')])
    w.settings.on = false
    w.notices.settingsChanged()
    expect([w.there.size, w.badge]).toEqual([0, 0])
    w.notices.listed([waits('cart'), waits('export')])
    await w.pass(60_000)
    expect(w.shown).toHaveLength(1)
    w.settings.on = true
    w.notices.settingsChanged()
    w.notices.listed([waits('cart'), waits('export')])
    await w.pass(60_000)
    expect(w.shown).toHaveLength(1)
    expect(w.badge).toBe(2)
  })

  it('a kind switched off is not told, and the sound follows its switch', async () => {
    const w = await going(['cart'], { cards: false, sound: false })
    w.asksFor('cart', 'A.', 'finding:F1')
    w.notices.inboxRead(inbox())
    w.notices.listed([waits('cart')])
    w.notices.inboxRead(inbox({ prs: [pr(4)] }))
    await w.pass()
    expect(w.shown.map((s) => [s.id, s.sound])).toEqual([['pr:acme/shop#4', false]])
    expect(w.badge).toBe(2)
  })

  it('the icon says the sidebar’s number on the same data, whatever the cards are', () => {
    const mine = [{ url: 'https://github.com/acme/shop/pull/7', waiting: 2, changesRequested: false }]
    const some = [waits('a'), working('b'), ready('c'), card('d', { kind: 'review', phase: 'triage' as TaskSummary['phase'] }),
      card('e', { next: { action: 'run', why: '', state: 'stopped' } }), waits('f', 1, { done: { finished: '2026-12-01' } as TaskSummary['done'] }),
      card('g', { phase: 'finished', pr: { url: 'https://github.com/acme/shop/pull/7' } as TaskSummary['pr'] })]
    for (let bits = 0; bits < 1 << some.length; bits++) {
      const tasks = some.filter((_, i) => bits & (1 << i))
      const w = world()
      const i = inbox({ prs: [pr(1), pr(2, { turn: 'author' })], mine })
      w.notices.listed(tasks)
      w.notices.inboxRead(i)
      const side = whatNeedsYou(tasks, i)
      expect(w.badge).toBe(side.build + side.review)
      w.notices.dispose()
    }
  })

  it('macOS is asked about notifications once there is something to tell of, never before', async () => {
    const w = world()
    w.notices.listed([])
    expect(w.prepared).toBe(0)
    w.notices.listed([working('cart')])
    expect(w.prepared).toBeGreaterThan(0)
  })

  it('not answered yet: the icon counts, and nothing is read, told or asked of macOS; answered, what waits is known', async () => {
    const w = await going(['cart', 'export'], { on: null })
    w.asksFor('cart', 'A.', 'finding:F1')
    w.asksFor('export', 'B.', 'finding:F1')
    w.notices.listed([waits('cart'), working('export')])
    w.notices.inboxRead(inbox({ prs: [pr(4)] }))
    w.notices.replied({ chat: 'c1', title: 'Refunds' }, true)
    await w.pass(60_000)
    expect([w.badge, w.counts.at(-1), w.prepared, w.shown.length, w.reads.length]).toEqual([2, 2, 0, 0, 0])
    w.settings.on = true
    w.notices.settingsChanged()
    w.notices.listed([waits('cart'), working('export')])
    await w.pass(60_000)
    expect(w.shown).toEqual([])
    w.notices.listed([waits('cart'), waits('export')])
    await w.pass()
    expect(w.shown.map((s) => s.id)).toEqual(['card:export'])
  })
})
