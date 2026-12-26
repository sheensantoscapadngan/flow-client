// Every ssh call the app makes, for a machine reached through remote access and for one that is not
// (src/main/ssh.ts, src/main/setup-remote.ts): a machine on the list gets exactly `-o ProxyCommand=<its pipe>
// -o HostKeyAlias=flow-<its device id>` on every call and nothing else changes; any other machine's calls are, byte
// for byte, what they were with no remote access at all; and a list that can't be read, or an entry in it that can't
// be used, means no call is made. tests/helpers/fake-ssh notes each call. Last, the failure ssh hides: on a shared
// connection that persists it drops the pipe's own line, and the setup, whose calls are such, asks remote access why.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { reachProblem } from '../../src/shared/machines'
import { LinkListError, validKey } from '../../src/shared/link'
import { LoginNeeded, RemoteSetup } from '../../src/main/setup-remote'
import { flowPublicKey, hostArgs, MachineError, runProcess } from '../../src/main/ssh'
import { fakeLink } from '../helpers/fake-link'
import { until } from '../helpers/fake-machine'

const HOST = 'tester@build-box'
const standins = join(import.meta.dirname, '..', 'e2e', 'remote-standins')
const fakeSsh = join(import.meta.dirname, '..', 'helpers', 'fake-ssh')
const saved = { ...process.env }

let w: ReturnType<typeof fakeLink>
let server: Server
let port = 0

beforeAll(async () => {
  server = createServer((_q, res) => res.end('ok'))
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  port = (server.address() as { port: number }).port
})
afterAll(() => {
  server.close()
  process.env = saved
})
beforeEach(() => {
  w = fakeLink('flk-')
  // The setup's own ssh calls take ssh from PATH and their control path from the environment; this computer's home
  // is the test's, so Flow's key is made there and nowhere else. The stand-in ssh is a Python script, and a Mac's
  // Python keeps its compiled modules under the home folder: they go to one folder outside the test's, so each test
  // starts as fast as the last and leaves nothing behind.
  mkdirSync(join(w.root, 'mac'))
  Object.assign(process.env, { PATH: `${fakeSsh}:${saved.PATH}`, FAKE_SSH_DIR: w.sshState, FLOW_APP_INHERIT_ENV: '1', HOME: join(w.root, 'mac'),
    FLOW_APP_SSH_CONTROL: join(w.root, 'scm', '%C'), PYTHONPYCACHEPREFIX: join(tmpdir(), 'flow-test-pycache') })
})
afterEach(async () => {
  await w.dispose()
  for (const k of ['PATH', 'FAKE_SSH_DIR', 'FLOW_APP_INHERIT_ENV', 'HOME', 'FLOW_APP_SSH_CONTROL', 'PYTHONPYCACHEPREFIX']) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
})

const setup = () => new RemoteSetup(HOST, { askpass: '', engine: () => ({ root: join(standins, 'engine'), error: null }), engineCommit: () => null, openExternal: () => {} })

/**
 * Every kind of ssh call the app makes to a machine, once each: the shared connection and its check, a command, a
 * forward placed and taken away, a terminal's command line, the machine's time zone, a command on a connection of
 * its own, ending the shared connection, and the setup's own calls (its probe, and signing in with a password).
 * Returns each call's arguments as ssh was given them.
 */
async function everyCall(): Promise<string[]> {
  const from = w.calls().length
  const extra: string[] = []
  await w.ssh.connect(HOST)
  expect((await w.ssh.run(HOST, 'echo hello')).stdout).toBe('hello\n')
  const local = await w.ssh.forward(HOST, port)
  expect(await (await fetch(`http://127.0.0.1:${local}/`)).text()).toBe('ok')
  await w.ssh.unforward(HOST, port)
  extra.push((await w.ssh.ttyCommand(HOST, 'exec "$SHELL" -l')).slice(1).join(' '))
  await w.ssh.timeZone(HOST)
  expect((await w.ssh.alone(HOST, 'echo alone')).stdout).toBe('alone\n')
  await w.ssh.exitShared(HOST)
  w.ssh.close(HOST)
  await w.ssh.exited(HOST)
  // The setup's own: the machine takes only a key it does not have yet, so each makes its one call and stops.
  writeFileSync(join(w.sshState, `keyonly-${HOST}`), '')
  const s = setup()
  expect(await s.state().catch((e) => e)).toBeInstanceOf(LoginNeeded)
  await expect(s.login('not-a-real-password')).rejects.toThrow()
  s.close()
  rmSync(join(w.sshState, `keyonly-${HOST}`))
  // Local ports differ from run to run, and so does how often the connection is checked while it comes up; nothing
  // else may.
  return [...new Set([...w.calls().slice(from), ...extra].map((c) => c.replace(/-L 127\.0\.0\.1:\d+:/g, '-L 127.0.0.1:PORT:')))].sort()
}

