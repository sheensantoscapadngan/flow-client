// Remote access, the pure part (src/shared/link.ts): the pasted line's exact text, the relay's address, names, the
// list of machines ssh goes through (hosts.json) and its fail-closed rule, the words for every code and state, and
// the state the window shows. Every name here is invented.
import { describe, expect, it } from 'vitest'
import { addError, reachProblem, sshProblem } from '../../src/shared/machines'
import { plainError } from '../../src/shared/errors'
import {
  codeSentence, hostFor, hostWords, JOIN_CODES, JOIN_STATES, joinCommand, joinScript, joinWords, LINK_CODES, LINK_OFF, linkArch, linkArgsFor, LinkListError, linkProblem,
  linkSentence, linkView, olderVersion, parseHosts, RELAY_STATES, relayAddress, relayDownload, reachKey, relayWords, sameView, saysPhrase, toAssets, toJoin, toStatus, validHost,
  validKey, validName, validTicket, validUser,
  type LinkAssets, type LinkStatus, type LinkView
} from '../../src/shared/link'

const X86 = 'a'.repeat(64)
const ARM = 'b'.repeat(64)
const assets: LinkAssets = {
  version: '0.1.0', base: 'https://example.com/acme/flow/releases/download/v1.2.3',
  files: { 'flow-link-linux-x86_64': { sha256: X86 }, 'flow-link-linux-aarch64': { sha256: ARM } },
  relay: { version: '1.7.0', x86_64: { url: 'https://example.com/relay-x86_64.tar.gz', sha256: 'c'.repeat(64) }, aarch64: { url: 'https://example.com/relay-aarch64.tar.gz', sha256: 'd'.repeat(64) } }
}
const TICKET = 'FLOW1-AbC_dEf-0123456789'

/** What a person must never read: the program's own words. */
const BANNED = /connector|iroh|ticket|token|proxycommand|flow-link|\b[0-9a-f]{16,}\b/i
/** A sentence a person reads: plain, ended, at most two sentences, each short. */
function plain(text: string) {
  expect(text).not.toMatch(BANNED)
  expect(text).toMatch(/[.?…]$/)
  const sentences = text.split(/(?<=[.?!])\s+/)
  expect(sentences.length).toBeLessThanOrEqual(2)
  for (const s of sentences) expect(s.split(/\s+/).length).toBeLessThanOrEqual(25)
}

