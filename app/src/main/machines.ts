// Other machines (design.md section 13) for the Machines page, New card's "Runs on" and the board's queued cards:
// this Mac's flow home answers for every machine (its registry, placement and queue; docs/shapes-machines.md).
import { ipcMain, type WebContents } from 'electron'
import { toMachines, toPlacement, toQueue, type MachineEntry, type Placement, type QueuedCard } from '../shared/machines'
import type { StreamLine } from '../shared/types'
import type { DataSource } from './datasource'
import type { HttpInit } from './http'

export interface MachinesApi {
  /** Every machine, this Mac first; `fresh` asks each one again instead of the answer from the last 30 s. */
  list(fresh: boolean): Promise<MachineEntry[]>
  /** Sets a machine up over SSH (`flow machine add`), streaming its steps. */
  add(host: string, onLine: (l: StreamLine) => void): Promise<void>
  /** Puts a machine on this Mac's Flow (`flow machine update`), streaming its step. Without `force` it stops when cards
   * are running there and says which. `auto`: flow home's own update (Try now), which leaves a machine that is not
   * behind as it is. */
  update(host: string, force: boolean, onLine: (l: StreamLine) => void, auto?: boolean): Promise<{ running?: string[] }>
  /** Takes a machine off the list. */
  forget(host: string): Promise<void>
  /** A machine Set up just put Flow on joins the list (flow's own list has it already: `flow machine update`). */
  remember?(host: string): Promise<void>
  /** Where a card with these repositories would run, and why. */
  placement(repos: string[]): Promise<Placement | null>
  /** Cards waiting for room, and the ones leaving the queue. */
  queue(): Promise<QueuedCard[]>
  /** Takes a waiting card (or one that failed to start) out of the queue. */
  cancel(id: string): Promise<void>
}

/** Only this Mac: a flow without the machine routes, or no flow at all. */
export const noMachines: MachinesApi = {
  list: async () => [],
  add: async () => {
    throw new Error('This version of Flow cannot add machines. Update Flow.')
  },
  update: async () => {
    throw new Error('This version of Flow cannot update machines. Update Flow.')
  },
  forget: async () => {},
  placement: async () => null,
  queue: async () => [],
  cancel: async () => {}
}

interface Calls {
  json<T>(path: string, init?: HttpInit): Promise<T>
  stream(path: string, body: unknown, onLine: (l: StreamLine) => void): Promise<void>
}

const missing = (e: unknown) => /\b404\b|not found|no such/i.test(String((e as Error)?.message ?? e))

/** The machine routes of flow home, over a ServiceSource's own calls. A flow from before them is only this Mac. */
export function serviceMachines(c: Calls): MachinesApi {
  return {
    list: async (fresh) => toMachines(await c.json(`/api/machines${fresh ? '?fresh=1' : ''}`).catch((e) => {
      if (missing(e)) return { machines: [] }
      throw e
    })),
    add: async (host, onLine) => {
      let failed = ''
      await c.stream('/api/machines', { host }, (l) => {
        if (l.type === 'flow' && l.event === 'machine_added' && !l.ok) failed = String(l.error ?? '')
        onLine(l)
      })
      if (failed) throw new Error(failed)
    },
    update: async (host, force, onLine, auto = false) => {
      let end: { ok?: unknown; error?: unknown; running?: unknown } | null = null
      await c.stream(`/api/machines/${encodeURIComponent(host)}/update`, { force, auto }, (l) => {
        if (l.type === 'flow' && l.event === 'machine_updated') end = l as typeof end
        onLine(l)
      })
      const done = end as { ok?: unknown; error?: unknown; running?: unknown } | null
      if (done && !done.ok && Array.isArray(done.running) && done.running.length) return { running: done.running.map(String) }
      if (!done?.ok) throw new Error(String(done?.error ?? 'The update did not finish.'))
      return {}
    },
    forget: async (host) => {
      await c.json(`/api/machines/${encodeURIComponent(host)}`, { method: 'DELETE' })
    },
    placement: async (repos) => {
      if (!repos.length) return null
      const q = repos.map(encodeURIComponent).join(',')
      return toPlacement(await c.json(`/api/placement?repos=${q}`).catch((e) => {
        if (missing(e)) return null
        throw e
      }))
    },
    queue: async () => toQueue(await c.json('/api/queue').catch((e) => {
      if (missing(e)) return { cards: [] }
      throw e
    })),
    cancel: async (id) => {
      await c.json(`/api/queue/${encodeURIComponent(id)}`, { method: 'DELETE' })
    }
  }
}

/** A source's machines, or only this Mac where it has none (the offline source answers every name with a failure). */
export function machinesOf(s: DataSource): MachinesApi {
  const m = typeof s.machines === 'function' ? s.machines() : null
  return m && typeof (m as MachinesApi).list === 'function' ? (m as MachinesApi) : noMachines
}

type Streamed = (sender: WebContents, id: string, run: (onLine: (l: StreamLine) => void) => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>
type Result<T> = Promise<{ ok: boolean; error?: string; value?: T }>

async function result<T>(run: () => Promise<T>): Result<T> {
  try {
    const value = await run()
    return value === undefined ? { ok: true } : { ok: true, value }
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message ?? err) }
  }
}

const HOST = /^(?!-)[A-Za-z0-9_.@:[\]-]{1,200}$/

/** `forget`: Forget machine for a machine reached through remote access (link-flows.ts `forget`), which first takes it
 * off that; it is given the forget every machine always had (`plain`) and runs it for any other machine unchanged. */
export function registerMachinesIpc(ds: () => Promise<DataSource>, streamed: Streamed,
  hooks: { forget?: (host: string, plain: () => Promise<void>) => Promise<void>; before?: () => Promise<void> } = {}) {
  const m = async () => machinesOf(await ds())
  // `before`: remote access, while it is starting (link.ts `settled`). The list asks every machine, and one reached
  // through remote access can only answer once that runs.
  ipcMain.handle('machines', (_e, fresh: unknown) => result(async () => {
    try {
      await hooks.before?.()
    } catch {
      // The list is asked anyway: a machine that can't be reached says so itself.
    }
    return (await m()).list(fresh === true)
  }))
  ipcMain.handle('machine-add', (e, id: string, host: unknown) =>
    streamed(e.sender, id, async (onLine) => {
      const h = String(host ?? '').trim()
      if (!HOST.test(h)) throw new Error('Enter a host name as you use it with ssh, like inference-2 or you@10.0.0.5.')
      await (await m()).add(h, onLine)
      return {}
    }))
  ipcMain.handle('machine-update', (e, id: string, host: unknown, force: unknown, auto: unknown) =>
    streamed(e.sender, id, async (onLine) => {
      const h = String(host ?? '')
      if (!HOST.test(h)) throw new Error('Not a machine name.')
      return (await m()).update(h, force === true, onLine, auto === true)
    }))
  ipcMain.handle('machine-forget', (_e, host: unknown) => result(async () => {
    const h = String(host ?? '')
    const plain = async () => (await m()).forget(h)
    return hooks.forget ? hooks.forget(h, plain) : plain()
  }))
  ipcMain.handle('placement', (_e, repos: unknown) =>
    result(async () => (await m()).placement(Array.isArray(repos) ? repos.map(String).slice(0, 5) : [])))
  ipcMain.handle('queue', (_e) => result(async () => (await m()).queue()))
  ipcMain.handle('queue-cancel', (_e, id: unknown) => result(async () => (await m()).cancel(String(id ?? ''))))
}
