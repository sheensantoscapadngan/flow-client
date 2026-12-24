// Busy demo cards (FLOW_APP_DEMO_BUSY=1): every demo card has two things running at once, as the card's owner lists
// them (shared/intent.ts RegistryEntry): the review being written up (it holds the walkthrough) and a test pass (it
// holds the app), each with progress that moves with the clock. What the person asks for that needs the app (Test
// again, Show it working, Go ahead, Give it to Flow, a replay) is saved until the test pass is done, as the owner
// saves it, with what it waits for and Cancel; everything else is done at once, beside both. Stop on an entry ends it.
// Flow's reply in a chat is listed too while it runs, as the owner lists a conversation's turn.
// The timing and no-refusal guards (instant, tabs-speed, open-speed, no-refusal specs) run on these cards.
import type { CardIntent, IntentAnswer, IntentBody, RegistryEntry } from '../shared/intent'
import type { TaskStatus } from '../shared/types'

export const busyOn = () => process.env.FLOW_APP_DEMO_BUSY === '1'

/** The kinds that need the card's app (lib/flowintent.py: their wants hold `app`): saved behind the test pass. */
const NEEDS_APP = new Set(['test.again', 'test.show', 'step.unblock', 'go_ahead', 'replay.start', 'start.test'])
/** The kinds that write the code, which the test pass reads meanwhile (Run their code): saved behind it too. */
const WRITES_CODE = new Set(['start.run-code'])

/** How long the demo's test pass has left, from the app's start. */
const TEST_ETA_S = 360

const iso = (ms: number) => new Date(ms).toISOString()

interface Busy {
  writeup: boolean
  test: boolean
  saved: CardIntent[]
  rev: number
  applied: string[]
  /** The conversations Flow is answering in now (a session: `discuss`, `plan`, `chat:<id>`, `thread:<key>`). */
  turns: string[]
}

/** A turn's running code, as the engine names each conversation's (bin/flow hold). */
const turnCode = (session: string) => (session === 'discuss' || session === 'plan' ? `running.${session}` : session.startsWith('thread:') ? 'running.thread' : 'running.chat')

export class DemoBusy {
  private cards = new Map<string, Busy>()
  private began = Date.now()

  private of(card: string): Busy {
    let b = this.cards.get(card)
    if (!b) this.cards.set(card, (b = { writeup: true, test: true, saved: [], rev: 1, applied: [], turns: [] }))
    return b
  }

  /** The progress of one demo entry, `within` its step by the clock. */
  private working(command: string, phase: string, label: string, estimate: number, step: number, of: number) {
    const now = Date.now()
    const took = (now - this.began) / 1000
    return { command, phase, label, step, of, state: 'running', started: iso(this.began), command_started: iso(this.began),
      estimate_s: estimate, last_output: iso(now), pid: 1, count: { done: Math.min(34, Math.floor(took / 4)), of: 35, unit: 'parts' }, took: [] }
  }

  /** The card's status as the owner shows it while both run: its entries, its saved requests, `rev`. */
  over(card: string, s: TaskStatus): TaskStatus {
    if (!busyOn()) return s
    const b = this.of(card)
    const entries: RegistryEntry[] = []
    if (b.writeup)
      entries.push({ id: `w-${card}-writeup`, what: { code: 'running.review.writeup' }, holds: { walkthrough: 'x' }, by: 'you',
        started: iso(this.began), where: { kind: 'service' }, stop: { how: 'signal', confirm: false },
        working: this.working('review', 'doc', 'Write the walkthrough', 1200, 3, 3) })
    if (b.test)
      entries.push({ id: `w-${card}-test`, what: { code: 'running.test' }, holds: { code: 'read', app: 'drive' }, by: 'you',
        started: iso(this.began), where: { kind: 'service' }, stop: { how: 'signal', confirm: false },
        working: this.working('test', 'test', 'Try it end to end', TEST_ETA_S, 1, 1) })
    for (const session of b.turns)
      entries.push({ id: `w-${card}-turn-${session}`, what: { code: turnCode(session) }, holds: { [`conversation:${session.replace(':', '-')}`]: 'turn' }, by: 'you',
        started: iso(this.began), where: { kind: 'service' }, stop: { how: 'signal', confirm: false } })
    return { ...s, entries, intents: b.saved.map((i) => ({ ...i })), applied: [...b.applied], rev: b.rev }
  }

