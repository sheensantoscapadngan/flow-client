// Tells the other windows of a turn one of them sent (shared/turnshare.ts), and keeps turns of one chat about
// repositories in order: with two windows on it, a message sent in each goes one after the other.
import type { Attachment } from '../shared/chat'
import type { StreamLine } from '../shared/types'
import type { SharedTurn, TurnShare } from '../shared/turnshare'

/** A window, as far as this needs one (Electron's WebContents). */
export interface Peer {
  id: number
  send: (channel: string, v: unknown) => void
}

/** What a turn answers when Stop came while its message still waited for the turn before it: Flow never got it. */
export const UNSENT = { unsent: true } as const

export class TurnSharer {
  private running = new Map<string, SharedTurn>()
  /** Over once every turn of the chat so far is. */
  private last = new Map<string, Promise<unknown>>()
  /** Messages waiting for the turn before them, with the window that sent each. */
  private waiting = new Set<{ from: number; name: string; drop: () => void }>()

  constructor(private windows: () => Peer[]) {}

  /** The turns running now, for a window that opens in the middle of one. */
  now(): SharedTurn[] {
    return [...this.running.values()]
  }

  /** Stop, clicked `from` a window. The others hear it first: what waits in their queue goes back to the box when the
   * turn ends, as it does where Stop was clicked. A message of this window's that still waits is what it stops, never
   * the other window's answer it waits for. */
  async stop<T>(from: number, name: string, session: string, go: () => Promise<T>): Promise<T | void> {
    if (session !== 'repo') return go()
    const own = [...this.waiting].filter((w) => w.from === from && w.name === name)
    if (own.length) return own.forEach((w) => w.drop())
    this.tell(from, { name, session, stop: true })
    try {
      return await go()
    } catch (e) {
      this.tell(from, { name, session, stop: false })
      throw e
    }
  }

  /** Tells every window but `from` (null: every one). */
  private tell(from: number | null, v: TurnShare) {
    for (const w of this.windows()) if (w.id !== from) w.send('turn-share', v)
  }

  /** Runs a turn `from` a window: the others hear its start, lines and end. */
  async run<T>(from: number, turn: SharedTurn, said: { text: string; files: Attachment[] }, onLine: (l: StreamLine) => void, go: (onLine: (l: StreamLine) => void) => Promise<T>): Promise<T | typeof UNSENT> {
    // Only a chat about repositories is in both windows; a card's conversations have their own order (the engine's).
    if (turn.session !== 'repo') return go(onLine)
    const before = this.last.get(turn.name)
    const run = (async () => {
      if (before) {
        let drop!: () => void
        const dropped = new Promise<true>((yes) => (drop = () => yes(true)))
        const waits = { from, name: turn.name, drop }
        this.waiting.add(waits)
        const unsent = await Promise.race([before.then(() => false), dropped])
        this.waiting.delete(waits)
        if (unsent) return UNSENT
        // The window that sent the one before hears that it ended first, so it follows this one from its start.
        await new Promise((next) => setImmediate(next))
      }
      const tell = (v: TurnShare) => this.tell(from, v)
      // The window that sent it too: its page may have been loaded again meanwhile, and follows the turn as the others do.
      const end = (how: { ok: boolean; error?: string }) => this.tell(null, { ...turn, end: how })
      this.running.set(turn.id, turn)
      tell({ ...turn, start: { ...said, at: new Date().toISOString() } })
      try {
        const r = await go((l) => (tell({ ...turn, line: l }), onLine(l)))
        this.running.delete(turn.id)
        end({ ok: true })
        return r
      } catch (e) {
        this.running.delete(turn.id)
        end({ ok: false, error: String((e as Error)?.message ?? e) })
        throw e
      }
    })()
    // A message given back leaves the turn it waited for running: the next one waits for that.
    const last = Promise.allSettled([before, run])
    this.last.set(turn.name, last)
    void last.then(() => this.last.get(turn.name) === last && this.last.delete(turn.name))
    return run
  }
}
