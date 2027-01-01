// Remote access, what the person does with it (src/main/link-flows.ts), against the stand-ins: the program
// (tests/helpers/fake-link), ssh (tests/helpers/fake-ssh) and this computer as every machine. Set up, add, confirm
// and cancel, move with each way it fails, forget, remove, and the update of a machine's own remote access. No
// network is used and no real host is reached; every name is invented.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { joinCommand, joinScript, LINK_OFF, linkLine, nameTaken, relayDownload, type LinkView } from '../../src/shared/link'
import { linkArgs } from '../../src/main/link'
import { LinkFlowError } from '../../src/main/link-flows'
import { fakeLink, FLOW_KEY, QUICK } from '../helpers/fake-link'
import { apiError } from '../../src/shared/errors'
import { until } from '../helpers/fake-machine'

const HOST = 'tester@build-box'
const RELAY = 'root@relay-box'
const TICKET = 'FLOW1-c3RhbmQtaW4_LXRpY2tldA'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let w: ReturnType<typeof fakeLink>
beforeEach(() => {
  w = fakeLink('flk-')
})
afterEach(() => w.dispose())

/** The flow's error: its plain sentence and what stands under Details. */
async function fails(p: Promise<unknown>): Promise<LinkFlowError> {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(LinkFlowError)
    return e as LinkFlowError
  }
  throw new Error('it did not fail')
}
const proxied = (call: string) => call.includes('ProxyCommand=')
/** Every update that is due, one machine after the other, as the app's watching does them. */
async function updates() {
  for (let p = w.flows.updateDue(); p; p = w.flows.updateDue()) await p
}
/** What a person must never read. */
const BANNED = /connector|iroh|ticket|token|proxycommand|flow-link|FLOW1-/i
function plainViews(views: LinkView[]) {
  for (const v of views) {
    for (const text of [v.problem, v.relay?.words, v.join?.words, v.work?.words, v.work?.error, ...v.hosts.map((h) => h.words), ...v.hosts.map((h) => h.update?.words)]) {
      if (text) expect(text).not.toMatch(BANNED)
    }
  }
}

describe('someone who has not set up remote access', () => {
  it('has nothing started, nothing asked and no file made', async () => {
    expect(await w.flows.state()).toEqual({ ...LINK_OFF, available: true })
    w.supervisor.ensure()
    w.flows.watch()
    expect(w.flows.updateDue()).toBeNull()
    await sleep(500)
    expect(w.supervisor.run.state).toBe('off')
    expect(w.starts()).toBe(0)
    expect(existsSync(w.dir)).toBe(false)
    expect(w.calls()).toEqual([])
  })

  it('forgets a machine as it always did', async () => {
    let plain = 0
    await w.flows.forget(HOST, async () => void plain++)
    expect(plain).toBe(1)
    expect(w.starts()).toBe(0)
    expect(existsSync(w.dir)).toBe(false)
    expect(w.calls()).toEqual([])
    expect(w.views.filter((v) => v.work)).toEqual([])
  })

  it('is told to set it up first when adding or moving a machine', async () => {
    expect((await fails(w.flows.addMachine())).message).toBe('Set up remote access first.')
    w.machine(HOST)
    expect((await fails(w.flows.move(HOST))).message).toBe('Set up remote access first.')
    expect(w.starts()).toBe(0)
    expect(w.calls()).toEqual([])
  })

  it('has no remote access at all in a copy of the app that may not run it', async () => {
    w.allow(false)
    expect(await w.flows.state()).toEqual(LINK_OFF)
    expect((await fails(w.flows.setupRelay('203.0.113.5'))).message).toBe('This copy of Flow has no remote access in it.')
    expect(w.starts()).toBe(0)
    expect(existsSync(w.dir)).toBe(false)
  })
})

