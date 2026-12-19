/** The demo's stand-in for a walkthrough choice against the answer given in other words (tests/fake_agent.py's rule):
 * titles under half alike are another item; a title whose numbers moved changed; else the same meaning. */
function demoChoiceVerdict(was: MeaningWords, now: MeaningWords): { same: boolean; change?: string; other?: boolean } {
  const numbers = (s: string | undefined) => (s ?? '').match(/\d+/g)?.join(' ') ?? ''
  if (choiceLikeness(was.words ?? '', now.words ?? '') < 0.5) return { same: false, other: true }
  if (numbers(was.words) !== numbers(now.words)) return { same: false, change: `Now reads “${String(now.words ?? '').replace(/[.]$/, '')}”` }
  return { same: true }
}

// The demo's read marks (lib/flowapi.py read_marks, mark_read): kept per card, and in the app's user data folder when
// FLOW_APP_USER_DATA names one, so an e2e run that starts the app again on the same folder finds them, as the engine's
// marks/read.json outlasts a restart.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { choiceLikeness } from '../shared/behaviour'
import type { MarkSet, MeaningAnswer, MeaningAsk, MeaningMap, MeaningWords, ReadSeen } from '../shared/readmarks'

type Marks = Record<string, string>

const KEY = /^[bdehp]:[^\x00-\x1f]{1,300}$/
const HASH = /^[0-9a-f]{1,32}$/

export class DemoReadMarks {
  private cards: Record<string, Marks>
  /** What was seen with each mark (the engine's marks/seen.json), in a file of its own as the engine keeps it. */
  private seen: Record<string, Record<string, ReadSeen>>

  constructor(private dir: string | undefined = process.env.FLOW_APP_USER_DATA) {
    this.cards = this.load('demo-read-marks.json') as Record<string, Marks>
    this.seen = this.load('demo-read-seen.json') as Record<string, Record<string, ReadSeen>>
  }

  private load(name: string): Record<string, unknown> {
    if (!this.dir) return {}
    try {
      const got = JSON.parse(readFileSync(join(this.dir, name), 'utf8')) as unknown
      return got && typeof got === 'object' ? (got as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }

  private save() {
    if (!this.dir) return
    mkdirSync(this.dir, { recursive: true })
    for (const [name, data] of [['demo-read-marks.json', this.cards], ['demo-read-seen.json', this.seen]] as const) {
      const f = join(this.dir, name)
      writeFileSync(`${f}.tmp`, JSON.stringify(data))
      renameSync(`${f}.tmp`, f)
    }
  }

  marks(card: string): MarkSet {
    const marks = { ...(this.cards[card] ?? {}) }
    return { marks, seen: Object.fromEntries(Object.entries(this.seen[card] ?? {}).filter(([k]) => k in marks)) }
  }

  /** As POST /api/tasks/<id>/read: the same checks as the engine, and every mark back. */
  mark(card: string, key: string, hash: string | null, seen?: ReadSeen | null): MarkSet {
    if (typeof key !== 'string' || !KEY.test(key)) throw new Error('a read mark is {key: b:<id>|d:<id>|e:<id>|h:<id>|p:<row>, hash}')
    if (hash !== null && (typeof hash !== 'string' || !HASH.test(hash))) throw new Error("a read mark's hash is up to 32 hex digits, or null to unmark")
    if (seen && JSON.stringify(seen).length > 8000) throw new Error('what a read mark saw is an object of 8000 bytes at most')
    const marks = { ...(this.cards[card] ?? {}) }
    const kept = { ...(this.seen[card] ?? {}) }
    delete marks[key]
    delete kept[key]
    if (hash !== null) {
      marks[key] = hash
      if (seen) kept[key] = seen
    }
    this.cards[card] = marks
    this.seen[card] = kept
    this.save()
    return this.marks(card)
  }

  /** The demo's verdicts, by pair key (the engine's marks/meaning.json), kept for the session. */
  private verdicts: Record<string, MeaningMap> = {}

  /**
   * As POST /api/tasks/<id>/read/meaning, answered at once: the demo's stand-in for the cheap AI check says two
   * wordings mean the same when they differ only in case, punctuation and spacing, and otherwise names what the row
   * says now; a walkthrough choice against its earlier answer is judged by its title alone (demoChoiceVerdict). The real
   * check (skills/same-meaning) judges the meaning.
   */
  meaning(card: string, pairs: MeaningAsk[]): MeaningAnswer {
    const kept = (this.verdicts[card] ??= {})
    for (const p of pairs) kept[p.key] ??= p.kind === 'choice' ? demoChoiceVerdict(p.was, p.now) : demoVerdict(p.was, p.now)
    return { meaning: Object.fromEntries(pairs.map((p) => [p.key, kept[p.key]])), pending: [] }
  }

  /** The marks with the demo's verdicts, as GET /api/tasks/<id>/read answers once there are any. */
  marksWithMeaning(card: string): MarkSet {
    const out = this.marks(card)
    return Object.keys(this.verdicts[card] ?? {}).length ? { ...out, meaning: { ...this.verdicts[card] } } : out
  }
}

const flat = (w: MeaningWords) => JSON.stringify(w).toLowerCase().replace(/[^a-z0-9]+/g, '')
/** What the demo's check says changed, by the first part that differs. */
const FIELD: [keyof MeaningWords, string][] = [['answer', 'A new answer'], ['why', 'A new reason'], ['after', 'Now'], ['before', 'Before, now'], ['does', 'Now'], ['words', 'Now']]

function demoVerdict(was: MeaningWords, now: MeaningWords): { same: boolean; change?: string } {
  if (flat(was) === flat(now)) return { same: true }
  const differs = (f: keyof MeaningWords) => JSON.stringify(was[f] ?? '').toLowerCase() !== JSON.stringify(now[f] ?? '').toLowerCase()
  const [k, lead] = FIELD.find(([f]) => differs(f) && now[f]) ?? ['words', 'Now']
  const said = String(now[k] ?? '').replace(/[.]$/, '')
  return { same: false, change: said ? `${lead}: “${said.length > 60 ? `${said.slice(0, 59)}…` : said}”` : 'Says less than it did' }
}
