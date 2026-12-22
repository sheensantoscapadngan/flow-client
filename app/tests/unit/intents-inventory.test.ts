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
