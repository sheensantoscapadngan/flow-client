// The app knows every kind of request the engine takes, and each has a click the instant spec times or a reason it
// has none (tests/helpers/intents.ts); a kind marked as a button is one some [data-intent] sends.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import KINDS from '../../../lib/flowintent_kinds.json'
import { INTENT_KINDS, onCard, startKind } from '../../src/shared/intent'
import { INTENT_COVERAGE } from '../helpers/intents'

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : /\.tsx?$/.test(f) ? [join(dir, f)] : []))
const SRC = join(__dirname, '../../src')
const renderer = files(join(SRC, 'renderer')).map((f) => readFileSync(f, 'utf8')).filter((t) => t.includes('data-intent')).join('\n')
const shared = files(join(SRC, 'shared')).map((f) => readFileSync(f, 'utf8')).join('\n')

describe('every kind of request', () => {
  it('is one the engine knows, and the engine knows no other', () => {
    expect([...INTENT_KINDS].sort()).toEqual(Object.keys(KINDS).sort())
  })

  it('has a click to time, or says why it has none', () => {
    expect(Object.keys(INTENT_COVERAGE).sort()).toEqual([...INTENT_KINDS].sort())
    for (const [kind, c] of Object.entries(INTENT_COVERAGE)) if (c !== 'button') expect(c.why.length, kind).toBeGreaterThan(10)
  })

  it('marked a button, is sent from a component with [data-intent]', () => {
    const missing = Object.entries(INTENT_COVERAGE).filter(([, c]) => c === 'button').map(([k]) => k).filter((kind) => {
      if (renderer.includes(`'${kind}'`) || renderer.includes(`"${kind}"`)) return false
      // The Next panel's buttons: an action the panel offers, sent as start.<action> (shared/intent.ts startKind).
      if (kind.startsWith('start.')) {
        const action = Object.entries({ draft: 'draft-comments', post: 'post-comments' }).find(([, k]) => `start.${k}` === kind)?.[0] ?? kind.slice(6)
        return !(startKind(action) === kind && shared.includes(`action: '${action}'`))
      }
      return true
    })
    expect(missing).toEqual([])
  })

  it('goes to the card’s owner unless it is the machine’s own', () => {
    expect(INTENT_KINDS.filter((k) => !onCard(k)).sort()).toEqual(['card.create', 'inbox.cancel', 'inbox.hide', 'inbox.start'])
  })
})

// Work Flow starts by itself once it is due is the card owner's (lib/flowintent.py DUE): never a page's effect, which
// runs only while that page is open (a review's comments drafted only once the person came back to the card). An
// effect may record (a read mark, a delete the person confirmed), never start work.
const renderers = files(join(SRC, 'renderer')).map((f) => ({ f, t: readFileSync(f, 'utf8') }))
/** The call from `open` (a `(`) to its matching `)`. */
const callAt = (t: string, open: number): string => {
  let depth = 0
  for (let j = open; j < t.length; j++) {
    if (t[j] === '(') depth++
    else if (t[j] === ')' && --depth === 0) return t.slice(open, j + 1)
  }
  return t.slice(open)
}
const starts = (k: string) => k in KINDS && !(KINDS as Record<string, { records_only: boolean }>)[k].records_only
/** What an effect's body asks for that starts work: a kind named outright, a Next-panel action (`act('draft')`), or a
 * call that starts work (Fix it, a post). */
const startedIn = (body: string): string[] => [
  ...[...body.matchAll(/['"]([a-z][\w.-]+)['"]/g)].map((m) => m[1]).filter(starts),
  ...[...body.matchAll(/\b(?:act|start|run)\(\s*['"]([a-z][\w-]*)['"]/g)].map((m) => startKind(m[1] as never)).filter(starts),
  ...[...body.matchAll(/\b(fix|postDrafts|postReplies)\(/g)].map((m) => `${m[1]}()`)
]

describe('work Flow starts by itself', () => {
  it('is never started by a page’s effect', () => {
    const found = renderers.flatMap(({ f, t }) => [...t.matchAll(/\buse(?:Layout)?Effect\(/g)].flatMap((m) => {
      const sent = startedIn(callAt(t, m.index! + m[0].length - 1))
      return sent.length ? [`${f.slice(SRC.length)}:${t.slice(0, m.index).split('\n').length} ${sent.join(', ')}`] : []
    }))
    expect(found).toEqual([])
  })

  it('would be caught: the drafting effect removed in 0.5.10', () => {
    expect(startedIn("useLayoutEffect(() => { if (!due) return; act('draft') }, [due])")).toEqual(['start.draft-comments'])
    expect(startedIn("useEffect(() => { if (fresh.length) void fix(null) }, [s])")).toEqual(['fix()'])
    expect(startedIn("useEffect(() => { void run('read.mark', {}) }, [s])")).toEqual([])
  })
})
