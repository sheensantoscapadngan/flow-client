// What the notifications go by (main/noticewatch.ts), on a fake clock: one listing for a burst of lines, none where a
// window listed the cards already, a slow check only while a stream is down, and the inbox asked only while no window
// asks. Nothing reads a card's status here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { INBOX_QUIET_MS, NoticeWatch, SAFE_MS, SLOW_MS, SOON_MS } from '../../src/main/noticewatch'
import { BOARD_KEY, type CardPush, type FeedState } from '@shared/feed'
import type { Inbox } from '@shared/inbox'
import type { TaskSummary } from '@shared/types'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function world({ healthy = true, machines = [] as string[] } = {}) {
  let push: (p: CardPush) => void = () => {}
  let state: (s: FeedState) => void = () => {}
  const w = { watched: 0, lists: 0, given: 0, inboxes: [] as (number | undefined)[], read: 0, fail: false, answer: null as ((i: Inbox) => void) | null }
  const watch = new NoticeWatch({
    feed: {
      watch: (k) => (expect(k).toBe(BOARD_KEY), w.watched++, { machine: null, healthy } as FeedState), unwatch: () => void w.watched--,
      onPush: (l) => ((push = l), () => (push = () => {})), onState: (l) => ((state = l), () => (state = () => {}))
    },
    machines: () => machines,
    tasks: async () => {
      w.lists++
      if (w.fail) throw new Error('not answering')
      return [] as TaskSummary[]
    },
    inbox: (after, _wait, signal) => new Promise((done, no) => {
      w.inboxes.push(after)
      w.answer = done
      signal.addEventListener('abort', () => no(new Error('aborted')))
    }),
    listed: () => void w.given++, inboxRead: () => void w.read++
  })
  watch.start()
  return Object.assign(w, { watch, board: (rev = 1) => push({ key: BOARD_KEY, line: { type: 'board', rev } } as CardPush), state: (s: FeedState) => state(s),
    pass: (ms: number) => vi.advanceTimersByTimeAsync(ms) })
}

describe('the boards, watched from the main process', () => {
  it('a burst of lines is one listing, and a window’s own listing saves it', async () => {
    const w = world()
    await w.pass(0)
    expect([w.watched, w.lists, w.given]).toEqual([1, 1, 1])
    for (let i = 0; i < 10; i++) w.board(i)
    await w.pass(SOON_MS)
    expect(w.lists).toBe(2)
    w.board()
    await w.pass(SOON_MS / 2)
    w.watch.windowListed([], Date.now())
    await w.pass(SOON_MS)
    expect([w.lists, w.given]).toEqual([2, 3])
  })

  it('with every stream up nothing is polled but a safety check; with one down it is asked slowly', async () => {
    const up = world({ machines: ['inference-2'] })
    up.state({ machine: 'inference-2', healthy: true } as FeedState)
    await up.pass(SAFE_MS - SLOW_MS)
    expect(up.lists).toBe(1)
    await up.pass(2 * SLOW_MS)
    expect(up.lists).toBe(2)
    up.state({ machine: 'inference-2', healthy: false } as FeedState)
    await up.pass(4 * SLOW_MS)
    expect(up.lists).toBe(6)
    // Back: what it did not say meanwhile is read at once.
    up.state({ machine: 'inference-2', healthy: true } as FeedState)
    await up.pass(SOON_MS)
    expect(up.lists).toBe(7)
  })

  it('a Flow that doesn’t answer is asked again, and says nothing of the cards', async () => {
    const w = world()
    w.fail = true
    await w.pass(0)
    w.board()
    await w.pass(SOON_MS)
    expect(w.given).toBe(1)
    w.fail = false
    w.board()
    await w.pass(SOON_MS)
    expect(w.given).toBe(2)
  })

  it('the inbox is one long request, left to a window that asks, and stopping ends it all', async () => {
    const w = world()
    await w.pass(0)
    expect(w.inboxes).toEqual([undefined])
    w.answer!({ seq: 4 } as Inbox)
    await w.pass(1000)
    expect([w.read, w.inboxes]).toEqual([1, [undefined, 4]])
    w.watch.windowInbox({ seq: 5 } as Inbox)
    w.answer!({ seq: 5 } as Inbox)
    await w.pass(INBOX_QUIET_MS - 1000)
    expect(w.inboxes).toHaveLength(2)
    await w.pass(2000)
    expect(w.inboxes).toEqual([undefined, 4, 5])
    w.watch.stop()
    await w.pass(SAFE_MS)
    expect([w.watched, w.lists, w.inboxes.length]).toEqual([0, 1, 3])
  })
})
