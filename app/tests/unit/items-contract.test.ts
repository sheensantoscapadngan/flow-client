/**
 * The contract between flow and the Behaviour view on item keys. flow's stand-in pipeline builds a walkthrough
 * (tests/behaviour_test.py items_listing_test: `flow review` with stand-in agents), and the view's own mapping
 * reads it. Every raised point and Disputed note the view draws must carry the key flow's routes resolve, and
 * every row id the view keys must be one flow lists. Needs python3; about 20 seconds.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { disputedClaims, feelOf, flowsOf, itemKeys, parseRaise, rulesOf, surfaceOf, toWalkthrough, type Walkthrough } from '../../src/shared/behaviour'

const root = join(import.meta.dirname, '..', '..', '..')
let w: Walkthrough

beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), 'flow-items-contract-'))
  try {
    const out = join(dir, 'walkthrough.json')
    execFileSync('python3', [join(root, 'tests', 'behaviour_test.py'), 'items_listing_test'], {
      env: { ...process.env, FLOW_APP_WALKTHROUGH_OUT: out }, stdio: 'pipe', timeout: 170_000
    })
    w = toWalkthrough(JSON.parse(readFileSync(out, 'utf8')))!
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 180_000)

/** Every `id` the value holds, at any depth. */
function ids(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) v.forEach((x) => ids(x, out))
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (k === 'id' && typeof x === 'string' && /^[A-Z]{1,3}\d+$/.test(x)) out.push(x)
      else ids(x, out)
    }
  }
  return out
}

describe("flow's item keys reach the Behaviour view", () => {
  it('lists the items, with raised points and Disputed notes among them', () => {
    expect(w.items?.filter((i) => i.kind !== 'item').map((i) => i.key)).toEqual(['raise:1', 'raise:2', 'disputed:G1:1', 'disputed:G1:2'])
  })

  it('gives every raised point the view draws the key flow gave it', () => {
    const keys = itemKeys(w)
    const drawn = parseRaise(w.sections.find((s) => s.id === 'raise')?.md ?? '')
    expect(drawn.map((p) => keys.raise(p))).toEqual(w.items!.filter((i) => i.kind === 'raise').map((i) => i.key))
  })

  it('gives every Disputed note the view draws the key flow gave it', () => {
    const keys = itemKeys(w)
    const parts = [w.overview, ...w.sections.map((s) => s.md), ...w.chapters.map((c) => c.md), w.testing]
    const drawn = parts.flatMap((md) => disputedClaims(md))
    expect(drawn.map((n) => keys.disputed(n))).toEqual(w.items!.filter((i) => i.kind === 'disputed').map((i) => i.key))
  })

  it("keys rows only by ids flow lists", () => {
    const sec = (id: string) => w.sections.find((s) => s.id === id)
    const surface = surfaceOf(sec('surface'))
    const flows = flowsOf(sec('flows'))
    const drawn = ids([surface, flows, rulesOf(w, surface, flows), feelOf(w)])
    const listed = new Set(w.items!.filter((i) => i.kind === 'item').map((i) => i.id))
    expect(drawn.length).toBeGreaterThan(0)
    expect(drawn.filter((id) => !listed.has(id))).toEqual([])
  })
})
