// A card's mocks on another machine (src/main/mocks.ts): their pages load in the card's own session through the same
// proxy and credential as its app's pages, and what they received comes from that machine's home. The machine is
// tests/helpers/fake-ssh (this Mac standing in for it), as in ssh.test.ts; no real host is reached.
import { request } from 'node:http'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { MachineResolvers, type ProxyCredential } from '../../src/main/preview-ssh'
import { Homes, mergedSource } from '../../src/main/homes'
import { mockSession } from '../../src/main/mocks'
import type { DataSource } from '../../src/main/datasource'
import type { EngineSlot } from '../../src/shared/browser'
import { fakeMachine } from '../helpers/fake-machine'

const box = fakeMachine('fmock-')
const manager = () => box.manager()
const serve = () => box.serve()

/** One request through the card's proxy, as its session sends it. */
function viaProxy(proxyPort: number, target: string, cred: ProxyCredential) {
  return new Promise<{ status: number; body: string }>((ok, fail) => {
    const u = new URL(target)
    const auth = `Basic ${Buffer.from(`${cred.username}:${cred.password}`).toString('base64')}`
    request({ host: '127.0.0.1', port: proxyPort, path: target, headers: { Host: u.host, 'Proxy-Authorization': auth }, agent: false }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('end', () => ok({ status: res.statusCode ?? 0, body }))
    }).on('error', fail).end()
  })
}

afterEach(() => box.after())
afterAll(() => box.dispose())

describe('mocks on another machine', () => {
  const local = { kind: 'local' as const, resolve: async (s: EngineSlot) => ({ url: s.url!, partition: 'persist:slot-local' }), cdpEndpoint: async (e: string) => e, dispose: () => {} }

  it('load in the card’s own session, through its proxy and credential, which then reach the mock and nothing else', async () => {
    const m = manager()
    const web = await serve()
    const mail = await serve()
    const database = await serve()
    const proxied: [string, string][] = []
    const given: { cred: ProxyCredential; partition: string }[] = []
    const r = new MachineResolvers(local, m, async (p, s) => void proxied.push([p, s.proxyRules]),
      { allow: (cred, partition) => void given.push({ cred, partition }), revoke: () => {} })
    const slot: EngineSlot = { state: 'running', url: `http://slot2.localhost:${web}`, stack: 'acme', slot: 2, machine: 'box' }
    const source = { app: async () => slot } as unknown as DataSource
    // The pane showed the card's app: its proxy reaches the app's page, not yet the inbox.
    await r.resolve(slot)
    const port = Number(/:(\d+)$/.exec(proxied[0][1])![1])
    const cred = given[0].cred
    expect((await viaProxy(port, `http://mailpit.localhost:${mail}/`, cred)).status).toBe(403)

    const inbox = `http://mailpit.localhost:${mail}/`
    expect(await mockSession(source, r, 'box:members-csv', inbox)).toEqual({ url: inbox, partition: 'persist:slot-box-acme-2' })
    // The same session, proxy and credential as the app's pages: nothing new is set up.
    expect(proxied).toHaveLength(1)
    expect(given).toHaveLength(1)
    expect(JSON.parse((await viaProxy(port, inbox, cred)).body)).toEqual({ host: `mailpit.localhost:${mail}`, path: '/' })
    expect(JSON.parse((await viaProxy(port, `http://mailpit.localhost:${mail}/view/m1.html`, cred)).body).path).toBe('/view/m1.html')
    expect(m.localPort('box', mail)).not.toBeNull()
    // The app's page still goes through, and the machine's other ports stay refused.
    expect((await viaProxy(port, `http://slot2.localhost:${web}/`, cred)).status).toBe(200)
    expect((await viaProxy(port, `http://localhost:${database}/`, cred)).status).toBe(403)
    r.dispose()
  })

  it('a card across repositories uses that repository’s session; this Mac’s cards and non-mock pages are as they were', async () => {
    const m = manager()
    const web = await serve()
    const proxied: string[] = []
    const r = new MachineResolvers(local, m, async (p) => void proxied.push(p), { allow: () => {}, revoke: () => {} })
    const multi = { state: 'running', url: `http://slot2.localhost:${web}`, stack: 'acme', slot: 2, machine: 'box',
      apps: [{ repo: 'api', state: 'running', url: `http://slot3.localhost:${web}`, stack: 'acme-api', slot: 3, primary: false, role: 'app' }] } as unknown as EngineSlot
    const source = { app: async () => multi } as unknown as DataSource
    const at = await mockSession(source, r, 'box:t', 'http://mailpit.localhost:8311/', 'api')
    expect(at.partition).toBe('persist:slot-box-acme-api-3')
    // This Mac's card: the page loads as it is, no proxy.
    const here = { app: async () => ({ ...multi, machine: undefined }) } as unknown as DataSource
    expect(await mockSession(here, r, 't', 'http://mailpit.localhost:8311/')).toEqual({ url: 'http://mailpit.localhost:8311/', partition: null })
    // Demo data and older flows have no app route: as on this Mac.
    expect((await mockSession({} as DataSource, r, 't', 'http://mailpit.localhost:8311/')).partition).toBeNull()
    await expect(mockSession(source, r, 'box:t', 'https://accounts.example.com/')).rejects.toThrow(/isn't one of the app's mocks/)
    r.dispose()
  })

  it('what they received comes from the card’s own machine', async () => {
    const asked: string[] = []
    const home = (who: string) => ({ tasks: async () => [], appMocks: async (name: string) => (asked.push(`${who} ${name}`), { mocks: [] }) }) as unknown as DataSource
    const homes = new Homes(home('mac'))
    const ds = mergedSource(homes, home('mac'), { hosts: async () => ['gpu-2'], remote: () => home('gpu-2'), hostsEvery: 0 })
    await ds.tasks()
    await ds.appMocks!('gpu-2:members-csv')
    await ds.appMocks!('members-csv')
    expect(asked).toEqual(['gpu-2 members-csv', 'mac members-csv'])
  })
})
