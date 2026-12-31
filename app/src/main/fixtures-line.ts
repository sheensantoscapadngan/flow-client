// The demo's stand-in for a machine's line (design.md section 55; FLOW_APP_DEMO_LINE names the cards, comma-separated).
// The demo machine works on DEMO_AT_A_TIME changes at a time and all of its turns are taken, with one change already
// waiting. A named card's build, once its plan is approved, is saved and waits its turn behind that one, as the card's
// owner saves it (lib/flowintent.py DUE build). Build next moves it first; taking it out of the line takes the saved
// build back, and Build puts it at the end of the line again. Nothing here ever gets its turn: the specs are about what
// a card that waits says and offers. All of it invented demo data.
import type { IntentAnswer, IntentBody, Waits } from '../shared/intent'
import type { TaskStatus } from '../shared/types'

export const DEMO_AT_A_TIME = 3
/** The change that already waits, ahead of the named cards. */
const AHEAD = '\u0000ahead'

export const demoLineCards = (): string[] =>
  (process.env.FLOW_APP_DEMO_LINE ?? '').split(',').map((s) => s.trim()).filter(Boolean)

export class DemoLine {
  private named = new Set(demoLineCards())
  /** The ones that wait, the first going first. */
  private order: string[] = [AHEAD]

  /** Whether a build asked for on this card waits its turn rather than starting. */
  takes(card: string): boolean {
    return this.named.has(card)
  }

  /** The card's build was asked for (Build): it goes to the end of the line. */
  join(card: string) {
    if (!this.order.includes(card)) this.order.push(card)
  }

  private id = (card: string) => `line-${card}`

  private waits(card: string): Waits | null {
    const at = this.order.indexOf(card)
    return at < 0 ? null : { res: 'turn', behind: null, n: at + 1, of: DEMO_AT_A_TIME }
  }

  /** The card's status while its build waits: plan approved, the build saved, its place in line. */
  over(card: string, s: TaskStatus): TaskStatus {
    const waits = this.waits(card)
    if (!waits) return s
    return { ...s, line: { asked: 1 }, next: { action: 'run', why: 'the build waits its turn on this machine', state: 'running' },
      intents: [...(s.intents ?? []), { id: this.id(card), kind: 'start.run', args: {}, by: 'flow', state: 'saved' as const, waits,
        reason: { code: 'wait.turn', fields: { n: waits.n, of: waits.of } } }] }
  }

  /** Build next: first among the ones that wait. */
  intent(card: string, body: IntentBody): IntentAnswer | null {
    if (body.kind !== 'line.first' || !this.named.has(card)) return null
    if (!this.order.includes(card)) return { id: body.id, state: 'failed', reason: { code: 'failed.engine' } }
    this.order = [card, ...this.order.filter((c) => c !== card)]
    return { id: body.id, state: 'done' }
  }

  /** Taken out of the line: the saved build is taken back, and the card offers Build again. */
  cancel(card: string, id: string): IntentAnswer | null {
    if (id !== this.id(card) || !this.order.includes(card)) return null
    this.order = this.order.filter((c) => c !== card)
    return { id, state: 'cancelled' }
  }
}
