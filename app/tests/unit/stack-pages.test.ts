// The stack's pages beyond the app (shared/pane-tabs.ts StackPage): the engine's `pages` read into AppState, where each
// page loads (main/preview.ts Previews.page), and, for a card on another machine, the proxy reaching their ports and
// nothing else (main/preview-ssh.ts). The machine is tests/helpers/fake-ssh, as in mocks-remote.test.ts.
import { request } from 'node:http'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { LocalResolver, Previews } from '../../src/main/preview'
import { MachineResolvers, type ProxyCredential } from '../../src/main/preview-ssh'
import { Homes, mergedSource } from '../../src/main/homes'
import type { DataSource } from '../../src/main/datasource'
import { toAppState, type EngineSlot } from '../../src/shared/browser'
import { toStackPages } from '../../src/shared/pane-tabs'
import { fakeMachine } from '../helpers/fake-machine'

const box = fakeMachine('fpages-')
afterEach(() => box.after())
afterAll(() => box.dispose())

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

/** What the engine's status carries for a stack with an admin web app, a mail catcher and a database admin. */
const PAGES = [
  { id: 'admin', name: 'Admin', kind: 'app', url: 'http://admin.slot1.localhost:8401' },
  { id: 'mail', name: 'Mail inbox', kind: 'mail', url: 'http://mail.localhost:8411', count: 2 },
  { id: 'database-admin', name: 'Database admin', kind: 'tool', url: 'http://database-admin.localhost:8431' }
]

describe('toStackPages', () => {
  it('reads the engine’s pages as they are', () => {
    expect(toStackPages(PAGES)).toEqual(PAGES)
    expect(toStackPages([{ ...PAGES[0], id: 'shop/admin', repo: 'shop' }])).toEqual([{ ...PAGES[0], id: 'shop/admin', repo: 'shop' }])
  })

  it('leaves out what it cannot show, and keeps a count only on a mail page', () => {
    expect(toStackPages(null)).toEqual([])
    expect(toStackPages({ id: 'x' })).toEqual([])
    // The first of an id wins.
    expect(toStackPages([
      PAGES[0], null, 'mail', { name: 'No id', kind: 'tool', url: 'http://a.localhost:1' }, { id: 'n', kind: 'tool', url: 'http://a.localhost:1' },
      { id: 'f', name: 'File', kind: 'tool', url: 'file:///etc/passwd' }, { id: 'j', name: 'Script', url: 'javascript:alert(1)' },
      { id: 'b', name: 'Broken', url: 'http://' }, { id: 'admin', name: 'Admin again', kind: 'app', url: 'http://x.localhost:2' }
    ])).toEqual([PAGES[0]])
    expect(toStackPages([{ id: 'q', name: ' Queue dashboard ', kind: 'queue', url: 'http://q.localhost:3', count: 4 },
      { id: 'mail', name: 'Mail inbox', kind: 'mail', url: 'http://mail.localhost:4', count: -1 },
      { id: 'mail2', name: 'Mail inbox', kind: 'mail', url: 'http://mail.localhost:5', count: 2.7 }])).toEqual([
      { id: 'q', name: 'Queue dashboard', kind: 'tool', url: 'http://q.localhost:3' },
      { id: 'mail', name: 'Mail inbox', kind: 'mail', url: 'http://mail.localhost:4' },
      { id: 'mail2', name: 'Mail inbox', kind: 'mail', url: 'http://mail.localhost:5', count: 2 }])
  })

  it('carries them into the app’s state, and an older flow has none', () => {
    const slot = { state: 'running', url: 'http://slot1.localhost:8401', stack: 'acme', slot: 1 }
    expect(toAppState({ ...slot, pages: PAGES }).pages).toEqual(PAGES)
    expect('pages' in toAppState(slot)).toBe(false)
  })
})

/** A home whose app is `slot`, for a card that is a build. */
function home(slot: () => EngineSlot | null) {
  return { kind: 'service', tasks: async () => [], app: async () => slot(), appAction: async () => {}, appLog: async () => '',
    task: async () => ({ task: { kind: 'build' } }), browser: async () => ({ running: false, endpoint: null }) } as unknown as DataSource
}

