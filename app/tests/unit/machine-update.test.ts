// Update now on another machine (renderer/src/components/Machines.tsx), against a stand-in Flow: what the click's
// update ended on is said beside the machine's Flow line while the machine is as that left it, and never again once a
// later look at the machines says its Flow is on this Mac's, however it got there.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FlowUpdate, MachineEntry } from '../../src/shared/machines'

const HOST = 'build-box'
const entry = (update: FlowUpdate | null): MachineEntry => ({
  id: HOST, host: HOST, name: HOST, this: false, source: 'added', reachable: true, latency_ms: 30, error: null,
  doctor: { ok: true, failing: [] }, capacity: null, update
})
const here: MachineEntry = { id: 'local', host: null, name: 'This Mac', this: true, source: 'this', reachable: true, latency_ms: 0, error: null, doctor: null, capacity: null }

const there = { update: { state: 'other', to: '0.5.8' } as FlowUpdate | null, fails: 'the copy was cut off' as string | null }
const machines = {
  list: async () => ({ ok: true, value: [here, entry(there.update)] }),
  update: async () => (there.fails ? { ok: false, error: there.fails } : { ok: true })
}
vi.mock('../../src/renderer/src/api', () => ({ flow: () => ({ machines }), useRepeat: () => {}, usePoll: () => [[], () => {}] }))
// The page's other parts listen on the window as they load; none of them is drawn here.
vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} })
vi.mock('../../src/renderer/src/link', () => ({ useLink: () => ({ available: false, setUp: false, running: false, hosts: [], pending: [], work: null }), checkAgain: async () => {}, dismissRemoval: () => {} }))
const { MachineList, reloadMachines, updateFlow } = await import('../../src/renderer/src/components/Machines')

/** The machine's Flow line on the Machines page, as it reads. */
function flowLine(): { words: string; error: string | null } {
  const html = renderToStaticMarkup(createElement(MachineList, {
    list: [here, entry(there.update)], error: null, local: { tone: 'ready', words: 'Ready' }, tasks: [], onOpen: () => {}, onOpenCard: () => {}, onSetUp: () => {}
  } as unknown as Parameters<typeof MachineList>[0]))
  const text = (testid: string) => new RegExp(`data-testid="${testid}"[^>]*>(.*?)</span>`).exec(html)?.[1].replace(/<[^>]+>/g, '') ?? null
  return { words: /data-testid="machine-flow-line"[^>]*><span[^>]*>(.*?)<\/span>/.exec(html)?.[1].replace(/<!-- -->/g, '') ?? '', error: text('machine-update-error') }
}

describe('an update of a machine’s Flow that did not finish', () => {
  beforeEach(() => Object.assign(there, { update: { state: 'other', to: '0.5.8' }, fails: 'the copy was cut off' }))

  it('is said while the machine is still as it left it, and goes for good once its Flow is on this Mac’s another way', async () => {
    await updateFlow(HOST, false)
    const failed = flowLine().error
    expect(failed).toBeTruthy()
    // Looked at again, still not on this Mac's Flow: it stands.
    there.update = { state: 'failed', to: '0.5.8' }
    await reloadMachines(true)
    expect(flowLine()).toEqual({ words: 'Flow · Couldn’t update it; will try again', error: failed })
    // Its version is looked at, and an update is about to start: it is still behind, and it stands.
    for (const state of ['checking', 'due'] as const) {
      there.update = { state, to: '0.5.8' }
      await reloadMachines(true)
      expect(flowLine().error).toBe(failed)
    }
    // Flow updated it by itself since (or someone did there): up to date, with nothing left to press or to say.
    there.update = { state: 'current', to: '0.5.8' }
    await reloadMachines(true)
    expect(flowLine()).toEqual({ words: 'Flow · Up to date', error: null })
    // Behind again after the next release: that is new, and the old update's end does not come back.
    there.update = { state: 'other', to: '0.5.9' }
    await reloadMachines(true)
    expect(flowLine().error).toBeNull()
  })

  it('goes while another update of it runs, and the next one that fails says its own', async () => {
    await updateFlow(HOST, false)
    expect(flowLine().error).toBeTruthy()
    there.update = { state: 'updating', to: '0.5.8' }
    await reloadMachines(true)
    expect(flowLine()).toEqual({ words: 'Flow · Updating to 0.5.8…', error: null })
    there.update = { state: 'other', to: '0.5.8' }
    there.fails = 'the disk there is full'
    await updateFlow(HOST, false)
    expect(flowLine().error).toMatch(/disk there is full/)
  })
})
