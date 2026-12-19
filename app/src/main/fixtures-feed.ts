// The demo data's push (FLOW_APP_DEMO_FEED=1): GET /api/feed as flow home streams it (shared/feed.ts), so an e2e spec
// can check a change reaches the open card through the app's whole push path: main/feed.ts's stream and its health,
// the preload's `card-push`, renderer/src/push.ts laying it over the card. A spec sends a line from the main process
// with `__flowFeed.send(line)`, once `__flowFeed.cards()` lists the card it is for (`__flowFeed.board()`: once a
// stream watches the boards). Without the setting the demo data
// has no feed, as an older Flow: its machine is `old` and every view polls.
import type { FeedLine } from '../shared/feed'

export const demoFeedOn = () => process.env.FLOW_APP_DEMO_FEED === '1'

/** As flow home beats (lib/flowowner.py): a stream quiet longer than BEAT_DEAD_MS is dead. */
const BEAT_MS = 10_000

interface Stream {
  cards: string[]
  board: boolean
  onLine: (l: FeedLine) => void
}

export class DemoFeed {
  private streams = new Set<Stream>()

  constructor() {
    ;(globalThis as { __flowFeed?: unknown }).__flowFeed = {
      /** A line to every open stream that watches its card (a `board` line to those that watch the board). */
      send: (l: FeedLine) => {
        for (const s of this.streams)
          if (l.type === 'board' ? s.board : 'card' in l && s.cards.includes(l.card)) s.onLine(l)
      },
      /** The cards the open streams watch now. */
      cards: () => [...new Set([...this.streams].flatMap((s) => s.cards))],
      /** Whether an open stream watches the boards. */
      board: () => [...this.streams].some((s) => s.board)
    }
  }

  /** One stream: `hello`, then a beat every BEAT_MS and what a spec sends, until the app closes it. */
  feed(cards: string[], board: boolean, onLine: (l: FeedLine) => void, signal: AbortSignal): Promise<void> {
    const s: Stream = { cards, board, onLine }
    this.streams.add(s)
    onLine({ type: 'hello', revs: {}, api: 24 })
    const beat = setInterval(() => onLine({ type: 'beat' }), BEAT_MS)
    return new Promise<void>((done) => {
      const end = () => {
        clearInterval(beat)
        this.streams.delete(s)
        done()
      }
      if (signal.aborted) end()
      else signal.addEventListener('abort', end, { once: true })
    })
  }
}
