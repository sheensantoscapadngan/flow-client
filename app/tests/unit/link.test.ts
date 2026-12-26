// Remote access in the main process (src/main/link.ts): where its program is, the list ssh reads for every call
// (and that a list it can't trust means no connection, never a direct one), the control socket's client, and the
// supervisor that keeps the program running while the app runs. Every name is invented.
import { execFileSync, spawn as realSpawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LinkListError } from '../../src/shared/link'
import { LinkClient, LinkClientError, linkArgs, linkConfigured, linkDir, linkedHost, linkHosts, linkPaths, LinkSupervisor, readAssets, type LinkRun, type SupervisorOptions } from '../../src/main/link'
import { fakeProgram } from '../helpers/fake-link'
import { until } from '../helpers/fake-machine'

const HOST = 'tester@build-box'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'flk-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** hosts.json put in place as the program does it: written beside, then renamed over. */
function putHosts(text: string | Buffer, at = dir) {
  writeFileSync(join(at, 'hosts.json.tmp'), text)
  renameSync(join(at, 'hosts.json.tmp'), join(at, 'hosts.json'))
}
const list = (hosts: Record<string, unknown>) => JSON.stringify({ v: 1, hosts })
const PIPE = '/home/tester/.local/state/flow/link/pipe/tester@build-box'
// Device ids, invented: 64 lower-case hex digits, one per machine.
const ID = 'ab'.repeat(32)
const OTHER_ID = 'cd'.repeat(32)
/** What ssh is given for a machine on the list: its pipe, then the name its host key is remembered under. */
const added = (pipe: string, id: string) => ['-o', `ProxyCommand=${pipe}`, '-o', `HostKeyAlias=flow-${id}`]

describe('where remote access is', () => {
  it("keeps this computer's files in ~/.local/state/flow/link, or where the tests say", () => {
    const before = { ...process.env }
    try {
      delete process.env.FLOW_APP_LINK_DIR
      process.env.HOME = '/home/tester'
      expect(linkDir()).toBe('/home/tester/.local/state/flow/link')
      // Not where the engine keeps a stack's state, whatever that is set to.
      process.env.XDG_STATE_HOME = '/somewhere/else'
      expect(linkDir()).toBe('/home/tester/.local/state/flow/link')
      process.env.FLOW_APP_LINK_DIR = '/tmp/acme-link'
      expect(linkDir()).toBe('/tmp/acme-link')
    } finally {
      for (const k of ['FLOW_APP_LINK_DIR', 'HOME', 'XDG_STATE_HOME']) {
        if (before[k] === undefined) delete process.env[k]
        else process.env[k] = before[k]
      }
    }
  })

  it('is hermetic in the unit tests: the folder they are given does not exist', () => {
    expect(process.env.FLOW_APP_LINK_DIR).toMatch(/tests\/unit\/\.no-link$/)
    expect(existsSync(linkDir())).toBe(false)
    expect(linkArgs(HOST)).toEqual([])
  })

  it('finds the program beside a packaged app, in the build folder from source, or where a test put it', () => {
    // Folders that are on no computer: whether the helper is named goes by the file being there (the next test), and
    // an installed Flow has it at the usual place.
    const at = { appPath: '/nowhere/src/flow/app', resourcesPath: '/nowhere/Flow.app/Contents/Resources' }
    expect(linkPaths({ ...at, packaged: true, platform: 'darwin', arch: 'arm64' })).toEqual({
      link: '/nowhere/Flow.app/Contents/Resources/link/flow-link', signer: null, assets: '/nowhere/Flow.app/Contents/Resources/link/assets.json' })
    expect(linkPaths({ ...at, packaged: false, platform: 'darwin', arch: 'arm64' })).toEqual({
      link: '/nowhere/src/flow/app/build/link/mac-arm64/flow-link', signer: null, assets: '/nowhere/src/flow/app/build/link/assets.json' })
    expect(linkPaths({ ...at, packaged: false, platform: 'darwin', arch: 'x64' }).link).toBe('/nowhere/src/flow/app/build/link/mac-x64/flow-link')
    expect(linkPaths({ ...at, packaged: false, platform: 'linux', arch: 'x64' }).link).toBe('/nowhere/src/flow/app/build/link/linux-x64/flow-link')
    expect(linkPaths({ ...at, packaged: false, platform: 'linux', arch: 'arm64' }).link).toBe('/nowhere/src/flow/app/build/link/linux-arm64/flow-link')
    expect(linkPaths({ ...at, packaged: true, override: dir, platform: 'darwin' })).toEqual({ link: join(dir, 'flow-link'), signer: null, assets: join(dir, 'assets.json') })
  })

  it('names the Touch ID helper, a file called Flow, only on a Mac that has it', () => {
    const at = { appPath: join(dir, 'app'), resourcesPath: join(dir, 'res'), packaged: true }
    mkdirSync(join(dir, 'res', 'link'), { recursive: true })
    expect(linkPaths({ ...at, platform: 'darwin' }).signer).toBeNull()
    writeFileSync(join(dir, 'res', 'link', 'Flow'), '')
    expect(linkPaths({ ...at, platform: 'darwin' }).signer).toBe(join(dir, 'res', 'link', 'Flow'))
    expect(linkPaths({ ...at, platform: 'linux' }).signer).toBeNull()
    // From source, and in the folder a test names.
    mkdirSync(join(dir, 'app', 'build', 'link', 'mac-arm64'), { recursive: true })
    writeFileSync(join(dir, 'app', 'build', 'link', 'mac-arm64', 'Flow'), '')
    expect(linkPaths({ ...at, packaged: false, platform: 'darwin', arch: 'arm64' }).signer).toBe(join(dir, 'app', 'build', 'link', 'mac-arm64', 'Flow'))
    writeFileSync(join(dir, 'Flow'), '')
    expect(linkPaths({ ...at, override: dir, platform: 'darwin' }).signer).toBe(join(dir, 'Flow'))
  })

  it('reads assets.json, and refuses one it can not use', () => {
    const good = { version: '0.1.0', base: 'https://example.com/acme/flow/releases/download/v1.2.3',
      files: { 'flow-link-linux-x86_64': { sha256: 'a'.repeat(64) }, 'flow-link-linux-aarch64': { sha256: 'b'.repeat(64) } }, relay: { version: '1.7.0' } }
    writeFileSync(join(dir, 'assets.json'), JSON.stringify(good))
    expect(readAssets(join(dir, 'assets.json'))).toMatchObject({ version: '0.1.0', base: good.base })
    writeFileSync(join(dir, 'assets.json'), JSON.stringify({ ...good, files: {} }))
    expect(() => readAssets(join(dir, 'assets.json'))).toThrow()
    expect(() => readAssets(join(dir, 'none.json'))).toThrow()
  })

  it('counts remote access as set up once config.json names a relay', () => {
    expect(linkConfigured(join(dir, 'nowhere'))).toBe(false)
    expect(linkConfigured(dir)).toBe(false)
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ v: 1, role: 'laptop', relay: null }))
    expect(linkConfigured(dir)).toBe(false)
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ v: 1, role: 'laptop' }))
    expect(linkConfigured(dir)).toBe(false)
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ v: 1, role: 'laptop', relay: { url: 'https://203.0.113.5' } }))
    expect(linkConfigured(dir)).toBe(true)
    // One that can't be read is for the program to complain about, so it is started.
    writeFileSync(join(dir, 'config.json'), '{"v":1,')
    expect(linkConfigured(dir)).toBe(true)
    // A file where the folder should be: there is no remote access here.
    writeFileSync(join(dir, 'file'), '')
    expect(linkConfigured(join(dir, 'file'))).toBe(false)
  })
})

