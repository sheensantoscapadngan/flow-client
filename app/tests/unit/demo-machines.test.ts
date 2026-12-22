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
})
