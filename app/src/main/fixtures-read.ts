// The demo's read marks (lib/flowapi.py read_marks, mark_read): kept per card, and in the app's user data folder when
// FLOW_APP_USER_DATA names one, so an e2e run that starts the app again on the same folder finds them, as the engine's
// marks/read.json outlasts a restart.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MarkSet, ReadSeen } from '../shared/readmarks'

type Marks = Record<string, string>

const KEY = /^[bdeh]:[^\x00-\x1f]{1,300}$/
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
    if (typeof key !== 'string' || !KEY.test(key)) throw new Error('a read mark is {key: b:<id>|d:<id>|e:<id>|h:<id>, hash}')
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
}