describe('every ssh call the app makes', () => {
  it('is what it always was for a machine that is not on remote access, and gets exactly its pipe and its alias for one that is', async () => {
    w.machine(HOST)
    await setup().ensureKey()

    // No remote access on this computer at all.
    const plain = await everyCall()
    expect(plain).toHaveLength(11)
    expect(plain.some((c) => c.includes('ProxyCommand') || c.includes('HostKeyAlias'))).toBe(false)
    for (const kind of ['-N ', '-O check ', '-O forward ', '-O cancel ', '-O exit ']) expect(plain.some((c) => c.startsWith(kind))).toBe(true)
    expect(plain.filter((c) => c.includes('ControlPath=none'))).toHaveLength(2)
    expect(plain.some((c) => c.includes('-tt'))).toBe(true)
    expect(plain.some((c) => c.includes('PreferredAuthentications=keyboard-interactive,password'))).toBe(true)
    expect(plain.some((c) => c.includes('ControlPersist=120'))).toBe(true)

    // Remote access set up, with other machines on it: this machine's calls are byte for byte the same.
    await w.setUp(['tester@other-box'])
    expect(await everyCall()).toEqual(plain)

    // The machine itself on remote access: every call carries its pipe and then the name its host key is remembered
    // under (its device id, not its name), once, and is otherwise the same.
    await w.add(HOST)
    const id = w.hosts()![HOST].id
    expect(id).toMatch(/^[0-9a-f]{64}$/)
    const option = ` -o ProxyCommand=${join(w.dir, 'pipe', HOST)} -o HostKeyAlias=flow-${id}`
    const linked = await everyCall()
    expect(linked).toHaveLength(plain.length)
    for (const call of linked) expect(call.split(option)).toHaveLength(2)
    expect(linked.map((c) => c.replace(option, ''))).toEqual(plain)
    // Each goes in as one argument after `-o`, before the host.
    for (const call of linked) expect(call.indexOf(option)).toBeLessThan(call.indexOf(` ${HOST}`))

    // Another machine under the same name (the list names another device for it): the same calls, with its own alias.
    const rebuilt = '98'.repeat(32)
    expect(rebuilt).not.toBe(id)
    const listed = w.hosts()!
    writeFileSync(join(w.dir, 'hosts.json'), JSON.stringify({ v: 1, hosts: { ...listed, [HOST]: { ...listed[HOST], id: rebuilt } } }))
    const again = await everyCall()
    expect(again.map((c) => c.replace(` -o HostKeyAlias=flow-${rebuilt}`, ` -o HostKeyAlias=flow-${id}`))).toEqual(linked)
    expect(again.some((c) => c.includes(id))).toBe(false)
    writeFileSync(join(w.dir, 'hosts.json'), JSON.stringify({ v: 1, hosts: listed }))

    // Forgotten again: back to what it was.
    await w.flows.forget(HOST, async () => {})
    expect(await everyCall()).toEqual(plain)
  }, 120_000)

  it.each([
    ['missing', undefined], ['of the wrong length', 'abc'], ['in upper-case hex', 'AB'.repeat(32)], ['an option', 'x -oProxyCommand=id']
  ])('makes no call at all to a machine on the list whose device id is %s, and still reaches the one beside it', async (_what, bad) => {
    const sentence = `Flow can't read its remote access list, so it won't connect to ${HOST}. Restart Flow to write the list again.`
    await w.setUp([HOST, 'tester@other-box'])
    const listed = w.hosts()!
    writeFileSync(join(w.dir, 'hosts.json'), JSON.stringify({ v: 1, hosts: { ...listed, [HOST]: { ...listed[HOST], id: bad } } }))
    const before = w.calls().length
    const failed = async (p: Promise<unknown>) => p.then(() => {
      throw new Error('it connected')
    }, (e: Error) => e)
    const connect = await failed(w.ssh.connect(HOST))
    expect(connect).toBeInstanceOf(MachineError)
    expect(connect.message).toBe(sentence)
    expect((connect as MachineError).details).toBe('flow-link: list-unreadable: its entry in hosts.json is not as it should be')
    expect((await failed(w.ssh.run(HOST, 'echo no'))).message).toBe(sentence)
    expect(await failed(w.ssh.alone(HOST, 'echo no'))).toBeInstanceOf(LinkListError)
    const s = setup()
    expect((await failed(s.state())).message).toBe(sentence)
    s.close()
    // Nothing was started for it: not through the pipe, and not directly.
    expect(w.calls().slice(before)).toEqual([])
    // The machine beside it is reached as before, through its own pipe, under its own alias.
    expect((await w.ssh.alone('tester@other-box', 'echo beside')).stdout).toBe('beside\n')
    const beside = w.calls().slice(before)
    expect(beside).toHaveLength(1)
    expect(beside[0]).toContain(` -o ProxyCommand=${join(w.dir, 'pipe', 'tester@other-box')} -o HostKeyAlias=flow-${listed['tester@other-box'].id} `)
  }, 60_000)
})