describe('a page on this Mac', () => {
  it('loads at its own address in the session of the app it belongs to', async () => {
    let slot: EngineSlot | null = { state: 'running', url: 'http://slot1.localhost:8401', stack: 'acme', slot: 1, pages: PAGES }
    const previews = new Previews(async () => home(() => slot), new LocalResolver())
    const app = await previews.open('t')
    expect(await previews.page('t', 'mail')).toEqual({ url: 'http://mail.localhost:8411', partition: app!.partition })
    expect(await previews.page('t', 'database-admin')).toEqual({ url: 'http://database-admin.localhost:8431', partition: app!.partition })
    expect(await previews.page('t', 'nothing')).toBeNull()
    // A page that appeared since the pane last asked (a restart with a new profile) is found by asking again.
    slot = { ...slot, pages: [...PAGES, { id: 'queues', name: 'Queue dashboard', kind: 'tool', url: 'http://queues.localhost:8441' }] }
    expect((await previews.page('t', 'queues'))?.url).toBe('http://queues.localhost:8441')
    slot = { state: 'stopped', stack: 'acme', slot: 1 }
    expect(await previews.page('t', 'gone')).toBeNull()
    previews.dispose()
  })

  it('a card across repositories opens a page in its own repository’s session', async () => {
    const multi = { state: 'running', url: 'http://slot2.localhost:9002', stack: 'shop', slot: 2,
      apps: [{ repo: 'shop', state: 'running', url: 'http://slot2.localhost:9002', stack: 'shop', slot: 2, primary: true, role: 'app' },
        { repo: 'api', state: 'running', url: 'http://slot3.localhost:9103', stack: 'api', slot: 3, primary: false, role: 'app' }],
      pages: [{ ...PAGES[2], id: 'api/database-admin', repo: 'api' }] } as unknown as EngineSlot
    const previews = new Previews(async () => home(() => multi), new LocalResolver())
    const api = await previews.open('t', 'api')
    expect(await previews.page('t', 'api/database-admin')).toEqual({ url: PAGES[2].url, partition: api!.partition })
    expect(api!.partition).not.toBe((await previews.open('t'))!.partition)
    previews.dispose()
  })
})

describe('a page on another machine', () => {
  const local = { kind: 'local' as const, resolve: async (s: EngineSlot) => ({ url: s.url!, partition: 'persist:slot-local' }),
    cdpEndpoint: async (e: string) => e, dispose: () => {} }

  it('its port joins the ports the card’s proxy reaches, with the card’s session and credential, and nothing else does', async () => {
    const web = await box.serve()
    const mail = await box.serve()
    const adminer = await box.serve()
    const other = await box.serve()
    const proxied: [string, string][] = []
    const given: { cred: ProxyCredential; partition: string }[] = []
    const r = new MachineResolvers(local, box.manager(), async (p, s) => void proxied.push([p, s.proxyRules]),
      { allow: (cred, partition) => void given.push({ cred, partition }), revoke: () => {} })
    const slot = { state: 'running', url: `http://slot2.localhost:${web}`, stack: 'acme', slot: 2,
      pages: [{ id: 'admin', name: 'Admin', kind: 'app', url: `http://admin.slot2.localhost:${web}` },
        { id: 'mail', name: 'Mail inbox', kind: 'mail', url: `http://localhost:${mail}`, count: 1 },
        { id: 'database-admin', name: 'Database admin', kind: 'tool', url: `http://database-admin.localhost:${adminer}/` }] } as EngineSlot
    const mine = home(() => null)
    const ds = mergedSource(new Homes(mine), mine, { hosts: async () => ['box'], remote: () => home(() => slot), hostsEvery: 0 })
    await ds.tasks()
    const previews = new Previews(async () => ds, r)

    const app = await previews.open('box:t')
    const at = await previews.page('box:t', 'database-admin')
    expect(at).toEqual({ url: `http://database-admin.localhost:${adminer}/`, partition: app!.partition })
    expect(app!.partition).toBe('persist:slot-box-acme-2')
    // The same session, proxy and credential as the app's pages: nothing new is set up.
    expect(proxied).toHaveLength(1)
    expect(given).toHaveLength(1)
    const port = Number(/:(\d+)$/.exec(proxied[0][1])![1])
    const cred = given[0].cred
    expect(JSON.parse((await viaProxy(port, `http://database-admin.localhost:${adminer}/`, cred)).body))
      .toEqual({ host: `database-admin.localhost:${adminer}`, path: '/' })
    expect(JSON.parse((await viaProxy(port, `http://localhost:${mail}/api/v2/messages`, cred)).body).path).toBe('/api/v2/messages')
    expect(JSON.parse((await viaProxy(port, `http://admin.slot2.localhost:${web}/orders/42`, cred)).body))
      .toEqual({ host: `admin.slot2.localhost:${web}`, path: '/orders/42' })
    // A port no page, app or mock names stays refused.
    expect((await viaProxy(port, `http://localhost:${other}/`, cred)).status).toBe(403)
    previews.dispose()
  })
})