describe('the list ssh reads (hosts.json)', () => {
  it('changes nothing while there is no list', () => {
    expect(linkHosts(dir)).toBeNull()
    expect(linkArgs(HOST, dir)).toEqual([])
    expect(linkedHost(HOST, dir)).toBeUndefined()
    expect(linkArgs(HOST, join(dir, 'nowhere'))).toEqual([])
    writeFileSync(join(dir, 'file'), '')
    expect(linkArgs(HOST, join(dir, 'file'))).toEqual([])
  })

  it('gives a machine on the list exactly its pipe and the name its host key is remembered under, and every other machine nothing', () => {
    putHosts(list({ [HOST]: { id: ID, kind: 'machine', pipe: PIPE }, 'root@relay-box': { id: OTHER_ID, kind: 'relay', pipe: '/tmp/pipe/root@relay-box' } }))
    expect(linkArgs(HOST, dir)).toEqual(['-o', `ProxyCommand=${PIPE}`, '-o', `HostKeyAlias=flow-${ID}`])
    expect(linkArgs('root@relay-box', dir)).toEqual(['-o', 'ProxyCommand=/tmp/pipe/root@relay-box', '-o', `HostKeyAlias=flow-${OTHER_ID}`])
    expect(linkArgs('tester@other-box', dir)).toEqual([])
    expect(linkArgs('build-box', dir)).toEqual([])
    expect(linkedHost(HOST, dir)).toEqual({ id: ID, kind: 'machine', pipe: PIPE })
    expect(linkedHost('tester@other-box', dir)).toBeUndefined()
  })

  it("gives a new machine that took a forgotten one's name an alias of its own", () => {
    putHosts(list({ [HOST]: { id: ID, kind: 'machine', pipe: PIPE } }))
    expect(linkArgs(HOST, dir)).toEqual(added(PIPE, ID))
    // Forgotten: off the list, so nothing is added.
    putHosts(list({}))
    expect(linkArgs(HOST, dir)).toEqual([])
    // Another machine joins under that name: the same host and pipe, another device.
    putHosts(list({ [HOST]: { id: OTHER_ID, kind: 'machine', pipe: PIPE } }))
    expect(linkArgs(HOST, dir)).toEqual(added(PIPE, OTHER_ID))
  })

  it('reads the list again when the program replaced it, and not otherwise', () => {
    putHosts(list({ [HOST]: { id: ID, kind: 'machine', pipe: PIPE } }))
    const first = linkHosts(dir)
    expect(linkHosts(dir)).toBe(first)
    putHosts(list({ [HOST]: { id: ID, kind: 'machine', pipe: '/tmp/pipe/other-one' } }))
    expect(linkArgs(HOST, dir)).toEqual(added('/tmp/pipe/other-one', ID))
    putHosts(list({}))
    expect(linkArgs(HOST, dir)).toEqual([])
    rmSync(join(dir, 'hosts.json'))
    expect(linkHosts(dir)).toBeNull()
  })

  const unreadable: [string, (at: string) => void, RegExp][] = [
    ['is not JSON', (at) => putHosts('{"v":1,"hosts":', at), /not JSON/],
    ['is empty', (at) => putHosts('', at), /not JSON/],
    ['is another version', (at) => putHosts(JSON.stringify({ v: 2, hosts: {} }), at), /version/],
    ['has no hosts', (at) => putHosts(JSON.stringify({ v: 1 }), at), /hosts/],
    ['is a list of something else', (at) => putHosts('[]', at), /hosts\.json/],
    ['is not text', (at) => putHosts(Buffer.from([0x7b, 0xff, 0xfe, 0x7d]), at), /not text/],
    ['is too big', (at) => putHosts(Buffer.alloc(4 * 1024 * 1024 + 1, 0x20), at), /too big/],
    ['is a folder', (at) => mkdirSync(join(at, 'hosts.json')), /not a file/],
    ['is a pipe someone put there', (at) => void execFileSync('mkfifo', [join(at, 'hosts.json')]), /not a file/]
  ]
  it.each(unreadable)('connects to nothing, linked or not, when the list %s', (_what, make, words) => {
    make(dir)
    for (const host of [HOST, 'tester@other-box']) {
      let err: unknown
      try {
        linkArgs(host, dir)
      } catch (e) {
        err = e
      }
      expect(err).toBeInstanceOf(LinkListError)
      const e = err as LinkListError
      expect(e.message).toBe(`Flow can't read its remote access list, so it won't connect to ${host}. Restart Flow to write the list again.`)
      expect(e.words).toMatch(words)
      expect(e.line).toBe(`flow-link: list-unreadable: ${e.words}`)
      expect(() => linkedHost(host, dir)).toThrow(LinkListError)
    }
  })

  it.skipIf(process.getuid?.() === 0)('connects to nothing when the list may not be read', () => {
    putHosts(list({}))
    chmodSync(join(dir, 'hosts.json'), 0o000)
    expect(() => linkArgs(HOST, dir)).toThrow(LinkListError)
    expect(() => linkArgs(HOST, dir)).toThrow(/won't connect/)
  })

  it('refuses only the machine whose own entry can not be used', () => {
    putHosts(list({ [HOST]: { id: ID, kind: 'machine', pipe: '/tmp/a pipe; id' }, 'tester@good-box': { id: OTHER_ID, kind: 'machine', pipe: PIPE } }))
    expect(() => linkArgs(HOST, dir)).toThrow(LinkListError)
    expect(linkedHost(HOST, dir)).toBeNull()
    expect(linkArgs('tester@good-box', dir)).toEqual(added(PIPE, OTHER_ID))
    expect(linkArgs('tester@other-box', dir)).toEqual([])
  })

  it.each([
    ['missing', undefined], ['of the wrong length', 'abc'], ['in upper-case hex', 'AB'.repeat(32)], ['an option', 'x -oProxyCommand=id'], ['a number', 7]
  ])('refuses a machine whose device id is %s, and never dials it directly', (_what, bad) => {
    putHosts(list({ [HOST]: { id: bad, kind: 'machine', pipe: PIPE }, 'tester@good-box': { id: OTHER_ID, kind: 'machine', pipe: PIPE } }))
    let err: unknown
    try {
      linkArgs(HOST, dir)
    } catch (e) {
      err = e
    }
    // Not `[]`, which would be a direct connection: the call is not made.
    expect(err).toBeInstanceOf(LinkListError)
    expect((err as LinkListError).message).toBe(`Flow can't read its remote access list, so it won't connect to ${HOST}. Restart Flow to write the list again.`)
    expect((err as LinkListError).line).toBe('flow-link: list-unreadable: its entry in hosts.json is not as it should be')
    // It is still a machine on remote access (Forget takes it off as one), with an entry that can't be used.
    expect(linkedHost(HOST, dir)).toBeNull()
    expect(linkArgs('tester@good-box', dir)).toEqual(added(PIPE, OTHER_ID))
    expect(linkArgs('tester@other-box', dir)).toEqual([])
  })

  it('goes back to connecting once the list is written again', () => {
    putHosts('not the list')
    expect(() => linkArgs(HOST, dir)).toThrow(LinkListError)
    putHosts(list({ [HOST]: { id: ID, kind: 'machine', pipe: PIPE } }))
    expect(linkArgs(HOST, dir)).toEqual(added(PIPE, ID))
  })
})

describe('the control socket', () => {
  const servers: Server[] = []
  const asked: string[] = []
  /** A program that answers each request with what `answer` writes (or with that text); resolves with its socket. */
  function serve(answer: string | ((s: Socket, line: string) => void)): Promise<string> {
    const sock = join(dir, `link${servers.length || ''}.sock`)
    const server = createServer((s) => {
      let buf = ''
      let got = false
      s.on('error', () => {})
      s.on('data', (d) => {
        buf += d
        if (got || !buf.includes('\n')) return
        got = true
        asked.push(buf)
        if (typeof answer === 'string') s.end(answer)
        else answer(s, buf)
      })
    })
    servers.push(server)
    return new Promise((ok) => server.listen(sock, () => ok(sock)))
  }
  afterEach(async () => {
    asked.length = 0
    for (const server of servers.splice(0)) await new Promise<void>((ok) => server.close(() => ok()))
  })
  async function problem(p: Promise<unknown>): Promise<LinkClientError> {
    try {
      await p
    } catch (e) {
      expect(e).toBeInstanceOf(LinkClientError)
      return e as LinkClientError
    }
    throw new Error('it answered')
  }

  it('sends one JSON line and takes one back', async () => {
    const sock = await serve((s) => s.end('{"ok":true,"version":"0.1.0","hosts":[]}\n'))
    expect(await new LinkClient(sock).ask({ op: 'status' })).toEqual({ ok: true, version: '0.1.0', hosts: [] })
    await new LinkClient(() => sock).ask({ op: 'remove', host: HOST })
    expect(asked).toEqual(['{"op":"status"}\n', `{"op":"remove","host":"${HOST}"}\n`])
  })

  it('takes an answer that comes in pieces, and only its first line', async () => {
    const sock = await serve((s) => {
      s.write('{"ok":true,')
      setTimeout(() => s.write('"serial":7}'), 30)
      setTimeout(() => s.end('\n{"ok":false,"error":"a second line"}\n'), 60)
    })
    expect(await new LinkClient(sock).ask({ op: 'status' })).toEqual({ ok: true, serial: 7 })
  })

  it('takes an answer that ends without a newline', async () => {
    const sock = await serve((s) => s.end('{"ok":true}'))
    expect(await new LinkClient(sock).ask({ op: 'sync' })).toEqual({ ok: true })
  })

  it('says the program is not running when there is no socket, or nobody behind it', async () => {
    expect(await problem(new LinkClient(join(dir, 'link.sock')).ask({ op: 'status' }))).toMatchObject({ kind: 'not-running', words: 'remote access is not running' })
    expect((await problem(new LinkClient(join(dir, 'nowhere', 'link.sock')).ask({ op: 'status' }))).kind).toBe('not-running')
    // A socket left behind by a program that is gone.
    const stale = join(dir, 'stale.sock')
    execFileSync('python3', ['-c', 'import socket,sys; s=socket.socket(socket.AF_UNIX); s.bind(sys.argv[1]); s.close()', stale])
    expect(existsSync(stale)).toBe(true)
    expect((await problem(new LinkClient(stale).ask({ op: 'status' }))).kind).toBe('not-running')
  })

  it('gives up on a program that does not answer in time', async () => {
    const sock = await serve(() => {})
    const started = Date.now()
    expect(await problem(new LinkClient(sock, { timeout: 150 }).ask({ op: 'status' }))).toMatchObject({ kind: 'timeout' })
    expect(await problem(new LinkClient(sock).ask({ op: 'status' }, 100))).toMatchObject({ kind: 'timeout' })
    expect(Date.now() - started).toBeLessThan(3000)
  })

  it('gives up on a program that answers half a line and stops', async () => {
    const sock = await serve((s) => void s.write('{"ok":tr'))
    expect((await problem(new LinkClient(sock, { timeout: 150 }).ask({ op: 'status' }))).kind).toBe('timeout')
  })

  it.each([
    ['is not JSON', 'hello\n'], ['is a list', '[1,2]\n'], ['is a word', '"ok"\n'], ['is null', 'null\n'], ['does not say whether it worked', '{"version":"0.1.0"}\n'],
    ['says ok with a word', '{"ok":"yes"}\n'], ['is cut off', '{"ok":true,"hosts":[\n'], ['is nothing', ''], ['is an empty line', '\n']
  ])('refuses an answer that %s', async (_what, text) => {
    const sock = await serve((s) => s.end(text))
    expect((await problem(new LinkClient(sock).ask({ op: 'status' }))).kind).toBe('malformed')
  })

  it('refuses an answer that is too long, without reading all of it', async () => {
    const sock = await serve((s) => {
      const chunk = 'x'.repeat(64 * 1024)
      const more = () => {
        while (s.writable && s.write(chunk)) { /* until it would block */ }
      }
      s.on('drain', more)
      more()
    })
    const e = await problem(new LinkClient(sock, { maxBytes: 200_000, timeout: 5000 }).ask({ op: 'status' }))
    expect(e.kind).toBe('oversized')
    // A whole answer that is one line, and longer than the limit.
    const whole = await serve(`{"ok":true,"pad":"${'y'.repeat(300_000)}"}\n`)
    expect((await problem(new LinkClient(whole, { maxBytes: 200_000 }).ask({ op: 'status' }))).kind).toBe('oversized')
    expect((await new LinkClient(whole).ask({ op: 'status' })).ok).toBe(true)
  })

  it('hands on what the program refused, shortened, with its code', async () => {
    const sock = await serve((s) => s.end(`{"ok":false,"code":"relay-unreachable","error":"${'no answer '.repeat(100)}"}\n`))
    const e = await problem(new LinkClient(sock).ask({ op: 'sync' }))
    expect(e).toMatchObject({ kind: 'refused', code: 'relay-unreachable' })
    expect(e.words.length).toBe(300)
    const bare = await serve('{"ok":false}\n')
    expect(await problem(new LinkClient(bare).ask({ op: 'sync' }))).toMatchObject({ kind: 'refused', words: 'refused', code: null })
  })
})

// ------------------------------------------------------------------------------------------------- the supervisor

/** A program that does what the test says: it ends when told to, and notes the signals it was sent. */
class FakeChild extends EventEmitter {
  pid = 4242
  exitCode: number | null = null
  signalCode: string | null = null
  kills: string[] = []
  stdinEnded = false
  stdin = Object.assign(new EventEmitter(), { end: () => (this.stdinEnded = true) })
  stderr = new EventEmitter()
  /** Whether a signal ends it (a program that hangs does not). */
  dies = true
  kill(signal = 'SIGTERM') {
    this.kills.push(signal)
    if (this.dies || signal === 'SIGKILL') setImmediate(() => this.exit(null, signal))
    return true
  }
  exit(code: number | null, signal: string | null = null, said = '') {
    if (this.exitCode !== null || this.signalCode !== null) return
    if (said) this.stderr.emit('data', Buffer.from(said))
    this.exitCode = code
    this.signalCode = signal
    this.emit('exit', code, signal)
    this.emit('close', code, signal)
  }
}

function supervised(more: Partial<SupervisorOptions> = {}) {
  const spawned: { cmd: string; args: string[]; opts: { env: NodeJS.ProcessEnv; stdio: unknown }; child: FakeChild }[] = []
  const timers: { fn: () => void; ms: number }[] = []
  const logged: string[] = []
  const world = {
    answers: true, wanted: true, allowed: true, now: 1_000_000, spawned, timers, logged,
    sup: null as unknown as LinkSupervisor,
    states: [] as LinkRun[],
    last: () => spawned[spawned.length - 1].child,
    /** The wait before the next start is over. */
    fire() {
      const t = timers.shift()!
      t.fn()
    },
    /** Lets what is under way (a start, a look whether it answers) finish. */
    settle: () => sleep(25)
  }
  world.sup = new LinkSupervisor({
    dir: '/home/tester/.local/state/flow/link',
    paths: () => ({ link: '/opt/acme/flow-link', signer: null }),
    allowed: () => world.allowed, wanted: () => world.wanted,
    spawn: (cmd, args, opts) => {
      const child = new FakeChild()
      spawned.push({ cmd, args, opts, child })
      return child as unknown as ChildProcess
    },
    env: () => ({ PATH: '/usr/bin', HOME: '/home/tester' }),
    timer: { set: (fn, ms) => (timers.push({ fn, ms }), timers[timers.length - 1]), clear: (h) => void timers.splice(timers.indexOf(h as { fn: () => void; ms: number }), 1) },
    ready: async () => world.answers, readyEvery: 5, readyTimeout: 60_000,
    log: (l) => logged.push(l), now: () => world.now,
    ...more
  })
  world.sup.on('change', (r: LinkRun) => world.states.push(r))
  return world
}

describe('the supervisor', () => {
  it('starts the program with its folder and --watch-stdin, holding its stdin, and says when it answers', async () => {
    const w = supervised()
    expect(w.sup.run.state).toBe('off')
    w.sup.ensure()
    expect(w.sup.run.state).toBe('starting')
    await w.settle()
    expect(w.spawned).toHaveLength(1)
    expect(w.spawned[0].cmd).toBe('/opt/acme/flow-link')
    expect(w.spawned[0].args).toEqual(['run', '--dir', '/home/tester/.local/state/flow/link', '--watch-stdin'])
    expect(w.spawned[0].opts.stdio).toEqual(['pipe', 'ignore', 'pipe'])
    expect(w.spawned[0].opts.env).toEqual({ PATH: '/usr/bin', HOME: '/home/tester' })
    expect(w.sup.run).toEqual({ state: 'running', detail: null, attempt: 0, retryAt: null })
    await w.sup.running(100)
    // Asked again, it starts no second one.
    w.sup.ensure()
    w.sup.ensure(true)
    await w.settle()
    expect(w.spawned).toHaveLength(1)
    await w.sup.dispose()
  })

  it('lets a caller wait for a start in progress, and never for anything else', async () => {
    const timed = async (p: Promise<void>) => {
      const t0 = Date.now()
      await p
      return Date.now() - t0
    }
    // Nothing is starting: at once, whether it is off, running or down.
    const w = supervised()
    const listening = w.sup.listenerCount('change')
    expect(await timed(w.sup.settled(5000))).toBeLessThan(50)
    w.answers = false
    w.sup.ensure()
    expect(w.sup.run.state).toBe('starting')
    // Starting: it waits until the program answers.
    const waited = timed(w.sup.settled(5000))
    await sleep(60)
    w.answers = true
    expect(await waited).toBeGreaterThanOrEqual(50)
    expect(w.sup.run.state).toBe('running')
    expect(await timed(w.sup.settled(5000))).toBeLessThan(50)
    // It ended: a start that fails ends the wait too, and while it is down nobody waits.
    w.answers = false
    w.last().exit(1, null, 'flow-link: it fell over\n')
    expect(w.sup.run.state).toBe('down')
    expect(await timed(w.sup.settled(5000))).toBeLessThan(50)
    w.fire()
    expect(w.sup.run.state).toBe('starting')
    const again = timed(w.sup.settled(5000))
    await sleep(30)
    w.last().exit(1, null, 'flow-link: it fell over\n')
    expect(await again).toBeLessThan(1000)
    // One that never answers is waited for only so long.
    w.fire()
    expect(w.sup.run.state).toBe('starting')
    const short = await timed(w.sup.settled(80))
    expect(short).toBeGreaterThanOrEqual(70)
    expect(short).toBeLessThan(1000)
    // Every wait took its listener off again.
    expect(w.sup.listenerCount('change')).toBe(listening)
    await w.sup.dispose()
  })

  it('passes the Touch ID helper when there is one', async () => {
    const w = supervised({ paths: () => ({ link: '/opt/acme/flow-link', signer: '/opt/acme/Flow' }) })
    w.sup.ensure()
    await w.settle()
    expect(w.spawned[0].args).toEqual(['run', '--dir', '/home/tester/.local/state/flow/link', '--signer', '/opt/acme/Flow', '--watch-stdin'])
    await w.sup.dispose()
  })

  it('never starts it for someone who has not set up remote access, unless a setup is about to', async () => {
    const w = supervised()
    w.wanted = false
    w.sup.ensure()
    await w.sup.wake()
    await w.settle()
    expect(w.spawned).toHaveLength(0)
    expect(w.sup.run.state).toBe('off')
    expect(w.states).toEqual([])
    w.sup.ensure(true)
    await w.settle()
    expect(w.spawned).toHaveLength(1)
    await w.sup.dispose()
  })

  it('goes by config.json when nothing else says whether it is set up', async () => {
    const spawned: string[][] = []
    const make = () => new LinkSupervisor({ dir, paths: () => ({ link: '/opt/acme/flow-link', signer: null }), ready: async () => true, readyEvery: 5,
      spawn: (_c, args) => (spawned.push(args), new FakeChild() as unknown as ChildProcess) })
    const none = make()
    none.ensure()
    await sleep(25)
    expect(spawned).toHaveLength(0)
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ v: 1, role: 'laptop', relay: null }))
    none.ensure()
    await sleep(25)
    expect(spawned).toHaveLength(0)
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ v: 1, role: 'laptop', relay: { url: 'https://203.0.113.5' } }))
    none.ensure()
    await sleep(25)
    expect(spawned).toEqual([['run', '--dir', dir, '--watch-stdin']])
    await none.dispose()
  })

  it('never starts it with demo data or in a test run', async () => {
    const w = supervised()
    w.allowed = false
    w.sup.ensure()
    w.sup.ensure(true)
    await w.sup.wake()
    await w.settle()
    expect(w.spawned).toHaveLength(0)
    expect(w.timers).toHaveLength(0)
    expect(w.sup.run.state).toBe('off')
    expect(w.sup.allowed()).toBe(false)
  })

  it('starts it again after it ends, and says why it ended', async () => {
    const w = supervised()
    w.sup.ensure()
    await w.settle()
    w.last().exit(1, null, 'flow-link: reading the list\nflow-link: the relay key is gone\n')
    expect(w.sup.run).toEqual({ state: 'down', detail: 'flow-link: the relay key is gone', attempt: 1, retryAt: 1_001_000 })
    expect(w.timers.map((t) => t.ms)).toEqual([1000])
    expect(w.spawned).toHaveLength(1)
    w.fire()
    await w.settle()
    expect(w.spawned).toHaveLength(2)
    expect(w.sup.run).toEqual({ state: 'running', detail: null, attempt: 0, retryAt: null })
    await w.sup.dispose()
  })

  it('waits longer each time it ends without having answered, up to its limit, and starts over once it answered', async () => {
    const w = supervised()
    w.answers = false
    w.sup.ensure()
    const waits: number[] = []
    for (let i = 0; i < 8; i++) {
      await w.settle()
      expect(w.spawned).toHaveLength(i + 1)
      w.last().exit(1)
      expect(w.sup.run).toMatchObject({ state: 'down', attempt: i + 1 })
      waits.push(w.timers[0].ms)
      w.fire()
    }
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000])
    w.answers = true
    await w.settle()
    expect(w.sup.run.state).toBe('running')
    w.last().exit(1)
    expect(w.timers.map((t) => t.ms)).toEqual([1000])
    await w.sup.dispose()
  })

  it('takes its own wait times', async () => {
    const w = supervised({ backoff: { first: 50, max: 120 } })
    w.answers = false
    w.sup.ensure()
    const waits: number[] = []
    for (let i = 0; i < 4; i++) {
      await w.settle()
      w.last().exit(1)
      waits.push(w.timers[0].ms)
      w.fire()
    }
    expect(waits).toEqual([50, 100, 120, 120])
    await w.sup.dispose()
  })

  it('ends one that started and never answers, and starts a fresh one', async () => {
    const w = supervised({ readyTimeout: 60, now: Date.now })
    w.answers = false
    w.sup.ensure()
    await until(() => w.sup.run.state === 'down')
    expect(w.last().kills).toEqual(['SIGTERM'])
    expect(w.sup.run).toMatchObject({ detail: 'It did not answer.', attempt: 1 })
    await w.sup.dispose()
  })

  it('is down when the program can not be started at all', async () => {
    const thrown = supervised({ spawn: () => {
      throw new Error('spawn /opt/acme/flow-link ENOENT')
    } })
    thrown.sup.ensure()
    await thrown.settle()
    expect(thrown.sup.run).toMatchObject({ state: 'down', detail: 'spawn /opt/acme/flow-link ENOENT', attempt: 1 })
    expect(thrown.logged).toEqual(["Remote access's program could not be started; starting it again in 1 s (try 1)."])
    await thrown.sup.dispose()
    const w = supervised()
    w.answers = false
    w.sup.ensure()
    await w.settle()
    w.last().emit('error', new Error('spawn EACCES'))
    expect(w.sup.run).toMatchObject({ state: 'down', detail: 'spawn EACCES', attempt: 1 })
    // Its close, which follows, does not count a second time.
    w.last().exit(null, null)
    expect(w.sup.run.attempt).toBe(1)
    expect(w.timers).toHaveLength(1)
    await w.sup.dispose()
  })

  it('stops it when the app quits or restarts: told at once, then nothing starts again', async () => {
    const w = supervised()
    w.sup.ensure()
    await w.settle()
    const child = w.last()
    const gone = w.sup.dispose()
    // Before anything is awaited: the app may exit right after (app.exit skips every later tick).
    expect(child.kills).toEqual(['SIGTERM'])
    expect(child.stdinEnded).toBe(true)
    expect(w.sup.run.state).toBe('stopped')
    await gone
    expect(child.signalCode).toBe('SIGTERM')
    await w.settle()
    expect(w.timers).toHaveLength(0)
    expect(w.spawned).toHaveLength(1)
    w.sup.ensure()
    w.sup.ensure(true)
    await w.sup.wake()
    await w.settle()
    expect(w.spawned).toHaveLength(1)
  })

  it('kills one that does not end within two seconds of being told', async () => {
    vi.useFakeTimers()
    try {
      const w = supervised()
      w.sup.ensure()
      await vi.advanceTimersByTimeAsync(30)
      const child = w.last()
      child.dies = false
      let done = false
      void w.sup.dispose().then(() => (done = true))
      expect(child.kills).toEqual(['SIGTERM'])
      await vi.advanceTimersByTimeAsync(1900)
      expect(child.kills).toEqual(['SIGTERM'])
      expect(done).toBe(false)
      await vi.advanceTimersByTimeAsync(200)
      expect(child.kills).toEqual(['SIGTERM', 'SIGKILL'])
      await vi.advanceTimersByTimeAsync(10)
      expect(done).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops while it waits to start again, and while a start is under way', async () => {
    const w = supervised()
    w.sup.ensure()
    await w.settle()
    w.last().exit(1)
    expect(w.timers).toHaveLength(1)
    await w.sup.stop()
    expect(w.timers).toHaveLength(0)
    expect(w.sup.run.state).toBe('stopped')
    // Stopped, not disposed: a setup may start it again.
    w.sup.ensure()
    void w.sup.stop()
    await w.settle()
    expect(w.spawned).toHaveLength(1)
    w.sup.ensure()
    await w.settle()
    expect(w.spawned).toHaveLength(2)
    expect(w.sup.run.state).toBe('running')
    await w.sup.dispose()
  })

  it('is off, not down, when it ends after remote access was removed', async () => {
    const w = supervised()
    w.sup.ensure()
    await w.settle()
    w.wanted = false
    w.last().exit(0)
    expect(w.sup.run).toEqual({ state: 'off', detail: null, attempt: 0, retryAt: null })
    expect(w.timers).toHaveLength(0)
  })

  it('after the computer wakes, starts a program that is gone at once', async () => {
    const w = supervised()
    w.answers = false
    w.sup.ensure()
    for (let i = 0; i < 4; i++) {
      await w.settle()
      w.last().exit(1)
      if (i < 3) w.fire()
    }
    expect(w.timers.map((t) => t.ms)).toEqual([8000])
    expect(w.spawned).toHaveLength(4)
    w.answers = true
    await w.sup.wake()
    await w.settle()
    expect(w.timers).toHaveLength(0)
    expect(w.spawned).toHaveLength(5)
    expect(w.sup.run.state).toBe('running')
    await w.sup.dispose()
  })

  it('after the computer wakes, replaces a program that is there but no longer answers, and leaves one that does', async () => {
    const w = supervised()
    w.sup.ensure()
    await w.settle()
    await w.sup.wake()
    await w.settle()
    expect(w.spawned).toHaveLength(1)
    const first = w.last()
    w.answers = false
    await w.sup.wake()
    expect(first.kills).toEqual(['SIGTERM'])
    w.answers = true
    await w.settle()
    expect(w.spawned).toHaveLength(2)
    // The first one's end is not the new one's.
    expect(first.signalCode).toBe('SIGTERM')
    expect(w.sup.run).toEqual({ state: 'running', detail: null, attempt: 0, retryAt: null })
    expect(w.timers).toHaveLength(0)
    await w.sup.dispose()
  })

  it('does nothing on waking once the app stopped it', async () => {
    const w = supervised()
    w.sup.ensure()
    await w.settle()
    await w.sup.stop()
    await w.sup.wake()
    await w.settle()
    expect(w.spawned).toHaveLength(1)
  })

  it('logs that it ended and when it starts again, the first times and then rarely, and never what it wrote', async () => {
    const w = supervised()
    w.answers = false
    w.sup.ensure()
    for (let i = 0; i < 21; i++) {
      await w.settle()
      w.now += 4000
      w.last().exit(i === 1 ? null : 3, i === 1 ? 'SIGSEGV' : null, 'flow-link: secret words about tester@build-box\n')
      w.fire()
    }
    expect(w.logged).toEqual([
      "Remote access's program ended (exit 3) after 4 s; starting it again in 1 s (try 1).",
      "Remote access's program ended (SIGSEGV) after 4 s; starting it again in 2 s (try 2).",
      "Remote access's program ended (exit 3) after 4 s; starting it again in 4 s (try 3).",
      "Remote access's program ended (exit 3) after 4 s; starting it again in 30 s (try 20)."
    ])
    await w.sup.dispose()
  })

  it('lets a caller wait for it to answer, and tells one that waits in vain', async () => {
    const w = supervised()
    w.answers = false
    w.sup.ensure()
    const waiting = w.sup.running(5000)
    await w.settle()
    w.answers = true
    await waiting
    const slow = supervised()
    slow.answers = false
    slow.sup.ensure()
    await expect(slow.sup.running(80)).rejects.toThrow('Remote access did not start.')
    const stopped = slow.sup.running(5000)
    void slow.sup.stop()
    await expect(stopped).rejects.toThrow('Remote access is not running.')
    await w.sup.dispose()
    await slow.sup.dispose()
  })
})

