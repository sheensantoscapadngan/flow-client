// The demo machines (src/main/fixtures-machines.ts) say what runs on a machine as the engine finds it there (bin/flow
// FLOW_THERE: the cards a Flow process holds) and as the app counts it (shared/fleet.ts runsNow): a machine whose Flow
// is behind waits for exactly those, never for copies of the app in use, so its page and its Flow line agree.
import { describe, expect, it } from 'vitest'
import { DemoMachines } from '../../src/main/fixtures-machines'
import { workOn } from '../../src/shared/fleet'
import type { TaskSummary } from '../../src/shared/types'

const t = (name: string, over: Partial<TaskSummary> = {}): TaskSummary => ({
  name, kind: 'build', pr: null, title: name, branch: name, worktree: '', phase: 'building', needsYou: 0, running: false,
  progress: 0, machine: 'inference-2', ...over
})

function demo(cards: () => TaskSummary[]) {
  return new DemoMachines('many', 1000, async () => '', async () => cards())
}

describe('the demo machines count what runs as the engine does', () => {
  it('a machine that is behind waits for the cards running there, the ones its page counts', async () => {
    let cards = [t('rate-limit', { running: true }), t('search', { kind: 'review', running: true }), t('waits-for-you')]
    const machines = demo(() => cards)
    const behind = async () => (await machines.list(false)).find((m) => m.id === 'inference-2')!
    const m = await behind()
    expect(m.update).toMatchObject({ state: 'waiting', cards: 2 })
    expect(m.update?.cards).toBe(workOn(m, cards).running)
    // Its two copies of the app stay in use, kept by a card waiting for the person: nothing runs there, so flow home
    // updates it now.
    cards = [t('waits-for-you')]
    expect(m.capacity?.slots?.[0]?.in_use).toBe(2)
    expect((await behind()).update?.state).toBe('updating')
  })

  it('Update now asks first only while cards run there, and names them', async () => {
    let cards = [t('rate-limit', { running: true }), t('waits-for-you')]
    const machines = demo(() => cards)
    expect(await machines.update('inference-2', false, () => {})).toEqual({ running: ['rate-limit'] })
    cards = [t('waits-for-you')]
    expect(await machines.update('inference-2', false, () => {})).toEqual({})
  })

  it("a machine's line is its own cards: the ones running work, the ones waiting their turn wait in order (design.md section 55)", async () => {
    const cards = [t('rate-limit', { title: 'Rate limit', running: true }), t('search', { kind: 'review', title: 'Search filters', running: true }),
      t('export', { title: 'Order export', line: { n: 2, of: 3 } }), t('coupons', { title: 'Coupon codes', line: { n: 1, of: 3 } }), t('waits-for-you')]
    const machines = demo(() => cards)
    expect(await machines.line('inference-2')).toEqual({ limit: 3,
      working: [{ name: 'rate-limit', title: 'Rate limit', kind: 'build' }, { name: 'search', title: 'Search filters', kind: 'review' }],
      waiting: [{ name: 'coupons', title: 'Coupon codes', kind: 'build' }, { name: 'export', title: 'Order export', kind: 'build' }] })
    // Its report in the list says the same, the cards by folder name.
    const listed = (await machines.list(false)).find((m) => m.id === 'inference-2')!
    expect(listed.capacity?.line).toEqual({ limit: 3, working: ['rate-limit', 'search'], waiting: ['coupons', 'export'] })
    // Nothing of these runs on this Mac or on mini; one that can't be reached says nothing.
    expect(await machines.line(null)).toEqual({ limit: 3, working: [], waiting: [] })
    expect(await machines.line('mini')).toEqual({ limit: 3, working: [], waiting: [] })
    expect(await machines.line('build-box')).toBeNull()
    expect((await machines.list(false)).find((m) => m.id === 'build-box')!.capacity).toBeNull()
  })

  it('each machine keeps its own number for the session', async () => {
    const machines = demo(() => [])
    expect((await machines.line('mini', 5))?.limit).toBe(5)
    expect((await machines.line('mini'))?.limit).toBe(5)
    expect((await machines.line(null))?.limit).toBe(3)
    expect((await machines.list(false)).map((m) => [m.id, m.capacity?.line?.limit])).toEqual([['local', 3], ['inference-2', 3], ['mini', 5], ['build-box', undefined]])
  })
})
