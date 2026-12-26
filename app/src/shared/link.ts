// Remote access (docs/shapes-link.md): reaching a machine from anywhere through a small relay server the person runs.
// A program that comes with the app (`flow-link`) holds the connections while the app is open; ssh to a machine it
// knows goes through it. This file is the pure part, shared by the main process and the window: what the program and
// the app say to each other on its control socket, the list of machines it keeps for ssh (hosts.json), the words for
// what can go wrong, the one line a person pastes on a machine, and the state the window shows.
//
// The window never shows the program's own words (design.md section 13, "Plain words"): every code and state has a
// plain sentence here, and what the program said goes under Details.
import { HERE, THIS_MACHINE, thisMachine } from './platform'

// ------------------------------------------------------------------------------------------- the control socket

/** Why ssh through remote access failed: the codes `flow-link pipe` prints (`flow-link: <code>: <words>`), and
 * `list-unreadable`, Flow's own, for a list of machines it cannot read (it then connects to none of them). */
export const LINK_CODES = ['not-running', 'unknown-host', 'relay-unreachable', 'relay-refused', 'relay-untrusted',
  'machine-unreachable', 'machine-refused', 'failed', 'list-unreadable'] as const
export type LinkCode = (typeof LINK_CODES)[number]

export const RELAY_STATES = ['connected', 'connecting', 'refused', 'untrusted', 'unreachable'] as const
export type RelayState = (typeof RELAY_STATES)[number]

export const HOST_STATES = ['connected', 'idle', 'unreachable'] as const
export type HostState = (typeof HOST_STATES)[number]

export const JOIN_STATES = ['none', 'waiting', 'candidate', 'signing', 'installing', 'joined', 'failed', 'expired', 'cancelled'] as const
export type JoinState = (typeof JOIN_STATES)[number]

export type JoinMode = 'machine' | 'relay'
export type LinkKind = 'machine' | 'relay'

/** One request: a JSON line in, a JSON line out (`pipe` is ssh's own and not asked from here). */
export type LinkRequest =
  | { op: 'status' }
  | { op: 'join-open'; mode: 'machine' }
  | { op: 'join-open'; mode: 'relay'; addr: string; download: RelayDownload }
  | { op: 'join-state' }
  | { op: 'join-confirm'; host: string; ssh_keys: string[]; download?: RelayDownload }
  | { op: 'join-cancel' }
  /** `left`: the machine's own remote access was removed there (`flow-link leave` ran), so it is not told or waited for. */
  | { op: 'remove'; host: string; left?: boolean }
  | { op: 'sync' }
  | { op: 'relay-forget'; left?: boolean }
  | { op: 'stop' }

/** Where the relay server downloads its own program from, by its processor (assets.json's `relay` part). */
export type RelayDownload = Record<LinkArch, { url: string; sha256: string }>

export interface LinkStatusHost {
  host: string
  id: string
  kind: LinkKind
  state: HostState
  /** The serial of the list the machine has, null until it said. */
  serial: number | null
  version: string | null
  /** The relay server only: the version of the relay's own program there. */
  relayVersion: string | null
  error: string | null
}

/** `status`: the program itself, its relay, and every machine it knows. */
export interface LinkStatus {
  version: string
  id: string
  /** The serial of this computer's list: a machine with the same serial has the current list. */
  serial: number
  provider: 'file' | 'enclave'
  relay: { url: string; state: RelayState; detail: string | null } | null
  hosts: LinkStatusHost[]
  /** Machines taken off the list while they could not be reached, which have not heard yet: the program tells each
   * one when it answers again, and it leaves this list then. */
  untold: string[]
}

/** The machine that ran the pasted line, as it describes itself, with the name Flow suggests for it. */
export interface JoinCandidate {
  hostname: string
  os: string
  arch: string
  user: string
  /** Four words both sides show: the person checks they are the same on the machine. */
  phrase: string
  name: string
  /** The version of the flow-link that ran the line. */
  version: string | null
}

/** `join-state`: where the one join that can be open stands. */
export interface LinkJoin {
  state: JoinState
  candidate: JoinCandidate | null
  /** The machine's host string, once it joined. */
  host: string | null
  error: string | null
  /** Why it failed or was cancelled, as the program names it (JOIN_CODES); null when it gave none. */
  code: string | null
  /** When the line stops working (unix seconds), when the program said. */
  expires: number | null
}

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null
  // What a machine says of itself is shown to the person: no control characters, and no more than fits a line.
  const t = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').trim()
  return t.length > max ? t.slice(0, max) : t
}
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const oneOf = <T extends string>(v: unknown, all: readonly T[]): T | null => (all.includes(v as T) ? (v as T) : null)
const serial = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null)