describe('setting up the relay', () => {
  it('refuses an address that is not a public one before anything starts', async () => {
    expect((await fails(w.flows.setupRelay('192.168.1.20'))).message).toMatch(/^192\.168\.1\.20 is a private address/)
    expect((await fails(w.flows.setupRelay('relay.example.com'))).message).toBe("Enter the relay server's public IPv4 address, like 203.0.113.5.")
    expect((await fails(w.flows.setupRelay(undefined))).message).toBe("Enter the relay server's public IPv4 address, like 203.0.113.5.")
    expect(w.starts()).toBe(0)
    expect(existsSync(w.dir)).toBe(false)
  })

  it("makes this computer's keys, starts the program, and gives the line to paste on the server", async () => {
    w.script({ join: { ticket: TICKET } })
    const { line, expiresAt } = await w.flows.setupRelay(' 203.0.113.5 ')
    expect(line).toBe(joinCommand(w.assets, TICKET))
    expect(expiresAt).toBeGreaterThan(Date.now() + 500_000)
    expect(w.log().filter((l) => l.who === 'init')).toMatchObject([{ signer: null }])
    expect(w.log().filter((l) => l.who === 'run' && l.start)).toMatchObject([{ start: 1, signer: null, watchStdin: true }])
    // The program is told what the server downloads as its relay: this copy's, for both processors.
    expect(w.log().find((l) => l.op === 'join-open')).toMatchObject({ mode: 'relay', addr: '203.0.113.5', download: relayDownload(w.assets) })
    expect(relayDownload(w.assets)).toMatchObject({ x86_64: { url: 'https://example.com/relay/x86_64.tar.gz' }, aarch64: { url: 'https://example.com/relay/aarch64.tar.gz' } })
    expect(readFileSync(join(w.dir, 'device.key'), 'utf8')).toContain('stand-in')
    const v = await w.flows.state()
    expect(v).toMatchObject({ available: true, setUp: false, running: true, problem: null, relay: null, hosts: [] })
    expect(v.join).toMatchObject({ mode: 'relay', state: 'waiting', words: 'Waiting for the server to run the line…', line, candidate: null, host: null })
    // Nothing is reached through it yet: ssh is what it was.
    expect(linkArgs(HOST)).toEqual([])
  })

  it('goes on once the server ran the line and the person said it is theirs', async () => {
    let keys = 0
    await w.dispose()
    w = fakeLink('flk-', { flowKey: async () => (keys++, FLOW_KEY) })
    w.flows.watch()
    w.script({ join: { candidate: { hostname: 'relay-box', user: 'root', name: 'relay-box' } } })
    const { line } = await w.flows.setupRelay('203.0.113.5')
    const pasted = w.paste(line)
    const seen = await w.when((v) => v.join?.state === 'candidate')
    expect(seen.join).toEqual(expect.objectContaining({ words: 'Is this your relay server?', line,
      candidate: { hostname: 'relay-box', os: 'Ubuntu 24.04', arch: 'x86_64', user: 'root', phrase: 'apple brave candy delta eagle', name: 'relay-box', version: '0.1.0' } }))
    expect(keys).toBe(0)
    expect(await w.flows.confirm()).toEqual({ host: RELAY })
    expect(keys).toBe(1)
    // The server lets in exactly Flow's own key, and is told again what to download as its relay.
    expect(w.log().filter((l) => l.op === 'join-confirm')).toEqual([expect.objectContaining({ host: RELAY, keys: [FLOW_KEY], download: relayDownload(w.assets) })])
    const done = await w.when((v) => v.join?.state === 'joined')
    expect(done.join).toMatchObject({ host: RELAY, line: null, words: 'Remote access is on.' })
    expect(done).toMatchObject({ setUp: true, running: true, relay: { url: 'https://203.0.113.5', host: RELAY, state: 'connected', words: 'Connected' } })
    expect(done.hosts).toMatchObject([{ host: RELAY, kind: 'relay', state: 'connected', current: true }])
    // The line on the server: downloaded, checked against its SHA-256, run with sudo, and it said the same five words.
    const ran = await pasted
    expect(ran.code).toBe(0)
    expect(ran.out).toContain('apple brave candy delta eagle')
    expect(w.log().find((l) => l.cmd === 'curl')?.url).toMatch(/^https:\/\/example\.com\/acme\/flow\/releases\/download\/v1\.2\.3\/flow-link-linux-(x86_64|aarch64)$/)
    // The program there got the ticket on its stdin, through sudo as a person runs it.
    expect(w.log().find((l) => l.cmd === 'join')).toMatchObject({ sudo: '1', neverAsks: false, stdin: true })
    // The state reached the window by itself, and never held the program's own words.
    expect(w.views.some((v) => v.join?.state === 'candidate')).toBe(true)
    expect(w.views.some((v) => v.join?.state === 'joined')).toBe(true)
    plainViews(w.views)
    // The server is reached through remote access from now on.
    const relayId = w.hosts()![RELAY].id
    expect(relayId).toMatch(/^[0-9a-f]{64}$/)
    expect(linkArgs(RELAY)).toEqual(['-o', `ProxyCommand=${join(w.dir, 'pipe', RELAY)}`, '-o', `HostKeyAlias=flow-${relayId}`])
    await w.flows.cancel()
    expect((await w.flows.state()).join).toBeNull()
    expect((await fails(w.flows.setupRelay('203.0.113.5'))).message).toBe('Remote access is already set up. Remove it first to use another server.')
  })

  it('shows the relay starting on the server as progress', async () => {
    w.script({ join: { candidateAfterMs: 0, installMs: 500, candidate: { hostname: 'relay-box', user: 'root', name: 'relay-box' } } })
    await w.flows.setupRelay('203.0.113.5')
    await w.when((v) => v.join?.state === 'candidate')
    await w.flows.confirm()
    const v = await w.when((s) => s.join?.state === 'installing')
    expect(v.join).toMatchObject({ words: 'Starting the relay on the server. This can take a few minutes…', line: null, code: null })
    expect((await w.when((s) => s.join?.state === 'joined')).setUp).toBe(true)
  })

  it('starts nothing in a copy of the app that does not name the relay to download for both processors', async () => {
    await w.dispose()
    w = fakeLink('flk-', { assets: { relay: { version: '1.7.0', x86_64: { url: 'https://example.com/relay/x86_64.tar.gz', sha256: 'c'.repeat(64) } } } })
    const e = await fails(w.flows.setupRelay('203.0.113.5'))
    expect(e.message).toBe('This copy of Flow has no remote access in it.')
    expect(e.details).toBe('assets.json names no download for the relay')
    expect(w.starts()).toBe(0)
    expect(existsSync(w.dir)).toBe(false)
  })

  it('passes the Touch ID helper when this copy of the app has it', async () => {
    await w.dispose()
    w = fakeLink('flk-', { signer: true })
    await w.flows.setupRelay('203.0.113.5')
    expect(w.log().find((l) => l.who === 'init')).toMatchObject({ signer: join(w.root, 'bin', 'Flow') })
    expect(w.log().find((l) => l.who === 'run' && l.start)).toMatchObject({ signer: join(w.root, 'bin', 'Flow'), watchStdin: true })
  })

  it('says so when the person did not approve it, and when the keys could not be made', async () => {
    w.script({ init: { fail: 'sign-cancelled: the approval was cancelled' } })
    const cancelled = await fails(w.flows.setupRelay('203.0.113.5'))
    expect(cancelled.message).toBe("You didn't approve it, so nothing changed.")
    expect(cancelled.details).toBe('flow-link: sign-cancelled: the approval was cancelled')
    expect(cancelled.code).toBe('sign-cancelled')
    w.script({ init: { fail: 'sign-unavailable: this Mac has no way to ask' } })
    const unavailable = await fails(w.flows.setupRelay('203.0.113.5'))
    expect(unavailable.message).toBe("Flow couldn't ask for your approval on this Mac, so nothing changed.")
    expect(unavailable.code).toBe('sign-unavailable')
    // Words alone name nothing: only the program's own code does.
    w.script({ init: { fail: 'the download was cancelled' } })
    const other = await fails(w.flows.setupRelay('203.0.113.5'))
    expect(other.message).toBe("Flow couldn't set up remote access on this Mac.")
    expect(other.code).toBeNull()
    w.script({ init: { fail: 'no secure storage here' } })
    const failed = await fails(w.flows.setupRelay('203.0.113.5'))
    expect(failed.message).toBe("Flow couldn't set up remote access on this Mac.")
    expect(failed.details).toBe('flow-link: no secure storage here')
    expect(w.starts()).toBe(0)
    expect(existsSync(join(w.dir, 'config.json'))).toBe(false)
    expect((await w.flows.state()).setUp).toBe(false)
  })

  it('says so when the program does not start', async () => {
    await w.dispose()
    w = fakeLink('flk-', { times: { ...QUICK, start: 1500 } })
    w.script({ run: { failStarts: 99, stderr: 'the folder is not mine' } })
    const e = await fails(w.flows.setupRelay('203.0.113.5'))
    expect(e.message).toBe("Remote access didn't start on this Mac. Restart Flow, then try again.")
    expect(e.details).toBe('flow-link: the folder is not mine')
  }, 20_000)

  it('gives no line when the program hands out something that is not a ticket', async () => {
    w.script({ join: { ticket: "FLOW1-x'; touch /tmp/never; '" } })
    const e = await fails(w.flows.setupRelay('203.0.113.5'))
    expect(e.message).toBe('That is not a line Flow can give out. Start again.')
    expect((await w.flows.state()).join).toBeNull()
    expect(w.ops()).toContain('join-cancel')
  })
})

