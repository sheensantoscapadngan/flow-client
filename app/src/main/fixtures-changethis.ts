// Change on anything the demo's build cards show (design.md section 49), as the engine has it (lib/flowchange.py, bin/flow
// thread_change): a message that asks for a change in a part's own conversation ("Change this: …", or settling on one:
// "Yes, let's do that") is worked out as the same part back, changed, in its own form (a diagram as a diagram, a request
// and response as JSON, anything else as its sentence); a question proposes nothing. Make this change is a decision Flow
// makes on a built card and goes into the plan before. All of it invented demo data.
import { passageOf, type DecisionRequest } from '../shared/record'
import type { ItemChange, ProposedChange } from '../shared/changethis'
import type { StreamLine, TaskStatus } from '../shared/types'
import { removeChange } from './fixtures-remove'

const ASKS = /^Change this:\s*/i
const SETTLES = /^(yes,? )?(let['\u2019]s|please|do|make) .*\b(that|it|this)\b/i
const PLAN = /^Change the plan: (.+)$/s

const firstLine = (t: string) => t.split(/\.+\s+Why:/)[0].split('\n').map((x) => x.replace(/^(Was|Now|Expected|Saw):\s*/, '').trim()).find((x) => x && !x.startsWith('```')) ?? t.trim()
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1).replace(/[.!\s]+$/, '')

export class DemoChangeThis {
  private kept = new Map<string, ItemChange[]>()
  private n = 0

  private of(name: string): ItemChange[] {
    if (!this.kept.has(name)) this.kept.set(name, [])
    return this.kept.get(name)!
  }

  /** The change a thread's turn worked out, or null when the person only asked. `first`: its first message, which
   * quotes the part. Kept, the one it replaces put aside. */
  propose(name: string, key: string, message: string, first: string, lines: readonly StreamLine[]): ProposedChange | null {
    const said = message.replace(/^About this passage \([\s\S]*?\n\n(?=[^>\n])/, '').trim()
    const before = [...lines].reverse().find((l) => l.type === 'flow' && l.event === 'change_proposed') as { change?: ProposedChange } | undefined
    const adjusts = Boolean(before && this.of(name).some((c) => c.id === before.change?.id && c.state === 'open'))
    if (!ASKS.test(said) && !SETTLES.test(said) && !adjusts) return null
    const words = capital(said.replace(ASKS, '')) || 'It is different'
    const part = passageOf(first)?.text ?? ''
    const diagram = /```mermaid\n([\s\S]*?)\n```/.exec(part)?.[1]
    const code = diagram ? null : (/```\w*\n([\s\S]*?)\n```/.exec(part)?.[1] ?? (/^\s*[{[]/.test(part) ? part : null))
    const api = !diagram && !code && /\b(GET|POST|PUT|PATCH|DELETE) \//.test(part)
    const change: ProposedChange = {
      id: `ch-demo${String(++this.n).padStart(5, '0')}`, summary: words, form: diagram ? 'diagram' : code || api ? 'code' : 'text', language: code || api ? 'json' : '',
      before: diagram ?? code ?? (api ? '{\n  "file": "orders.csv",\n  "rows": 1204\n}' : firstLine(part)),
      after: diagram ? `${diagram}\n  Note over ${/participant (\w+)/.exec(diagram)?.[1] ?? 'A'}: ${words.replace(/[;:#]/g, ' ')}` : code ? `${code}\n// ${words}`
        : api ? '{\n  "file": "orders.csv",\n  "rows": 1204,\n  "total": 48210\n}' : `${words}.`,
      also: ['The test for it checks the new behavior'], stays: ['Everything else on this page'],
      breaks: api ? 'A client that refuses fields it does not know has to allow this one first.' : '',
      ...removeChange(name, said)?.change
    }
    for (const c of this.of(name)) if (c.key === key && c.state === 'open') c.state = 'dismissed'
    this.of(name).push({ id: change.id, key, state: 'open', summary: change.summary, at: new Date().toISOString() })
    return change
  }

  /** Make this change, Not now or Cancel. `record` keeps it as a decision made after the build, on a built card. */
  async answer(name: string, a: NonNullable<DecisionRequest['thread_change']>, card: { built: boolean; approved: boolean }, record: (c: ItemChange) => Promise<Record<string, unknown>>) {
    const c = this.of(name).find((x) => x.id === a.id)
    if (!c) throw new Error('this change is no longer on the card')
    if (a.answer === 'dismiss') c.state = c.state === 'open' ? 'dismissed' : c.state
    if (a.answer === 'undo') c.state = ['plan', 'waits'].includes(c.state) && !c.told ? 'open' : c.state
    if (a.answer !== 'make') return { change: { ...c } }
    if (c.state === 'open' && card.built) {
      c.state = 'decision'
      const d = await record(c)
      c.decision = String(d.id)
      return { ...d, change: { ...c } }
    }
    if (c.state === 'open') c.state = 'plan'
    return c.state === 'plan' ? { change: { ...c }, plan: card.approved ? 'approved' : 'open' } : { change: { ...c } }
  }

  /** A turn of the plan's conversation that takes a change in ends: the plan says it. */
  planned(name: string, message: string) {
    const said = PLAN.exec(message.trim())?.[1]
    for (const c of this.of(name)) if (said && c.state === 'plan' && c.summary === said) Object.assign(c, { state: 'planned', told: true })
  }

  over(name: string, s: TaskStatus): TaskStatus {
    const by: Record<string, ItemChange[]> = {}
    for (const c of this.of(name)) (by[c.key] ??= []).push({ ...c })
    return { ...s, changes: by }
  }
}