describe('the pasted line', () => {
  const SCRIPT = `sh -c 'a=$(uname -m); case $a in x86_64) h=${X86};; aarch64|arm64) a=aarch64; h=${ARM};; ` +
    `*) echo "Flow needs a 64-bit Intel/AMD or ARM Linux machine"; exit 1;; esac; ` +
    `t=$(mktemp) && curl -fsSL https://example.com/acme/flow/releases/download/v1.2.3/flow-link-linux-$a -o "$t" && ` +
    `echo "$h  $t" | sha256sum -c - >/dev/null && chmod +x "$t" && { if [ "$(id -u)" = 0 ]; then "$t" join -; else sudo "$t" join -; fi; }; r=$?; rm -f "$t"; exit $r'`

  it('is exactly the one line the contract gives', () => {
    // It starts with a space: bash as most Linux systems ship it keeps such a line out of its history.
    expect(joinCommand(assets, TICKET)).toBe(` printf '%s\\n' '${TICKET}' | ${SCRIPT}`)
    expect(joinScript(assets)).toBe(SCRIPT)
  })

  it('names the ticket once, to the shell\'s own printf, and never to a program', () => {
    const line = joinCommand(assets, TICKET)
    expect(line.split(TICKET).length).toBe(2)
    expect(line.startsWith(` printf '%s\\n' '${TICKET}' | sh -c '`)).toBe(true)
    // The program reads it from its stdin: `join -`, as root or through sudo, and nothing else follows `join`.
    expect(line.match(/join [^;]*;/g)).toEqual(['join -;', 'join -;'])
    expect(joinScript(assets)).not.toContain('FLOW1-')
  })

  it('is one line: a printf of the ticket in single quotes, piped to a script wholly inside one pair of single quotes', () => {
    const line = joinCommand(assets, TICKET)
    expect(line).not.toMatch(/[\r\n]/)
    const script = joinScript(assets)
    expect(line.endsWith(` | ${script}`)).toBe(true)
    expect(script.startsWith("sh -c '")).toBe(true)
    expect(script.endsWith("'")).toBe(true)
    expect(script.slice(7, -1)).not.toContain("'")
  })

  it('reads its stdin nowhere before the program does: the download and the checksum take none of the ticket', () => {
    const script = joinScript(assets)
    const before = script.slice(0, script.indexOf('chmod +x'))
    // Only these programs run before `join -`, and the checksum reads the pipe it is given, not the script's stdin.
    expect(before.match(/\b(uname|mktemp|curl|sha256sum|echo|read|cat|head|ssh|sudo)\b/g)).toEqual(['uname', 'echo', 'mktemp', 'curl', 'echo', 'sha256sum'])
    expect(before).toContain('echo "$h  $t" | sha256sum -c -')
  })

  it('takes another address to download from, for tests, without its trailing slash', () => {
    expect(joinCommand(assets, TICKET, 'http://127.0.0.1:8123/files/')).toContain('curl -fsSL http://127.0.0.1:8123/files/flow-link-linux-$a -o')
  })

  it('runs the program as it is for root, and with sudo that never asks when Flow runs the script itself', () => {
    expect(joinScript(assets, null, 'sudo -n')).toContain(`chmod +x "$t" && { if [ "$(id -u)" = 0 ]; then "$t" join -; else sudo -n "$t" join -; fi; };`)
    expect(joinScript(assets, null, 'sudo -n')).toBe(SCRIPT.replace('else sudo "$t"', 'else sudo -n "$t"'))
    expect(joinCommand(assets, TICKET)).not.toContain('sudo -n')
  })

  it('names what a relay server downloads only when this copy has it for both processors', () => {
    expect(relayDownload(assets)).toEqual({ x86_64: { url: 'https://example.com/relay-x86_64.tar.gz', sha256: 'c'.repeat(64) }, aarch64: { url: 'https://example.com/relay-aarch64.tar.gz', sha256: 'd'.repeat(64) } })
    expect(relayDownload({ ...assets, relay: { version: '1.7.0', x86_64: assets.relay.x86_64 } })).toBeNull()
    expect(relayDownload({ ...assets, relay: {} })).toBeNull()
  })

  it.each([
    ['ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFlowStandInKeyForTheTestsOnly0000000000000000', true],
    ['ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFlowStandInKeyForTheTestsOnly0000000000000000 flow', true],
    ['ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFlowStandInKeyForTheTestsOnly0000000000000000 tester@example.com', true],
    ['ssh-rsa AAAAC3NzaC1lZDI1NTE5AAAAIFlowStandInKeyForTheTestsOnly0000000000000000 flow', false],
    ['ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFlowStandInKeyForTheTestsOnly0000000000000000 flow\nssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFlowStandInKeyForTheTestsOnly0000000000000000', false],
    ['command="id" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFlowStandInKeyForTheTestsOnly0000000000000000', false],
    ['ssh-ed25519 short', false], ['ssh-ed25519', false], ['', false], [null, false], [['ssh-ed25519 x'], false]
  ])('takes one ssh-ed25519 public key on one line as Flow\'s key: %j', (key, ok) => {
    expect(validKey(key)).toBe(ok)
  })

  it.each([
    ["FLOW1-abc'; rm -rf ~; '"], ['FLOW1-abc def'], ['FLOW1-abc$(id)'], ['FLOW1-abc`id`'], ['FLOW1-abc"x'], ['FLOW1-abc\nid'], ['FLOW1-abc;id'],
    ['FLOW1-abc|id'], ['FLOW1-abc&id'], ['FLOW1-abc\\'], ['FLOW1-'], ['flow1-abc'], ['FLOW2-abc'], [''], ['FLOW1-abc=='], [`FLOW1-${'a'.repeat(9000)}`]
  ])('refuses a ticket that is not FLOW1- and base64url: %j', (ticket) => {
    expect(validTicket(ticket)).toBe(false)
    expect(() => joinCommand(assets, ticket)).toThrow()
  })

  it.each([
    ["https://example.com/x'y"], ['https://example.com/x y'], ['https://example.com/$(id)'], ['https://example.com/x;id'], ['https://example.com/x&y'],
    ['ftp://example.com/x'], ['example.com/x'], ['https://example.com/x`id`'], ['https://example.com/x\nid'], ['https://example.com/x?a=b']
  ])('refuses an address that could not stand unquoted in the line: %j', (base) => {
    expect(() => joinCommand(assets, TICKET, base)).toThrow()
    expect(() => joinCommand({ ...assets, base }, TICKET)).toThrow()
  })

  it('takes http only as the tests\' address, never from the build', () => {
    expect(() => joinCommand({ ...assets, base: 'http://example.com/x' }, TICKET)).toThrow()
  })

  it('refuses checksums that are not SHA-256', () => {
    expect(() => joinCommand({ ...assets, files: { ...assets.files, 'flow-link-linux-x86_64': { sha256: 'abc' } } }, TICKET)).toThrow()
    expect(() => joinCommand({ ...assets, files: {} }, TICKET)).toThrow()
  })

  it('reads assets.json as the build writes it, and refuses one that is not', () => {
    const read = toAssets({ ...assets, base: `${assets.base}/`, extra: 1 })
    expect(read).toEqual(assets)
    expect(() => toAssets(null)).toThrow()
    expect(() => toAssets({ ...assets, base: 'http://example.com' })).toThrow()
    expect(() => toAssets({ ...assets, files: { 'flow-link-linux-x86_64': { sha256: X86 } } })).toThrow()
    expect(() => toAssets({ ...assets, version: 'one two' })).toThrow()
    // A relay download that is not https, or has no checksum, is left out rather than used.
    expect(toAssets({ ...assets, relay: { version: '1.7.0', x86_64: { url: 'http://example.com/r', sha256: 'c'.repeat(64) } } }).relay).toEqual({ version: '1.7.0' })
  })

  it('names a machine\'s processor as the release does', () => {
    expect(linkArch('x86_64\n')).toBe('x86_64')
    expect(linkArch('aarch64')).toBe('aarch64')
    expect(linkArch('arm64')).toBe('aarch64')
    expect(linkArch('armv7l')).toBeNull()
    expect(linkArch('x86_64; rm -rf /')).toBeNull()
  })
})