/** A `status` answer, checked; null when it is not one. A host the app could not name to ssh is left out. */
export function toStatus(raw: unknown): LinkStatus | null {
  const o = obj(raw)
  if (!o || o.ok !== true) return null
  const version = str(o.version, 40)
  const id = str(o.id, 128)
  const own = serial(o.serial)
  if (!version || !id || own === null || !Array.isArray(o.hosts)) return null
  const r = obj(o.relay)
  const relayState = r ? oneOf(r.state, RELAY_STATES) : null
  const url = r ? str(r.url, 300) : null
  if (o.relay != null && (!r || !relayState || !url)) return null
  const hosts: LinkStatusHost[] = []
  for (const h of o.hosts.slice(0, 1000)) {
    const e = obj(h)
    const host = e ? str(e.host, 200) : null
    const kind = e ? oneOf(e.kind, ['machine', 'relay'] as const) : null
    if (!e || !host || !validHost(host) || !kind) continue
    hosts.push({ host, id: str(e.id, 128) ?? '', kind, state: oneOf(e.state, HOST_STATES) ?? 'unreachable',
      serial: serial(e.serial), version: str(e.version, 40) || null, relayVersion: kind === 'relay' ? str(e.relay_version, 40) || null : null,
      error: str(e.error, 300) || null })
  }
  return { version, id, serial: own, provider: o.provider === 'enclave' ? 'enclave' : 'file',
    relay: r && relayState && url ? { url, state: relayState, detail: str(r.detail, 300) || null } : null, hosts,
    untold: Array.isArray(o.untold) ? o.untold.filter((h): h is string => typeof h === 'string' && validHost(h)).slice(0, 100) : [] }
}

const PHRASE = /^[a-z]{2,12}( [a-z]{2,12}){4}$/

/** What a machine says about itself, as the window shows it beside the question "Is this yours?": plain letters,
 * digits and signs only. Anything else it sent (a character that changes the direction of text, one that takes no
 * room, a line break) could make it read as another machine, so it is left out. */
function shown(v: unknown, max: number): string {
  return typeof v === 'string' ? v.replace(/[^\x20-\x7e]/g, '').trim().slice(0, max) : ''
}

/** A `join-state` answer, checked; null when it is not one. A candidate without its five words or a name Flow can
 * use is no candidate: there would be nothing to compare, and nothing to call it. */
export function toJoin(raw: unknown): LinkJoin | null {
  const o = obj(raw)
  const state = o && o.ok === true ? oneOf(o.state, JOIN_STATES) : null
  if (!o || !state) return null
  const c = obj(o.candidate)
  const phrase = c ? str(c.phrase, 80) : null
  const name = c ? str(c.name, 40) : null
  const user = c ? str(c.user, 64) : null
  const candidate: JoinCandidate | null = c && phrase && PHRASE.test(phrase) && name && validName(name) && user && validUser(user)
    // The machine's id is not kept: nothing shows it.
    ? { hostname: shown(c.hostname, 80), os: shown(c.os, 80), arch: shown(c.arch, 20), user, phrase, name, version: shown(c.version, 40) || null }
    : null
  const host = str(o.host, 200)
  return { state, candidate, host: host && validHost(host) ? host : null, error: str(o.error, 300) || null,
    code: typeof o.code === 'string' && /^[a-z][a-z-]{0,39}$/.test(o.code) ? o.code : null,
    expires: typeof o.expires === 'number' && Number.isFinite(o.expires) && o.expires > 0 ? o.expires : null }
}

// ------------------------------------------------------------------------------------------- names

/** A host as ssh takes it, by the engine's rule (lib/flowmachines.py HOST). */
const HOST = /^(?!-)[A-Za-z0-9_.@:[\]-]{1,200}$/
export const validHost = (h: unknown): h is string => typeof h === 'string' && HOST.test(h)

/** A machine's name as Flow suggests it: lower-case letters, digits and hyphens, at most 40. */
export const validName = (n: unknown): n is string => typeof n === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(n)

/** An account's name on a machine. */
export const validUser = (u: unknown): u is string => typeof u === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(u)

/** The host string of a machine that ran the pasted line: the account Flow works as there, at the name Flow gave it.
 * Null when either part is not one Flow can pass to ssh. */
export function hostFor(user: string, name: string): string | null {
  if (!validUser(user) || !validName(name)) return null
  const host = `${user}@${name}`
  return validHost(host) ? host : null
}

// ------------------------------------------------------------------------------------------- hosts.json

/** Where a machine's ssh goes through: an absolute path with no space, quote, `%` or shell character in it, since
 * ssh hands the value to the person's shell after filling in its own `%` tokens (lib/flowlink.py PIPE, the same). */
export const PIPE_PATH = /^\/[A-Za-z0-9_./@:+,=-]{1,1023}$/
/** A machine's device id, in full: 64 lower-case hex digits. It becomes part of an ssh option, so nothing else is
 * taken (lib/flowlink.py ID, the same). */
export const DEVICE_ID = /^[0-9a-f]{64}$/
/** hosts.json is never this big: one line per machine. */
export const HOSTS_MAX_BYTES = 4 * 1024 * 1024

export interface LinkHost {
  id: string
  kind: LinkKind
  pipe: string
}

/** The list Flow could not read, or an entry in it that is not as it should be: Flow then connects to nothing it
 * can't be sure about, since a machine reached through remote access is never dialled directly. `message` is the
 * plain sentence, `line` what the app's and the engine's error words read (`flow-link: list-unreadable: …`). */
export class LinkListError extends Error {
  readonly code = 'list-unreadable' as const
  readonly line: string
  constructor(readonly host: string, readonly words: string) {
    super(linkSentence('list-unreadable', host))
    this.name = 'LinkListError'
    this.line = `flow-link: list-unreadable: ${words}`
  }
}

/** hosts.json's text as the machines it lists: each host's entry, or null for one whose entry is not as it should be
 * (no pipe path that is safe to hand to ssh, or no device id of 64 lower-case hex digits).
 * Throws (plain words for Details, never the file's contents) when the file as a whole can't be trusted. */
