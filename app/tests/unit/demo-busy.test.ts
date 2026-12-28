// A busy demo card says of a test run what its owner would (main/fixtures-busy.ts; lib/flowowner.py finished): saved
// while the test pass holds the app; asked for after it, listed under the request that started it for as long as it
// runs, then applied. The app follows its own requests by that, so a card that left it out would show a click still
// starting after its run is over.
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FixtureSource } from '../../src/main/fixtures'
import { sendIntent } from '../../src/main/intents'

const card = 'average-empty-lists'
let demo: FixtureSource
const again = (id: string) => sendIntent(demo, card, { id, kind: 'test.again', args: {} })
const shown = async (id: string) => {
  const s = await demo.task(card)
  return { listed: (s.entries ?? []).filter((e) => e.intent === id).map((e) => e.what?.code), applied: (s.applied ?? []).includes(id), runs: (s.running ?? []).map((r) => r.command) }
}

beforeEach(() => {
  vi.stubEnv('FLOW_APP_DEMO_BUSY', '1')
  vi.stubEnv('FLOW_APP_DEMO_TEST_MS', '20')
  demo = new FixtureSource(join(import.meta.dirname, '..', '..', 'fixtures'))
})
afterEach(() => vi.unstubAllEnvs())

describe('a test run asked for on a busy demo card', () => {
  it('is saved while the test pass holds the app', async () => {
    expect((await again('c-1')).state).toBe('saved')
    expect(await shown('c-1')).toMatchObject({ listed: [], applied: false })
  })

  it('is listed under its request while it runs, and applied once it ends', async () => {
    await demo.stopEntry(card, `w-${card}-test`)
    expect((await again('c-1')).state).toBe('started')
    expect(await shown('c-1')).toEqual({ listed: ['running.test'], applied: false, runs: ['test'] })
    await expect.poll(() => shown('c-1'), { timeout: 5000 }).toEqual({ listed: [], applied: true, runs: [] })
  })

  it('ends at its Stop or its Cancel, and the next one runs to its own end', async () => {
    vi.stubEnv('FLOW_APP_DEMO_TEST_MS', '200')
    await demo.stopEntry(card, `w-${card}-test`)
    await again('c-1')
    await demo.stopEntry(card, `w-${card}-c-1`)
    expect(await shown('c-1')).toEqual({ listed: [], applied: false, runs: [] })
    expect((await again('c-2')).state).toBe('started')
    expect((await demo.cancelIntent(card, 'c-2')).state).toBe('cancelled')
    expect(await shown('c-2')).toEqual({ listed: [], applied: false, runs: [] })
    expect((await again('c-3')).state).toBe('started')
    expect(await shown('c-3')).toEqual({ listed: ['running.test'], applied: false, runs: ['test'] })
    await expect.poll(() => shown('c-3'), { timeout: 5000 }).toEqual({ listed: [], applied: true, runs: [] })
  })
})