describe('the supervisor with a program', () => {
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  function real(script: Record<string, unknown> = {}) {
    chmodSync(fakeProgram, 0o755)
    execFileSync(fakeProgram, ['init', '--dir', dir])
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ v: 1, role: 'laptop', relay: { url: 'https://203.0.113.5' } }))
    writeFileSync(join(dir, 'fake', 'script.json'), JSON.stringify(script))
    const client = new LinkClient(join(dir, 'link.sock'))
    const pids: number[] = []
    const sup = new LinkSupervisor({
      dir, paths: () => ({ link: fakeProgram, signer: null }), backoff: { first: 50, max: 200 }, readyEvery: 30,
      ready: () => client.ask({ op: 'status' }, 2000).then(() => true, () => false),
      spawn: (cmd, args, opts) => {
        const p = realSpawn(cmd, args, opts)
        if (p.pid) pids.push(p.pid)
        return p
      }
    })
    return { sup, client, pids, starts: () => Number(readFileSync(join(dir, 'fake', 'starts'), 'utf8')) }
  }

  it('starts it, starts it again when it falls over, and stops it for good', async () => {
    const w = real({ run: { exitAfterMs: 300, exitOnce: true, stderr: 'it fell over', exitCode: 7 } })
    const states: string[] = []
    w.sup.on('change', (r: LinkRun) => states[states.length - 1] !== r.state && states.push(r.state))
    w.sup.ensure()
    await w.sup.running(10_000)
    expect((await w.client.ask({ op: 'status' })).version).toBe('0.1.0')
    await until(() => w.starts() === 2 && w.sup.run.state === 'running', 15_000)
    expect(states).toEqual(['starting', 'running', 'down', 'starting', 'running'])
    expect(w.pids).toHaveLength(2)
    expect(alive(w.pids[0])).toBe(false)
    expect(alive(w.pids[1])).toBe(true)
    await w.sup.dispose()
    expect(alive(w.pids[1])).toBe(false)
    expect(existsSync(join(dir, 'link.sock'))).toBe(false)
    await sleep(400)
    expect(w.starts()).toBe(2)
  }, 30_000)

  it('keeps what it wrote as it ended for Details', async () => {
    const w = real({ run: { failStarts: 1, stderr: 'the list is not signed' } })
    const details: (string | null)[] = []
    w.sup.on('change', (r: LinkRun) => r.state === 'down' && details.push(r.detail))
    w.sup.ensure()
    await w.sup.running(10_000)
    expect(details).toEqual(['flow-link: the list is not signed'])
    await w.sup.dispose()
  }, 30_000)
})