describe('adding a machine', () => {
  beforeEach(() => w.setUp())

  it('gives the line, shows the machine that ran it, and adds it when the person says it is theirs', async () => {
    w.script({ join: { ticket: TICKET } })
    const { line } = await w.flows.addMachine()
    expect(line).toBe(joinCommand(w.assets, TICKET))
    expect((await w.flows.state()).join).toMatchObject({ mode: 'machine', state: 'waiting', words: 'Waiting for the machine to run the line…', line })
    const pasted = w.paste(line)
    await w.when((v) => v.join?.state === 'candidate')
    expect(await w.flows.confirm()).toEqual({ host: HOST })
    const done = await w.when((v) => v.join?.state === 'joined')
    expect(done.join).toMatchObject({ host: HOST, words: 'The machine is added.', line: null })
    expect(done.hosts.map((h) => [h.host, h.kind])).toEqual([[RELAY, 'relay'], [HOST, 'machine']])
    expect((await pasted).code).toBe(0)
    expect(w.log().filter((l) => l.op === 'join-confirm')).toMatchObject([{ host: RELAY }, { host: HOST, keys: [FLOW_KEY] }])
    // A machine downloads no relay: none is named for it.
    expect(w.log().filter((l) => l.op === 'join-open' || l.op === 'join-confirm').slice(2).every((l) => !('download' in l))).toBe(true)
    // Every connection to it goes through its pipe, and a command there runs.
    w.machine(HOST)
    expect((await w.ssh.run(HOST, 'echo reached')).stdout).toBe('reached\n')
    expect(w.calls().length).toBeGreaterThan(0)
    expect(w.calls().every(proxied)).toBe(true)
  })

  it('gives a second machine of the same name another one', async () => {
    w.script({ join: { candidateAfterMs: 0 } })
    await w.flows.addMachine()
    await w.when((v) => v.join?.state === 'candidate')
    expect(await w.flows.confirm()).toEqual({ host: HOST })
    await w.when((v) => v.join?.state === 'joined')
    await w.flows.addMachine()
    const second = await w.when((v) => v.join?.state === 'candidate')
    expect(second.join?.candidate?.name).toBe('build-box-2')
    expect(await w.flows.confirm()).toEqual({ host: 'tester@build-box-2' })
  })

  it('"Not mine" ends the line and adds nothing', async () => {
    const { line } = await w.flows.addMachine()
    const pasted = w.paste(line)
    await w.when((v) => v.join?.state === 'candidate')
    await w.flows.cancel()
    expect((await w.flows.state()).join).toBeNull()
    const ran = await pasted
    expect(ran.code).not.toBe(0)
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
    expect(w.log().filter((l) => l.op === 'join-confirm')).toHaveLength(1)
    // The line is dead: running it again is refused.
    expect((await w.paste(line)).code).not.toBe(0)
  })

  it('has nothing to confirm before a machine ran the line', async () => {
    expect((await fails(w.flows.confirm())).message).toBe('No machine is waiting for your answer.')
    await w.flows.addMachine()
    expect((await fails(w.flows.confirm())).message).toBe('No machine is waiting for your answer.')
    expect(w.log().filter((l) => l.op === 'join-confirm')).toHaveLength(1)
  })

  it('takes no machine whose name or account ssh could not be given', async () => {
    w.script({ join: { candidateAfterMs: 0, candidate: { user: '-oProxyCommand=id', name: 'build-box' } } })
    await w.flows.addMachine()
    await w.when((v) => v.join?.state === 'candidate')
    expect((await w.flows.state()).join?.candidate).toBeNull()
    expect((await fails(w.flows.confirm())).message).toBe('No machine is waiting for your answer.')
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
  })

  it('takes no machine under a name Flow already has for one of its own list', async () => {
    await w.dispose()
    let listed: string[] | Error = [HOST]
    w = fakeLink('flk-', { machines: async () => {
      if (listed instanceof Error) throw listed
      return listed
    } })
    await w.setUp()
    w.script({ join: { candidateAfterMs: 0 } })
    await w.flows.addMachine()
    await w.when((v) => v.join?.state === 'candidate')
    // What is meant for the machine Flow knows by that name would reach the one that ran the line.
    const e = await fails(w.flows.confirm())
    expect(e.message).toBe(nameTaken(HOST))
    expect(e.message).not.toMatch(BANNED)
    // Not knowing what is on the list is no yes either.
    listed = new Error('ECONNREFUSED 127.0.0.1:8090')
    const unknown = await fails(w.flows.confirm())
    expect(unknown.message).toBe("Flow couldn't check its machines, so it added nothing. Try again.")
    expect(unknown.details).toBe('ECONNREFUSED 127.0.0.1:8090')
    expect(w.log().filter((l) => l.op === 'join-confirm')).toHaveLength(1)
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
    // The machine still waits: with the name free, the same yes adds it.
    listed = ['tester@other-box']
    expect(await w.flows.confirm()).toEqual({ host: HOST })
  })

  it('takes a yes only for the machine whose words were on the screen', async () => {
    w.script({ join: { candidateAfterMs: 0 } })
    await w.flows.addMachine()
    const shown = (await w.when((v) => v.join?.state === 'candidate')).join!.candidate!.phrase
    expect((await fails(w.flows.confirm('other words than the ones shown'))).message).toBe('Another machine is waiting now. Check its words, then answer again.')
    expect(w.log().filter((l) => l.op === 'join-confirm')).toHaveLength(1)
    expect(await w.flows.confirm(shown)).toEqual({ host: HOST })
  })

  it('shows a join that failed, with what the program said under Details', async () => {
    w.script({ join: { candidateAfterMs: 0, fail: 'the relay did not take the new list' } })
    await w.flows.addMachine()
    await w.when((v) => v.join?.state === 'candidate')
    await w.flows.confirm()
    const v = await w.when((s) => s.join?.state === 'failed')
    expect(v.join).toMatchObject({ host: null, line: null, detail: 'the relay did not take the new list' })
    expect(v.join!.words).not.toMatch(BANNED)
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
  })

  it('says so when the person did not approve it: nothing failed, nothing changed', async () => {
    w.script({ join: { candidateAfterMs: 0, sign: 'sign-cancelled' } })
    await w.flows.addMachine()
    await w.when((v) => v.join?.state === 'candidate')
    await w.flows.confirm()
    const v = await w.when((s) => s.join?.state === 'cancelled')
    expect(v.join).toMatchObject({ state: 'cancelled', code: 'sign-cancelled', words: "You didn't approve it, so nothing changed.", host: null, line: null })
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
    plainViews(w.views)
    // Closing it takes it off the state.
    await w.flows.cancel()
    expect((await w.flows.state()).join).toBeNull()
  })

  it.each([
    ['sign-unavailable', "Flow couldn't ask for your approval on this Mac, so nothing changed."],
    ['sign-failed', "The approval didn't go through, so nothing changed. Try again with a new line."]
  ])('says why the approval did not happen: %s', async (sign, words) => {
    w.script({ join: { candidateAfterMs: 0, sign } })
    await w.flows.addMachine()
    await w.when((v) => v.join?.state === 'candidate')
    await w.flows.confirm()
    expect((await w.when((s) => s.join?.state === 'failed')).join).toMatchObject({ code: sign, words })
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
  })

  it.each([
    ['machine-failed', "Remote access couldn't be set up on the machine. Try again with a new line."],
    ['connection-lost', 'The connection to the machine dropped before it finished. Try again with a new line.'],
    ['relay-down', "Flow can't reach the relay, so nothing was added. Check that its server is on."],
    ['a-code-from-later', "Remote access couldn't be set up on the machine. Try again with a new line."]
  ])('words a join that failed by the code the program gives: %s', async (failCode, words) => {
    w.script({ join: { candidateAfterMs: 0, fail: 'what the program said', failCode } })
    await w.flows.addMachine()
    await w.when((v) => v.join?.state === 'candidate')
    await w.flows.confirm()
    expect((await w.when((s) => s.join?.state === 'failed')).join).toMatchObject({ code: failCode, words, detail: 'what the program said' })
  })

  it('says it is too late to cancel once the person approved it, and goes on adding the machine', async () => {
    w.script({ join: { candidateAfterMs: 0, signMs: 700 } })
    await w.flows.addMachine()
    await w.when((v) => v.join?.state === 'candidate')
    await w.flows.confirm()
    const e = await fails(w.flows.cancel())
    expect(e.message).toBe("It's too late to cancel. Flow is already adding the machine.")
    // The join is still there, and ends as it would have.
    expect((await w.flows.state()).join?.state).toMatch(/^(signing|installing)$/)
    const done = await w.when((v) => v.join?.state === 'joined')
    expect(done.hosts.map((h) => h.host)).toEqual([RELAY, HOST])
    await w.flows.cancel()
    expect((await w.flows.state()).join).toBeNull()
    expect(Object.keys(w.hosts()!)).toEqual([RELAY, HOST])
  })

  it.each([
    ['join-open', 'busy', 'Remote access is busy with another change. Try again in a moment.'],
    ['join-open', 'no-relay', 'Set up remote access first.'],
    ['join-confirm', 'host-taken', 'Another machine already has that name. Try again with a new line.'],
    ['join-confirm', 'no-candidate', 'No machine is waiting for your answer.'],
    ['join-confirm', 'a-code-from-later', "Remote access couldn't do that. Try again."]
  ])('says in plain words what the program refuses: %s, %s', async (op, code, words) => {
    w.script({ join: { candidateAfterMs: 0 }, answers: { [op]: `${JSON.stringify({ ok: false, code, error: 'what the program said' })}\n` } })
    const e = await fails(w.flows.addMachine().then(() => w.when((v) => v.join?.state === 'candidate')).then(() => w.flows.confirm()))
    expect(e.message).toBe(words)
    expect(e.details).toBe('what the program said')
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
  })

  it("lets the machine in with Flow's own key only, and with nothing when that key can not be had", async () => {
    let key: string | Error = new Error('ssh-keygen: command not found')
    await w.dispose()
    w = fakeLink('flk-', { flowKey: async () => {
      if (key instanceof Error) throw key
      return key
    } })
    w.script({ join: { candidateAfterMs: 0, candidate: { hostname: 'relay-box', user: 'root', name: 'relay-box' } } })
    await w.flows.setupRelay('203.0.113.5')
    await w.when((v) => v.join?.state === 'candidate')
    const none = await fails(w.flows.confirm())
    expect(none.message).toBe("Flow couldn't make its key on this Mac.")
    expect(none.details).toBe('ssh-keygen: command not found')
    // Anything that is not one ssh-ed25519 line is not Flow's key: the person's own keys never go in its place.
    for (const other of ['ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQDinventedForTheTestsOnly0000000000 tester@example.com', `${FLOW_KEY}\n${FLOW_KEY}`, '', `command="id" ${FLOW_KEY}`]) {
      key = other
      expect((await fails(w.flows.confirm())).message).toBe("Flow couldn't make its key on this Mac.")
    }
    expect(w.ops()).not.toContain('join-confirm')
    expect((await w.flows.state()).join?.state).toBe('candidate')
    // With the key it goes through, the key passed as it is but for the line's end. A comment in letters a key's
    // line can't hold (this computer's name) is left out.
    key = `${FLOW_KEY.replace(/ flow$/, '')} flow@büro\n`
    await w.flows.confirm()
    expect(w.log().filter((l) => l.op === 'join-confirm')).toMatchObject([{ keys: [FLOW_KEY.replace(/ flow$/, '')] }])
  })

  it('takes when the line stops working from the program, while the join is open', async () => {
    await w.flows.addMachine()
    w.script({ answers: { 'join-state': `${JSON.stringify({ ok: true, state: 'waiting', expires: 1_900_000_000 })}\n` } })
    expect((await w.flows.refresh()).join).toMatchObject({ state: 'waiting', expiresAt: 1_900_000_000_000 })
  })

  it('shows a line nobody ran in time as expired', async () => {
    w.script({ join: { ttl: 0 } })
    await w.flows.addMachine()
    const v = await w.when((s) => s.join?.state === 'expired')
    expect(v.join).toMatchObject({ line: null, secondsLeft: 0 })
  })

  it('says so when the program refuses to open a join, and when it does not answer', async () => {
    w.script({ join: { openFail: 'too many joins' } })
    const refused = await fails(w.flows.addMachine())
    expect(refused.message).toBe("Remote access couldn't do that. Try again.")
    expect(refused.details).toBe('too many joins')
    w.script({ answers: { 'join-open': 'this is not JSON\n' } })
    const odd = await fails(w.flows.addMachine())
    expect(odd.message).toBe("Remote access gave an answer Flow can't read. Restart Flow, then try again.")
    expect((await w.flows.state()).join).toBeNull()
  })

  it('ends an open line when the program started again and no longer knows it', async () => {
    const { line } = await w.flows.addMachine()
    expect(line).toBeTruthy()
    await w.client.ask({ op: 'stop' })
    const v = await w.when((s) => s.join?.state === 'failed', 15_000)
    expect(v.join).toMatchObject({ line: null, detail: 'remote access started again' })
    expect(w.starts()).toBe(2)
  }, 20_000)
})