export function parseHosts(text: string): Map<string, LinkHost | null> {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('hosts.json is not JSON')
  }
  const o = obj(data)
  if (!o) throw new Error('hosts.json is not an object')
  if (o.v !== 1) throw new Error('hosts.json is not version 1')
  const hosts = obj(o.hosts)
  if (!hosts) throw new Error('hosts.json has no hosts')
  const out = new Map<string, LinkHost | null>()
  for (const [host, value] of Object.entries(hosts)) {
    const e = obj(value)
    const pipe = e && typeof e.pipe === 'string' && PIPE_PATH.test(e.pipe) ? e.pipe : null
    const id = e && typeof e.id === 'string' && DEVICE_ID.test(e.id) ? e.id : null
    out.set(host, e && pipe && id ? { id, kind: e.kind === 'relay' ? 'relay' : 'machine', pipe } : null)
  }
  return out
}

/** ssh's extra arguments for `host`: none for a machine that is not in the list (or when there is no list: `hosts`
 * null), exactly `-o ProxyCommand=<pipe> -o HostKeyAlias=flow-<id>` for one that is. Throws for one whose entry
 * can't be used. ssh remembers the machine's host key under the alias, so for the device and not for the name: a
 * new machine that takes a forgotten one's name is not refused. */
export function linkArgsFor(hosts: Map<string, LinkHost | null> | null, host: string): string[] {
  if (!hosts || !hosts.has(host)) return []
  const entry = hosts.get(host)
  if (!entry) throw new LinkListError(host, 'its entry in hosts.json is not as it should be')
  return ['-o', `ProxyCommand=${entry.pipe}`, '-o', `HostKeyAlias=flow-${entry.id}`]
}

// ------------------------------------------------------------------------------------------- what went wrong

/** The `flow-link: <code>: <words>` line in what ssh said, if any: the first one, since ssh adds lines of its own
 * after it. The engine passes that line on inside its own ("could not reach build-box over SSH: flow-link: …"), so
 * it is found after other words too. A code this app does not know reads as `failed`. */
export function linkProblem(text: string | null | undefined): { code: LinkCode; words: string; line: string } | null {
  for (const raw of (text ?? '').split('\n')) {
    const m = /(?:^|\s)flow-link: ([a-z][a-z-]{0,39}): (.*)$/.exec(raw.replace(/\r$/, '').trim())
    if (!m) continue
    const words = m[2].trim().slice(0, 300)
    return { code: oneOf(m[1], LINK_CODES) ?? 'failed', words, line: `flow-link: ${m[1]}: ${words}` }
  }
  return null
}

/** The plain sentence for a code, about the machine called `name`: what happened and what to do. */
export function linkSentence(code: LinkCode, name: string): string {
  switch (code) {
    case 'not-running':
      return `Remote access isn't running on ${thisMachine}, so Flow can't reach ${name}. Try again in a moment.`
    case 'unknown-host':
      return `Remote access doesn't know ${name} any more. Forget it and add it again.`
    case 'relay-unreachable':
      return "Flow can't reach the relay. Check that its server is on."
    case 'relay-refused':
      return `The relay isn't letting ${thisMachine} in. Remove remote access and set it up again.`
    case 'relay-untrusted':
      return "The server at the relay's address isn't the relay Flow set up. If you rebuilt it, set up remote access again."
    case 'machine-unreachable':
      return `Can't reach ${name} through the relay. Is it on and connected to the internet?`
    case 'machine-refused':
      return `${name} isn't letting ${thisMachine} in. Forget it and add it again.`
    case 'list-unreadable':
      return `Flow can't read its remote access list, so it won't connect to ${name}. Restart Flow to write the list again.`
    default:
      return `Remote access couldn't connect to ${name}. Try again in a moment.`
  }
}

/** The relay's state in a few words, and what to do when it is not connected. */
export function relayWords(state: RelayState): string {
  switch (state) {
    case 'connected':
      return 'Connected'
    case 'connecting':
      return 'Connecting…'
    case 'refused':
      return linkSentence('relay-refused', '')
    case 'untrusted':
      return linkSentence('relay-untrusted', '')
    case 'unreachable':
      return linkSentence('relay-unreachable', '')
  }
}

/** A machine's state through remote access, in a few words. */
export function hostWords(state: HostState, name: string): string {
  switch (state) {
    case 'connected':
      return 'Connected'
    case 'idle':
      return 'Ready'
    case 'unreachable':
      return linkSentence('machine-unreachable', name)
  }
}

/** The codes the program gives when a join fails or a request is refused. */
export const JOIN_CODES = ['sign-cancelled', 'sign-unavailable', 'sign-failed', 'machine-failed', 'connection-lost', 'relay-down', 'host-taken', 'busy',
  'no-relay', 'no-candidate', 'too-late', 'machines-left'] as const

/** What `flow-link leave` prints first, on a line of its own: the removal runs from there and ends by itself. From a
 * machine reached through the remote access it removes, that line is all that arrives (link/src/install.rs). */
export const LEAVING = 'flow-link: leaving'

/** Why `flow-link init` stopped, when its last line names an approval that did not go through
 * (`flow-link: sign-cancelled: <words>`); null for anything else it said. */