describe("Flow's own key, the one a machine that joins lets in", () => {
  it('is made the first time it is asked for, as the sign-in with a password makes it, and is the same from then on', async () => {
    const home = join(w.root, 'mac')
    expect(existsSync(join(home, '.ssh'))).toBe(false)
    const key = await flowPublicKey(process.env, home)
    expect(validKey(key)).toBe(true)
    expect(key).toMatch(/^ssh-ed25519 \S+ flow@/)
    expect(key).toBe(readFileSync(join(home, '.ssh', 'flow_ed25519.pub'), 'utf8').trim())
    expect(statSync(join(home, '.ssh', 'flow_ed25519')).mode & 0o077).toBe(0)
    // It is the key the sign-in with a password puts on a machine, not another one.
    expect(await setup().ensureKey()).toBe(key)
    expect(await flowPublicKey(process.env, home)).toBe(key)
    // Without the file of its public half, the key itself still says it.
    rmSync(join(home, '.ssh', 'flow_ed25519.pub'))
    expect((await flowPublicKey(process.env, home)).split(' ').slice(0, 2)).toEqual(key.split(' ').slice(0, 2))
  })

  it("is never one of the person's own keys", async () => {
    const home = join(w.root, 'mac')
    mkdirSync(join(home, '.ssh'), { recursive: true })
    writeFileSync(join(home, '.ssh', 'id_ed25519.pub'), 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIThePersonsOwnKeyInventedForTheTests000000000 tester@example.com\n')
    const key = await flowPublicKey(process.env, home)
    expect(key).not.toContain('ThePersonsOwnKey')
    expect(key).toBe(readFileSync(join(home, '.ssh', 'flow_ed25519.pub'), 'utf8').trim())
  })
})

describe('a list that can not be read', () => {
  const sentence = `Flow can't read its remote access list, so it won't connect to ${HOST}. Restart Flow to write the list again.`

  it('means no ssh call at all, for any machine, and a plain sentence instead', async () => {
    await w.setUp([HOST])
    writeFileSync(join(w.dir, 'hosts.json'), '{"v":1,"hosts":{')
    const failed = async (p: Promise<unknown>) => p.then(() => {
      throw new Error('it connected')
    }, (e: Error) => e)

    const connect = await failed(w.ssh.connect(HOST))
    expect(connect).toBeInstanceOf(MachineError)
    expect(connect.message).toBe(sentence)
    expect((connect as MachineError).details).toBe('flow-link: list-unreadable: hosts.json is not JSON')
    expect(w.ssh.status(HOST)).toMatchObject({ state: 'down', error: 'flow-link: list-unreadable: hosts.json is not JSON', attempt: 1 })
    expect(reachProblem({ this: false, name: HOST, host: HOST, id: HOST, error: w.ssh.status(HOST)!.error }).line).toBe(sentence)
    expect((await failed(w.ssh.run(HOST, 'echo no'))).message).toBe(sentence)
    expect((await failed(w.ssh.forward(HOST, port))).message).toBe(sentence)
    expect((await failed(w.ssh.ttyCommand(HOST, 'echo no'))).message).toBe(sentence)
    const alone = await failed(w.ssh.alone(HOST, 'echo no'))
    expect(alone).toBeInstanceOf(LinkListError)
    expect(alone.message).toBe(sentence)
    expect(await failed(w.ssh.exitShared(HOST))).toBeInstanceOf(LinkListError)
    // Its time zone is simply not known.
    expect(await w.ssh.timeZone(HOST).catch(() => null)).toBeNull()
    const s = setup()
    expect((await failed(s.state())).message).toBe(sentence)
    s.close()
    // A machine that is not on remote access is not dialled either: the list may have named it.
    const other = await failed(w.ssh.connect('tester@plain-box'))
    expect(other.message).toBe(sentence.replace(HOST, 'tester@plain-box'))
    expect(w.calls()).toEqual([])
  }, 60_000)

  it('drops a connection that is up, and makes it again once the list is written again', async () => {
    await w.setUp([HOST])
    await w.ssh.connect(HOST)
    const good = JSON.stringify({ v: 1, hosts: w.hosts() })
    writeFileSync(join(w.dir, 'hosts.json'), 'not the list')
    const before = w.calls().length
    // A command on the connection that is still up is not sent.
    await expect(w.ssh.run(HOST, 'echo no')).rejects.toThrow(sentence)
    await w.ssh.wake()
    await until(() => w.ssh.status(HOST)?.state === 'down')
    expect(w.ssh.status(HOST)!.error).toBe('flow-link: list-unreadable: hosts.json is not JSON')
    expect(w.calls().slice(before)).toEqual([])
    writeFileSync(join(w.dir, 'hosts.json'), good)
    await until(() => w.ssh.status(HOST)?.state === 'up', 15_000)
    expect((await w.ssh.run(HOST, 'echo back')).stdout).toBe('back\n')
    expect(w.calls().slice(before).every((c) => c.includes('ProxyCommand=') && c.includes('HostKeyAlias=flow-'))).toBe(true)
  }, 60_000)
})

describe('a machine that remote access can not reach', () => {
  it.each([
    ['machine-unreachable', { hosts: { [HOST]: { pipe: { code: 'machine-unreachable', error: 'no answer from the machine' } } } }, `Can't reach ${HOST} through the relay. Is it on and connected to the internet?`, 'no answer from the machine'],
    ['machine-refused', { hosts: { [HOST]: { pipe: { code: 'machine-refused', error: 'not on its list' } } } }, `${HOST} isn't letting this Mac in. Forget it and add it again.`, 'not on its list'],
    ['relay-unreachable', { relay: { state: 'unreachable', detail: 'no answer from the relay' } }, "Flow can't reach the relay. Check that its server is on.", 'no answer from the relay'],
    ['relay-refused', { relay: { state: 'refused', detail: 'wrong secret' } }, "The relay isn't letting this Mac in. Remove remote access and set it up again.", 'wrong secret'],
    ['relay-untrusted', { relay: { state: 'untrusted', detail: 'another certificate' } }, "The server at the relay's address isn't the relay Flow set up. If you rebuilt it, set up remote access again.", 'another certificate'],
    ['a code this app does not know', { hosts: { [HOST]: { pipe: { code: 'brand-new', error: 'something else' } } } }, `Remote access couldn't connect to ${HOST}. Try again in a moment.`, 'something else']
  ])('says why in a sentence, not in ssh\'s words: %s', async (_code, script, words, details) => {
    await w.setUp([HOST])
    w.script(script)
    const e = await w.ssh.connect(HOST).then(() => null, (err: MachineError) => err)
    expect(e).toBeInstanceOf(MachineError)
    expect(e!.message).toBe(words)
    expect(e!.details).toMatch(new RegExp(`^flow-link: [a-z-]+: ${details}$`))
    const status = w.ssh.status(HOST)!
    expect(status.state).toBe('down')
    expect(reachProblem({ this: false, name: HOST, host: HOST, id: HOST, error: status.error })).toEqual({ line: words, details })
    // A command on a connection of its own says the same on its stderr, before ssh's own lines.
    const alone = await w.ssh.alone(HOST, 'echo no')
    expect(alone.code).toBe(255)
    expect(alone.stderr.split('\n')[0]).toMatch(/^flow-link: [a-z-]+: /)
    expect(alone.stderr).toContain('Connection closed by')
  }, 60_000)

  it('says remote access is not running when its program is gone', async () => {
    await w.setUp([HOST])
    await w.supervisor.stop()
    const e = await w.ssh.connect(HOST).then(() => null, (err: MachineError) => err)
    expect(e!.message).toBe(`Remote access isn't running on this Mac, so Flow can't reach ${HOST}. Try again in a moment.`)
  }, 60_000)
})

describe('a failure that ssh hides on a shared connection that persists', () => {
  const hidden = 'Connection closed by UNKNOWN port 65535\r\n'
  /** One call of the stand-in ssh as the setup makes its own: the shared connection, kept for 120 s (or not kept). */
  const call = (persist: string) => runProcess(join(fakeSsh, 'ssh'), ['-o', 'ControlMaster=auto', '-o', `ControlPath=${join(w.root, 'scm', '%C')}`,
    '-o', `ControlPersist=${persist}`, '-o', 'BatchMode=yes', ...hostArgs(HOST), HOST, 'true'], process.env, '', 30_000)
  /** What the machine's setup says when its first look fails. The setup's code is loaded anew: it reads the
   * environment once and keeps it, and each test here has its own (its stand-in ssh's folder). */
  const look = async () => {
    vi.resetModules()
    const remote = await import('../../src/main/setup-remote')
    const s = new remote.RemoteSetup(HOST, { askpass: '', engine: () => ({ root: join(standins, 'engine'), error: null }), engineCommit: () => null, openExternal: () => {} })
    const e = await s.state().then(() => null, (err: Error) => err)
    s.close()
    return { e, login: e instanceof remote.LoginNeeded ? e : null }
  }

  it.each([
    ['the machine does not answer', { hosts: { [HOST]: { pipe: { code: 'machine-unreachable', error: 'no answer from the machine' } } } }, 'flow-link: machine-unreachable: no answer from the machine'],
    ['the relay does not answer', { relay: { state: 'unreachable', detail: 'no answer from the relay' } }, 'flow-link: relay-unreachable: no answer from the relay']
  ])('is said by the setup all the same, which asks remote access itself: %s', async (_what, script, line) => {
    await w.setUp([HOST])
    w.script(script)
    // ssh as it really is: the pipe's line is there on a connection that is not kept, and gone on one that is.
    const plain = await call('no')
    expect(plain.code).toBe(255)
    expect(plain.stderr.split('\n')[0]).toBe(line)
    const shared = await call('120')
    expect(shared.code).toBe(255)
    expect(shared.stderr).toBe(hidden)
    // The setup's calls are of the second kind, and still say why.
    const { e, login } = await look()
    expect(login).toBeNull()
    expect(e?.message).toBe(`Couldn't reach ${HOST} over SSH: ${line}`)
  }, 60_000)

  it('is said when remote access itself is not running', async () => {
    await w.setUp([HOST])
    await w.supervisor.stop()
    expect((await call('120')).stderr).toBe(hidden)
    const { e } = await look()
    expect(e?.message).toBe(`Couldn't reach ${HOST} over SSH: flow-link: not-running: remote access is not running on this computer`)
  }, 60_000)

  it("keeps ssh's own words when remote access has nothing to say: its pipe connects, sees no input and ends", async () => {
    await w.setUp([HOST])
    // The connection through remote access works; ssh fails for a reason of its own.
    writeFileSync(join(w.sshState, `down-${HOST}`), '')
    const from = Date.now()
    const { e } = await look()
    expect(e?.message).toBe(`Couldn't reach ${HOST} over SSH: ssh: connect to host ${HOST} port 22: Connection refused`)
    expect(Date.now() - from).toBeLessThan(20_000)
  }, 60_000)

  it('still asks for the sign-in when the machine answered and only does not know this Mac yet', async () => {
    await w.setUp([HOST])
    writeFileSync(join(w.sshState, `keyonly-${HOST}`), '')
    const { login } = await look()
    expect(login?.kind).toBe('key')
    expect(login?.said).toMatch(/Permission denied \(publickey\)\.$/)
  }, 60_000)
})