describe("the relay's address", () => {
  it('takes a public IPv4 address', () => {
    expect(relayAddress(' 203.0.113.5 ')).toEqual({ ok: true, address: '203.0.113.5' })
    expect(relayAddress('198.51.100.20')).toEqual({ ok: true, address: '198.51.100.20' })
    expect(relayAddress('192.0.2.10')).toEqual({ ok: true, address: '192.0.2.10' })
  })

  it.each([
    ['10.1.2.3', /private address/], ['172.16.0.9', /private address/], ['172.31.255.254', /private address/], ['192.168.1.20', /private address/],
    ['127.0.0.1', /this Mac itself/], ['127.8.8.8', /this Mac itself/], ['169.254.10.10', /gives itself/], ['0.0.0.0', /can be reached at/], ['0.1.2.3', /can be reached at/],
    ['224.0.0.1', /one server/], ['255.255.255.255', /one server/]
  ])('refuses %s with the reason', (address, reason) => {
    const r = relayAddress(address)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toMatch(reason)
      expect(r.reason).toContain(address)
      plain(r.reason)
    }
  })

  it.each([[''], ['example.com'], ['203.0.113'], ['203.0.113.5.6'], ['203.0.113.256'], ['203.0.113.05'], ['203.0.113.5:443'], ['2001:db8::1'], ['203.0.113.5 ; id'], [null], [42]])(
    'refuses %j, which is not an IPv4 address', (text) => {
      const r = relayAddress(text)
      expect(r).toEqual({ ok: false, reason: "Enter the relay server's public IPv4 address, like 203.0.113.5." })
    })

  it('lets a private address through for tests only, and still nothing that is not an address', () => {
    expect(relayAddress('127.0.0.1', true)).toEqual({ ok: true, address: '127.0.0.1' })
    expect(relayAddress('10.0.0.5', true)).toEqual({ ok: true, address: '10.0.0.5' })
    expect(relayAddress('10.0.0.999', true).ok).toBe(false)
  })
})

describe('names', () => {
  it('makes a host from the account and the suggested name', () => {
    expect(hostFor('tester', 'build-box')).toBe('tester@build-box')
    expect(hostFor('root', 'build-box-2')).toBe('root@build-box-2')
  })

  it.each([['', 'build-box'], ['tester', ''], ['-tester', 'build-box'], ['tester', 'Build-Box'], ['tester', 'build box'], ['tes ter', 'build-box'],
    ['tester', '-build'], ['tester', 'build-'], ['tester;id', 'build-box'], ['tester', 'build-box$(id)'], ['tester', 'a'.repeat(41)], ['tester@acme', 'build-box']])(
    'makes none from %j and %j', (user, name) => {
      expect(hostFor(user, name)).toBeNull()
    })

  it('checks a host, a name and an account by their rules', () => {
    expect(validHost('tester@build-box')).toBe(true)
    expect(validHost('-oProxyCommand=id')).toBe(false)
    expect(validHost('build box')).toBe(false)
    expect(validHost('build-box\n')).toBe(false)
    expect(validName('build-box')).toBe(true)
    expect(validName('b')).toBe(true)
    expect(validUser('tester_1')).toBe(true)
    expect(validUser('.hidden')).toBe(false)
  })
})