describe('moving a machine that was added by its address', () => {
  beforeEach(async () => {
    await w.setUp()
    w.machine(HOST)
  })

  it('runs the line there itself, lets the machine in only after it showed the same five words, and switches the connection', async () => {
    let keys = 0
    await w.dispose()
    w = fakeLink('flk-', { flowKey: async () => (keys++, FLOW_KEY) })
    await w.setUp()
    w.machine(HOST)
    w.script({ join: { ticket: TICKET } })
    // It is reached directly before.
    expect((await w.ssh.run(HOST, 'echo direct')).stdout).toBe('direct\n')
    expect(w.calls().some(proxied)).toBe(false)
    const before = w.calls().length
    keys = 0

    expect(await w.flows.move(HOST)).toEqual({ host: HOST })
    expect(keys).toBe(1)
    expect(w.hosts()![HOST]).toMatchObject({ kind: 'machine', pipe: join(w.dir, 'pipe', HOST) })
    // The program there got the ticket on its stdin, through sudo that can not ask for a password.
    expect(w.log().find((l) => l.cmd === 'join')).toMatchObject({ sudo: '1', neverAsks: true, stdin: true })
    expect(w.log().filter((l) => l.op === 'join-confirm').pop()).toMatchObject({ host: HOST, keys: [FLOW_KEY] })
    // No command line ever held the ticket: what ran there is the script alone, the ticket written to its stdin.
    expect(w.calls().join('\n')).not.toContain('FLOW1-')
    expect(w.calls().some((c) => c.includes('join -') && c.includes('sudo -n "$t" join -'))).toBe(true)
    expect(joinScript(w.assets, null, 'sudo -n')).not.toContain('FLOW1-')
    expect(w.logged.join('\n')).not.toContain('FLOW1-')
    const v = await w.flows.state()
    expect(v.work).toEqual({ kind: 'move', host: HOST, words: `${HOST} is now reached through remote access.`, error: null, detail: null, done: true })
    expect(v.hosts.map((h) => h.host)).toEqual([RELAY, HOST])
    // The person never saw a join to answer: this one was Flow's own.
    expect(w.views.every((s) => s.join === null)).toBe(true)
    expect(w.views.map((s) => s.work?.words).filter(Boolean)).toEqual(expect.arrayContaining([`Checking ${HOST}…`, `Setting up remote access on ${HOST}…`, `Switching Flow's connection to ${HOST}…`]))
    plainViews(w.views)
    // The connection it had was ended, and the check ran on one of its own, through the pipe.
    const after = w.calls().slice(before)
    expect(after.some((c) => c.startsWith('-O exit ') && c.endsWith(` ${HOST}`))).toBe(true)
    expect(after.some((c) => proxied(c) && c.includes('ControlPath=none') && c.includes('SSH_CONNECTION'))).toBe(true)
    // From now on every connection goes through it.
    const then = w.calls().length
    expect((await w.ssh.run(HOST, 'echo "$SSH_CONNECTION"')).stdout).toMatch(/^127\.0\.0\.1 /)
    expect(w.calls().slice(then).every(proxied)).toBe(true)
    w.flows.dismiss()
    expect((await w.flows.state()).work).toBeNull()
  }, 40_000)

  it('runs the program without sudo when Flow is root there', async () => {
    // `id -u` there says 0.
    const bin = join(w.root, 'rootbin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'id'), '#!/bin/sh\necho 0\n', { mode: 0o755 })
    writeFileSync(join(w.sshState, `env-${HOST}`), readFileSync(join(w.sshState, `env-${HOST}`), 'utf8').replace('PATH=', `PATH=${bin}:`))
    await w.flows.move(HOST)
    expect(w.log().find((l) => l.cmd === 'join')).toMatchObject({ sudo: null, stdin: true })
    expect(w.hosts()![HOST]).toBeTruthy()
  }, 40_000)

  it('is not misled by a machine whose shell prints a greeting before every answer', async () => {
    await w.dispose()
    const greeted = async (r: Promise<{ code: number; stdout: string; stderr: string }>) => {
      const ran = await r
      return { ...ran, stdout: `Welcome to build-box.\nLast login: never\n${ran.stdout}` }
    }
    w = fakeLink('flk-', { wrapSsh: (ssh) => ({
      run: (...a) => greeted(ssh.run(...a)), alone: (...a) => greeted(ssh.alone(...a)),
      exitShared: (h) => ssh.exitShared(h), refresh: (h) => ssh.refresh(h), close: (h) => ssh.close(h)
    }) })
    await w.setUp()
    w.machine(HOST)
    expect(await w.flows.move(HOST)).toEqual({ host: HOST })
    expect(w.hosts()![HOST]).toBeTruthy()
  }, 40_000)

  it('changes nothing when the machine that answered shows other words', async () => {
    w.script({ join: { joinerPhrase: 'wrong words are shown here' } })
    const e = await fails(w.flows.move(HOST))
    expect(e.message).toBe(`The machine that answered isn't ${HOST}, so Flow changed nothing. Try again.`)
    expect(w.log().filter((l) => l.op === 'join-confirm')).toHaveLength(1)
    expect(w.ops()).toContain('join-cancel')
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
    expect(linkArgs(HOST)).toEqual([])
    const v = await w.flows.state()
    expect(v.work).toMatchObject({ kind: 'move', host: HOST, done: true, error: e.message })
    expect(v.join).toBeNull()
    // It is still reached as it was.
    const then = w.calls().length
    expect((await w.ssh.run(HOST, 'echo still')).stdout).toBe('still\n')
    expect(w.calls().slice(then).some(proxied)).toBe(false)
    expect(w.machineState().left).toBe(0)
  }, 40_000)

  it('changes nothing when Flow can not act as an administrator there without a password', async () => {
    w.sudoAsks(true)
    const e = await fails(w.flows.move(HOST))
    expect(e.message).toBe(`${HOST} asks for a password before it changes system settings, so Flow can't move it by itself. Let your account there use sudo without a password, then try again.`)
    expect(w.ops().filter((o) => o === 'join-open')).toHaveLength(1)
    expect(w.ran()).toEqual([])
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
    expect((await w.flows.state()).work).toMatchObject({ done: true, error: e.message })
  }, 40_000)

  it('puts the machine back when it joined and then does not answer through remote access', async () => {
    w.script({ hosts: { [HOST]: { pipe: { code: 'machine-unreachable', error: 'no answer from the machine' } } } })
    const e = await fails(w.flows.move(HOST))
    expect(e.message).toBe(`Can't reach ${HOST} through the relay. Is it on and connected to the internet? Flow put ${HOST} back as it was.`)
    expect(e.details).toBe('no answer from the machine')
    // It had joined; it was taken off the list again, and its own remote access removed over the direct connection.
    expect(w.log().filter((l) => l.op === 'join-confirm').pop()).toMatchObject({ host: HOST })
    expect(w.log().filter((l) => l.op === 'remove')).toMatchObject([{ host: HOST }])
    expect(w.log().filter((l) => l.cmd === 'leave')).toMatchObject([{ sudo: '1' }])
    expect(w.machineState().left).toBe(1)
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
    expect(linkArgs(HOST)).toEqual([])
    const v = await w.flows.state()
    expect(v.work).toMatchObject({ kind: 'move', done: true, error: e.message, detail: 'no answer from the machine' })
    expect(v.hosts.map((h) => h.host)).toEqual([RELAY])
    const then = w.calls().length
    expect((await w.ssh.run(HOST, 'echo back')).stdout).toBe('back\n')
    expect(w.calls().slice(then).some(proxied)).toBe(false)
  }, 40_000)

  it('changes nothing when the join fails on the way', async () => {
    w.script({ join: { fail: 'the relay did not take the new list' } })
    const e = await fails(w.flows.move(HOST))
    expect(e.message).toBe(`Remote access couldn't be set up on ${HOST}, so Flow changed nothing. Try again.`)
    expect(e.details).toBe('the relay did not take the new list')
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
    expect(w.log().filter((l) => l.op === 'remove')).toEqual([])
  }, 40_000)

  it('changes nothing, and says so, when the person does not approve it', async () => {
    w.script({ join: { sign: 'sign-cancelled' } })
    const e = await fails(w.flows.move(HOST))
    expect(e.message).toBe(`You didn't approve it, so Flow changed nothing on ${HOST}.`)
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
    expect(w.log().filter((l) => l.op === 'remove')).toEqual([])
    expect((await w.flows.state()).work).toMatchObject({ kind: 'move', host: HOST, done: true, error: e.message })
  }, 40_000)

  it('goes on when the person cancels after approving it, and says it is too late', async () => {
    w.script({ join: { signMs: 1500 } })
    const moving = w.flows.move(HOST)
    await until(() => w.log().some((l) => l.op === 'join-confirm' && l.host === HOST))
    expect((await fails(w.flows.cancel())).message).toBe("It's too late to cancel. Flow is already adding the machine.")
    expect(await moving).toEqual({ host: HOST })
    expect(Object.keys(w.hosts()!)).toEqual([RELAY, HOST])
  }, 40_000)

  it('puts the machine back when the move fails after the approval began and the machine still got in', async () => {
    // The script on the machine "stops" right after Flow let the machine in; the program goes on and adds it.
    await w.dispose()
    w = fakeLink('flk-', { wrapSsh: (ssh) => ({
      run: (host, command, input, timeout, more) => {
        const real = ssh.run(host, command, input, timeout, more)
        if (!command.includes('join -')) return real
        real.catch(() => {})
        return new Promise((done) => {
          const t = setInterval(() => {
            if (!w.log().some((l) => l.op === 'join-confirm' && l.host === HOST)) return
            clearInterval(t)
            done({ code: 1, stdout: '', stderr: 'the script stopped\n' })
          }, 20)
        })
      },
      alone: (...a) => ssh.alone(...a), exitShared: (h) => ssh.exitShared(h), refresh: (h) => ssh.refresh(h), close: (h) => ssh.close(h)
    }) })
    await w.setUp()
    w.machine(HOST)
    w.script({ join: { signMs: 600 } })
    const e = await fails(w.flows.move(HOST))
    expect(e.message).toBe(`Remote access couldn't be set up on ${HOST}, so Flow changed nothing. Try again.`)
    // The cancel came too late, the machine joined, and Flow took it off again and removed its remote access there.
    expect(w.ops()).toContain('join-cancel')
    expect(w.log().filter((l) => l.op === 'remove')).toMatchObject([{ host: HOST }])
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
    expect(w.machineState().left).toBe(1)
    expect((await w.ssh.run(HOST, 'echo back')).stdout).toBe('back\n')
    expect((await w.flows.state()).join).toBeNull()
  }, 40_000)

  it("changes nothing when Flow's own key can not be had: no line is even made", async () => {
    let broken = false
    await w.dispose()
    w = fakeLink('flk-', { flowKey: async () => {
      if (broken) throw new Error('ssh-keygen: command not found')
      return FLOW_KEY
    } })
    await w.setUp()
    w.machine(HOST)
    broken = true
    const e = await fails(w.flows.move(HOST))
    expect(e.message).toBe("Flow couldn't make its key on this Mac.")
    expect(w.ops().filter((o) => o === 'join-open')).toHaveLength(1)
    expect(w.ran()).toEqual([])
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
  }, 40_000)

  it('changes nothing when the machine can not download the program', async () => {
    writeFileSync(join(w.dir, 'fake', 'curl-fails'), '')
    const e = await fails(w.flows.move(HOST))
    expect(e.message).toBe(`Remote access couldn't be set up on ${HOST}, so Flow changed nothing. Try again.`)
    expect(e.details).toBe('curl: (22) The requested URL returned error: 404')
    expect(w.ran()).toEqual(['curl'])
    expect(w.ops()).toContain('join-cancel')
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
  }, 40_000)

  it('says why when the machine can not be reached at all', async () => {
    writeFileSync(join(w.sshState, `down-${HOST}`), '')
    const e = await fails(w.flows.move(HOST))
    expect(e.message).toBe(`${HOST} is on but isn't letting Flow in. Check that remote login is turned on there.`)
    expect(w.ops().filter((o) => o === 'join-open')).toHaveLength(1)
  }, 40_000)

  it('stops when the person cancels, and leaves the machine as it was', async () => {
    // The machine shows other words, so the move waits; the person cancels meanwhile.
    await w.dispose()
    w = fakeLink('flk-', { times: { ...QUICK, phrase: 15_000 } })
    await w.setUp()
    w.machine(HOST)
    w.script({ join: { joinerPhrase: 'wrong words are shown here' } })
    const moving = fails(w.flows.move(HOST))
    await until(() => w.ran().includes('join'))
    // Meanwhile nothing else may open a join.
    expect((await fails(w.flows.addMachine())).message).toBe(`Flow is moving ${HOST} onto remote access. Wait for that to end, then try again.`)
    expect((await fails(w.flows.setupRelay('203.0.113.5'))).message).toBe(`Flow is moving ${HOST} onto remote access. Wait for that to end, then try again.`)
    expect((await fails(w.flows.confirm())).message).toBe(`Flow is moving ${HOST} onto remote access. Wait for that to end, then try again.`)
    await w.flows.cancel()
    expect((await moving).message).toBe(`Cancelled. ${HOST} is as it was.`)
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
    expect(w.log().filter((l) => l.op === 'join-confirm')).toHaveLength(1)
  }, 40_000)

  it('refuses a machine that is already reached through remote access, one that is the relay, and what is not a host', async () => {
    expect((await fails(w.flows.move(RELAY))).message).toBe(`${RELAY} is already reached through remote access.`)
    expect((await fails(w.flows.move('-oProxyCommand=id'))).message).toBe('That is not a machine Flow knows.')
    expect((await fails(w.flows.move(42))).message).toBe('That is not a machine Flow knows.')
    expect(w.ops().filter((o) => o === 'join-open')).toHaveLength(1)
    expect(w.calls()).toEqual([])
  })

  it('refuses while the person is adding another machine', async () => {
    await w.flows.addMachine()
    expect((await fails(w.flows.move(HOST))).message).toBe('Finish or cancel adding the other machine first.')
    expect((await w.flows.state()).join?.state).toBe('waiting')
  })

  it('connects to nothing when the list can not be read', async () => {
    writeFileSync(join(w.dir, 'hosts.json'), '{"v":1,"hosts":')
    const e = await fails(w.flows.move(HOST))
    expect(e.message).toBe(`Flow can't read its remote access list, so it won't connect to ${HOST}. Restart Flow to write the list again.`)
    expect(w.calls()).toEqual([])
  })
})

describe('forgetting a machine', () => {
  beforeEach(() => w.setUp([HOST]))

  it('takes the host keys ssh remembered for the machine and for the relay with them, and no other', async () => {
    await w.dispose()
    const folder = mkdtempSync(join(tmpdir(), 'flk-known-'))
    try {
      const known = join(folder, 'known_hosts')
      w = fakeLink('flk-', { knownHosts: known })
      await w.setUp([HOST])
      execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'a test key', '-f', join(folder, 'key')])
      const key = readFileSync(join(folder, 'key.pub'), 'utf8').trim().split(' ').slice(0, 2).join(' ')
      const id = (host: string) => (w.hosts()![host] as { id: string }).id
      const [box, relay] = [id(HOST), id(RELAY)]
      const names = () => readFileSync(known, 'utf8').split('\n').filter(Boolean).map((l) => l.split(' ')[0])
      writeFileSync(known, [`flow-${box} ${key}`, `build-box ${key}`, `flow-${relay} ${key}`, `flow-${'ab'.repeat(32)} ${key}`, ''].join('\n'))
      await w.flows.forget(HOST, async () => {})
      expect(names()).toEqual(['build-box', `flow-${relay}`, `flow-${'ab'.repeat(32)}`])
      await w.flows.removeRelay()
      expect(names()).toEqual(['build-box', `flow-${'ab'.repeat(32)}`])
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it("removes its own remote access, forgets it as any machine, then takes it off remote access's list", async () => {
    const order: string[] = []
    await w.flows.forget(HOST, async () => void order.push(`plain after ${w.ran().filter((c) => c === 'leave').length} leave, ${w.ops().filter((o) => o === 'remove').length} remove`))
    // Never on Flow's list while it is off remote access: it would be dialled by its name alone.
    expect(order).toEqual(['plain after 1 leave, 0 remove'])
    expect(w.ops().filter((o) => o === 'remove')).toHaveLength(1)
    expect(w.log().filter((l) => l.cmd === 'leave')).toMatchObject([{ sudo: '1' }])
    expect(w.machineState().left).toBe(1)
    expect(w.log().filter((l) => l.op === 'remove')).toMatchObject([{ host: HOST, left: true }])
    // The machine was told before it was taken off the list.
    const log = w.log()
    expect(log.findIndex((l) => l.cmd === 'leave')).toBeLessThan(log.findIndex((l) => l.op === 'remove'))
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
    expect(linkArgs(HOST)).toEqual([])
    const v = await w.flows.state()
    expect(v.hosts.map((h) => h.host)).toEqual([RELAY])
    expect(v.pending).toEqual([])
    expect(v.work).toEqual({ kind: 'remove', host: HOST, words: `${HOST} is removed.`, error: null, detail: null, done: true })
    expect(w.ssh.status(HOST)).toBeNull()
    plainViews(w.views)
  }, 30_000)

  it('a machine that removed its own remote access has heard: nobody waits for it or says it has not', async () => {
    // As it is for real: the removal cuts the session it was asked over, which then never ends, and the program can
    // no longer reach the machine. That is the removal, not a machine that is off.
    await w.dispose()
    w = fakeLink('flk-', { times: { ...QUICK, leave: 20_000, left: 300 } })
    await w.setUp([HOST])
    w.script({ leave: { cut: true }, hosts: { [HOST]: { unreachable: true } } })
    const began = Date.now()
    await w.flows.forget(HOST, async () => {})
    expect(Date.now() - began).toBeLessThan(10_000)
    expect(w.machineState().left).toBe(1)
    expect(w.log().filter((l) => l.op === 'remove')).toMatchObject([{ host: HOST, left: true }])
    const v = await w.flows.state()
    expect(v.pending).toEqual([])
    expect(v.work).toEqual({ kind: 'remove', host: HOST, words: `${HOST} is removed.`, error: null, detail: null, done: true })
  }, 30_000)

  it('still removes a machine that can not be reached, and says it has not heard', async () => {
    w.script({ hosts: { [HOST]: { unreachable: true, state: 'unreachable', pipe: { code: 'machine-unreachable', error: 'no answer from the machine' } } } })
    let plain = 0
    await w.flows.forget(HOST, async () => void plain++)
    expect(plain).toBe(1)
    expect(w.machineState().left).toBe(0)
    expect(w.log().find((l) => l.op === 'remove')).not.toHaveProperty('left')
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
    const v = await w.flows.state()
    expect(v.hosts.map((h) => h.host)).toEqual([RELAY])
    expect(v.pending).toEqual([HOST])
    expect(v.work).toMatchObject({ kind: 'remove', host: HOST, done: true, error: null, words: `${HOST} is removed. It could not be reached, so it has not heard yet.` })
    // The program tells it when it answers again: from then on nobody is told that it has not heard.
    w.script({ heard: [HOST] })
    expect((await w.flows.refresh()).pending).toEqual([])
  }, 30_000)

  it('does not wait longer than its limit for a machine that hangs', async () => {
    await w.dispose()
    w = fakeLink('flk-', { times: { ...QUICK, leave: 700 } })
    await w.setUp([HOST])
    // The machine takes the connection and then says nothing.
    writeFileSync(join(w.sshState, `env-${HOST}`), `HOME=${w.home}\nPATH=${join(w.root, 'slowbin')}:${process.env.PATH}\nFAKE_LINK_DIR=${w.dir}\n`)
    mkdirSync(join(w.root, 'slowbin'))
    writeFileSync(join(w.root, 'slowbin', 'sudo'), '#!/bin/sh\nsleep 20\n', { mode: 0o755 })
    const started = Date.now()
    await w.flows.forget(HOST, async () => {})
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
  }, 30_000)

  it('keeps the machine when the program refuses to take it off the list', async () => {
    w.script({ remove: { fail: 'the relay did not take the new list' } })
    let plain = 0
    const e = await fails(w.flows.forget(HOST, async () => void plain++))
    expect(e.message).toBe("Remote access couldn't do that. Try again.")
    expect(e.details).toBe('the relay did not take the new list')
    // It is off Flow's own list by then, and still on remote access, where Forget is offered again.
    expect(plain).toBe(1)
    expect(Object.keys(w.hosts()!)).toEqual([RELAY, HOST])
    expect((await w.flows.state()).work).toMatchObject({ kind: 'remove', done: true, error: e.message, detail: e.details })
  }, 30_000)

  it('forgets a machine Flow never set up itself, and fails on anything else the plain forget says', async () => {
    // The engine's words for a machine that is not on Flow's own list, as the app gets them.
    await w.flows.forget(HOST, async () => {
      throw new Error(apiError(404, JSON.stringify({ error: `${HOST} is not on the list` })))
    })
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
    expect((await w.flows.state()).work).toMatchObject({ done: true, error: null })
  }, 30_000)

  it('another 404 from the plain forget is said, not taken for a machine Flow never set up', async () => {
    const e = await fails(w.flows.forget(HOST, async () => {
      throw new Error(apiError(404, JSON.stringify({ error: 'no such endpoint' })))
    }))
    expect(e.message).toBe('This copy of Flow is too old for that. Update Flow, then try again.')
    expect(Object.keys(w.hosts()!)).toEqual([RELAY, HOST])
  }, 30_000)

  it('keeps a machine on remote access while it is still on the list of machines, and forgets it when asked again', async () => {
    // Still on Flow's list and no longer on remote access, it would be dialled by its name alone.
    const e = await fails(w.flows.forget(HOST, async () => {
      throw new Error("Flow's list of machines could not be written.")
    }))
    expect(e.message).toBe("Flow's list of machines could not be written.")
    expect(Object.keys(w.hosts()!)).toEqual([RELAY, HOST])
    expect(linkArgs(HOST).some(proxied)).toBe(true)
    expect(w.ops()).not.toContain('remove')
    // Its own remote access is gone by then. Asked again, that is still known: it is not waited for.
    expect(w.ran().filter((c) => c === 'leave')).toHaveLength(1)
    w.script({ pipe: { code: 'machine-unreachable', words: 'the machine does not answer' } })
    let plain = 0
    await w.flows.forget(HOST, async () => void plain++)
    expect(plain).toBe(1)
    expect(w.log().filter((l) => l.op === 'remove')).toMatchObject([{ host: HOST, left: true }])
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
    expect((await w.flows.state()).work).toMatchObject({ done: true, error: null, words: `${HOST} is removed.` })
  }, 30_000)

  it('leaves a machine that is not reached through remote access to the plain forget', async () => {
    const before = w.log().length
    let plain = 0
    await w.flows.forget('tester@other-box', async () => void plain++)
    await w.flows.forget('not a host', async () => void plain++)
    await w.flows.forget(undefined, async () => void plain++)
    expect(plain).toBe(3)
    expect(w.log().length).toBe(before)
    expect(w.calls()).toEqual([])
    expect((await w.flows.state()).work).toBeNull()
  })

  it('says so at once in a copy of the app that has no remote access in it', async () => {
    w.allow(false)
    let plain = 0
    const started = Date.now()
    const e = await fails(w.flows.forget(HOST, async () => void plain++))
    expect(e.message).toBe('This copy of Flow has no remote access in it.')
    expect(Date.now() - started).toBeLessThan(3000)
    expect(plain).toBe(0)
    expect(Object.keys(w.hosts()!)).toEqual([RELAY, HOST])
  })

  it('does not forget the relay as a machine', async () => {
    let plain = 0
    const e = await fails(w.flows.forget(RELAY, async () => void plain++))
    expect(e.message).toBe(`${RELAY} is the relay. Remove remote access to take it away.`)
    expect(plain).toBe(0)
    expect(w.ops()).not.toContain('remove')
  })

  it('forgets nothing while the list can not be read', async () => {
    writeFileSync(join(w.dir, 'hosts.json'), 'not the list')
    let plain = 0
    const e = await fails(w.flows.forget(HOST, async () => void plain++))
    expect(e.message).toBe(`Flow can't read its remote access list, so it won't connect to ${HOST}. Restart Flow to write the list again.`)
    expect(plain).toBe(0)
    expect(w.calls()).toEqual([])
  })
})

describe('removing remote access', () => {
  it('is refused while machines are reached through it', async () => {
    await w.setUp([HOST])
    const e = await fails(w.flows.removeRelay())
    expect(e.message).toBe('Machines are still reached through remote access. Forget them first.')
    expect(w.ops()).not.toContain('relay-forget')
    expect(w.supervisor.run.state).toBe('running')
    expect((await w.flows.state()).work).toMatchObject({ kind: 'remove-relay', done: true, error: e.message })
  })

  it("removes the server's part, forgets the relay, stops the program, and keeps this computer's keys", async () => {
    const forgotten: string[] = []
    await w.dispose()
    w = fakeLink('flk-', { forgetMachine: async (host) => void forgotten.push(host) })
    await w.setUp()
    await w.flows.removeRelay()
    expect(w.log().filter((l) => l.cmd === 'leave')).toHaveLength(1)
    // The server's own part is gone, and the relay with it: the program is not to tell it or wait for it.
    expect(w.log().filter((l) => l.op === 'relay-forget')).toMatchObject([{ left: true }])
    expect(forgotten).toEqual([RELAY])
    expect(w.supervisor.run.state).toBe('stopped')
    expect(w.hosts()).toEqual({})
    expect(linkArgs(RELAY)).toEqual([])
    expect(JSON.parse(readFileSync(join(w.dir, 'config.json'), 'utf8'))).toMatchObject({ relay: null })
    expect(existsSync(join(w.dir, 'device.key'))).toBe(true)
    expect(existsSync(join(w.dir, 'link.sock'))).toBe(false)
    const v = await w.flows.state()
    expect(v).toMatchObject({ available: true, setUp: false, running: false, problem: null, relay: null, hosts: [], pending: [], join: null })
    expect(v.work).toEqual({ kind: 'remove-relay', host: '', words: 'Remote access is removed.', error: null, detail: null, done: true })
    // It stays off, and can be set up again.
    const starts = w.starts()
    w.supervisor.ensure()
    await sleep(300)
    expect(w.starts()).toBe(starts)
    const { line } = await w.flows.setupRelay('203.0.113.5')
    expect(line).toMatch(/^ printf '%s\\n' 'FLOW1-[A-Za-z0-9_-]+' \| sh -c '/)
    expect(w.log().filter((l) => l.who === 'init')).toHaveLength(1)
  }, 30_000)

  it("keeps the relay while the server is still on Flow's list of machines", async () => {
    let fail: string | null = "Flow's list of machines could not be written."
    await w.dispose()
    w = fakeLink('flk-', { forgetMachine: async (host) => {
      if (fail) throw new Error(fail)
      throw new Error(apiError(404, JSON.stringify({ error: `${host} is not on the list` })))
    } })
    await w.setUp()
    const e = await fails(w.flows.removeRelay())
    expect(e.message).toBe("Flow's list of machines could not be written.")
    // Still on the list and no longer on remote access, the server would be dialled by its name alone.
    expect(w.ops()).not.toContain('relay-forget')
    expect(Object.keys(w.hosts()!)).toEqual([RELAY])
    expect(w.supervisor.run.state).toBe('running')
    // A server that is not on the list (any more) is no failure.
    fail = null
    await w.flows.removeRelay()
    expect(w.ops()).toContain('relay-forget')
    expect(w.hosts()).toEqual({})
  }, 30_000)

  it('says so when the program still has machines on its list', async () => {
    await w.setUp()
    w.script({ answers: { 'relay-forget': `${JSON.stringify({ ok: false, code: 'machines-left', error: 'machines are still on the list' })}\n` } })
    const e = await fails(w.flows.removeRelay())
    expect(e.message).toBe('Machines are still reached through remote access. Forget them first.')
    expect(e.details).toBe('machines are still on the list')
    expect(w.supervisor.run.state).toBe('running')
  }, 30_000)

  it('still removes it when the server can not be reached', async () => {
    await w.setUp()
    w.script({ hosts: { [RELAY]: { pipe: { code: 'relay-unreachable', error: 'no answer from the relay' } } } })
    await w.flows.removeRelay()
    expect(w.machineState().left).toBe(0)
    // Its own part may still be there: the program is left to tell it, and is given the time that takes.
    const asked = w.log().filter((l) => l.op === 'relay-forget')
    expect(asked).toHaveLength(1)
    expect('left' in asked[0]).toBe(false)
    expect(w.hosts()).toEqual({})
    expect((await w.flows.state()).setUp).toBe(false)
  }, 30_000)
})

describe("keeping a machine's own remote access on this app's version", () => {
  const old = (more: Record<string, unknown> = {}) => ({ hosts: { [HOST]: { version: '0.0.9' } }, update: { host: HOST, version: '0.1.0' }, ...more })
  beforeEach(() => w.setUp([HOST]))

  it('updates a machine whose version is older, confirms it once it answers again, and does so once', async () => {
    w.script(old())
    expect((await w.flows.state()).hosts.find((h) => h.host === HOST)?.version).toBe('0.0.9')
    await updates()
    const apply = w.log().find((l) => l.cmd === 'update-apply')!
    expect(apply.url).toMatch(/^https:\/\/example\.com\/acme\/flow\/releases\/download\/v1\.2\.3\/flow-link-linux-(x86_64|aarch64)$/)
    expect(apply).toMatchObject({ sha256: w.assets.files['flow-link-linux-x86_64'].sha256, what: 'link', sudo: '1' })
    expect(w.ran()).toEqual(['update-apply', 'update-confirm'])
    // The confirmation ran on a connection of its own, through the pipe.
    expect(w.calls().some((c) => proxied(c) && c.includes('ControlPath=none') && c.includes('update-confirm'))).toBe(true)
    const v = await w.flows.state()
    expect(v.hosts.find((h) => h.host === HOST)).toMatchObject({ version: '0.1.0', update: { state: 'done', words: `Remote access on ${HOST} is up to date.` } })
    expect(v.work).toEqual({ kind: 'update', host: HOST, words: `Remote access on ${HOST} is up to date.`, error: null, detail: null, done: true })
    expect(w.views.some((s) => s.hosts.some((h) => h.update?.state === 'updating'))).toBe(true)
    plainViews(w.views)
    expect(w.flows.updateDue()).toBeNull()
    expect(w.ran()).toEqual(['update-apply', 'update-confirm'])
  }, 30_000)

  it('does it by itself while the app watches', async () => {
    w.script(old())
    w.flows.watch()
    await w.when((v) => v.hosts.some((h) => h.host === HOST && h.update?.state === 'done'), 20_000)
    expect(w.ran()).toEqual(['update-apply', 'update-confirm'])
  }, 30_000)

  it('says the machine went back to the version it had when it does not come back', async () => {
    w.script(old({ update: { host: HOST, comesBack: false } }))
    await w.flows.state()
    await updates()
    expect(w.ran()).toEqual(['update-apply'])
    const v = await w.flows.state()
    const words = `${HOST} didn't come back after its remote access was updated, so it went back to the version it had.`
    expect(v.hosts.find((h) => h.host === HOST)?.update).toEqual({ state: 'undone', words })
    expect(v.work).toMatchObject({ kind: 'update', host: HOST, done: true, error: words })
    plainViews(w.views)
    expect(w.flows.updateDue()).toBeNull()
  }, 30_000)

  it('says so when Flow can not act as an administrator there, and changes nothing', async () => {
    w.script(old())
    w.sudoAsks(true)
    await w.flows.state()
    await updates()
    expect(w.ran()).toEqual([])
    const v = await w.flows.state()
    const words = `Flow can't update remote access on ${HOST}: your account there needs a password for sudo.`
    expect(v.hosts.find((h) => h.host === HOST)?.update).toEqual({ state: 'no-admin', words })
    expect(v.work).toMatchObject({ kind: 'update', done: true, error: words })
  }, 30_000)

  it('says nothing changed when the machine refuses the update', async () => {
    w.script(old({ update: { host: HOST, fail: 'the download does not match its checksum' } }))
    await w.flows.state()
    await updates()
    expect(w.ran()).toEqual(['update-apply'])
    const v = await w.flows.state()
    expect(v.hosts.find((h) => h.host === HOST)?.update).toEqual({ state: 'failed', words: `Flow couldn't update remote access on ${HOST}. Nothing changed there.` })
    expect(v.work).toMatchObject({ done: true, error: `Flow couldn't update remote access on ${HOST}. Nothing changed there.`, detail: 'flow-link: the download does not match its checksum' })
  }, 30_000)

  it('says an update did not go through only while the machine is still behind: on this version since, however it got there, it says so no more', async () => {
    const failed = `Flow couldn't update remote access on ${HOST}. Nothing changed there.`
    const update = async () => (await w.flows.state()).hosts.find((h) => h.host === HOST)?.update ?? null
    w.script(old({ update: { host: HOST, fail: 'the download does not match its checksum' } }))
    await w.flows.state()
    await updates()
    // Still behind, and looked at again: it stands.
    expect(await update()).toEqual({ state: 'failed', words: failed })
    // Not reachable for a while: nothing is known of its version now, and it stands.
    w.script({ hosts: { [HOST]: { version: '0.1.0', state: 'unreachable' } } })
    expect(await update()).toEqual({ state: 'failed', words: failed })
    // Another computer's Flow updated it since (this one tries once in a run): it is on this version.
    w.script({ hosts: { [HOST]: { version: '0.1.0' } } })
    expect(await update()).toBeNull()
    expect(linkLine(await w.flows.state(), HOST)).toMatchObject({ tone: 'quiet' })
    // Behind again later is not that update's doing: nothing of it comes back.
    w.script({ hosts: { [HOST]: { version: '0.0.9' } } })
    expect(await update()).toBeNull()
    expect(w.ran()).toEqual(['update-apply'])
  }, 30_000)

  it('leaves alone a machine someone is working on, one that is not connected, and one that is current or newer', async () => {
    let busy = true
    await w.dispose()
    w = fakeLink('flk-', { busy: (host) => busy && host === HOST })
    await w.setUp([HOST])
    w.script(old())
    await w.flows.state()
    // The relay server is looked at, and is current; the machine someone works on is not touched.
    await updates()
    expect(w.flows.updateDue()).toBeNull()
    w.script({ hosts: { [HOST]: { version: '0.0.9', state: 'unreachable' } } })
    busy = false
    await w.flows.state()
    expect(w.flows.updateDue()).toBeNull()
    w.script({ hosts: { [HOST]: { version: '0.1.0' } } })
    await w.flows.state()
    expect(w.flows.updateDue()).toBeNull()
    w.script({ hosts: { [HOST]: { version: '0.2.0' } } })
    await w.flows.state()
    expect(w.flows.updateDue()).toBeNull()
    w.script({ hosts: { [HOST]: { version: null } } })
    await w.flows.state()
    expect(w.flows.updateDue()).toBeNull()
    expect(w.ran()).toEqual([])
    expect((await w.flows.state()).work).toBeNull()
    // Once nobody works on it, it is updated.
    w.script(old())
    await w.flows.state()
    await updates()
    expect(w.ran()).toEqual(['update-apply', 'update-confirm'])
  }, 30_000)

  it("updates the relay server's own program when it is older, with its own download", async () => {
    // The machine is current; only the server's program is behind, as the program's status says.
    w.script({ hosts: { [RELAY]: { relayVersion: '1.6.2' } } })
    expect((await w.flows.state()).hosts.find((h) => h.host === RELAY)).toMatchObject({ version: '0.1.0', relayVersion: '1.6.2' })
    await updates()
    const applied = w.log().filter((l) => l.cmd === 'update-apply')
    expect(applied).toHaveLength(1)
    expect(applied[0]).toMatchObject({ what: 'relay', sudo: '1' })
    expect(applied[0].url).toMatch(/^https:\/\/example\.com\/relay\/(x86_64|aarch64)\.tar\.gz$/)
    expect(applied[0].sha256).toMatch(/^(c{64}|d{64})$/)
    expect((await w.flows.state()).work).toMatchObject({ kind: 'update', host: RELAY, done: true, error: null })
    // Nothing was asked of the server to learn its version, and it says the new one now.
    expect(w.calls().some((c) => c.includes('--version'))).toBe(false)
    expect((await w.flows.state()).hosts.find((h) => h.host === RELAY)?.relayVersion).toBe('1.7.0')
  }, 30_000)

  it("updates both of the relay server's programs when both are older, its remote access first", async () => {
    w.script({ hosts: { [RELAY]: { version: '0.0.9', relayVersion: '1.6.2' } }, update: { host: RELAY, version: '0.1.0' } })
    await w.flows.state()
    await updates()
    expect(w.log().filter((l) => l.cmd === 'update-apply').map((l) => l.what)).toEqual(['link', 'relay'])
    expect(w.ran()).toEqual(['update-apply', 'update-confirm', 'update-apply', 'update-confirm'])
  }, 30_000)

  it('says nothing when the relay server is current, newer, or does not say its version', async () => {
    await w.flows.state()
    await updates()
    expect(w.ran()).toEqual([])
    for (const relayVersion of ['1.7.0', '1.8.0', null]) {
      w.script({ hosts: { [RELAY]: { relayVersion } } })
      await w.flows.state()
      expect(w.flows.updateDue()).toBeNull()
    }
    expect(w.calls()).toEqual([])
    const v = await w.flows.state()
    expect(v.work).toBeNull()
    expect(v.hosts.every((h) => h.update === null)).toBe(true)
  }, 30_000)
})

describe('asking every machine whether it answers', () => {
  const count = (op: string) => w.ops().filter((o) => o === op).length

  it('has the program ask them all, then gives the state', async () => {
    await w.setUp([HOST])
    const before = w.ops().length
    const v = await w.flows.check()
    expect(w.ops().slice(before)[0]).toBe('sync')
    expect(w.ops().slice(before)).toContain('status')
    expect(v.hosts.map((h) => h.host)).toEqual([RELAY, HOST])
  })

  it('shares one go between calls made at once, and still gives the state when the program can not ask them', async () => {
    await w.setUp([HOST])
    w.script({ delayMs: { sync: 300 } })
    const before = count('sync')
    const all = await Promise.all([w.flows.check(), w.flows.check(), w.flows.check()])
    expect(count('sync') - before).toBe(1)
    expect(all.every((v) => v.hosts.length === 2)).toBe(true)
    w.script({ answers: { sync: `${JSON.stringify({ ok: false, code: 'busy', error: 'a machine is being added' })}\n` } })
    expect((await w.flows.check()).hosts.map((h) => h.host)).toEqual([RELAY, HOST])
  })

  it('asks nothing of a program that is not running', async () => {
    expect(await w.flows.check()).toEqual({ ...LINK_OFF, available: true })
    expect(w.starts()).toBe(0)
    expect(existsSync(w.dir)).toBe(false)
  })

  it('does so by itself when the program starts and now and then while the app watches, without holding up the look', async () => {
    await w.dispose()
    w = fakeLink('flk-', { times: { ...QUICK, sync: 400 } })
    w.flows.watch()
    await w.setUp()
    await until(() => count('sync') >= 3)
    // One that takes long does not stop the state from being looked at.
    w.script({ delayMs: { sync: 4000 } })
    await sleep(500)
    const syncs = count('sync')
    const looks = count('status')
    await sleep(1000)
    expect(count('status') - looks).toBeGreaterThanOrEqual(2)
    expect(count('sync')).toBe(syncs)
  }, 30_000)

  it('does not do so by itself for an app that is not watching', async () => {
    await w.setUp([HOST])
    await sleep(600)
    expect(count('sync')).toBe(0)
  })
})

describe('the program stopping', () => {
  it('shows why while it is down, and comes back by itself', async () => {
    await w.setUp()
    w.flows.watch()
    w.script({ run: { failStarts: 3, stderr: 'the relay key is gone' } })
    await w.client.ask({ op: 'stop' })
    const down = await new Promise<LinkView>((got) => {
      const t = setInterval(() => {
        const v = w.views.find((s) => s.problem && s.problemDetail)
        if (v) (clearInterval(t), got(v))
      }, 20)
    })
    expect(down).toMatchObject({ setUp: true, running: false, problem: 'Remote access stopped on this Mac. Flow starts it again in a moment.', problemDetail: 'flow-link: the relay key is gone' })
    const back = await w.when((v) => v.running, 15_000)
    expect(back).toMatchObject({ setUp: true, problem: null, problemDetail: null, relay: { state: 'connected' } })
    // What it wrote reached Details, never the app's log.
    expect(w.logged.join('\n')).not.toContain('relay key')
    expect(w.logged.some((l) => /^Remote access's program ended \(exit \d+\) after \d+ s; starting it again in \d+ s \(try 1\)\.$/.test(l))).toBe(true)
  }, 30_000)
})
