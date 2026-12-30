// Other machines in the main process (design.md sections 13 and 16), against a stand-in `ssh` first on PATH
// (tests/helpers/fake-ssh/ssh): the "remote" machine is this one, so forwards are real TCP relays here and commands
// run here. No real host, and nothing under ~/.ssh: control sockets live in a throwaway folder.
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { controlPathFits, lastLine, SshManager } from '../../src/main/ssh'
import { isLoopback, MachineResolvers, remotePartition, SshResolver, type ProxyCredential, type ProxySettings } from '../../src/main/preview-ssh'
import { appCursorStore, cardKey, fileCursorStore, Homes, machineSource, mergedSource, parseKey } from '../../src/main/homes'
import { LiveBrowser, throughEndpoint, type LiveStatus } from '../../src/main/cdp'
import { zonedSource, type MachineZone } from '../../src/main/machinetime'
import type { DataSource } from '../../src/main/datasource'
import type { EngineSlot } from '../../src/shared/browser'
import type { QueuedCard } from '../../src/shared/machines'
import type { CardRequest, FlowEvent, StreamLine, TaskStatus, TaskSummary } from '../../src/shared/types'

const fakeBin = join(import.meta.dirname, '..', 'helpers', 'fake-ssh')
let dir: string
let state: string
const managers: SshManager[] = []
const servers: Server[] = []

function manager(extra: Partial<ConstructorParameters<typeof SshManager>[0]> = {}) {
  const m = new SshManager({
    controlPath: join(dir, 'cm', '%h'),
    env: () => ({ ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, FAKE_SSH_DIR: state }),
    backoff: { first: 100, max: 400 },
    connectTimeout: 5000,
    ...extra
  })
  managers.push(m)
  return m
}

/** A server on this Mac standing in for one on the machine; answers with its Host header, path and a body. */
async function serve(handler?: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void) {
  const s = createServer(handler ?? ((req, res) => res.end(JSON.stringify({ host: req.headers.host, path: req.url }))))
  servers.push(s)
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok))
  return (s.address() as { port: number }).port
}

function until(check: () => boolean | Promise<boolean>, ms = 8000): Promise<void> {
  const end = Date.now() + ms
  return new Promise((ok, fail) => {
    const tick = async () => {
      if (await check()) return ok()
      if (Date.now() > end) return fail(new Error('timed out'))
      setTimeout(tick, 50)
    }
    void tick()
  })
}

/** How often ssh was asked to place (or cancel) a forward on `host`. */
const asked = (host: string, what: 'forward' | 'cancel') =>
  readFileSync(join(state, 'calls.log'), 'utf8').split('\n').filter((l) => l.startsWith(`-O ${what} `) && l.endsWith(` ${host}`)).length

/** Loses a host's forward while its connection stays up: `cancelled` at ssh by someone else, or `deaf`, where ssh stops
 * listening on it (and on the host's others) and still lists it. */
async function lose(how: 'cancelled' | 'deaf', host: string, local: number, remote: number) {
  if (how === 'cancelled') {
    execFileSync(join(fakeBin, 'ssh'), ['-O', 'cancel', '-L', `127.0.0.1:${local}:127.0.0.1:${remote}`, '-o', `ControlPath=${join(dir, 'cm', '%h')}`, host],
      { env: { ...process.env, FAKE_SSH_DIR: state } })
  } else {
    writeFileSync(join(state, `deaf-${host}`), '')
    await until(() => !existsSync(join(state, `deaf-${host}`)))
  }
  await expect(get(local)).rejects.toThrow()
}

/** A flow home on the machine with one card, and the app's source for it; `asks`: how often its address was asked. */
async function flowHomeOn(host: string, extra: Partial<ConstructorParameters<typeof SshManager>[0]> = {}) {
  const token = 'tok-9'
  const remote = await serve((req, res) => {
    // As flow home does: no connection is kept, so each call goes through the forward anew.
    res.shouldKeepAlive = false
    if (req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401).end('{}')
    if (req.url === '/api/machine') return void res.end(JSON.stringify({ flow_version: 't' }))
    res.end(JSON.stringify({ tasks: [{ name: 'export-csv', kind: 'build', title: 'Export members', phase: 'building',
      branch: 'export-csv', worktree: '/w', running: [], needs_you: [], progress: { done: 1, total: 4 }, stages: [] }] }))
  })
  const log: string[] = []
  const at = { asks: 0 }
  const m = manager({ homeInfo: async () => (at.asks++, { host, remote_port: remote, token }), log: (l) => log.push(l), ...extra })
  const src = machineSource(host, m)
  const cards = async () => (await src.tasks()).map((t) => t.name)
  expect(await cards()).toEqual(['export-csv'])
  return { m, src, cards, remote, local: m.localPort(host, remote)!, log, at, server: servers.at(-1)! }
}

const get = async (port: number, path = '/') => (await fetch(`http://127.0.0.1:${port}${path}`)).text()
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
/** A connection to `host` at the app's control socket that the app did not make. */
function someoneElses(host: string) {
  mkdirSync(join(dir, 'cm'), { recursive: true, mode: 0o700 })
  return spawn(join(fakeBin, 'ssh'), ['-N', '-o', `ControlPath=${join(dir, 'cm', '%h')}`, '-o', 'ControlMaster=auto', host],
    { env: { ...process.env, FAKE_SSH_DIR: state }, stdio: 'ignore' })
}
/** Whether something on this Mac takes a new connection on `port`. */
const accepts = (port: number) => new Promise<boolean>((ok) => {
  const c = connect(port, '127.0.0.1')
  c.once('connect', () => (c.destroy(), ok(true)))
  c.once('error', () => ok(false))
})
const masterPid = (host: string) => Number(readFileSync(join(state, `master-${host}`), 'utf8'))

beforeAll(() => {
  chmodSync(join(fakeBin, 'ssh'), 0o755)
})

