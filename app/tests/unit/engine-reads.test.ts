// The app's reads of a card's files, run against a real engine (tests/helpers/real-engine.ts) through the app's own
// service client, and against the demo data: both answer each read the same way. The demo data once served files a
// real Flow refuses, so a card's "How it's built" read worked in every test and on no real card.
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readBehaviour, WALKTHROUGH_GONE } from '../../src/main/behaviour'
import type { DataSource } from '../../src/main/datasource'
import { FixtureSource } from '../../src/main/fixtures'
import { behaviourModel, toWalkthrough } from '@shared/behaviour'
import { servedTaskFile } from '@shared/taskfiles'
import { startEngine, type RealEngine } from '../helpers/real-engine'

const fixtures = join(import.meta.dirname, '..', '..', 'fixtures')
const reviewTask = join(fixtures, 'review', 'task')
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)])
const walkthrough = readFileSync(join(reviewTask, 'walkthrough.json'), 'utf8')

/** Every path the app reads through the files route (flow-file://task/…, src/main/behaviour.ts), by where it is read:
 * each has a file in the card's folder here. */
const READS = [
  'plan.md', // behaviour.ts, panels.tsx "Show full plan"
  'plan-review.md', // panels.tsx "Read the whole review"
  'test-record.json', // TestLogins.tsx
  'test-report.md', // TestLogins.tsx, on a card from before the test record
  'logs/discuss-turn-20260101-100000.log', // LogView.tsx
  'test-shots/T1-1-export.png', // YourStep.tsx, Frame.tsx, ItemPane.tsx, Md.tsx, Followed.tsx
  'test-videos/T1.webm', // YourStep.tsx, ItemPane.tsx, Followed.tsx
  'test-casts/T2.cast' // CastPlayer.tsx
]
/** A card's own data, which the files route never serves. */
const DATA = ['walkthrough.json', 'state.json', 'events.jsonl']

let engine: RealEngine
const demo = new FixtureSource(fixtures)
const demoCard = 'review-fix-average'

beforeAll(async () => {
  engine = await startEngine({
    'walkthrough.json': walkthrough,
    'plan.md': '# Export the orders\n',
    'plan-review.md': '# The plan, reviewed\n',
    'test-report.md': '# Test report\n',
    'test-record.json': '{"v": 1, "scenarios": []}\n',
    'events.jsonl': '{"type":"command"}\n',
    'logs/discuss-turn-20260101-100000.log': 'a turn\n',
    'test-shots/T1-1-export.png': PNG,
    'test-videos/T1.webm': 'webm',
    'test-casts/T2.cast': '{"version": 2}\n'
  })
}, 60_000)
afterAll(() => engine?.stop())

describe("the app's reads against a real engine", () => {
  it('reads the walkthrough of a review card whose status says it is written', async () => {
    const status = await engine.svc.task(engine.card)
    expect((status as { walkthrough?: unknown }).walkthrough).toBeTruthy()
    const read = await readBehaviour(engine.svc, engine.card, { walkthrough: true, written: true, plan: true })
    const w = toWalkthrough(read.walkthrough)
    expect(w?.chapters?.length).toBeGreaterThan(0)
    // What makes the card show its "How it's built" tab (HowBuilt.tsx useHowBuilt).
    expect(behaviourModel(w!)).toBeTruthy()
    expect(read.plan).toBe('# Export the orders\n')
    // The same data the demo card of the same walkthrough reads.
    const there = await readBehaviour(demo, demoCard, { walkthrough: true })
    expect(toWalkthrough(there.walkthrough)?.chapters?.map((c) => c.id)).toEqual(w!.chapters!.map((c) => c.id))
  }, 60_000)

  it('gets every file the app reads through the files route', async () => {
    for (const path of READS) {
      expect(servedTaskFile(path), path).toBe(true)
      const r = await engine.svc.file(engine.card, path, null)
      expect(r.status, path).toBe(200)
      await r.arrayBuffer()
    }
  })

  it("is refused a card's own data by the files route, on the engine as on the demo data", async () => {
    for (const path of DATA) {
      const real = await engine.svc.file(engine.card, path, null)
      const stand = await demo.file(demoCard, path)
      expect([path, real.status, stand.status]).toEqual([path, 404, 404])
      await real.arrayBuffer()
    }
  })

  it('can show an image attached under a name with no image suffix', async () => {
    const kept = await engine.svc.upload(engine.card, { name: 'screen', type: 'image/png', bytes: new Uint8Array(PNG) })
    expect(kept.kind).toBe('image')
    const r = await engine.svc.file(engine.card, `attachments/${kept.id}`, null)
    expect(r.status).toBe(200)
    await r.arrayBuffer()
  })

  it('says a card has no walkthrough, and fails for a card that is not there', async () => {
    rmSync(join(engine.folder, 'walkthrough.json'))
    expect(await engine.svc.walkthrough(engine.card)).toBeNull()
    await expect(engine.svc.walkthrough('nobody')).rejects.toThrow()
  })
})

describe('a walkthrough read that fails', () => {
  const ds = (walk: () => Promise<unknown>) => ({ walkthrough: walk, file: async () => new Response('', { status: 404 }) }) as unknown as DataSource

  it('is an error the card shows, not an empty read', async () => {
    await expect(readBehaviour(ds(async () => { throw new Error('Flow did not answer') }), 'orders-export', { walkthrough: true })).rejects.toThrow('Flow did not answer')
  })

  it('is an error too when the status says one is written and none comes back', async () => {
    await expect(readBehaviour(ds(async () => null), 'orders-export', { walkthrough: true, written: true })).rejects.toThrow(WALKTHROUGH_GONE)
    expect(await readBehaviour(ds(async () => null), 'orders-export', { walkthrough: true })).toEqual({ walkthrough: null, plan: null })
  })

  it('does not hide a plan that could not be read', async () => {
    const failing = { walkthrough: async () => null, file: async () => new Response('{"error":"flow is restarting"}', { status: 500 }) } as unknown as DataSource
    await expect(readBehaviour(failing, 'orders-export', { plan: true })).rejects.toThrow(/restarting/)
  })
})