describe('hosts.json', () => {
  const pipe = '/home/tester/.local/state/flow/link/pipe/tester@build-box'
  const file = (hosts: unknown, v: unknown = 1) => JSON.stringify({ v, hosts })
  // Two machines' device ids, invented: 64 lower-case hex digits each.
  const id = 'ab'.repeat(32)
  const other = 'cd'.repeat(32)

  it('gives a machine in the list exactly its pipe and the name its host key is remembered under, and any other machine nothing', () => {
    const hosts = parseHosts(file({ 'tester@build-box': { id, kind: 'machine', pipe, later: true } }))
    expect(linkArgsFor(hosts, 'tester@build-box')).toEqual(['-o', `ProxyCommand=${pipe}`, '-o', `HostKeyAlias=flow-${id}`])
    expect(linkArgsFor(hosts, 'tester@other-box')).toEqual([])
    expect(linkArgsFor(hosts, 'build-box')).toEqual([])
    expect(linkArgsFor(null, 'tester@build-box')).toEqual([])
    // Every lower-case hex digit is taken.
    const all = '0123456789abcdef'.repeat(4)
    expect(linkArgsFor(parseHosts(file({ 'tester@build-box': { id: all, kind: 'machine', pipe } })), 'tester@build-box').slice(2)).toEqual(['-o', `HostKeyAlias=flow-${all}`])
  })

  it("remembers the host key for the device, not the name: a new machine under a forgotten one's name gets another alias", () => {
    const first = linkArgsFor(parseHosts(file({ 'tester@build-box': { id, kind: 'machine', pipe } })), 'tester@build-box')
    // The machine is forgotten, and another one joins under its name: the same host and pipe, another device.
    expect(linkArgsFor(parseHosts(file({})), 'tester@build-box')).toEqual([])
    const second = linkArgsFor(parseHosts(file({ 'tester@build-box': { id: other, kind: 'machine', pipe } })), 'tester@build-box')
    expect(first).toEqual(['-o', `ProxyCommand=${pipe}`, '-o', `HostKeyAlias=flow-${id}`])
    expect(second).toEqual(['-o', `ProxyCommand=${pipe}`, '-o', `HostKeyAlias=flow-${other}`])
    // Two machines side by side have an alias each.
    const both = parseHosts(file({ 'tester@build-box': { id, kind: 'machine', pipe }, 'tester@good-box': { id: other, kind: 'machine', pipe } }))
    expect(linkArgsFor(both, 'tester@build-box')[3]).not.toBe(linkArgsFor(both, 'tester@good-box')[3])
  })

  it.each([['not json'], ['[]'], ['null'], ['"text"'], [file({}, 2)], [file({}, '1')], [file({}, null)], [JSON.stringify({ hosts: {} })], [file([])], [file(null)], [file('x')],
    [JSON.stringify({ v: 1 })], ['']])('refuses a file that is not the list: %j', (text) => {
    expect(() => parseHosts(text)).toThrow(/^hosts\.json /)
  })

  it.each([
    ['relative', 'pipe/build-box'], ['a space', '/tmp/a dir/pipe'], ['a quote', "/tmp/it's/pipe"], ['a double quote', '/tmp/"x"/pipe'], ['a percent', '/tmp/%h/pipe'],
    ['a command', '/tmp/$(id)/pipe'], ['a newline', '/tmp/x\n/pipe'], ['a semicolon', '/tmp/x;id'], ['a bracket', '/tmp/pipe/tester@[2001:db8::1]'], ['a backslash', '/tmp/x\\y'],
    ['a tilde', '/tmp/~x'], ['a star', '/tmp/*'], ['too long', `/${'a'.repeat(1024)}`], ['empty', ''], ['only a slash', '/'], ['a number', 42], ['missing', undefined]
  ])('refuses a machine whose pipe has %s, and leaves the others as they are', (_what, bad) => {
    const hosts = parseHosts(file({ 'tester@build-box': { id, kind: 'machine', pipe: bad }, 'tester@good-box': { id: other, kind: 'machine', pipe } }))
    expect(() => linkArgsFor(hosts, 'tester@build-box')).toThrow(LinkListError)
    expect(linkArgsFor(hosts, 'tester@good-box')).toEqual(['-o', `ProxyCommand=${pipe}`, '-o', `HostKeyAlias=flow-${other}`])
    expect(linkArgsFor(hosts, 'tester@third-box')).toEqual([])
  })

  it.each([
    ['is missing', undefined], ['is null', null], ['is a number', 42], ['is a list', ['ab'.repeat(32)]], ['is empty', ''], ['is one digit short', 'a'.repeat(63)], ['is one digit long', 'a'.repeat(65)],
    ['is in upper-case hex', 'AB'.repeat(32)], ['has a letter that is not hex', 'g'.repeat(64)], ['is an option', 'x -oProxyCommand=id'],
    ['holds an option in its 64 characters', `-oProxyCommand=id ${'a'.repeat(64)}`.slice(0, 64)], ['has a space', `${'a'.repeat(32)} ${'a'.repeat(31)}`],
    ['ends with a line end', `${'ab'.repeat(32)}\n`], ['has a line end inside', `${'a'.repeat(32)}\n${'a'.repeat(31)}`], ['is made of digits outside ASCII', '\u0663'.repeat(64)]
  ])('refuses a machine whose device id %s: it is never dialled directly, and the others are as they are', (_what, bad) => {
    const hosts = parseHosts(file({ 'tester@build-box': { id: bad, kind: 'machine', pipe }, 'tester@good-box': { id: other, kind: 'machine', pipe } }))
    // Still on the list, with an entry that can't be used: refused, not treated as a machine to dial.
    expect(hosts.has('tester@build-box')).toBe(true)
    expect(hosts.get('tester@build-box')).toBeNull()
    let err: unknown
    try {
      linkArgsFor(hosts, 'tester@build-box')
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(LinkListError)
    // What was in the file is never repeated.
    if (typeof bad === 'string' && bad) expect(`${(err as LinkListError).message} ${(err as LinkListError).line}`).not.toContain(bad)
    expect(linkArgsFor(hosts, 'tester@good-box')).toEqual(['-o', `ProxyCommand=${pipe}`, '-o', `HostKeyAlias=flow-${other}`])
    expect(linkArgsFor(hosts, 'tester@third-box')).toEqual([])
  })

  it.each([[null], ['text'], [[]], [7]])('refuses a machine whose entry is %j', (entry) => {
    expect(() => linkArgsFor(parseHosts(file({ 'tester@build-box': entry })), 'tester@build-box')).toThrow(LinkListError)
  })

  it('is not fooled by names every object has', () => {
    const hosts = parseHosts(file({}))
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) expect(linkArgsFor(hosts, name)).toEqual([])
    const odd = parseHosts(`{"v":1,"hosts":{"__proto__":{"id":"${id}","pipe":"/tmp/pipe/x"}}}`)
    expect(linkArgsFor(odd, 'tester@build-box')).toEqual([])
  })

  it('says it in a plain sentence, with the line the error words read', () => {
    const e = new LinkListError('tester@build-box', 'hosts.json is not JSON')
    expect(e.message).toBe("Flow can't read its remote access list, so it won't connect to tester@build-box. Restart Flow to write the list again.")
    expect(e.line).toBe('flow-link: list-unreadable: hosts.json is not JSON')
    expect(e.code).toBe('list-unreadable')
    expect(reachProblem({ this: false, name: 'tester@build-box', host: 'tester@build-box', id: 'tester@build-box', error: e.line }))
      .toEqual({ line: e.message, details: 'hosts.json is not JSON' })
  })
})

