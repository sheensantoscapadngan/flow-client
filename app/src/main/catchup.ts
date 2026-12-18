// Catching up after the Mac sleeps (design.md section 13): on resume the SSH connections are woken, then every known
// card's events since its cursor are read (Homes.catchUp) and sent to the windows, so open cards, their stops, and the
// boards update without a reload. A machine whose connection comes back up later (from down or
// connecting) catches up its own cards then. A machine that still doesn't answer keeps its cursors for next time.
import type { FlowEvent } from '../shared/types'
import { parseKey, type Homes, type Unreachable } from './homes'
import type { MachineStatus } from './ssh'

/** What the windows get: each card with new events (by its key), and the machines that didn't answer. */
export interface CaughtUp {
  cards: { task: string; events: FlowEvent[] }[]
  unreachable: Unreachable[]
}

interface Connections {
  wake(): Promise<void>
  on(event: 'status', listener: (s: MachineStatus) => void): unknown
}

export class CatchUp {
  private running: Promise<void> | null = null
  private again: (string | null)[] | 'all' | null = null
  private state = new Map<string, MachineStatus['state']>()

  /** `busy`: told true when a catch-up after a sleep starts and false when it ends, so the window can say it is
   * catching up instead of showing cards that sit still meanwhile. */
  constructor(private homes: Pick<Homes, 'catchUp' | 'keys'>, private ssh: Connections, private send: (c: CaughtUp) => void,
    private busy: (on: boolean) => void = () => {}) {
    ssh.on('status', (s) => {
      const was = this.state.get(s.host)
      this.state.set(s.host, s.state)
      // Back up: its cards catch up (the first connection too, since cursors are kept across restarts).
      if (s.state === 'up' && was !== 'up') void this.run([s.host])
    })
  }

  /** After the Mac wakes: the connections first, then every card. */
  async resume(): Promise<void> {
    this.busy(true)
    try {
      await this.ssh.wake().catch(() => {})
      await this.run('all')
    } finally {
      this.busy(false)
    }
  }

  /** Every card (`all`), or those of some machines (null: this Mac). One run at a time; asks in between are merged
   * into one more run. */
  run(which: (string | null)[] | 'all'): Promise<void> {
    if (this.running) {
      this.again = which === 'all' || this.again === 'all' ? 'all' : [...new Set([...(this.again ?? []), ...which])]
      return this.running
    }
    this.running = (async () => {
      try {
        let next: (string | null)[] | 'all' | null = which
        while (next) {
          this.again = null
          await this.once(next)
          next = this.again
        }
      } finally {
        this.running = null
      }
    })()
    return this.running
  }

  private async once(which: (string | null)[] | 'all') {
    const keys = this.homes.keys().filter((k) => which === 'all' || which.includes(parseKey(k).machine))
    // This Mac's cards apart: its home not answering throws, and must not lose what the other machines sent.
    const parts = await Promise.all([keys.filter((k) => !parseKey(k).machine), keys.filter((k) => parseKey(k).machine)]
      .map((ks) => (ks.length ? this.homes.catchUp(ks).catch(() => null) : null)))
    const events = parts.flatMap((p) => p?.events ?? [])
    const unreachable = parts.flatMap((p) => p?.unreachable ?? [])
    if (events.length || unreachable.length) this.send({ cards: events.map((e) => ({ task: e.key, events: e.events })), unreachable })
  }
}
