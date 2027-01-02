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

export class TurnSharer {
  private running = new Map<string, SharedTurn>()
  private last = new Map<string, Promise<unknown>>()

  constructor(private windows: () => Peer[]) {}

  /** The turns running now, for a window that opens in the middle of one. */
  now(): SharedTurn[] {
    return [...this.running.values()]
  }

  /** Stop, clicked `from` a window. The others hear it first: what waits in their queue goes back to the box when the
   * turn ends, as it does where Stop was clicked. */
  async stop<T>(from: number, name: string, session: string, go: () => Promise<T>): Promise<T> {
    if (session !== 'repo') return go()
    this.tell(from, { name, session, stop: true })
    try {
      return await go()
    } catch (e) {
      this.tell(from, { name, session, stop: false })
      throw e
    }
  }

  private tell(from: number, v: TurnShare) {
    for (const w of this.windows()) if (w.id !== from) w.send('turn-share', v)
  }

  /** Runs a turn `from` a window: the others hear its start, lines and end. */
  async run<T>(from: number, turn: SharedTurn, said: { text: string; files: Attachment[] }, onLine: (l: StreamLine) => void, go: (onLine: (l: StreamLine) => void) => Promise<T>): Promise<T> {
    // Only a chat about repositories is in both windows; a card's conversations have their own order (the engine's).
    if (turn.session !== 'repo') return go(onLine)
    const before = this.last.get(turn.name)
    const run = (async () => {
      if (before) {
        await before.catch(() => {})
        // The window that sent the one before hears that it ended first, so it follows this one from its start.
        await new Promise((next) => setImmediate(next))
      }
      const tell = (v: TurnShare) => this.tell(from, v)
      this.running.set(turn.id, turn)
      tell({ ...turn, start: { ...said, at: new Date().toISOString() } })
      try {
        const r = await go((l) => (tell({ ...turn, line: l }), onLine(l)))
        this.running.delete(turn.id)
        tell({ ...turn, end: { ok: true } })
        return r
      } catch (e) {
        this.running.delete(turn.id)
        tell({ ...turn, end: { ok: false, error: String((e as Error)?.message ?? e) } })
        throw e
      }
    })()
    this.last.set(turn.name, run)
    try {
      return await run
    } finally {
      if (this.last.get(turn.name) === run) this.last.delete(turn.name)
    }
  }
}
