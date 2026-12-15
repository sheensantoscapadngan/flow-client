// A card on another machine in the browser pane (src/main/preview.ts): each repository's app and Claude's live
// browser are reached through that machine's ssh. The machine is tests/helpers/fake-ssh, as in ssh.test.ts.
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { MachineResolvers } from '../../src/main/preview-ssh'
import { Homes, mergedSource } from '../../src/main/homes'
import { Previews } from '../../src/main/preview'
import type { DataSource } from '../../src/main/datasource'
import type { EngineSlot } from '../../src/shared/browser'
import type { BrowserInfo } from '../../src/shared/types'
import { fakeMachine } from '../helpers/fake-machine'

const box = fakeMachine('fprev-')
afterEach(() => box.after())
afterAll(() => box.dispose())

const local = { kind: 'local' as const, resolve: async (s: EngineSlot) => ({ url: s.url!, partition: 'persist:slot-local' }),
  cdpEndpoint: async (e: string) => e, dispose: () => {} }

/** A home: its tasks, its app (the slot) and its agent browser. */
function home(slot: EngineSlot | null, browser: BrowserInfo) {
  return { kind: 'service', tasks: async () => [], app: async () => slot, appAction: async () => {}, appLog: async () => '',
    browser: async () => browser } as unknown as DataSource
}

async function setUp(remote: DataSource, mine: DataSource) {
  const r = new MachineResolvers(local, box.manager(), async () => {}, { allow: () => {}, revoke: () => {} })
  const ds = mergedSource(new Homes(mine), mine, { hosts: async () => ['box'], remote: () => remote, hostsEvery: 0 })
  await ds.tasks()
  return { r, previews: new Previews(async () => ds, r) }
}

describe('a card on another machine in the pane', () => {
  it('opens each repository’s app through that machine', async () => {
    const web = await box.serve()
    const multi = { state: 'running', url: `http://slot2.localhost:${web}`, stack: 'acme', slot: 2,
      apps: [{ repo: 'api', state: 'running', url: `http://slot3.localhost:${web}`, stack: 'acme-api', slot: 3, primary: false, role: 'app' }] } as unknown as EngineSlot
    const { r, previews } = await setUp(home(multi, { running: false, endpoint: null }), home(null, { running: false, endpoint: null }))
    expect((await previews.open('box:t'))?.partition).toBe('persist:slot-box-acme-2')
    expect(await previews.open('box:t', 'api')).toEqual({ url: `http://slot3.localhost:${web}`, partition: 'persist:slot-box-acme-api-3' })
    r.dispose()
  })

  it('with this Mac on demo data, a card elsewhere still opens from its own home, and this Mac’s from the demo', async () => {
    const web = await box.serve()
    const slot = { state: 'running', url: `http://slot1.localhost:${web}`, stack: 'acme', slot: 1 } as EngineSlot
    const demo = { kind: 'fixtures', tasks: async () => [], browser: async () => ({ running: false, endpoint: null }) } as unknown as DataSource
    const { r, previews } = await setUp(home(slot, { running: false, endpoint: null }), demo)
    expect(await previews.state('box:t')).toMatchObject({ state: 'running' })
    expect((await previews.open('box:t'))?.partition).toBe('persist:slot-box-acme-1')
    expect((await previews.state('t')).state).toBe('none')
    previews.dispose()
    r.dispose()
  })

  it('shows Claude’s browser on that machine, its debugging port forwarded over ssh', async () => {
    const cdp = await box.serve()
    const mineAt = 'http://127.0.0.1:9333'
    const { r, previews } = await setUp(home(null, { running: true, endpoint: `http://127.0.0.1:${cdp}` }), home(null, { running: true, endpoint: mineAt }))
    const at = await previews.liveEndpoint('box:t')
    if (!('endpoint' in at)) throw new Error(at.message)
    const port = Number(new URL(at.endpoint).port)
    expect(port).not.toBe(cdp)
    // The forward reaches the browser on the machine.
    expect(JSON.parse(await (await fetch(`${at.endpoint}/json/version`)).text())).toEqual({ host: `127.0.0.1:${port}`, path: '/json/version' })
    expect(await previews.agentBrowser('box:t')).toBe(true)
    // This Mac's card: its own browser, as it is.
    expect(await previews.liveEndpoint('t')).toEqual({ endpoint: mineAt })
    r.dispose()
  })

  it('says so when Claude’s browser is not open there, or the machine cannot say', async () => {
    const down = { ...home(null, { running: false, endpoint: null }), browser: async () => { throw new Error('box did not answer.') } } as unknown as DataSource
    const { r, previews } = await setUp(down, home(null, { running: false, endpoint: null }))
    expect(await previews.liveEndpoint('box:t')).toEqual({ message: 'box did not answer.' })
    expect(await previews.agentBrowser('box:t')).toBe(false)
    expect(await previews.liveEndpoint('t')).toEqual({ message: 'Flow’s browser is not open. It opens while Flow tests the change.' })
    r.dispose()
  })
})
