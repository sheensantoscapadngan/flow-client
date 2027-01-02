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
  /** The turns not over yet, with the window that sent each, and how to give back one that still waits for the turn
   * before it. */
  private sent = new Set<{ from: number | null; name: string; drop?: () => void }>()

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
    const waiting = [...this.sent].filter((x) => x.name === name && x.drop)
    const own = waiting.filter((x) => x.from === from)
    if (own.length) return own.forEach((x) => x.drop!())
    // A window whose own message waits has nothing stopped: that one goes out next.
    const told = this.windows().filter((w) => w.id !== from && !waiting.some((x) => x.from === w.id))
    const tell = (stop: boolean) => told.forEach((w) => w.send('turn-share', { name, session, stop }))
    tell(true)
    try {
      return await go()
    } catch (e) {
      tell(false)
      throw e
    }
  }

  /** A window's page was loaded again: what it had sent is no longer its own, and it hears of it as the others do. */
  left(window: number) {
    for (const x of this.sent) if (x.from === window) x.from = null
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
    const sent: { from: number | null; name: string; drop?: () => void } = { from, name: turn.name }
    this.sent.add(sent)
    const run = (async () => {
      if (before) {
        const dropped = new Promise<true>((yes) => (sent.drop = () => yes(true)))
        const unsent = await Promise.race([before.then(() => false), dropped])
        sent.drop = undefined
        if (unsent) return UNSENT
        // The window that sent the one before hears that it ended first, so it follows this one from its start.
        await new Promise((next) => setImmediate(next))
      }
      const tell = (v: TurnShare) => this.tell(sent.from, v)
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
    })().finally(() => this.sent.delete(sent))
    // A message given back leaves the turn it waited for running: the next one waits for that.
    const last = Promise.allSettled([before, run])
    this.last.set(turn.name, last)
    void last.then(() => this.last.get(turn.name) === last && this.last.delete(turn.name))
    return run
  }
}