  /** Flow's reply in one of the card's conversations: listed while it runs. Returns what ends it. */
  turn(card: string, session: string): () => void {
    if (!busyOn()) return () => {}
    const b = this.of(card)
    b.turns = [...b.turns, session]
    b.rev++
    return () => {
      b.turns = b.turns.filter((x) => x !== session)
      b.rev++
    }
  }

  /** A request on a busy card: saved when it needs the app while the test pass runs; null for one done as usual. */
  intent(card: string, body: IntentBody): IntentAnswer | null {
    if (!busyOn()) return null
    const b = this.of(card)
    if (body.kind === 'intent.cancel') return this.cancel(card, String(body.args.intent ?? ''))
    const res = NEEDS_APP.has(body.kind) ? 'app' : WRITES_CODE.has(body.kind) ? 'code' : null
    if (!b.test || !res) return null
    const same = b.saved.find((i) => i.kind === body.kind)
    const waits = { res, behind: `w-${card}-test`, what: { code: 'running.test' }, eta_s: TEST_ETA_S }
    b.rev++
    if (same) return { id: same.id, state: 'saved', waits, merged: true, rev: b.rev }
    b.saved.push({ id: body.id, kind: body.kind, args: body.args, by: 'you', from: 'app', created: iso(Date.now()), state: 'saved', waits,
      reason: { code: `wait.${res}`, fields: { what: 'running.test', eta_s: TEST_ETA_S } } })
    return { id: body.id, state: 'saved', waits, rev: b.rev }
  }

  /** Whether the test pass, which reads the code, holds it: an edit asked for in a chat is kept meanwhile. */
  holdsCode(card: string): boolean {
    return busyOn() && this.of(card).test
  }

  /** Edits a chat keeps until the code is free (lib/flowintent.py chat.edit): one request per chat, more of them added
   * to it. The demo's lets go of it with the rest once the test pass ends. */
  keepEdit(card: string, chat: string, edit: string) {
    const b = this.of(card)
    const was = b.saved.find((i) => i.kind === 'chat.edit' && i.args?.chat === chat)
    if (was) was.args = { chat, edits: [...(was.args!.edits as string[]), edit] }
    else b.saved.push({ id: `chat-edit-${card}-${chat}`, kind: 'chat.edit', args: { chat, edits: [edit] }, by: 'you', from: 'service', created: iso(Date.now()), state: 'saved',
      waits: { res: 'code', behind: `w-${card}-test`, what: { code: 'running.test' }, eta_s: TEST_ETA_S } })
    b.rev++
  }

  /** A records-only request done at once on a busy card: the owner lists it as applied. */
  applied(card: string, id: string) {
    if (!busyOn()) return
    const b = this.of(card)
    b.applied = [...b.applied, id].slice(-200)
    b.rev++
  }

  cancel(card: string, id: string): IntentAnswer {
    const b = this.of(card)
    const i = b.saved.find((x) => x.id === id)
    b.saved = b.saved.filter((x) => x.id !== id)
    b.rev++
    return { id, state: i ? 'cancelled' : 'done', rev: b.rev }
  }

  /** Stop on one entry (or every one): it ends, and what waited for the app is no longer held by it. */
  stop(card: string, entry: string | null): boolean {
    if (!busyOn()) return false
    const b = this.of(card)
    if (!entry || entry.endsWith('-writeup')) b.writeup = false
    if (!entry || entry.endsWith('-test')) b.test = false
    // Nothing holds the app now: what was saved starts, as the owner drains it (the demo just lets it go).
    if (!b.test) b.saved = []
    b.rev++
    return true
  }
}
