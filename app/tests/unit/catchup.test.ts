// Catching up after the Mac sleeps (src/main/catchup.ts), against the stand-in ssh (tests/helpers/fake-ssh): another
// machine's home is a local server reached through a real forward, and `down-<host>` in the stand-in's state folder
// plays the machine being out of reach. No real host, and nothing under ~/.ssh.
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CatchUp, type CaughtUp } from '../../src/main/catchup'
import { Homes, machineSource } from '../../src/main/homes'
import { SshManager } from '../../src/main/ssh'
import type { DataSource } from '../../src/main/datasource'
import type { FlowEvent } from '../../src/shared/types'
import { until } from '../helpers/fake-machine'

const fakeBin = join(import.meta.dirname, '..', 'helpers', 'fake-ssh')
let dir: string
let state: string
let managers: SshManager[]
let servers: Server[]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'flow-catchup-'))
  state = join(dir, 'state')
  mkdirSync(state)
  chmodSync(join(fakeBin, 'ssh'), 0o755)
  managers = []
  servers = []
})

afterEach(async () => {
  for (const m of managers) m.dispose()
  for (const s of servers) s.close()
  await until(() => !readdirSync(state).some((f) => f.startsWith('master-')))
  rmSync(dir, { recursive: true, force: true })
})

const event = (seq: number, message: string): FlowEvent => ({ seq, at: '2026-12-12T10:00:00Z', type: 'notice', message })

/** Machine `box`: its flow home (one card, `export-csv`, whose events the test writes), an SshManager reaching it, and
 * Homes over this Mac (no cards) and it. */
async function machine() {
  const token = 'tok-1'
  const written: FlowEvent[] = [event(1, 'started')]
  const s = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401).end('{}')
    if (req.url === '/api/machine') return void res.end(JSON.stringify({ flow_version: '9' }))
    if (req.url === '/api/tasks') {
      return void res.end(JSON.stringify({ tasks: [{ name: 'export-csv', kind: 'build', title: 'Export members', phase: 'building',
        branch: 'export-csv', worktree: '/w', running: [], needs_you: [], progress: { done: 1, total: 4 }, stages: [] }] }))
    }
    const m = req.url?.match(/^\/api\/tasks\/export-csv\/events\?after=(\d+)$/)
    if (m) return void res.end(JSON.stringify({ events: written.filter((e) => e.seq > Number(m[1])) }))
    res.writeHead(404).end('{}')
  })
  servers.push(s)
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok))
  const remote = (s.address() as { port: number }).port
  const flow = join(dir, 'flow')
  writeFileSync(flow, `#!/bin/sh\necho '{"host": "'$3'", "remote_port": ${remote}, "token": "${token}", "version": "9"}'\n`)
  chmodSync(flow, 0o755)
  const ssh = new SshManager({
    controlPath: join(dir, 'cm', '%h'),
    env: () => ({ ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, FAKE_SSH_DIR: state }),
    backoff: { first: 100, max: 400 },
    connectTimeout: 5000,
    flow
  })
  managers.push(ssh)
  const local = { tasks: async () => [], events: async () => [] } as unknown as DataSource
  const homes = new Homes(local)
  homes.set('box', machineSource('box', ssh, flow))
  const sent: CaughtUp[] = []
  const catchUp = new CatchUp(homes, ssh, (c) => sent.push(c))
  // The app has the card on its board and has read its events so far.
  await homes.tasks()
  expect((await homes.events('box:export-csv')).map((e) => e.seq)).toEqual([1])
  const caught = () => sent.flatMap((c) => c.cards).filter((c) => c.task === 'box:export-csv').flatMap((c) => c.events.map((e) => e.seq))
  return { homes, ssh, sent, catchUp, written, caught }
}

const down = (host: string) => writeFileSync(join(state, `down-${host}`), '')
const up = (host: string) => unlinkSync(join(state, `down-${host}`))

describe('catching up after the Mac sleeps', () => {
  it('sends the events a machine wrote while the Mac slept, once, after resume', async () => {
    const { ssh, written, catchUp, caught, sent } = await machine()
    // The Mac sleeps: the forward drops, and the machine carries on.
    down('box')
    await until(() => ssh.status('box')?.state !== 'up')
    written.push(event(2, 'tests passed'), event(3, 'needs you'))
    // It wakes with the machine back.
    up('box')
    await catchUp.resume()
    await until(() => caught().length >= 2)
    expect(caught()).toEqual([2, 3])
    // Waking again, or the connection coming up again, sends nothing new.
    await catchUp.resume()
    expect(caught()).toEqual([2, 3])
    expect(sent.flatMap((c) => c.unreachable)).toEqual([])
  }, 30000)

  it('keeps the cursor of a machine still out of reach, and catches it up when it comes back', async () => {
    const { ssh, written, catchUp, caught, sent } = await machine()
    down('box')
    await until(() => ssh.status('box')?.state !== 'up')
    written.push(event(2, 'tests passed'))
    await catchUp.resume()
    expect(caught()).toEqual([])
    expect(sent.at(-1)?.unreachable.map((u) => u.machine)).toEqual(['box'])
    // Back: its connection comes up on its own, and its card catches up from where it left off.
    up('box')
    await until(() => caught().length > 0, 15000)
    expect(caught()).toEqual([2])
  }, 30000)
})

describe('saying it is catching up', () => {
  it('after a sleep: busy from the wake until every card was asked, even when a home fails', async () => {
    const said: boolean[] = []
    let asked = 0
    const homes = { keys: () => ['export-csv'], catchUp: async () => (asked++, Promise.reject(new Error('down'))) }
    const ssh = { wake: async () => void said.push(said.at(-1)!), on: () => undefined }
    const c = new CatchUp(homes as never, ssh, () => {}, (on) => said.push(on))
    await c.resume()
    expect(asked).toBe(1)
    // On at the wake (pushed again by the wake itself, still on), off at the end.
    expect(said).toEqual([true, true, false])
  })
})