export function initCode(line: string | null): 'sign-cancelled' | 'sign-unavailable' | 'sign-failed' | null {
  const m = /^flow-link: (sign-cancelled|sign-unavailable|sign-failed): /.exec(line ?? '')
  return m ? (m[1] as 'sign-cancelled' | 'sign-unavailable' | 'sign-failed') : null
}

/** What one of the program's codes means for the person, in plain words; null for a code this app does not know. */
export function codeSentence(code: string | null, mode: JoinMode = 'machine'): string | null {
  const it = mode === 'relay' ? 'the server' : 'the machine'
  switch (code) {
    case 'sign-cancelled':
      return "You didn't approve it, so nothing changed."
    case 'sign-unavailable':
      return `Flow couldn't ask for your approval on ${thisMachine}, so nothing changed.`
    case 'sign-failed':
      return "The approval didn't go through, so nothing changed. Try again with a new line."
    case 'machine-failed':
      return `Remote access couldn't be set up on ${it}. Try again with a new line.`
    case 'connection-lost':
      return `The connection to ${it} dropped before it finished. Try again with a new line.`
    case 'relay-down':
      return "Flow can't reach the relay, so nothing was added. Check that its server is on."
    case 'host-taken':
      return 'Another machine already has that name. Try again with a new line.'
    case 'busy':
      return 'Remote access is busy with another change. Try again in a moment.'
    case 'no-relay':
      return 'Set up remote access first.'
    case 'no-candidate':
      return 'No machine is waiting for your answer.'
    case 'too-late':
      return `It's too late to cancel. Flow is already adding ${it}.`
    case 'machines-left':
      return 'Machines are still reached through remote access. Forget them first.'
    default:
      return null
  }
}

/** Where a join stands, in plain words. `code` is the program's reason when it failed or was cancelled. */
export function joinWords(state: JoinState, mode: JoinMode, code: string | null = null): string {
  const it = mode === 'relay' ? 'the server' : 'the machine'
  switch (state) {
    case 'none':
    case 'waiting':
      return `Waiting for ${it} to run the line…`
    case 'candidate':
      // The server asked about is the relay, never a machine to work on: the question says which.
      return mode === 'relay' ? 'Is this your relay server?' : 'Is this yours?'
    case 'signing':
      return `Waiting for you to approve it on ${thisMachine}…`
    case 'installing':
      // The relay takes a few minutes to start the first time: this is progress, not a hang.
      return mode === 'relay' ? 'Starting the relay on the server. This can take a few minutes…' : 'Setting up remote access on the machine…'
    case 'joined':
      return mode === 'relay' ? 'Remote access is on.' : 'The machine is added.'
    case 'failed':
      return codeSentence(code, mode) ?? `Remote access couldn't be set up on ${it}. Try again with a new line.`
    case 'expired':
      return 'The line is no longer valid. Start again to get a new one.'
    case 'cancelled':
      return codeSentence(code, mode) ?? 'Cancelled.'
  }
}

// ------------------------------------------------------------------------------------------- the relay's address

export type AddressCheck = { ok: true; address: string } | { ok: false; reason: string }

/** The relay server's address as the person typed it: a public IPv4 address. A private, loopback, link-local or
 * unspecified one is refused with the reason (`allowPrivate` lifts that, for tests only). */
export function relayAddress(text: unknown, allowPrivate = false): AddressCheck {
  const t = typeof text === 'string' ? text.trim() : ''
  const example = "Enter the relay server's public IPv4 address, like 203.0.113.5."
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(t)
  if (!m) return { ok: false, reason: example }
  const parts = m.slice(1)
  // 010.1.1.1 means another address to some programs: only plain decimal numbers.
  if (parts.some((p) => (p.length > 1 && p.startsWith('0')) || Number(p) > 255)) return { ok: false, reason: example }
  const [a, b] = parts.map(Number)
  const address = parts.join('.')
  if (allowPrivate) return { ok: true, address }
  const publicOne = "Enter the relay server's public address."
  if (a === 0) return { ok: false, reason: `${address} isn't an address a server can be reached at. ${publicOne}` }
  if (a === 127) return { ok: false, reason: `${address} is ${thisMachine} itself. ${publicOne}` }
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))
    return { ok: false, reason: `${address} is a private address, which works only on its own network. ${publicOne}` }
  if (a === 169 && b === 254) return { ok: false, reason: `${address} is an address a machine gives itself when it has no network. ${publicOne}` }
  if (a >= 224) return { ok: false, reason: `${address} isn't the address of one server. ${publicOne}` }
  return { ok: true, address }
}

// ------------------------------------------------------------------------------------------- the pasted line

/** `link/assets.json`, made by the build: flow-link's version, where a machine downloads its own copy, each copy's
 * SHA-256, and the relay server's downloads. */
export interface LinkAssets {
  version: string
  base: string
  files: Record<string, { sha256: string }>
  relay: { version?: string } & Partial<Record<LinkArch, { url: string; sha256: string }>>
}

export type LinkArch = 'x86_64' | 'aarch64'
/** A machine's own flow-link in the release, by its processor. */
export const assetName = (arch: LinkArch) => `flow-link-linux-${arch}`

const SHA256 = /^[0-9a-f]{64}$/
/** An address the pasted line can hold without quoting: no space, quote or shell character. */
const BASE_URL = /^https?:\/\/[A-Za-z0-9._~:/@%+,=-]{1,400}$/
const HTTPS_URL = /^https:\/\/[A-Za-z0-9._~:/@%+,=-]{1,600}$/