afterEach(async () => {
  for (const m of managers.splice(0)) m.dispose()
  for (const s of servers.splice(0)) s.close()
  for (const f of ['down-box', 'down-other']) if (existsSync(join(state, f))) unlinkSync(join(state, f))
  // The next test starts on a clean slate: the last master is gone, not shutting down.
  await until(() => !readdirSync(state).some((f) => f.startsWith('master-')))
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

dir = mkdtempSync(join(tmpdir(), 'fssh-'))
state = join(dir, 'state')
execFileSync('mkdir', ['-p', state])

describe('the SSH connection', () => {
  it('connects once, runs commands on it, and forwards a port to the same local port every time', async () => {
    const m = manager()
    await m.connect('box')
    expect(m.status('box')?.state).toBe('up')
    const r = await m.run('box', 'echo "$((40 + 2))" on $(printf box)')
    expect(r).toMatchObject({ code: 0 })
    expect(r.stdout.trim()).toBe('42 on box')
    const remote = await serve()
    const local = await m.forward('box', remote)
    expect(local).not.toBe(remote)
    expect(JSON.parse(await get(local, '/x'))).toEqual({ host: `127.0.0.1:${local}`, path: '/x' })
    expect(await m.forward('box', remote)).toBe(local)
    // One master: every call after it went through the shared connection.
    const calls = readFileSync(join(state, 'calls.log'), 'utf8').split('\n').filter((l) => l.includes(' box'))
    expect(calls.filter((l) => l.startsWith('-N ')).length).toBe(1)
    expect(calls.filter((l) => / -O forward /.test(` ${l}`)).length).toBe(1)
    // Bound to loopback by name, whatever GatewayPorts says in ~/.ssh/config: nothing on the network reaches it.
    expect(calls.some((l) => l.includes(`-O forward -L 127.0.0.1:${local}:127.0.0.1:${remote} `))).toBe(true)
  })

  it('goes down when the machine drops, retries with backoff, and puts the forwards back on the same port', async () => {
    // The backoff waits on a timer the test steps through, so how busy this Mac is never changes what it sees.
    const waiting: { fn: () => void; ms: number }[] = []
    const waits: number[] = []
    const timer = {
      set: (fn: () => void, ms: number) => {
        const t = { fn, ms }
        waiting.push(t)
        waits.push(ms)
        return t
      },
      clear: (t: unknown) => void waiting.splice(waiting.indexOf(t as (typeof waiting)[number]) >>> 0, 1)
    }
    const next = () => waiting.shift()!.fn()
    const m = manager({ timer })
    const remote = await serve()
    const local = await m.forward('box', remote)
    writeFileSync(join(state, 'down-box'), '')
    await until(() => m.status('box')?.state === 'down')
    expect(m.status('box')).toMatchObject({ attempt: 1, error: expect.stringMatching(/closed by remote host/) })
    // While it waits out the backoff, asking says why at once.
    await expect(m.connect('box')).rejects.toThrow("box dropped the connection. Try again in a moment.")
    await expect(m.connect('box')).rejects.toMatchObject({ details: expect.stringMatching(/closed by remote host/) })
    expect(waiting).toHaveLength(1)
    for (const attempt of [2, 3, 4]) {
      next()
      await until(() => m.status('box')?.attempt === attempt && waiting.length === 1)
      expect(m.status('box')).toMatchObject({ state: 'down', error: expect.stringMatching(/Connection refused/) })
    }
    expect(waits).toEqual([100, 200, 400, 400])
    unlinkSync(join(state, 'down-box'))
    next()
    await until(() => m.status('box')?.state === 'up')
    await until(async () => (await get(local).catch(() => '')).includes('host'))
    // The forward serves a moment before ssh has said it is placed, which is when the app knows it.
    await until(() => m.localPort('box', remote) !== null)
    expect(m.localPort('box', remote)).toBe(local)
    expect(m.status('box')).toMatchObject({ attempt: 0, error: null })
    expect(waiting).toHaveLength(0)
  })

  it('a terminal the person asks for again is tried now, not answered with what failed while the backoff waits', async () => {
    const waiting: (() => void)[] = []
    const timer = { set: (fn: () => void) => (waiting.push(fn), fn), clear: (t: unknown) => void waiting.splice(waiting.indexOf(t as () => void) >>> 0, 1) }
    const m = manager({ timer })
    await m.connect('box')
    writeFileSync(join(state, 'down-box'), '')
    await until(() => m.status('box')?.state === 'down')
    unlinkSync(join(state, 'down-box'))
    // Asked as anything else asks: what failed, at once, and the machine is not dialled.
    const before = readFileSync(join(state, 'calls.log'), 'utf8')
    await expect(m.ttyCommand('box', 'exec sh')).rejects.toThrow('box dropped the connection. Try again in a moment.')
    expect(readFileSync(join(state, 'calls.log'), 'utf8')).toBe(before)
    expect(waiting).toHaveLength(1)
    // Asked again by the person: connected now, and nothing is left waiting to retry.
    const argv = await m.ttyCommand('box', 'exec sh', true)
    expect(argv.slice(-3)).toEqual(['-tt', 'box', 'exec sh'])
    expect(m.status('box')).toMatchObject({ state: 'up', attempt: 0, error: null })
    expect(waiting).toHaveLength(0)
    // Up already: asking again makes no second connection.
    const made = () => readFileSync(join(state, 'calls.log'), 'utf8').split('\n').filter((l) => l.startsWith('-N ') && l.includes(' box')).length
    const n = made()
    await m.ttyCommand('box', 'exec sh', true)
    expect(made()).toBe(n)
  })

  it('after a sleep, wake() ends a connection that no longer answers and makes it again now', async () => {
    const { m, cards, remote, local } = await flowHomeOn('box')
    // A master frozen as if the laptop slept: it still exists and holds its forward's port, but answers nothing, not
    // even being told to end.
    const frozen = masterPid('box')
    process.kill(frozen, 'SIGSTOP')
    try {
      await m.wake()
      await until(() => m.status('box')?.state === 'up', 15000)
      expect(alive(frozen)).toBe(false)
      expect(masterPid('box')).not.toBe(frozen)
      await until(() => m.localPort('box', remote) !== null)
      expect(m.localPort('box', remote)).toBe(local)
      expect(await cards()).toEqual(['export-csv'])
    } finally {
      if (alive(frozen)) process.kill(frozen, 'SIGKILL')
    }
  }, 30000)

  it('a forward whose local port something else took meanwhile moves, and says so', async () => {
    const { m, cards, remote, local } = await flowHomeOn('box')
    const moved: { local: number; was: number }[] = []
    m.on('forward', (f) => moved.push(f))
    writeFileSync(join(state, 'down-box'), '')
    await until(() => m.status('box')?.state === 'down')
    const other = createServer((_, res) => res.end('something else'))
    servers.push(other)
    await new Promise<void>((ok) => other.listen(local, '127.0.0.1', ok))
    unlinkSync(join(state, 'down-box'))
    await until(() => moved.length > 0)
    const now = m.localPort('box', remote)!
    expect(now).not.toBe(local)
    expect(moved).toEqual([{ host: 'box', remotePort: remote, local: now, was: local }])
    // Its flow home is asked there now, not at the old port.
    expect(await cards()).toEqual(['export-csv'])
  })

  it('reads the flow home from `flow machine home <host> --json` and forwards it', async () => {
    const token = 'tok-123'
    const remote = await serve((req, res) => {
      if (req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401).end('{}')
      if (req.url === '/api/machine') return void res.end(JSON.stringify({ flow_version: 't' }))
      if (req.url === '/api/tasks') {
        return void res.end(JSON.stringify({ tasks: [{ name: 'export-csv', kind: 'build', title: 'Export members', phase: 'building',
          branch: 'export-csv', worktree: '/w', running: [], needs_you: [], progress: { done: 1, total: 4 }, stages: [] }] }))
      }
      res.writeHead(404).end('{}')
    })
    const flow = join(dir, 'flow')
    writeFileSync(flow, `#!/bin/sh\n[ "$1 $2 $4" = "machine home --json" ] || exit 2\necho 'starting'\necho '{"host": "'$3'", "remote_port": ${remote}, "token": "${token}", "version": "9"}'\n`)
    chmodSync(flow, 0o755)
    const m = manager({ flow })
    const home = await m.home('box')
    expect(home).toEqual({ port: m.localPort('box', remote), token, version: '9' })
    const src = machineSource('box', m, flow)
    const tasks = await src.tasks()
    expect(tasks.map((t) => [t.name, t.title])).toEqual([['export-csv', 'Export members']])
  })

  it('learns the machine’s time zone once per connection, and its flow home’s times come in that zone', async () => {
    // The machine's clock is in Tokyo, whatever this Mac's is.
    writeFileSync(join(state, 'env-tzbox'), `HOME=${dir}\nPATH=/usr/bin:/bin\nTZ=Asia/Tokyo\n`)
    try {
      const token = 'tok-456'
      const remote = await serve((req, res) => {
        if (req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401).end('{}')
        if (req.url === '/api/machine') return void res.end(JSON.stringify({ flow_version: 't' }))
        if (req.url === '/api/tasks/export-csv/events?after=0') {
          return void res.end(JSON.stringify({ events: [{ seq: 1, at: '2026-12-17T22:52:18', type: 'stage' }, { seq: 2, at: '2026-12-17T13:52:19Z', type: 'stage' }] }))
        }
        res.writeHead(404).end('{}')
      })
      const flow = join(dir, 'flow-tz')
      writeFileSync(flow, `#!/bin/sh\necho '{"host": "'$3'", "remote_port": ${remote}, "token": "${token}"}'\n`)
      chmodSync(flow, 0o755)
      const m = manager({ flow })
      expect(await m.timeZone('tzbox')).toEqual({ offset: 540, name: 'Asia/Tokyo' })
      const src = machineSource('tzbox', m, flow)
      const events = await src.events('export-csv', 0)
      // The same moment either way: the machine's naive time now says its zone; a time with a zone is as it was.
      expect(events.map((e) => e.at)).toEqual(['2026-12-17T22:52:18+09:00', '2026-12-17T13:52:19Z'])
      expect(Date.parse(events[0].at)).toBe(Date.UTC(2026, 11, 17, 13, 52, 18))
      await src.events('export-csv', 0)
      // Asked once for the connection.
      const asked = () => readFileSync(join(state, 'calls.log'), 'utf8').split('\n').filter((l) => l.includes(' tzbox ') && l.includes('date +%z')).length
      expect(asked()).toBe(1)
      // A machine that can't say leaves its times as they came.
      writeFileSync(join(state, 'env-tzbox2'), `HOME=${dir}\nPATH=/nowhere\n`)
      expect(await m.timeZone('tzbox2')).toBeNull()
    } finally {
      for (const f of ['env-tzbox', 'env-tzbox2']) if (existsSync(join(state, f))) unlinkSync(join(state, f))
    }
  })

  it('refuses a control path too long for a socket, and a host that looks like an option', () => {
    expect(controlPathFits('/Users/someone/.ssh/flow-cm-%C', 'box')).toBe(true)
    expect(controlPathFits(`/${'x'.repeat(70)}/%C`, 'box')).toBe(false)
    expect(() => new SshManager({ controlPath: `/${'x'.repeat(70)}/%C` }).connect('box')).toThrow(/too long/)
    expect(() => manager().connect('-oProxyCommand=boom')).toThrow(/Not a machine name/)
    expect(lastLine('Warning: Permanently added x\nssh: connect to host box port 22: Connection refused\n')).toBe(
      'ssh: connect to host box port 22: Connection refused')
  })
})

describe('a forward lost while its connection stays up', () => {
  for (const how of ['cancelled', 'deaf'] as const) {
    it(`is put back by the next call, on the same port (${how})`, async () => {
      const { m, cards, remote, local, log } = await flowHomeOn('lostbox')
      const master = masterPid('lostbox')
      const placed = asked('lostbox', 'forward')
      await lose(how, 'lostbox', local, remote)
      expect(await cards()).toEqual(['export-csv'])
      expect(m.localPort('lostbox', remote)).toBe(local)
      expect(asked('lostbox', 'forward')).toBe(placed + 1)
      // The connection was never touched, and the log says what happened without naming the machine.
      expect(masterPid('lostbox')).toBe(master)
      expect(log).toEqual([expect.stringMatching(new RegExp(
        `^A forward was lost while its connection stayed up, \\d+ s after it was placed \\(ssh ${how === 'deaf' ? 'still' : 'no longer'} listed it\\): put back on the same port\\.$`))])
    })

    it(`is put back by wake(), and so is every other one (${how})`, async () => {
      const { m, cards, remote, local, log } = await flowHomeOn('wakebox')
      const app = await serve()
      const appAt = await m.forward('wakebox', app)
      const fine = await m.forward('wakebox', await serve())
      const master = masterPid('wakebox')
      const placed = asked('wakebox', 'forward')
      await lose(how, 'wakebox', local, remote)
      if (how === 'cancelled') await lose(how, 'wakebox', appAt, app)
      await m.wake()
      expect(await get(appAt, '/x')).toContain('/x')
      expect(await get(fine, '/y')).toContain('/y')
      expect((await fetch(`http://127.0.0.1:${local}/api/machine`)).status).toBe(401)
      expect(masterPid('wakebox')).toBe(master)
      // The one that still worked was left alone; `deaf` lost it too.
      const lost = how === 'deaf' ? 3 : 2
      expect(asked('wakebox', 'forward')).toBe(placed + lost)
      expect(log).toHaveLength(lost)
      expect(await cards()).toEqual(['export-csv'])
      expect(asked('wakebox', 'forward')).toBe(placed + lost)
    })
  }

  it('is not what a Flow that is down looks like: that fails after one retry, and its forward is left alone', async () => {
    const { cards, remote, local, log, at, server, m } = await flowHomeOn('quietbox')
    const placed = asked('quietbox', 'forward')
    server.closeAllConnections()
    await new Promise((ok) => server.close(ok))
    const before = at.asks
    await expect(cards()).rejects.toThrow("Can't reach Flow on that machine.")
    expect(at.asks).toBe(before + 1)
    await new Promise((r) => setTimeout(r, 500))
    expect(at.asks).toBe(before + 1)
    expect(asked('quietbox', 'forward')).toBe(placed)
    expect(asked('quietbox', 'cancel')).toBe(0)
    expect(m.localPort('quietbox', remote)).toBe(local)
    expect(log).toEqual([])
  })

  it('is put back once for everyone who needs it at the same time', async () => {
    const { m, cards, remote, local, log } = await flowHomeOn('busybox')
    const placed = asked('busybox', 'forward')
    await lose('cancelled', 'busybox', local, remote)
    const got = await Promise.all([m.forward('busybox', remote), cards(), m.wake(), m.forward('busybox', remote), cards()])
    expect([got[0], got[3]]).toEqual([local, local])
    expect(got[1]).toEqual(['export-csv'])
    expect(asked('busybox', 'forward')).toBe(placed + 1)
    expect(log).toHaveLength(1)
    // A new one asked for twice at once is one forward too.
    const app = await serve()
    const [a, b] = await Promise.all([m.forward('busybox', app), m.forward('busybox', app)])
    expect(a).toBe(b)
    expect(asked('busybox', 'forward')).toBe(placed + 2)
  })

  it('that ssh will not put back, on a connection that no longer answers, gets a new connection', async () => {
    const { cards, remote, local, log } = await flowHomeOn('gonebox')
    const master = masterPid('gonebox')
    await lose('cancelled', 'gonebox', local, remote)
    // The process stays, so it still looks up; nothing answers at its control socket.
    unlinkSync(join(dir, 'cm', 'gonebox'))
    await expect(cards()).rejects.toThrow("Couldn't connect to it on gonebox. Try again in a moment.")
    expect(log[0]).toMatch(/ssh would not put it back\.$/)
    await until(async () => (await cards().catch(() => [])).length === 1, 15000)
    expect(masterPid('gonebox')).not.toBe(master)
  }, 30000)

  it('a connection made again waits for the old one to be gone, which takes the control socket with it', async () => {
    const m = manager()
    const app = await serve()
    await m.forward('slowbox', app)
    const old = masterPid('slowbox')
    writeFileSync(join(state, 'slow-slowbox'), '1')
    unlinkSync(join(dir, 'cm', 'slowbox'))
    await m.wake()
    expect(await get(await m.forward('slowbox', app))).toContain('"path":"/"')
    unlinkSync(join(state, 'slow-slowbox'))
    await until(() => !alive(old))
    expect(masterPid('slowbox')).not.toBe(old)
    expect((await m.run('slowbox', 'echo still here')).stdout).toBe('still here\n')
  }, 15000)

  it('uses a connection someone else holds at its socket as it is, and makes its own once that one is gone', async () => {
    // A setup's or the engine's own connection stays a while after its last command. ssh joins one that is there and
    // exits at once: that is not a machine that went away.
    const other = someoneElses('lentbox')
    const holder = () => (existsSync(join(state, 'master-lentbox')) ? masterPid('lentbox') : 0)
    await until(() => holder() === other.pid)
    const m = manager({ sharedCheck: 100 })
    const seen: string[] = []
    m.on('status', (s: { host: string; state: string }) => s.host === 'lentbox' && seen.push(s.state))
    const app = await serve()
    const local = await m.forward('lentbox', app)
    expect(await get(local)).toContain('"path":"/"')
    expect((await m.run('lentbox', 'echo here')).stdout).toBe('here\n')
    // It stays this machine's connection, through several checks, and nobody is told the machine went.
    await new Promise((r) => setTimeout(r, 500))
    expect(m.status('lentbox')).toMatchObject({ state: 'up', attempt: 0, error: null })
    expect(holder()).toBe(other.pid)
    expect((await m.run('lentbox', 'echo there')).stdout).toBe('there\n')
    // The other one ends: one is made here at once, the forward back on its port, with no wait and no "down".
    other.kill()
    await until(() => holder() !== 0 && holder() !== other.pid)
    await until(() => m.status('lentbox')?.state === 'up')
    expect(await m.forward('lentbox', app)).toBe(local)
    expect(await get(local)).toContain('"path":"/"')
    expect((await m.run('lentbox', 'echo still here')).stdout).toBe('still here\n')
    expect(seen).not.toContain('down')
  }, 15000)

  it('a connection someone else holds is left when the machine closes, with no forward and no check left behind', async () => {
    const other = someoneElses('keptbox')
    try {
      await until(() => existsSync(join(state, 'master-keptbox')))
      const m = manager({ sharedCheck: 50 })
      expect((await m.run('keptbox', 'echo hi')).stdout).toBe('hi\n')
      const local = await m.forward('keptbox', await serve())
      expect(await get(local)).toContain('"path":"/"')
      m.close('keptbox')
      // Its forward does not stay behind on the other's connection.
      await until(async () => !(await accepts(local)))
      const checks = () => readFileSync(join(state, 'calls.log'), 'utf8').split('\n').filter((l) => l.startsWith('-O check ') && l.endsWith(' keptbox')).length
      await new Promise((r) => setTimeout(r, 200))
      const before = checks()
      await new Promise((r) => setTimeout(r, 300))
      expect(checks()).toBe(before)
      expect(alive(other.pid!)).toBe(true)
    } finally {
      other.kill()
    }
  }, 15000)

  it('whoever waits for a connection gets the one that replaces it, or hears that it was closed', async () => {
    const m = manager()
    const asked = (host: string) => m.run(host, 'echo hi').then((r) => r.stdout, (e: Error) => e.message)
    const connecting = (host: string) => readFileSync(join(state, 'calls.log'), 'utf8').split('\n').some((l) => l.startsWith('-N ') && l.endsWith(` ${host}`))
    for (const h of ['wokenbox', 'closedbox']) writeFileSync(join(state, `hold-${h}`), '')
    const woken = asked('wokenbox')
    const closed = asked('closedbox')
    await until(() => connecting('wokenbox') && connecting('closedbox'))
    m.close('closedbox')
    expect(await closed).toContain('closedbox')
    await m.wake()
    unlinkSync(join(state, 'hold-wokenbox'))
    expect(await woken).toBe('hi\n')
  }, 15000)

  it('unforward takes one away for good: a wake does not put it back', async () => {
    const m = manager()
    const app = await serve()
    const local = await m.forward('awaybox', app)
    await m.unforward('awaybox', app)
    await expect(get(local)).rejects.toThrow()
    await m.wake()
    await expect(get(local)).rejects.toThrow()
    expect(m.localPort('awaybox', app)).toBeNull()
  })
})

describe('the ssh preview resolver', () => {
  /** A stand-in for Electron's login event: what each session was given. */
  function auth() {
    const given: { cred: ProxyCredential; partition: string }[] = []
    const revoked: number[] = []
    return { given, revoked, allow: (cred: ProxyCredential, partition: string) => void given.push({ cred, partition }), revoke: (port: number) => void revoked.push(port) }
  }
  const basic = (c: ProxyCredential) => `Basic ${Buffer.from(`${c.username}:${c.password}`).toString('base64')}`
  /** One request through the proxy; `credential` false leaves out Proxy-Authorization. */
  function viaProxy(proxyPort: number, target: string, credential: ProxyCredential | null, originForm = false) {
    return new Promise<{ status: number; body: string }>((ok, fail) => {
      const u = new URL(target)
      const headers: Record<string, string> = { Host: u.host }
      if (credential) headers['Proxy-Authorization'] = basic(credential)
      request({ host: '127.0.0.1', port: proxyPort, path: originForm ? u.pathname : target, headers, agent: false }, (res) => {
        let body = ''
        res.on('data', (d) => (body += d))
        res.on('end', () => ok({ status: res.statusCode ?? 0, body }))
      }).on('error', fail).end()
    })
  }
  /** A CONNECT through the proxy, then a GET in the tunnel: the status line of the CONNECT and the body. */
  function viaTunnel(proxyPort: number, target: string, credential: ProxyCredential | null) {
    return new Promise<{ status: string; body: string }>((ok, fail) => {
      const s = connect(proxyPort, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${
        credential ? `Proxy-Authorization: ${basic(credential)}\r\n` : ''}\r\n`))
      let buf = ''
      let status = ''
      s.on('data', (d) => {
        buf += d
        if (!status && buf.includes('\r\n\r\n')) {
          status = buf.split('\r\n')[0]
          buf = ''
          if (/ 200 /.test(status)) s.write(`GET / HTTP/1.1\r\nHost: ${target}\r\nConnection: close\r\n\r\n`)
        }
      })
      s.on('end', () => ok({ status, body: buf }))
      s.on('close', () => ok({ status, body: buf }))
      s.on('error', fail)
    })
  }

  it('forwards the slot, keeps its hostname, and gives the card’s own session the proxy and its credential', async () => {
    const m = manager()
    const web = await serve()
    const api = await serve()
    const proxied: [string, ProxySettings][] = []
    const a = auth()
    const r = new SshResolver('box', m, async (p, s) => void proxied.push([p, s]), a)
    const slot: EngineSlot = { state: 'running', url: `http://slot2.localhost:${web}`, api: `http://localhost:${api}`, stack: 'acme', slot: 2 }
    const resolved = await r.resolve(slot)
    expect(resolved).toEqual({ url: slot.url, partition: 'persist:slot-box-acme-2' })
    expect(m.localPort('box', web)).not.toBeNull()
    expect(m.localPort('box', api)).not.toBeNull()
    expect(proxied).toEqual([['persist:slot-box-acme-2', expect.objectContaining({ mode: 'fixed_servers', proxyBypassRules: '<-loopback>' })]])
    const proxyPort = Number(/127\.0\.0\.1:(\d+)/.exec(proxied[0][1].proxyRules)![1])
    // The credential went to that session alone, for that proxy's host and port.
    expect(a.given).toHaveLength(1)
    const cred = a.given[0].cred
    expect(a.given[0].partition).toBe('persist:slot-box-acme-2')
    expect(cred).toMatchObject({ host: '127.0.0.1', port: proxyPort })
    expect(cred.password).toMatch(/^[0-9a-f]{48}$/)
    // What the card's session sends: absolute-form, its own Host, the credential.
    expect(JSON.parse((await viaProxy(proxyPort, `http://slot2.localhost:${web}/settings?x=1`, cred)).body)).toEqual({ host: `slot2.localhost:${web}`, path: '/settings?x=1' })
    expect(JSON.parse((await viaProxy(proxyPort, `http://localhost:${api}/v1/me`, cred)).body)).toEqual({ host: `localhost:${api}`, path: '/v1/me' })
    // A second resolve of the same slot sets nothing again.
    await r.resolve(slot)
    expect(proxied).toHaveLength(1)
    expect(await r.resolve({ ...slot, state: 'stopped' })).toBeNull()
    r.dispose()
    expect(a.revoked).toEqual([proxyPort])
  })

  it('refuses anyone without the credential, a page that only resolved to it, and the machine’s other ports', async () => {
    const m = manager()
    const web = await serve()
    const database = await serve(() => undefined as never) // stands for anything else on the machine's loopback
    const a = auth()
    let proxyRules = ''
    const r = new SshResolver('box', m, async (_p, s) => void (proxyRules = s.proxyRules), a)
    await r.resolve({ state: 'running', url: `http://slot1.localhost:${web}`, stack: 'acme', slot: 1 })
    const port = Number(/:(\d+)$/.exec(proxyRules)![1])
    const cred = a.given[0].cred
    // Another local process: no credential.
    const anon = await viaProxy(port, `http://slot1.localhost:${web}/`, null)
    expect(anon.status).toBe(407)
    expect(anon.body).not.toContain('slot1')
    // A wrong one.
    expect((await viaProxy(port, `http://slot1.localhost:${web}/`, { ...cred, password: 'x'.repeat(48) })).status).toBe(407)
    // A DNS-rebinding page: an ordinary origin-form request to 127.0.0.1:<port>.
    expect((await viaProxy(port, `http://evil.example:${port}/`, cred, true)).status).toBe(400)
    // The machine's other loopback ports (its databases, its flow home): refused even with the credential.
    expect((await viaProxy(port, `http://localhost:${database}/`, cred)).status).toBe(403)
    expect(m.localPort('box', database)).toBeNull()
    // Tunnels: only to the app's ports on the machine, and only with the credential.
    expect((await viaTunnel(port, `slot1.localhost:${web}`, null)).status).toMatch(/ 407 /)
    expect((await viaTunnel(port, `localhost:${database}`, cred)).status).toMatch(/ 403 /)
    expect((await viaTunnel(port, 'example.com:443', cred)).status).toMatch(/ 403 /)
    const ok = await viaTunnel(port, `slot1.localhost:${web}`, cred)
    expect(ok.status).toMatch(/ 200 /)
    expect(ok.body).toContain(`slot1.localhost:${web}`)
    r.dispose()
  })

  for (const how of ['cancelled', 'deaf'] as const) {
    it(`the page and the agent browser carry on when their forward is lost and the connection stays up (${how})`, async () => {
      const log: string[] = []
      const m = manager({ log: (l) => log.push(l) })
      // The app answers with what it was sent; the browser has no page open.
      const web = await serve((req, res) => {
        res.shouldKeepAlive = false
        let body = ''
        req.on('data', (d) => (body += d))
        req.on('end', () => res.end(`${req.method} ${req.url} ${body}`))
      })
      const cdp = await serve((_req, res) => res.end('[]'))
      const a = auth()
      let proxyRules = ''
      const r = new SshResolver('box', m, async (_p, s) => void (proxyRules = s.proxyRules), a)
      await r.resolve({ state: 'running', url: `http://slot1.localhost:${web}`, stack: 'acme', slot: 1 })
      const proxy = Number(/:(\d+)$/.exec(proxyRules)![1])
      const cred = a.given[0].cred
      const local = m.localPort('box', web)!
      const placed = asked('box', 'forward')
      // A page load, many requests at once: one forward put back, on the same port.
      await lose(how, 'box', local, web)
      const pages = await Promise.all(['/a', '/b', '/c'].map((p) => viaProxy(proxy, `http://slot1.localhost:${web}${p}`, cred)))
      expect(pages).toEqual(['/a', '/b', '/c'].map((p) => ({ status: 200, body: `GET ${p} ` })))
      expect(m.localPort('box', web)).toBe(local)
      expect(asked('box', 'forward')).toBe(placed + 1)
      // A form sent just then keeps its body.
      await lose(how, 'box', local, web)
      const posted = await new Promise<string>((ok, fail) => {
        const req = request({ host: '127.0.0.1', port: proxy, method: 'POST', path: `http://slot1.localhost:${web}/orders/42`, agent: false,
          headers: { Host: `slot1.localhost:${web}`, 'Proxy-Authorization': basic(cred) } }, (res) => {
          let body = ''
          res.on('data', (d) => (body += d))
          res.on('end', () => ok(body))
        })
        req.on('error', fail)
        req.end('qty=3')
      })
      expect(posted).toBe('POST /orders/42 qty=3')
      expect(asked('box', 'forward')).toBe(placed + 2)
      // A tunnel (a websocket goes the same way).
      await lose(how, 'box', local, web)
      const tunnel = await viaTunnel(proxy, `slot1.localhost:${web}`, cred)
      expect(tunnel.status).toMatch(/ 200 /)
      expect(tunnel.body).toContain('GET / ')
      expect(asked('box', 'forward')).toBe(placed + 3)
      // The live view of the agent browser asks again where it is, and hears that browser's own answer.
      const at = await r.cdpEndpoint(`http://127.0.0.1:${cdp}`)
      await lose(how, 'box', m.localPort('box', cdp)!, cdp)
      const said: LiveStatus[] = []
      const live = new LiveBrowser(at, () => {}, (x) => said.push(x), { again: () => r.cdpEndpoint(`http://127.0.0.1:${cdp}`) })
      await live.start()
      expect(said.at(-1)).toMatchObject({ state: 'none', message: 'The agent’s browser has no page open.' })
      await live.stop()
      expect(log.every((l) => /put back on the same port\.$/.test(l))).toBe(true)
      r.dispose()
    })
  }

  it('an app that is down there is not a lost forward: the page says so and nothing is placed again', async () => {
    const m = manager()
    const web = await serve()
    const a = auth()
    let proxyRules = ''
    const r = new SshResolver('box', m, async (_p, s) => void (proxyRules = s.proxyRules), a)
    await r.resolve({ state: 'running', url: `http://slot1.localhost:${web}`, stack: 'acme', slot: 1 })
    const proxy = Number(/:(\d+)$/.exec(proxyRules)![1])
    const placed = asked('box', 'forward')
    await new Promise((ok) => servers.at(-1)!.close(ok))
    expect((await viaProxy(proxy, `http://slot1.localhost:${web}/`, a.given[0].cred)).status).toBe(502)
    expect(asked('box', 'forward')).toBe(placed)
    r.dispose()
  })

  it('closes its proxy and drops its credential when the machine closes', async () => {
    const m = manager()
    const web = await serve()
    const a = auth()
    let proxyRules = ''
    const r = new MachineResolvers({ kind: 'local', resolve: async () => null, cdpEndpoint: async (e: string) => e, dispose: () => {} }, m,
      async (_p, s) => void (proxyRules = s.proxyRules), a)
    await r.resolve({ state: 'running', url: `http://slot1.localhost:${web}`, stack: 'acme', slot: 1, machine: 'box' })
    const port = Number(/:(\d+)$/.exec(proxyRules)![1])
    expect((await viaProxy(port, `http://slot1.localhost:${web}/`, a.given[0].cred)).status).toBe(200)
    m.close('box')
    expect(a.revoked).toEqual([port])
    await expect(viaProxy(port, `http://slot1.localhost:${web}/`, a.given[0].cred)).rejects.toThrow(/ECONNREFUSED/)
    // The next resolve makes a new proxy with a new secret.
    await r.resolve({ state: 'running', url: `http://slot1.localhost:${web}`, stack: 'acme', slot: 1, machine: 'box' })
    expect(a.given).toHaveLength(2)
    expect(a.given[1].cred.password).not.toBe(a.given[0].cred.password)
    r.dispose()
  })

  it('reaches the agent browser on the machine through a forward', async () => {
    const m = manager()
    const cdp = await serve()
    const r = new SshResolver('box', m, async () => {}, auth())
    const ep = await r.cdpEndpoint(`http://127.0.0.1:${cdp}`)
    expect(ep).toBe(`http://127.0.0.1:${m.localPort('box', cdp)}`)
    expect(throughEndpoint(`ws://127.0.0.1:${cdp}/devtools/page/A`, ep)).toBe(`ws://127.0.0.1:${m.localPort('box', cdp)}/devtools/page/A`)
    r.dispose()
  })

  it('sends this Mac’s cards to the local resolver and each machine’s to its own', async () => {
    const m = manager()
    const local = { kind: 'local' as const, resolve: async (s: EngineSlot) => ({ url: s.url!, partition: 'persist:slot-local' }),
      cdpEndpoint: async (e: string) => `local:${e}`, dispose: () => {} }
    const web = await serve()
    const r = new MachineResolvers(local, m, async () => {}, auth())
    expect(await r.resolve({ state: 'running', url: 'http://slot1.localhost:8201', stack: 'acme', slot: 1 })).toEqual({ url: 'http://slot1.localhost:8201', partition: 'persist:slot-local' })
    expect((await r.resolve({ state: 'running', url: `http://slot1.localhost:${web}`, stack: 'acme', slot: 1, machine: 'box' }))?.partition).toBe('persist:slot-box-acme-1')
    expect(await r.cdpEndpoint('http://127.0.0.1:9222')).toBe('local:http://127.0.0.1:9222')
    expect(remotePartition('user@gpu-2', { stack: 'acme', slot: 3 })).toBe('persist:slot-user-gpu-2-acme-3')
    expect(isLoopback('slot3.localhost') && isLoopback('127.0.0.1') && isLoopback('[::1]')).toBe(true)
    expect(isLoopback('accounts.google.com')).toBe(false)
    r.dispose()
  })
})

describe('several homes as one', () => {
  const summary = (name: string, created: string): TaskSummary => ({ name, kind: 'build', pr: null, title: name, branch: name,
    worktree: '/w', phase: 'building', needsYou: 0, running: false, progress: 0, created })
  function home(tasks: TaskSummary[], events: Record<string, FlowEvent[]> = {}, slot?: EngineSlot) {
    let up = true
    const src = {
      tasks: async () => {
        if (!up) throw new Error("Can't reach Flow on that machine.")
        return tasks
      },
      events: async (name: string, after: number) => {
        if (!up) throw new Error("Can't reach Flow on that machine.")
        return (events[name] ?? []).filter((e) => e.seq > after)
      },
      app: async () => slot ?? { state: 'none' },
      browser: async () => ({ running: true, endpoint: 'http://127.0.0.1:9222' })
    } as unknown as DataSource
    return { src, events, set up(v: boolean) { up = v } }
  }
  const ev = (seq: number): FlowEvent => ({ seq, at: '', type: 'stage' })

  it('merges every machine’s cards, newest first, each labelled with its machine and keyed across machines', async () => {
    const mac = home([summary('a', '2026-12-10T00:00:00Z')])
    const gpu = home([summary('a', '2026-12-12T00:00:00Z'), summary('b', '2026-12-11T00:00:00Z')])
    const h = new Homes(mac.src)
    h.set('gpu-2', gpu.src)
    const { tasks, unreachable } = await h.tasks()
    expect(tasks.map((t) => [t.key, t.machine])).toEqual([['gpu-2:a', 'gpu-2'], ['gpu-2:b', 'gpu-2'], ['a', null]])
    expect(unreachable).toEqual([])
    expect(parseKey('gpu-2:a')).toEqual({ machine: 'gpu-2', name: 'a' })
    expect(parseKey('a')).toEqual({ machine: null, name: 'a' })
    expect(cardKey('user@10.0.0.5', 'x')).toBe('user@10.0.0.5:x')
    expect(parseKey('user@10.0.0.5:x')).toEqual({ machine: 'user@10.0.0.5', name: 'x' })
    expect((await h.source('gpu-2:b')).source).toBe(gpu.src)
    await expect(h.source('nowhere:b')).rejects.toThrow(/not one of the machines/)
  })

  it('leaves out a machine that does not answer and says which', async () => {
    const mac = home([summary('a', '')])
    const gpu = home([summary('b', '')])
    gpu.up = false
    const h = new Homes(mac.src)
    h.set('gpu-2', gpu.src)
    const { tasks, unreachable } = await h.tasks()
    expect(tasks.map((t) => t.key)).toEqual(['a'])
    expect(unreachable).toEqual([{ machine: 'gpu-2', error: "Can't reach Flow on that machine." }])
  })

  it('catches up each card from its cursor, per machine, after a sleep or a machine coming back', async () => {
    const mac = home([summary('a', '')], { a: [ev(1), ev(2)] })
    const gpu = home([summary('b', '')], { b: [ev(1)] })
    const h = new Homes(mac.src)
    h.set('gpu-2', gpu.src)
    await h.tasks()
    let got = await h.catchUp()
    expect(got.events.map((e) => [e.key, e.events.map((x) => x.seq)]).sort()).toEqual([['a', [1, 2]], ['gpu-2:b', [1]]])
    expect(h.cursor(null)).toEqual({ a: 2 })
    expect(h.cursor('gpu-2')).toEqual({ b: 1 })
    // Asleep: the machine goes on working; one machine is away.
    mac.events.a.push(ev(3))
    gpu.events.b.push(ev(2), ev(3))
    gpu.up = false
    got = await h.catchUp()
    expect(got.events.map((e) => [e.key, e.events.map((x) => x.seq)])).toEqual([['a', [3]]])
    expect(got.unreachable).toEqual([{ machine: 'gpu-2', error: "Can't reach Flow on that machine." }])
    gpu.up = true
    got = await h.catchUp()
    expect(got.events.map((e) => [e.key, e.events.map((x) => x.seq)])).toEqual([['gpu-2:b', [2, 3]]])
    // Cursors kept across a restart.
    const again = new Homes(mac.src)
    again.set('gpu-2', gpu.src)
    again.restore('gpu-2', h.cursor('gpu-2'))
    again.restore(null, h.cursor(null))
    expect(await again.events('gpu-2:b')).toEqual([])
    expect((await again.events('a', 1)).map((e) => e.seq)).toEqual([2, 3])
  })

  it('labels a card’s app with its machine, so the preview goes through that machine', async () => {
    const mac = home([], {}, { state: 'running', url: 'http://slot1.localhost:8201' })
    const gpu = home([], {}, { state: 'running', url: 'http://slot1.localhost:8201' })
    const h = new Homes(mac.src)
    h.set('gpu-2', gpu.src)
    expect((await h.app('a')).machine).toBeUndefined()
    expect((await h.app('gpu-2:a')).machine).toBe('gpu-2')
    // The live view of a card elsewhere reaches that machine's agent browser.
    expect(await h.browser('a')).toEqual({ running: true, endpoint: 'http://127.0.0.1:9222' })
    expect(await h.browser('gpu-2:a')).toEqual({ running: true, endpoint: 'http://127.0.0.1:9222', machine: 'gpu-2' })
  })

  it('is the app’s data source: the board lists every machine, each card’s calls and events go to its own home', async () => {
    const queued = (id: string, task: string | null, machine: string | null = null): QueuedCard => ({ id, state: 'queued', reason: null, repos: [],
      queued_at: null, machine, task, error: null, ticket: null, notes: '' })
    const withCalls = (h: ReturnType<typeof home>, queue: QueuedCard[]) => {
      const calls: string[] = []
      Object.assign(h.src, {
        kind: 'service',
        task: async (name: string) => (calls.push(`task ${name}`), { task: { name, title: name } } as unknown as TaskStatus),
        turn: async (name: string, session: string, message: string) => void calls.push(`turn ${name} ${session} ${message}`),
        reviewsWaiting: async () => (calls.push('reviewsWaiting'), []),
        // A class, as the demo's is: its calls are on the prototype.
        machines: () => new (class {
          async queue() { return queue }
          async cancel(id: string) { calls.push(`cancel ${id}`) }
          async list() { return [] }
        })()
      })
      return calls
    }
    const mac = home([summary('a', '2026-12-10T00:00:00Z')], { a: [ev(1)] }, { state: 'running', url: 'http://slot1.localhost:8201' })
    const gpu = home([summary('b', '2026-12-11T00:00:00Z')], { b: [ev(1), ev(2)] }, { state: 'running', url: 'http://slot2.localhost:8201' })
    const slow = home([summary('c', '')])
    slow.src.tasks = () => new Promise(() => {})
    const macCalls = withCalls(mac, [queued('Q1', null, 'gpu-2')])
    const gpuCalls = withCalls(gpu, [queued('Q1', 'b')])
    let hosts = ['gpu-2', 'slow-1']
    const remotes: Record<string, DataSource> = { 'gpu-2': gpu.src, 'slow-1': slow.src }
    const homes = new Homes(mac.src)
    const ds = mergedSource(homes, mac.src, { hosts: async () => hosts, remote: (h) => remotes[h], hostsEvery: 0, answerWithin: 200 })
    expect(ds.kind).toBe('service')
    // The board: every machine's cards, a slow machine left out this time, a card elsewhere named by its key.
    expect((await ds.tasks()).map((t) => [t.name, t.machine])).toEqual([['gpu-2:b', 'gpu-2'], ['a', null]])
    // A card's calls go to its home by name there; its status names it as the board does.
    expect((await ds.task('gpu-2:b')).task?.name).toBe('gpu-2:b')
    await ds.turn('gpu-2:b', 'discuss', 'hi', [], () => {})
    await ds.turn('a', 'plan', 'hello', [], () => {})
    expect(gpuCalls).toEqual(['task b', 'turn b discuss hi'])
    expect(macCalls).toEqual(['turn a plan hello'])
    // Events through the per-machine cursors; the app labelled with its machine.
    expect((await ds.events('gpu-2:b', 0)).map((e) => e.seq)).toEqual([1, 2])
    expect(homes.cursor('gpu-2')).toEqual({ b: 2 })
    expect((await ds.app!('gpu-2:b')).machine).toBe('gpu-2')
    // Anything not about one card is this Mac's.
    await ds.reviewsWaiting([])
    expect(macCalls.at(-1)).toBe('reviewsWaiting')
    // The queue holds every machine's cards; one elsewhere is keyed by its machine and cancels there.
    expect(await ds.machines!().list(false)).toEqual([])
    const q = await ds.machines!().queue()
    expect(q.map((c) => [c.id, c.machine, c.task])).toEqual([['Q1', 'gpu-2', null], ['gpu-2:Q1', 'gpu-2', 'gpu-2:b']])
    await ds.machines!().cancel('gpu-2:Q1')
    await ds.machines!().cancel('Q1')
    expect(gpuCalls.at(-1)).toBe('cancel Q1')
    expect(macCalls.at(-1)).toBe('cancel Q1')
    // A card made on a machine comes back by its key, and so do its lines; one made here keeps its name.
    const made = (machine: string, task: string) => async (_req: unknown, onLine: (l: StreamLine) => void) => {
      onLine({ type: 'flow', event: 'placed', machine, auto: true } as StreamLine)
      onLine({ type: 'flow', event: 'card_ready', task, machine } as StreamLine)
      return task
    }
    const lines: StreamLine[] = []
    Object.assign(mac.src, { createCard: made('gpu-2', 'new-x') })
    expect(await ds.createCard({} as CardRequest, (l) => lines.push(l))).toBe('gpu-2:new-x')
    expect(lines.map((l) => (l as { task?: string }).task)).toEqual([undefined, 'gpu-2:new-x'])
    Object.assign(mac.src, { createCard: made('local', 'here') })
    expect(await ds.createCard({} as CardRequest, () => {})).toBe('here')
    // A machine added since the registry was last read is picked up for its new card.
    hosts = ['gpu-2', 'slow-1', 'new-box']
    remotes['new-box'] = home([]).src
    Object.assign(mac.src, { createCard: made('new-box', 'fresh') })
    expect(await ds.createCard({} as CardRequest, () => {})).toBe('new-box:fresh')
    // A machine taken off the list leaves the board; with none left, the board is this Mac's as it was.
    hosts = []
    expect(await ds.tasks()).toEqual([summary('a', '2026-12-10T00:00:00Z')])
    await expect(ds.task('gpu-2:b')).rejects.toThrow(/not one of the machines/)
    // Calls a source does not have stay missing, so the app's checks for them still work.
    expect('record' in ds).toBe(false)
    expect(ds.record).toBeUndefined()
  })

  it('reads the Record from every home: a card finished on another machine, named by its key; writes go to its home', async () => {
    const mac = home([summary('a', '2026-12-10T00:00:00Z')])
    const box = home([summary('b', '2026-12-11T00:00:00Z')])
    const off = home([])
    const calls: string[] = []
    const hit = (card: string, score: number, at: string) => ({ kind: 'decision', id: 'D1', card, score, at, entity: { id: 'D1', uid: `${card}/D1` } })
    Object.assign(mac.src, {
      kind: 'service',
      record: async (repo: string | null, q: string) => (calls.push(`mac record ${repo} ${q}`),
        { query: q, repo, cards: [{ card: 'a', saved: '2026-12-10' }], hits: [hit('a', 1, '2026-12-10')] }),
      recordRecent: async () => ({ repo: null, cards: [{ card: 'a' }], items: [{ kind: 'decision', uid: 'a/D1', card: 'a', at: '2026-12-10' }], more: false }),
      recordBehaviour: async (_r: string, uid: string) => ({ behaviour: { uid, mac: true }, timeline: [] }),
      recordMedia: async (_r: string, card: string) => new Response(`mac ${card}`),
      recordDecision: async (d: { task: string }) => (calls.push(`mac decision ${d.task}`), { recorded: true })
    })
    Object.assign(box.src, {
      record: async (repo: string | null, q: string) => (calls.push(`box record ${repo} ${q}`),
        { query: q, repo, cards: [{ card: 'b', saved: '2026-12-11', live: false }], hits: [hit('b', 2, '2026-12-11')] }),
      recordRecent: async () => ({ repo: null, cards: [{ card: 'b' }], items: [
        { kind: 'conflict', uid: 'b/D1', card: 'b', at: '2026-12-09', other: { uid: 'b/D0', card: 'b' } }], more: true }),
      recordBehaviour: async (_r: string, uid: string) => ({ behaviour: { uid, lineage: [{ uid: 'a0/A1' }] }, timeline: [{ uid, card: 'b' }] }),
      recordMedia: async (_r: string, card: string) => new Response(`box ${card}`),
      recordDecision: async (d: { task: string }) => (calls.push(`box decision ${d.task}`), { recorded: true })
    })
    // A machine that does not answer is left out.
    Object.assign(off.src, { record: () => new Promise(() => {}), recordRecent: async () => { throw new Error('down') } })
    const homes = new Homes(mac.src)
    const remotes: Record<string, DataSource> = { box: box.src, off: off.src }
    const ds = mergedSource(homes, mac.src, { hosts: async () => ['box', 'off'], remote: (h) => remotes[h], hostsEvery: 0, answerWithin: 200 })
    const r = await ds.record!('acme/core', 'polls') as { cards: { card: string }[]; hits: { card: string; entity: { uid: string } }[] }
    expect(calls).toEqual(['mac record acme/core polls', 'box record acme/core polls'])
    expect(r.cards.map((c) => c.card)).toEqual(['box:b', 'a'])
    // Its entities' uids are on the card's key, as the feed and History look them up.
    expect(r.hits.map((h) => [h.card, h.entity.uid])).toEqual([['box:b', 'box:b/D1'], ['a', 'a/D1']])
    const recent = await ds.recordRecent!(null) as { items: { card: string; uid: string; other?: { card: string; uid: string } }[]; more: boolean }
    expect(recent.items.map((i) => [i.card, i.uid, i.other?.uid])).toEqual([['box:b', 'box:b/D1', 'box:b/D0'], ['a', 'a/D1', undefined]])
    expect(recent.more).toBe(true)
    // A behaviour of a card on box is asked of box, by its uid there, and comes back keyed.
    expect(await ds.recordBehaviour!(null, 'box:b/A1')).toEqual({ behaviour: { uid: 'box:b/A1', lineage: [{ uid: 'box:a0/A1' }] }, timeline: [{ uid: 'box:b/A1', card: 'box:b' }] })
    expect(await ds.recordBehaviour!(null, 'a/plan:A1')).toEqual({ behaviour: { uid: 'a/plan:A1', mac: true }, timeline: [] })
    // The card's media and a decision about it go to its own home, by its name there.
    expect(await (await ds.recordMedia!('acme/core', 'box:b', 'x.png', null)).text()).toBe('box b')
    expect(await (await ds.recordMedia!('acme/core', 'a', 'x.png', null)).text()).toBe('mac a')
    await ds.recordDecision!({ task: 'box:b' } as never)
    await ds.recordDecision!({ task: 'a' } as never)
    expect(calls.slice(-2)).toEqual(['box decision b', 'mac decision a'])
  })

  it('asks about a decision on a card elsewhere by the card’s name there, and counts its replies as the app keys them', async () => {
    const mac = home([summary('a', '')])
    const box = home([summary('b', '')])
    const calls: string[] = []
    for (const [where, h] of [['mac', mac], ['box', box]] as const)
      Object.assign(h.src, {
        kind: 'service',
        task: async (name: string) => ({ task: { name, title: name }, threads: { [`${name}/plan:Q1`]: 2, 'CDX-1@abc123': 1 } }) as unknown as TaskStatus,
        turn: async (name: string, session: string) => void calls.push(`${where} turn ${name} ${session}`),
        transcript: async (name: string, session: string) => (calls.push(`${where} transcript ${name} ${session}`), []),
        draftRecord: async (name: string, ask: { session: string }) => (calls.push(`${where} draft ${name} ${ask.session}`), null)
      })
    const homes = new Homes(mac.src)
    const ds = mergedSource(homes, mac.src, { hosts: async () => ['box'], remote: () => box.src, hostsEvery: 0, answerWithin: 200 })
    await ds.tasks()
    await ds.turn('box:b', 'thread:box:b/plan:Q1', 'Why this over the alternatives?', [], () => {})
    await ds.transcript('box:b', 'thread:box:b/plan:Q1')
    await ds.draftRecord!('box:b', { session: 'thread:box:b/plan:Q1' })
    await ds.turn('a', 'thread:a/plan:Q1', 'Why?', [], () => {})
    expect(calls).toEqual(['box turn b thread:b/plan:Q1', 'box transcript b thread:b/plan:Q1', 'box draft b thread:b/plan:Q1', 'mac turn a thread:a/plan:Q1'])
    // Its replies are counted under the key the Decisions tab asks with; a finding's key is left as it is.
    expect((await ds.task('box:b')).threads).toEqual({ 'box:b/plan:Q1': 2, 'CDX-1@abc123': 1 })
    expect((await ds.task('a')).threads).toEqual({ 'a/plan:Q1': 2, 'CDX-1@abc123': 1 })
  })

  it('a card elsewhere: its status, events, transcript and streamed lines come in its machine’s zone; this Mac’s as they are', async () => {
    const naive = '2026-12-17T13:52:18'
    const zoned = '2026-12-17T13:50:00Z'
    const mac = home([summary('a', naive)], { a: [{ seq: 1, at: naive, type: 'stage' }] })
    const box = home([summary('b', naive)], { b: [{ seq: 1, at: naive, type: 'stage' }, { seq: 2, at: zoned, type: 'stage' }] })
    for (const h of [mac, box])
      Object.assign(h.src, {
        kind: 'service',
        task: async (name: string) => ({ task: { name, title: name, created: naive }, stages: [{ name: 'plan', started: naive, finished: zoned }] }) as unknown as TaskStatus,
        transcript: async () => [{ type: 'user_message', text: 'Ship it at 2026-12-17T13:52:18', at: naive }, { type: 'assistant_text', text: naive, at: naive }],
        turn: async (_n: string, _s: string, _m: string, _a: string[], onLine: (l: StreamLine) => void) => {
          onLine({ type: 'flow', event: 'turn_start', at: naive } as StreamLine)
          onLine({ type: 'assistant_text', text: 'Done.', at: naive } as StreamLine)
        }
      })
    let zone: MachineZone | null = { offset: 0, name: null }
    const homes = new Homes(mac.src)
    const ds = mergedSource(homes, mac.src, { hosts: async () => ['box'], remote: () => zonedSource(box.src, async () => zone), hostsEvery: 0, answerWithin: 200 })
    const there = `${naive}+00:00`
    expect((await ds.tasks()).map((t) => [t.name, t.created])).toEqual(expect.arrayContaining([['box:b', there], ['a', naive]]))
    const s = await ds.task('box:b') as unknown as { task: { name: string; created: string }; stages: { started: string; finished: string }[] }
    expect([s.task.name, s.task.created, s.stages[0].started, s.stages[0].finished]).toEqual(['box:b', there, there, zoned])
    expect((await ds.events('box:b', 0)).map((e) => e.at)).toEqual([there, zoned])
    // What someone wrote stays as written, even a time.
    expect(await ds.transcript('box:b', 'discuss')).toEqual([{ type: 'user_message', text: 'Ship it at 2026-12-17T13:52:18', at: there },
      { type: 'assistant_text', text: naive, at: there }])
    const lines: StreamLine[] = []
    await ds.turn('box:b', 'discuss', 'hi', [], (l) => lines.push(l))
    expect(lines.map((l) => (l as { at?: string }).at)).toEqual([there, there])
    // This Mac's answers are as they were.
    expect((await ds.task('a') as unknown as { task: { created: string } }).task.created).toBe(naive)
    expect((await ds.events('a', 0)).map((e) => e.at)).toEqual([naive])
    expect((await ds.transcript('a', 'discuss'))[0]).toMatchObject({ at: naive })
    // A machine whose zone could not be learned: as before.
    zone = null
    expect((await ds.events('box:b', 0)).map((e) => e.at)).toEqual([naive, zoned])
  })

  it('keeps every machine’s cursors in app storage across a restart', async () => {
    const file = join(dir, 'user-data', 'machine-cursors.json')
    const mac = home([summary('a', '')], { a: [ev(1), ev(2)] })
    const gpu = home([summary('b', '')], { b: [ev(1), ev(2), ev(3)] })
    const first = new Homes(async () => mac.src, { store: appCursorStore(join(dir, 'user-data')), saveAfter: 20 })
    first.set('gpu-2', gpu.src)
    await first.tasks()
    await first.catchUp()
    await until(() => existsSync(file))
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ '': { a: 2 }, 'gpu-2': { b: 3 } })
    // The app quits; the machines go on.
    gpu.events.b.push(ev(4))
    mac.events.a.push(ev(3))
    first.flush()
    const next = new Homes(mac.src, { store: fileCursorStore(file) })
    next.set('gpu-2', gpu.src)
    await next.tasks()
    const got = await next.catchUp()
    expect(got.events.map((e) => [e.key, e.events.map((x) => x.seq)]).sort()).toEqual([['a', [3]], ['gpu-2:b', [4]]])
    next.flush()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ '': { a: 3 }, 'gpu-2': { b: 4 } })
    // A broken file is no cursors, not a crash.
    writeFileSync(file, '{not json')
    expect(new Homes(mac.src, { store: fileCursorStore(file) }).cursor(null)).toEqual({})
  })
})
