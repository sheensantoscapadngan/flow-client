// Remote access's calls from the window (src/main/link-flows.ts registerLinkIpc, src/preload `link`): each channel,
// what it answers, and that Forget machine goes through remote access for every machine (src/main/machines.ts).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LINK_OFF } from '../../src/shared/link'

const electron = vi.hoisted(() => ({ handles: new Map<string, (...a: unknown[]) => unknown>() }))
vi.mock('electron', () => ({ ipcMain: { handle: (c: string, f: (...a: unknown[]) => unknown) => void electron.handles.set(c, f), on: () => {} } }))
const { LinkFlowError, registerLinkIpc } = await import('../../src/main/link-flows')
const { registerMachinesIpc } = await import('../../src/main/machines')
type Flows = Parameters<typeof registerLinkIpc>[0]

const call = (channel: string, ...args: unknown[]) => electron.handles.get(channel)!({}, ...args) as Promise<Record<string, unknown>>
beforeEach(() => electron.handles.clear())

describe("the window's calls", () => {
  const asked: unknown[][] = []
  const flows = {
    state: async () => ({ ...LINK_OFF, available: true }),
    setupRelay: async (address: unknown) => (asked.push(['setupRelay', address]), { line: "printf 'the line' | sh -c 'the script'", expiresAt: 600_000 }),
    addMachine: async () => (asked.push(['addMachine']), { line: "printf 'the line' | sh -c 'the script'", expiresAt: 600_000 }),
    confirm: async () => (asked.push(['confirm']), { host: 'tester@build-box' }),
    cancel: async () => void asked.push(['cancel']),
    move: async (host: unknown) => {
      asked.push(['move', host])
      throw new LinkFlowError("Can't reach tester@build-box through the relay. Is it on and connected to the internet?", 'no answer from the machine')
    },
    removeRelay: async () => {
      throw new LinkFlowError('Machines are still reached through remote access. Forget them first.')
    },
    check: async () => (asked.push(['check']), { ...LINK_OFF, available: true, setUp: true }),
    dismiss: () => void asked.push(['dismiss'])
  } as unknown as Flows

  it('are these channels, and no other', () => {
    registerLinkIpc(flows)
    expect([...electron.handles.keys()].sort()).toEqual(['link-check', 'link-join-cancel', 'link-join-confirm', 'link-machine-add', 'link-machine-move', 'link-relay-remove',
      'link-relay-setup', 'link-state', 'link-work-dismiss'])
  })

  it('answer with a value, or with a plain sentence and what stands under Details', async () => {
    registerLinkIpc(flows)
    asked.length = 0
    expect(await call('link-state')).toEqual({ ok: true, value: { ...LINK_OFF, available: true } })
    expect(await call('link-relay-setup', '203.0.113.5')).toEqual({ ok: true, value: { line: "printf 'the line' | sh -c 'the script'", expiresAt: 600_000 } })
    expect(await call('link-machine-add')).toEqual({ ok: true, value: { line: "printf 'the line' | sh -c 'the script'", expiresAt: 600_000 } })
    expect(await call('link-join-confirm')).toEqual({ ok: true, value: { host: 'tester@build-box' } })
    expect(await call('link-join-cancel')).toEqual({ ok: true })
    expect(await call('link-work-dismiss')).toEqual({ ok: true })
    expect(await call('link-check')).toEqual({ ok: true, value: { ...LINK_OFF, available: true, setUp: true } })
    expect(await call('link-machine-move', 'tester@build-box')).toEqual({ ok: false,
      error: "Can't reach tester@build-box through the relay. Is it on and connected to the internet?", details: 'no answer from the machine' })
    expect(await call('link-relay-remove')).toEqual({ ok: false, error: 'Machines are still reached through remote access. Forget them first.' })
    // What the window sends is handed on as it came: the flows check it.
    expect(await call('link-relay-setup', { not: 'an address' })).toMatchObject({ ok: true })
    expect(asked).toEqual([['setupRelay', '203.0.113.5'], ['addMachine'], ['confirm'], ['cancel'], ['dismiss'], ['check'], ['move', 'tester@build-box'], ['setupRelay', { not: 'an address' }]])
  })

  it('are the ones the preload offers the window', () => {
    const preload = readFileSync(join(import.meta.dirname, '..', '..', 'src', 'preload', 'index.ts'), 'utf8')
    const group = preload.slice(preload.indexOf('\n  link: {'), preload.indexOf('\n  },', preload.indexOf('\n  link: {')))
    const invoked = [...group.matchAll(/ipcRenderer\.invoke\('([a-z-]+)'/g)].map((m) => m[1]).sort()
    registerLinkIpc(flows)
    expect(invoked).toEqual([...electron.handles.keys(), 'machine-forget'].sort())
    expect(group).toContain("on: (cb: (v: LinkView) => void) => listen('link-state', cb)")
    expect([...group.matchAll(/\n {4}([a-zA-Z]+): /g)].map((m) => m[1])).toEqual(['state', 'on', 'setupRelay', 'addMachine', 'confirm', 'cancel', 'move', 'forget', 'removeRelay', 'check', 'dismiss'])
  })
})

describe('Forget machine', () => {
  const forgotten: string[] = []
  const ds = async () => ({ machines: () => ({ list: async () => [], forget: async (host: string) => void forgotten.push(host) }) }) as never
  beforeEach(() => (forgotten.length = 0))

  it('is what it always was when the app has no remote access', async () => {
    registerMachinesIpc(ds, (async () => ({})) as never)
    expect(await call('machine-forget', 'tester@build-box')).toEqual({ ok: true })
    expect(forgotten).toEqual(['tester@build-box'])
  })

  it('asks for the machines only once remote access has had its start, and asks anyway when that fails', async () => {
    const order: string[] = []
    const listing = async () => ({ machines: () => ({ list: async (fresh: boolean) => (order.push(`list ${fresh}`), []), forget: async () => {} }) }) as never
    registerMachinesIpc(listing, (async () => ({})) as never, {
      before: async () => {
        order.push('wait')
        await new Promise((done) => setTimeout(done, 20))
        order.push('waited')
      }
    })
    expect(await call('machines', true)).toEqual({ ok: true, value: [] })
    expect(order).toEqual(['wait', 'waited', 'list true'])
    electron.handles.clear()
    order.length = 0
    registerMachinesIpc(listing, (async () => ({})) as never, {
      before: async () => {
        throw new Error('remote access is not there')
      }
    })
    expect(await call('machines')).toEqual({ ok: true, value: [] })
    expect(order).toEqual(['list false'])
  })

  it('goes through remote access, which is handed the plain forget', async () => {
    const hooked: string[] = []
    registerMachinesIpc(ds, (async () => ({})) as never, {
      forget: async (host, plain) => {
        hooked.push(host)
        if (host === 'tester@build-box') throw new LinkFlowError("Remote access couldn't do that. Try again.", 'the relay did not take the new list')
        await plain()
      }
    })
    expect(await call('machine-forget', 'tester@other-box')).toEqual({ ok: true })
    expect(forgotten).toEqual(['tester@other-box'])
    expect(await call('machine-forget', 'tester@build-box')).toEqual({ ok: false, error: "Remote access couldn't do that. Try again." })
    expect(forgotten).toEqual(['tester@other-box'])
    expect(hooked).toEqual(['tester@other-box', 'tester@build-box'])
  })
})