/** assets.json's contents, checked; throws with what is wrong (a broken build). */
export function toAssets(raw: unknown): LinkAssets {
  const o = obj(raw)
  const files = o ? obj(o.files) : null
  const version = o ? str(o.version, 40) : null
  const base = o && typeof o.base === 'string' ? o.base.replace(/\/+$/, '') : ''
  if (!o || !files || !version || !/^[0-9A-Za-z.+-]{1,40}$/.test(version)) throw new Error('assets.json is not as the build writes it')
  if (!HTTPS_URL.test(base)) throw new Error('assets.json names no https address to download from')
  const out: LinkAssets = { version, base, files: {}, relay: {} }
  for (const arch of ['x86_64', 'aarch64'] as const) {
    const sha = obj(files[assetName(arch)])?.sha256
    if (typeof sha !== 'string' || !SHA256.test(sha)) throw new Error(`assets.json has no SHA-256 for ${assetName(arch)}`)
    out.files[assetName(arch)] = { sha256: sha }
  }
  const relay = obj(o.relay)
  if (relay) {
    const v = str(relay.version, 40)
    if (v) out.relay.version = v
    for (const arch of ['x86_64', 'aarch64'] as const) {
      const r = obj(relay[arch])
      if (r && typeof r.url === 'string' && HTTPS_URL.test(r.url) && typeof r.sha256 === 'string' && SHA256.test(r.sha256)) out.relay[arch] = { url: r.url, sha256: r.sha256 }
    }
  }
  return out
}

/** What the program hands out for one join: `FLOW1-` and base64url. Nothing in it can end a quoted string. */
export const validTicket = (t: unknown): t is string => typeof t === 'string' && /^FLOW1-[A-Za-z0-9_-]{1,8192}$/.test(t)

/** How the downloaded program is started by an account that is not root: with `sudo` as the person pastes it, or
 * with `sudo -n` when Flow runs it itself and nobody can type a password. */
export type JoinAs = 'sudo' | 'sudo -n'

/**
 * The script that joins a machine, as one `sh -c '…'`: it downloads the machine's own flow-link from this app
 * version's release, checks its SHA-256, and runs `join -`, which reads the ticket from the script's stdin. Nothing
 * before `join -` reads stdin. All of it is inside one pair of single quotes, and every piece is checked first, so
 * nothing in it can end the quoting. `baseOverride` replaces the release's address (FLOW_LINK_BASE_URL, tests only).
 * Throws when a piece is not what it must be.
 */
export function joinScript(assets: LinkAssets, baseOverride?: string | null, as: JoinAs = 'sudo'): string {
  const base = (baseOverride || assets.base).replace(/\/+$/, '')
  if (!(baseOverride ? BASE_URL : HTTPS_URL).test(base)) throw new Error('This copy of Flow names no address to download remote access from.')
  const x86 = assets.files[assetName('x86_64')]?.sha256 ?? ''
  const arm = assets.files[assetName('aarch64')]?.sha256 ?? ''
  if (!SHA256.test(x86) || !SHA256.test(arm)) throw new Error('This copy of Flow has no checksum for remote access.')
  return `sh -c 'a=$(uname -m); case $a in x86_64) h=${x86};; aarch64|arm64) a=aarch64; h=${arm};; ` +
    `*) echo "Flow needs a 64-bit Intel/AMD or ARM Linux machine"; exit 1;; esac; ` +
    `t=$(mktemp) && curl -fsSL ${base}/flow-link-linux-$a -o "$t" && echo "$h  $t" | sha256sum -c - >/dev/null && ` +
    `chmod +x "$t" && { if [ "$(id -u)" = 0 ]; then "$t" join -; else ${as} "$t" join -; fi; }; r=$?; rm -f "$t"; exit $r'`
}

/**
 * The one line a person pastes into a terminal on the machine (sh, bash or zsh): the ticket, handed to joinScript on
 * its stdin. The ticket is an argument of the shell's own `printf` only, never of a program, so it shows neither in
 * the machine's list of processes nor in sudo's log. The line starts with a space: a shell set up to keep such lines
 * out of its history (bash as most Linux systems ship it) then does not write the ticket there.
 */
export function joinCommand(assets: LinkAssets, ticket: string, baseOverride?: string | null): string {
  if (!validTicket(ticket)) throw new Error('That is not a line Flow can give out. Start again.')
  return ` printf '%s\\n' '${ticket}' | ${joinScript(assets, baseOverride)}`
}

/** What the relay server downloads its own program from, for `join-open` and `join-confirm`; null when this copy of
 * the app names none for both processors. */
export function relayDownload(assets: LinkAssets): RelayDownload | null {
  const { x86_64, aarch64 } = assets.relay
  return x86_64 && aarch64 ? { x86_64: { url: x86_64.url, sha256: x86_64.sha256 }, aarch64: { url: aarch64.url, sha256: aarch64.sha256 } } : null
}

/** One public key as a line of authorized_keys: Flow's own (ssh-ed25519), on one line. */
export const validKey = (k: unknown): boolean => typeof k === 'string' && /^ssh-ed25519 [A-Za-z0-9+/]{40,120}={0,2}( [\x21-\x7e][\x20-\x7e]{0,199})?$/.test(k)

