// A review the person stops, on demo data: FLOW_APP_DEMO_REVIEW_RUNNING names the review cards (comma-separated)
// whose review is running, 6 of its 10 reviews in. Stop ends it as the person's own stop: the status carries no stop
// of the card's, only the last attempt as bin/flow last_view writes it (who stopped it, how long it ran, its log, and
// what starting again keeps). Review again carries on (the run says so from its first progress, then finishes);
// started with `--force` it starts from the beginning.
import type { TaskStatus } from '../shared/types'

const KEPT = { mode: 'carry_on', done: 6, of: 10, unit: 'reviews' } as const
const LOG = 'logs/app-review-20261217-101500.log'
type Phase = 'running' | 'stopped' | 'carrying' | 'over'

export class DemoStopped {
  private cards = new Map<string, Phase>((process.env.FLOW_APP_DEMO_REVIEW_RUNNING ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    .map((name) => [name, 'running']))

  /** Stop on the card: the running review ends, stopped by the person. False when none of this demo's runs. */
  stop(name: string): boolean {
    const at = this.cards.get(name)
    if (!at || at === 'stopped') return false
    this.cards.set(name, 'stopped')
    return true
  }

  /** The review started again after the stop (`over`: with Start over's flag): it runs `ms`, then it is finished. */
  again(name: string, over: boolean, ms: number): boolean {
    if (this.cards.get(name) !== 'stopped') return false
    this.cards.set(name, over ? 'over' : 'carrying')
    setTimeout(() => this.cards.delete(name), ms)
    return true
  }

  /** A review card's status as `flow status --json` gives it while that review runs, and after the person stopped it. */
  over(name: string, s: TaskStatus): TaskStatus {
    const at = this.cards.get(name)
    if (!at) return s
    const began = new Date(Date.now() - 12 * 60_000).toISOString()
    const working = { command: 'review', phase: 'reviews', step: 1, of: 3, label: 'Review it', steps: ['Review it', 'Try it end to end', 'Write the walkthrough'],
      count: at === 'over' ? { done: 0, of: 10, unit: 'reviews' } : { done: 6, of: 10, unit: 'reviews' }, started: began, command_started: began, pid: 4242, log: LOG }
    if (at === 'stopped')
      return { ...s, running: [], working: { ...working, state: 'stopped', chosen: { by: 'you', at: new Date().toISOString() } },
        next: { ...(s.next ?? { action: 'review', why: '' }), state: 'needs_you', stopped: null,
          last: { command: 'review', why: 'you', error: null, at: new Date().toISOString(), ran_s: 720, log: LOG, resume: KEPT, start_over: '--force' } } } as TaskStatus
    const resumed = at === 'carrying' ? { resumed: KEPT } : at === 'over' ? { resumed: { mode: 'again' } } : {}
    return { ...s, running: [{ lock: 'review', command: 'review', pid: 4242 }], working: { ...working, state: 'running', ...resumed },
      next: { ...(s.next ?? { action: 'review', why: '' }), state: 'running', stopped: null, last: null } } as TaskStatus
  }
}