describe('what went wrong, in plain words', () => {
  const SSH_AFTER = '\nkex_exchange_identification: Connection closed by remote host\nConnection closed by UNKNOWN port 65535'

  it('has a sentence for every code, with nothing of the program in it', () => {
    const seen = new Set<string>()
    for (const code of LINK_CODES) {
      const s = linkSentence(code, 'build-box')
      plain(s)
      seen.add(s)
    }
    expect(seen.size).toBe(LINK_CODES.length)
    expect(linkSentence('relay-unreachable', 'build-box')).toBe("Flow can't reach the relay. Check that its server is on.")
    expect(linkSentence('machine-unreachable', 'build-box')).toBe("Can't reach build-box through the relay. Is it on and connected to the internet?")
    expect(linkSentence('not-running', 'build-box')).toBe("Remote access isn't running on this Mac, so Flow can't reach build-box. Try again in a moment.")
  })

  it('finds the line ssh was given, before ssh\'s own lines', () => {
    expect(linkProblem(`flow-link: relay-unreachable: no answer from the relay${SSH_AFTER}`))
      .toEqual({ code: 'relay-unreachable', words: 'no answer from the relay', line: 'flow-link: relay-unreachable: no answer from the relay' })
    expect(linkProblem('Warning: Permanently added x\r\nflow-link: machine-refused: not on its list\r\nConnection closed')?.code).toBe('machine-refused')
    expect(linkProblem('flow-link: something-new: words')?.code).toBe('failed')
    expect(linkProblem('could not reach build-box over SSH: flow-link: relay-refused: wrong secret')?.code).toBe('relay-refused')
    expect(linkProblem('ssh: connect to host build-box port 22: Connection refused')).toBeNull()
    expect(linkProblem('myflow-link: failed: x')).toBeNull()
    expect(linkProblem('flow-link: Failed: x')).toBeNull()
    expect(linkProblem('')).toBeNull()
    expect(linkProblem(null)).toBeNull()
    expect(linkProblem(`flow-link: failed: ${'x'.repeat(500)}`)?.words.length).toBe(300)
  })

  it.each(LINK_CODES.map((c) => [c]))('says %s as its sentence wherever an ssh failure is worded', (code) => {
    const raw = `flow-link: ${code}: what the program said${SSH_AFTER}`
    const want = linkSentence(code, 'build-box')
    // The Machines page's row, and a connection that dropped.
    expect(reachProblem({ this: false, name: 'build-box', host: 'build-box', id: 'build-box', error: raw })).toEqual({ line: want, details: 'what the program said' })
    // Adding, setting up or updating a machine.
    expect(addError(`Couldn't reach build-box over SSH: flow-link: ${code}: what the program said`).line).toBe(want)
    expect(addError(`could not reach build-box over SSH: flow-link: ${code}: what the program said`).details).toBe('what the program said')
    // Anything else that failed on another machine.
    expect(sshProblem(`could not reach build-box over SSH: flow-link: ${code}: what the program said`)).toBe(want)
    expect(plainError(new Error(`could not reach build-box: flow-link: ${code}: what the program said`))).toBe(want)
    expect(sshProblem(`could not start flow home on build-box: flow-link: ${code}: what the program said`)).toBe(want)
  })

  it('still says what ssh said for a machine that is not on remote access', () => {
    expect(reachProblem({ this: false, name: 'build-box', host: 'build-box', id: 'build-box', error: 'ssh: connect to host build-box port 22: Connection refused' }).line)
      .toBe("build-box is on but isn't letting Flow in. Check that remote login is turned on there.")
    expect(sshProblem('ssh: Could not resolve hostname build-box: nodename nor servname provided, or not known')).toBe("Can't find build-box. Check its name or address.")
    expect(sshProblem('the worktree has uncommitted changes')).toBeNull()
  })

  it('has plain words for every state of the relay, a machine and a join', () => {
    for (const s of RELAY_STATES) expect(relayWords(s)).not.toMatch(BANNED)
    expect(relayWords('connected')).toBe('Connected')
    expect(relayWords('unreachable')).toBe("Flow can't reach the relay. Check that its server is on.")
    expect(hostWords('idle', 'build-box')).toBe('Ready')
    expect(hostWords('unreachable', 'build-box')).toBe("Can't reach build-box through the relay. Is it on and connected to the internet?")
    for (const s of JOIN_STATES) for (const mode of ['machine', 'relay'] as const) expect(joinWords(s, mode)).not.toMatch(BANNED)
    expect(joinWords('candidate', 'machine')).toBe('Is this yours?')
    // The server set up first is the relay, never a machine to work on: its question says which.
    expect(joinWords('candidate', 'relay')).toBe('Is this your relay server?')
    expect(joinWords('signing', 'relay')).toBe('Waiting for you to approve it on this Mac…')
    // A relay takes minutes to start the first time: that reads as progress.
    expect(joinWords('installing', 'relay')).toBe('Starting the relay on the server. This can take a few minutes…')
    expect(joinWords('installing', 'machine')).toBe('Setting up remote access on the machine…')
  })

  it('has a plain sentence for every code the program gives for a join or a refusal', () => {
    for (const code of JOIN_CODES) for (const mode of ['machine', 'relay'] as const) plain(codeSentence(code, mode)!)
    expect(codeSentence('sign-cancelled')).toBe("You didn't approve it, so nothing changed.")
    expect(codeSentence('sign-unavailable')).toBe("Flow couldn't ask for your approval on this Mac, so nothing changed.")
    expect(codeSentence('sign-failed')).toBe("The approval didn't go through, so nothing changed. Try again with a new line.")
    expect(codeSentence('machine-failed', 'machine')).toBe("Remote access couldn't be set up on the machine. Try again with a new line.")
    expect(codeSentence('machine-failed', 'relay')).toBe("Remote access couldn't be set up on the server. Try again with a new line.")
    expect(codeSentence('connection-lost', 'relay')).toBe('The connection to the server dropped before it finished. Try again with a new line.')
    expect(codeSentence('relay-down')).toBe("Flow can't reach the relay, so nothing was added. Check that its server is on.")
    expect(codeSentence('host-taken')).toBe('Another machine already has that name. Try again with a new line.')
    expect(codeSentence('busy')).toBe('Remote access is busy with another change. Try again in a moment.')
    expect(codeSentence('no-relay')).toBe('Set up remote access first.')
    expect(codeSentence('no-candidate')).toBe('No machine is waiting for your answer.')
    expect(codeSentence('too-late', 'machine')).toBe("It's too late to cancel. Flow is already adding the machine.")
    expect(codeSentence('machines-left')).toBe('Machines are still reached through remote access. Forget them first.')
    expect(codeSentence('something-new')).toBeNull()
    expect(codeSentence(null)).toBeNull()
  })

  it('says a cancelled approval as the person\'s own choice, not as a failure', () => {
    expect(joinWords('cancelled', 'machine', 'sign-cancelled')).toBe("You didn't approve it, so nothing changed.")
    expect(joinWords('cancelled', 'machine')).toBe('Cancelled.')
    expect(joinWords('failed', 'machine', 'sign-unavailable')).toBe("Flow couldn't ask for your approval on this Mac, so nothing changed.")
    expect(joinWords('failed', 'relay', 'connection-lost')).toBe('The connection to the server dropped before it finished. Try again with a new line.')
    // A code this app does not know keeps the state's own words.
    expect(joinWords('failed', 'relay', 'something-new')).toBe("Remote access couldn't be set up on the server. Try again with a new line.")
    expect(joinWords('failed', 'machine')).toBe("Remote access couldn't be set up on the machine. Try again with a new line.")
  })
})