/** A machine's processor as `uname -m` names it, as the release names it; null for one Flow has no program for. */
export function linkArch(uname: string): LinkArch | null {
  const a = uname.trim()
  return a === 'x86_64' ? 'x86_64' : a === 'aarch64' || a === 'arm64' ? 'aarch64' : null
}

/** Whether version `a` is older than `b` ("0.1.0" against "0.2.0"), by their numbers; a version that is not numbers
 * counts as older than one that differs from it, so a machine on something unknown is put on this app's. */
export function olderVersion(a: string, b: string): boolean {
  if (a === b) return false
  const nums = (v: string) => (/^\d+(\.\d+){0,3}$/.test(v) ? v.split('.').map(Number) : null)
  const x = nums(a)
  const y = nums(b)
  if (!x || !y) return true
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d < 0
  }
  return false
}

/** Whether what a machine printed holds these five words, as words of their own: how Flow checks, when it runs the
 * line itself, that the machine that answered is the one at the other end of its ssh. */
export function saysPhrase(output: string, phrase: string): boolean {
  if (!PHRASE.test(phrase)) return false
  return new RegExp(`(^|[^a-z])${phrase}([^a-z]|$)`, 'm').test(output)
}

// ------------------------------------------------------------------------------------------- what the window shows

export interface LinkHostView {
  host: string
  kind: LinkKind
  state: HostState
  /** The state in plain words: "Connected", "Ready", or why it can't be reached. */
  words: string
  /** What the program said about it, for Details. */
  detail: string | null
  /** Its flow-link's version, once it said. */
  version: string | null
  /** The relay server only: the version of the relay's own program there. */
  relayVersion: string | null
  /** Whether it has the current list of who may reach it. False until it took the newest one. */
  current: boolean
  /** What became of this app's update of its remote access, when there was one in this run. */
  update: { state: LinkUpdateState; words: string } | null
}

/** `updating`: under way. `done`: on this app's version. `undone`: it did not come back, so the machine put the
 * version it had back by itself. `no-admin`: Flow can't act as an administrator there. `failed`: nothing changed. */
export type LinkUpdateState = 'updating' | 'done' | 'undone' | 'no-admin' | 'failed'

export interface LinkJoinView {
  mode: JoinMode
  state: JoinState
  /** The state in plain words. */
  words: string
  candidate: JoinCandidate | null
  /** The machine's host string once it joined: the screen goes on to its setup checklist with it. */
  host: string | null
  /** The line to paste on the machine, while it can still be used. */
  line: string | null
  /** When the line stops working (ms since epoch), and how many seconds that was away when this state was made. */
  expiresAt: number
  secondsLeft: number
  /** What the program said when it failed, for Details. */
  detail: string | null
  /** Why it failed or was cancelled, as the program names it: `sign-cancelled` is the person saying no to the
   * approval, which is not a failure. */
  code: string | null
}

/** Something Flow is doing by itself: moving a machine added by address onto remote access, removing one, or
 * updating one's remote access. `words` says where it stands; `error` is set once it failed, in plain words. */
export interface LinkWork {
  kind: 'move' | 'remove' | 'remove-relay' | 'update'
  host: string
  words: string
  error: string | null
  /** What ssh or the machine said, for Details. */
  detail: string | null
  done: boolean
}

/** Everything the window shows about remote access (`link-state`: asked for, and pushed on every change). */
export interface LinkView {
  /** Whether this copy of the app has remote access in it (a development run without the built program has not). */
  available: boolean
  /** Whether remote access is set up: there is a relay. */
  setUp: boolean
  /** Whether its program is running and answering. */
  running: boolean
  /** Why it is not, in plain words; null while it runs or is not set up. */
  problem: string | null
  /** What the program last said as it stopped, for Details. */
  problemDetail: string | null
  relay: { url: string; host: string | null; state: RelayState; words: string; detail: string | null } | null
  hosts: LinkHostView[]
  /** Machines that have not taken the current list yet: ones in `hosts` with `current` false, and ones removed while
   * they could not be reached (they keep letting this computer in until they are reached or reset). */
  pending: string[]
  join: LinkJoinView | null
  work: LinkWork | null
}

export const LINK_OFF: LinkView = { available: false, setUp: false, running: false, problem: null, problemDetail: null,
  relay: null, hosts: [], pending: [], join: null, work: null }

/** What of remote access decides whether its machines can be reached: that it runs, how the relay stands, and which
 * machines can't be reached. When this changes, the machines are asked again at once instead of at the next minute
 * (renderer Machines.tsx). A machine going from idle to connected changes nothing here: asking it is what connects
 * it. Empty while remote access is not set up. */
export function reachKey(v: LinkView): string {
  if (!v.setUp) return ''
  return [v.running ? 'running' : 'stopped', v.relay?.state ?? 'none', ...v.hosts.filter((h) => h.state === 'unreachable').map((h) => h.host).sort()].join('|')
}

/** The state as compared for "did it change": the seconds left count down by themselves. */
export function sameView(a: LinkView, b: LinkView): boolean {
  const strip = (v: LinkView) => JSON.stringify({ ...v, join: v.join ? { ...v.join, secondsLeft: 0 } : null })
  return strip(a) === strip(b)
}

/** The window's state from what the program answered. `status` null: it is not answering. */
export function linkView(o: {
  available: boolean
  setUp: boolean
  status: LinkStatus | null
  problem: { words: string; detail: string | null } | null
  join: { mode: JoinMode; join: LinkJoin; line: string | null; expiresAt: number } | null
  work: LinkWork | null
  unreached: string[]
  updates: Record<string, { state: LinkUpdateState; words: string }>
  now: number
}): LinkView {
  const s = o.status
  const hosts: LinkHostView[] = (s?.hosts ?? []).map((h) => ({
    host: h.host, kind: h.kind, state: h.state, words: hostWords(h.state, h.host), detail: h.error, version: h.version, relayVersion: h.relayVersion,
    current: h.serial !== null && h.serial === s!.serial, update: o.updates[h.host] ?? null
  }))
  const relayHost = hosts.find((h) => h.kind === 'relay')?.host ?? null
  const live = o.join && ['waiting', 'candidate'].includes(o.join.join.state)
  return {
    available: o.available,
    setUp: o.setUp,
    running: Boolean(s),
    problem: s || !o.setUp ? null : o.problem?.words ?? `Remote access isn't running on ${thisMachine}. Flow starts it again in a moment.`,
    problemDetail: s ? null : o.problem?.detail ?? null,
    relay: s?.relay ? { url: s.relay.url, host: relayHost, state: s.relay.state, words: relayWords(s.relay.state), detail: s.relay.detail } : null,
    hosts,
    pending: [...new Set([...hosts.filter((h) => !h.current).map((h) => h.host), ...o.unreached])],
    join: o.join ? {
      mode: o.join.mode, state: o.join.join.state, words: joinWords(o.join.join.state, o.join.mode, o.join.join.code), candidate: o.join.join.candidate,
      host: o.join.join.state === 'joined' ? o.join.join.host : null, line: live ? o.join.line : null, expiresAt: o.join.expiresAt,
      secondsLeft: Math.max(0, Math.round((o.join.expiresAt - o.now) / 1000)), detail: o.join.join.error, code: o.join.join.code
    } : null,
    work: o.work
  }
}

// ------------------------------------------------------------------------------------------- the screens' words
//
// Every sentence the window shows about remote access that the state does not carry itself (design.md section 53).
// The state's own `words`, `error` and `problem` are shown as they are; these are the sentences around them.

/** The states a join ends in. It stays in the state until it is closed. */
export const JOIN_ENDED: readonly JoinState[] = ['joined', 'failed', 'expired', 'cancelled']
/** A call that gave no sentence of its own. */
export const LINK_FAILED = "Remote access couldn't do that. Try again."

/** What remote access is: the offer on the Machines page. */
export const LINK_OFFER = 'Reach your machines from anywhere, through a small relay server of your own.'
/** The first lines of its setup: what the server asked for is, and that it is not one of the machines to reach. */
export const RELAY_ABOUT = 'Remote access goes through a relay: one small server of your own with a public IP address. It only passes connections along. You add your machines after this.'
/** The two steps of its setup, which name the server each time: it is the relay, not a machine to work on. */
export const RELAY_STEPS = ["The relay server's IP address", 'Paste this on the relay server'] as const
/** Under "Remote access is on." once the relay runs. */
export const STARTS_AGAIN = 'It starts again by itself.'
/** Under the line to paste. */
export const LINE_LIFE = 'Works once, for 10 minutes'
/** Under a machine's line, before it answers: what comes after it is added. */
export const NEXT_SETUP = "Then Flow installs what's missing and takes you through each sign-in."
/** A machine's row and page, once it is reached through remote access. */
export const LINKED = 'Reached through remote access'

const itOf = (mode: JoinMode) => (mode === 'relay' ? 'server' : 'machine')

/** How long the line still works, after LINE_LIFE: "9 min left", then "under a minute left"; nothing once it ran out
 * (the state then says so itself). */
export function lineLeft(seconds: number): string {
  if (!(seconds > 0)) return ''
  return seconds < 60 ? 'under a minute left' : `${Math.ceil(seconds / 60)} min left`
}

/** While the line is being made: the first setup makes this computer's keys, which a Mac asks the person to approve. */
export function lineWait(mode: JoinMode): string {
  return mode === 'relay' && HERE === 'mac' ? `Making the line… ${THIS_MACHINE} may ask for your approval first.` : 'Making the line…'
}

/** What a machine that ran the line says it runs: "Ubuntu 24.04 · x86_64". */
export const systemLine = (c: Pick<JoinCandidate, 'os' | 'arch'>): string => [c.os, c.arch].filter(Boolean).join(' · ')

/** After the name of a machine that ran the line, under "Check that it's yours": "build-box wants to join". */
export const WANTS_TO_JOIN = 'wants to join'

/** Under the words both sides show: what to compare them with. */
export const phraseCheck = (mode: JoinMode): string => `The ${itOf(mode)} shows these words in its terminal. Check that they are the same.`

/** A machine ran the line, and Flow can't name it to ssh (its account or its name): it can't be added. */
export const noCandidateWords = (mode: JoinMode): string =>
  `The ${itOf(mode)} that ran the line has a name or an account that Flow can't use, so Flow can't add it.`

/** After "Not mine". */
export const notMineWords = (mode: JoinMode): string => `That ${itOf(mode)} was not added. The line no longer works.`