describe('what the program answers', () => {
  const status = {
    ok: true, version: '0.1.0', id: 'f'.repeat(64), serial: 4, provider: 'enclave',
    relay: { url: 'https://203.0.113.5', state: 'connected', detail: null },
    hosts: [
      { host: 'tester@build-box', id: 'a'.repeat(64), kind: 'machine', state: 'connected', serial: 4, version: '0.1.0', error: null },
      { host: 'tester@old-box', id: 'b'.repeat(64), kind: 'machine', state: 'unreachable', serial: 3, version: null, error: 'no answer' },
      { host: 'root@relay-box', id: 'c'.repeat(64), kind: 'relay', state: 'idle', serial: null, version: '0.1.0', error: null, relay_version: '1.7.0' }
    ]
  }

  it('reads a status, and leaves out what is not one', () => {
    const s = toStatus(status)!
    expect(s.relay).toEqual({ url: 'https://203.0.113.5', state: 'connected', detail: null })
    expect(s.hosts.map((h) => h.host)).toEqual(['tester@build-box', 'tester@old-box', 'root@relay-box'])
    expect(s.provider).toBe('enclave')
    expect(toStatus({ ...status, relay: null })!.relay).toBeNull()
    expect(toStatus({ ...status, later: { anything: 1 } })).not.toBeNull()
    // The machines removed while they could not be told: names ssh could be given, and nothing else.
    expect(s.untold).toEqual([])
    expect(toStatus({ ...status, untold: ['tester@gone-box', '-oProxyCommand=id', 7, null] })!.untold).toEqual(['tester@gone-box'])
    expect(toStatus({ ...status, untold: 'tester@gone-box' })!.untold).toEqual([])
    for (const bad of [null, 'x', [], { ok: false }, { ...status, ok: 'yes' }, { ...status, serial: '4' }, { ...status, hosts: null }, { ...status, version: 7 },
      { ...status, relay: { url: 'https://203.0.113.5', state: 'dancing' } }, { ...status, relay: 'https://203.0.113.5' }]) expect(toStatus(bad)).toBeNull()
    // A host ssh could not be given, or of a kind this app does not know, is not shown.
    const odd = toStatus({ ...status, hosts: [{ ...status.hosts[0], host: '-oProxyCommand=id' }, { ...status.hosts[0], kind: 'printer' }, { ...status.hosts[0], state: 'dancing' }, 'x'] })!
    expect(odd.hosts).toEqual([{ ...status.hosts[0], state: 'unreachable', relayVersion: null }])
  })

  it("reads the version of the relay's own program from the relay server's row only", () => {
    const s = toStatus({ ...status, hosts: [{ ...status.hosts[0], relay_version: '9.9.9' }, status.hosts[2], { ...status.hosts[2], host: 'root@other-box', relay_version: 7 }] })!
    expect(s.hosts.map((h) => [h.host, h.relayVersion])).toEqual([['tester@build-box', null], ['root@relay-box', '1.7.0'], ['root@other-box', null]])
  })

  it('reads a join, and takes a candidate only with its five words and a name Flow can use', () => {
    const candidate = { hostname: 'build-box', os: 'Ubuntu 24.04', arch: 'x86_64', user: 'tester', phrase: 'apple brave candy delta eagle', name: 'build-box' }
    expect(toJoin({ ok: true, state: 'candidate', candidate })).toEqual({ state: 'candidate', candidate: { ...candidate, version: null }, host: null, error: null, code: null, expires: null })
    // What the machine says about itself is shown beside the question: nothing in it that could make it read as
    // another machine (text turned around, a character that takes no room, a line break).
    const dressed = toJoin({ ok: true, state: 'candidate', candidate: { ...candidate, hostname: 'xob-dliub\u202e\u200b', os: 'Ubuntu\n24.04\u2066', arch: 'x86\u200d_64', version: '0.1.0\u0007' } })!
    expect(dressed.candidate).toEqual({ ...candidate, hostname: 'xob-dliub', os: 'Ubuntu24.04', arch: 'x86_64', version: '0.1.0' })
    // The machine's id comes with it and is not kept: nothing may show it. Its version is.
    const kept = toJoin({ ok: true, state: 'candidate', expires: 1_900_000_000, candidate: { ...candidate, id: 'e'.repeat(64), version: '0.1.0' } })!
    expect(kept).toEqual({ state: 'candidate', candidate: { ...candidate, version: '0.1.0' }, host: null, error: null, code: null, expires: 1_900_000_000 })
    expect(JSON.stringify(kept)).not.toContain('e'.repeat(64))
    expect(toJoin({ ok: true, state: 'joined', candidate, host: 'tester@build-box' })?.host).toBe('tester@build-box')
    expect(toJoin({ ok: true, state: 'failed', error: 'declined' })).toEqual({ state: 'failed', candidate: null, host: null, error: 'declined', code: null, expires: null })
    expect(toJoin({ ok: true, state: 'cancelled', code: 'sign-cancelled' })).toMatchObject({ state: 'cancelled', code: 'sign-cancelled' })
    for (const code of ['Sign Cancelled', 7, '', 'x'.repeat(60), '<b>']) expect(toJoin({ ok: true, state: 'failed', code })?.code).toBeNull()
    for (const expires of ['soon', -1, 0, Infinity, null]) expect(toJoin({ ok: true, state: 'waiting', expires })?.expires).toBeNull()
    expect(toJoin({ ok: true, state: 'none' })?.state).toBe('none')
    for (const bad of [null, { ok: false }, { ok: true }, { ok: true, state: 'dancing' }]) expect(toJoin(bad)).toBeNull()
    for (const c of [{ ...candidate, phrase: 'apple brave candy delta' }, { ...candidate, phrase: 'apple brave candy delta eagle fox' }, { ...candidate, phrase: 'Apple brave candy delta eagle' }, { ...candidate, phrase: 'apple brave candy delta eagle; id' },
      { ...candidate, name: 'Build Box' }, { ...candidate, user: 'tes ter' }, { ...candidate, name: undefined }]) {
      expect(toJoin({ ok: true, state: 'candidate', candidate: c })?.candidate).toBeNull()
    }
    // What a machine says of itself is text to show: its control characters are taken out, and it is cut to a line.
    const shown = toJoin({ ok: true, state: 'candidate', candidate: { ...candidate, hostname: `build\u0007-box\n${'x'.repeat(200)}`, os: '\u001b[31mred' } })!.candidate!
    expect(shown.hostname.length).toBe(80)
    expect(shown.hostname).not.toMatch(/[\u0000-\u001f]/)
    expect(shown.os).toBe('[31mred')
    expect(toJoin({ ok: true, state: 'joined', host: '-oProxyCommand=id' })?.host).toBeNull()
  })

  it('compares versions by their numbers', () => {
    expect(olderVersion('0.1.0', '0.2.0')).toBe(true)
    expect(olderVersion('0.9.0', '0.10.0')).toBe(true)
    expect(olderVersion('0.2.0', '0.2.0')).toBe(false)
    expect(olderVersion('0.3.0', '0.2.0')).toBe(false)
    expect(olderVersion('1.0', '1.0.1')).toBe(true)
    expect(olderVersion('something', '0.2.0')).toBe(true)
    expect(olderVersion('something', 'something')).toBe(false)
  })

  it('finds the five words in what a machine printed only as words of their own', () => {
    const phrase = 'apple brave candy delta eagle'
    expect(saysPhrase(`Check that they are the same:\n\n    ${phrase}\n\n`, phrase)).toBe(true)
    expect(saysPhrase(`words: ${phrase}.`, phrase)).toBe(true)
    expect(saysPhrase('apple brave candy delta eagles', phrase)).toBe(false)
    expect(saysPhrase('pineapple brave candy delta eagle', phrase)).toBe(false)
    expect(saysPhrase('apple brave\ncandy delta eagle', phrase)).toBe(false)
    expect(saysPhrase('apple  brave candy delta eagle', phrase)).toBe(false)
    expect(saysPhrase('', phrase)).toBe(false)
    expect(saysPhrase('anything at all here', '.* .* .* .* .*')).toBe(false)
  })

  it('makes the state the window shows', () => {
    const s = toStatus(status) as LinkStatus
    const view = linkView({ available: true, setUp: true, status: s, problem: null, join: null, work: null, unreached: ['tester@gone-box'], updates: { 'tester@build-box': { state: 'done', words: 'Remote access on tester@build-box is up to date.' } }, now: 0 })
    expect(view).toMatchObject({ available: true, setUp: true, running: true, problem: null, join: null, work: null })
    expect(view.relay).toEqual({ url: 'https://203.0.113.5', host: 'root@relay-box', state: 'connected', words: 'Connected', detail: null })
    expect(view.hosts.map((h) => [h.host, h.kind, h.state, h.words, h.version, h.current])).toEqual([
      ['tester@build-box', 'machine', 'connected', 'Connected', '0.1.0', true],
      ['tester@old-box', 'machine', 'unreachable', "Can't reach tester@old-box through the relay. Is it on and connected to the internet?", null, false],
      ['root@relay-box', 'relay', 'idle', 'Ready', '0.1.0', false]
    ])
    expect(view.hosts.map((h) => h.relayVersion)).toEqual([null, null, '1.7.0'])
    expect(view.hosts[0].update).toEqual({ state: 'done', words: 'Remote access on tester@build-box is up to date.' })
    expect(view.hosts[1].detail).toBe('no answer')
    expect(view.pending).toEqual(['tester@old-box', 'root@relay-box', 'tester@gone-box'])
  })

  it('shows a join with its line only while the line can be used, and the new host only once it joined', () => {
    const candidate = { hostname: 'build-box', os: 'Ubuntu 24.04', arch: 'x86_64', user: 'tester', phrase: 'apple brave candy delta eagle', name: 'build-box', version: '0.1.0' }
    const at = (state: 'waiting' | 'candidate' | 'installing' | 'joined' | 'expired' | 'cancelled', host: string | null = null, code: string | null = null) =>
      linkView({ available: true, setUp: true, status: null, problem: null, unreached: [], updates: {}, work: null, now: 1_000_000,
        join: { mode: 'machine', line: 'the line', expiresAt: 1_090_400, join: { state, candidate: state === 'waiting' ? null : candidate, host, error: null, code, expires: null } } }).join!
    expect(at('waiting')).toEqual({ mode: 'machine', state: 'waiting', words: 'Waiting for the machine to run the line…', candidate: null, host: null, line: 'the line', expiresAt: 1_090_400, secondsLeft: 90, detail: null, code: null })
    expect(at('cancelled', null, 'sign-cancelled')).toMatchObject({ state: 'cancelled', code: 'sign-cancelled', words: "You didn't approve it, so nothing changed.", line: null })
    expect(at('candidate').line).toBe('the line')
    expect(at('candidate').candidate).toEqual(candidate)
    expect(at('installing').line).toBeNull()
    expect(at('installing', 'tester@build-box').host).toBeNull()
    expect(at('joined', 'tester@build-box')).toMatchObject({ host: 'tester@build-box', line: null, words: 'The machine is added.' })
    expect(at('expired').line).toBeNull()
  })

  it('says why remote access is not running only when it is set up', () => {
    const base = { available: true, status: null, join: null, work: null, unreached: [], updates: {}, now: 0 }
    expect(linkView({ ...base, setUp: false, problem: null })).toEqual({ ...LINK_OFF, available: true })
    expect(linkView({ ...base, setUp: true, problem: { words: 'Remote access stopped on this Mac. Flow starts it again in a moment.', detail: 'it fell over' } }))
      .toMatchObject({ setUp: true, running: false, problem: 'Remote access stopped on this Mac. Flow starts it again in a moment.', problemDetail: 'it fell over' })
    const worded = linkView({ ...base, setUp: true, problem: null }).problem!
    plain(worded)
  })

  it('says when the machines are to be asked again: remote access started or stopped, the relay changed, a machine dropped', () => {
    const host = (name: string, state: 'connected' | 'idle' | 'unreachable') =>
      ({ host: name, kind: 'machine', state, words: '', detail: null, version: null, relayVersion: null, current: true }) as unknown as LinkView['hosts'][number]
    const relay = (state: (typeof RELAY_STATES)[number]) =>
      ({ url: 'https://203.0.113.5', host: null, state, words: '', detail: null })
    const on: LinkView = { ...LINK_OFF, available: true, setUp: true, running: true, relay: relay('connected'), hosts: [host('tester@build-box', 'idle')] }
    // Not set up: nothing to follow.
    expect(reachKey(LINK_OFF)).toBe('')
    expect(reachKey({ ...on, setUp: false })).toBe('')
    const key = reachKey(on)
    expect(key).not.toBe('')
    expect(reachKey({ ...on, running: false })).not.toBe(key)
    expect(reachKey({ ...on, relay: relay('unreachable') })).not.toBe(key)
    expect(reachKey({ ...on, hosts: [host('tester@build-box', 'unreachable')] })).not.toBe(key)
    // Asking a machine is what connects it, and a join or a click changes nothing about who can be reached.
    expect(reachKey({ ...on, hosts: [host('tester@build-box', 'connected')] })).toBe(key)
    expect(reachKey({ ...on, pending: ['tester@build-box'], work: { kind: 'remove', host: 'tester@other-box', words: 'x', error: null, detail: null, done: false } })).toBe(key)
    expect(reachKey({ ...on, hosts: [host('tester@b-box', 'unreachable'), host('tester@a-box', 'unreachable')] }))
      .toBe(reachKey({ ...on, hosts: [host('tester@a-box', 'unreachable'), host('tester@b-box', 'unreachable')] }))
  })

  it('counts a state as changed by anything but the seconds left', () => {
    const join = { mode: 'machine' as const, line: 'the line', expiresAt: 600_000, join: { state: 'waiting' as const, candidate: null, host: null, error: null, code: null, expires: null } }
    const at = (now: number, line = 'the line') => linkView({ available: true, setUp: true, status: null, problem: null, unreached: [], updates: {}, work: null, now, join: { ...join, line } })
    expect(at(0).join!.secondsLeft).toBe(600)
    expect(at(5000).join!.secondsLeft).toBe(595)
    expect(sameView(at(0), at(5000))).toBe(true)
    expect(sameView(at(0), at(0, 'another line'))).toBe(false)
    expect(sameView(LINK_OFF, { ...LINK_OFF, available: true })).toBe(false)
  })
})