/** The relay server's address as the person typed it, from the state's `relay.url`. */
export const relayAddressOf = (url: string): string => url.replace(/^https?:\/\//, '').replace(/\/+$/, '')

/** Beside "On", on the Machines page. */
export const relayAt = (url: string): string => `Relay server ${relayAddressOf(url)}`

/** Use remote access, on a machine that was added by its address: the question, and the one thing to know first. */
export const moveTitle = (name: string): string => `Use remote access for ${name}?`
export const moveWarning = (name: string): string => `An open terminal on ${name} will close.`

/** Remove, once no machine is reached through remote access. */
export const REMOVE_TITLE = 'Remove remote access?'
export const REMOVE_WARNING = 'Flow takes its part off the relay server and stops using it. You can set remote access up again later.'

/** A machine on remote access that is not on Flow's list of machines: it joined, and its setup was not finished. */
export const notSetUpWords = (host: string): string => `${host} was added to remote access, but isn't set up yet.`
/** Forget, on such a machine: the question, and what it means. */
export const forgetTitle = (host: string): string => `Forget ${host}?`
export const FORGET_WARNING = 'It leaves remote access. To add it again, paste a new line on it.'

/** A machine that ran the pasted line would get a name Flow already has for a machine of its own list (one added by
 * its address, or by a name the person's ssh knows): what is meant for that one would go to this one. */
export function nameTaken(host: string): string {
  return `Flow already has a machine called ${host}. If this is that machine, choose Use remote access on it under Machines instead. If it is another one, give it another name (its hostname), then add it with a new line.`
}

/** A machine that has not taken the newest list of who may reach it. `listed`: it is still a machine of Flow's;
 * otherwise it was forgotten while it could not be reached. */
export function pendingWords(host: string, listed: boolean): string {
  return listed ? `${host} doesn't have the latest list of who may reach it yet. Flow sends it when the machine next answers.`
    : `${host} was removed while Flow couldn't reach it, so it hasn't heard yet. Until it does, it still lets ${thisMachine} in.`
}

/** The first words of something Flow does by itself, shown from the click until the state carries its own (the
 * flows say the same first: tests/unit/link-words.test.ts holds the two together). */
export function workStarts(kind: LinkWork['kind'], host: string): string {
  switch (kind) {
    case 'move':
      return `Checking ${host}…`
    case 'remove':
      return `Removing ${host}…`
    case 'remove-relay':
      return 'Removing remote access…'
    case 'update':
      return `Updating remote access on ${host}…`
  }
}

/** One quiet line about remote access where a machine is shown. `tone`: `quiet` nothing to do, `working` Flow is at
 * it, `problem` it needs a look. `detail` is what a program said, for Details. `failed`: a move that did not go
 * through (Try again and Dismiss go with it). */
export interface LinkLine {
  words: string
  detail: string | null
  tone: 'quiet' | 'working' | 'problem'
  /** What Flow does on it now, when it does: a move can be cancelled. */
  working: LinkWork['kind'] | null
  failed: boolean
  /** Whether the machine is reached through remote access. */
  linked: boolean
}

/**
 * What a machine's row and page say about remote access, in one line: what Flow does on it now, else what became of
 * its move or its last update, else why it can't be reached that way or what it has not heard yet, else only that it is
 * reached through remote access. Null for a machine that has nothing to do with it. A removal that failed is not
 * said here: Forget machine says it where it was asked.
 */
export function linkLine(v: LinkView | null | undefined, host: string): LinkLine | null {
  if (!v?.available || !v.setUp) return null
  const h = v.hosts.find((x) => x.host === host) ?? null
  const linked = Boolean(h)
  const work = v.work && v.work.host === host && v.work.kind !== 'remove-relay' ? v.work : null
  const line = (words: string, tone: LinkLine['tone'], detail: string | null = null, more: Partial<LinkLine> = {}): LinkLine =>
    ({ words, detail, tone, working: null, failed: false, linked, ...more })
  if (work && !work.done) return line(work.words, 'working', null, { working: work.kind })
  if (work?.kind === 'move' && work.error) return line(work.error, 'problem', work.detail, { failed: true })
  if (!h) return null
  if (h.update) {
    const detail = work?.kind === 'update' && work.error ? work.detail : null
    if (h.update.state === 'updating') return line(h.update.words, 'working', null, { working: 'update' })
    if (h.update.state !== 'done') return line(h.update.words, 'problem', detail)
  }
  if (h.state === 'unreachable') return line(h.words, 'problem', h.detail)
  // A move or an update that went through says so until something else is done, or it is dismissed.
  if (work?.done && !work.error && work.kind !== 'remove') return line(work.words, 'quiet')
  if (v.pending.includes(host)) return line(pendingWords(host, true), 'quiet')
  return line(LINKED, 'quiet')
}

/** The machines on remote access that Flow's own list does not have (`listed`: the ids of the ones it has): each
 * joined and its setup was not finished, so nothing else shows it. */
export function notSetUp(v: LinkView, listed: readonly string[]): string[] {
  return v.hosts.filter((h) => h.kind === 'machine' && !listed.includes(h.host)).map((h) => h.host)
}

/** The machines forgotten while they could not be reached: named in `pending`, and no longer on remote access. */
export function unheard(v: LinkView): string[] {
  return v.pending.filter((host) => !v.hosts.some((h) => h.host === host))
}
