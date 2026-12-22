// The browser pane for a card on another machine (design.md sections 13 and 16): the `ssh` PreviewResolver.
//
// A card's app runs on its machine at a loopback URL (http://slot2.localhost:8202, its API at localhost:8302). The
// webview here must load it under the same hostnames, so its cookies, CORS rules and what the agent sees stay the
// same, and nobody sees a port. So each remote card's session (one per machine, stack and slot) talks to a small
// proxy in the main process, one per machine. In that session a loopback host on one of the card's app ports means
// the machine: the proxy forwards it over the machine's SSH connection and keeps the Host header as the page wrote
// it. Any other host (an outside sign-in) goes out from this Mac as it would without a proxy.
//
// Why a fixed proxy and not a PAC script: Chromium never sends localhost or *.localhost through a PAC script's
// proxy (its implicit loopback bypass), and setProxy ignores bypass rules in PAC mode. A fixed proxy with
// '<-loopback>' does route them, and since the session belongs to that one card, a proxy for the whole session is
// what the PAC script would have done.
//
// The proxy reaches the machine's loopback, so it is guarded: it listens on 127.0.0.1 only, every request must
// carry this run's secret (Proxy-Authorization, given to the card's session alone through Electron's login event,
// for that proxy's host and port), it takes only absolute-form requests and CONNECT (no page that merely resolved
// a name to 127.0.0.1 can use it), and on the machine it reaches only the ports of the cards' apps. Another local
// process, or a DNS-rebinding page in a browser, gets 407 or 400.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { connect, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { app, session, type WebContents } from 'electron'
import { firstPage, partitionFor, type EngineSlot } from '../shared/browser'
import { toStackPages } from '../shared/pane-tabs'
import { refused } from './http'
import type { PreviewResolver, Resolved } from './preview'
import type { MachineStatus, SshManager } from './ssh'

export interface ProxySettings {
  mode: 'fixed_servers'
  proxyRules: string
  proxyBypassRules: string
}

/** Points a webview session at a proxy (Electron's session.setProxy, or a stand-in in tests). */
export type SetProxy = (partition: string, settings: ProxySettings) => Promise<void>

const electronSetProxy: SetProxy = (partition, settings) => session.fromPartition(partition).setProxy(settings)

export interface ProxyCredential {
  host: string
  port: number
  username: string
  password: string
}

/** Gives a proxy's credential to the sessions using it, and to nothing else (Electron's login event, or a stand-in). */
export interface ProxyAuth {
  allow(cred: ProxyCredential, partition: string): void
  revoke(port: number): void
}

/** The login event for every proxy in this run: a proxy challenge from 127.0.0.1:<port> is answered with that
 * proxy's credential, and only for a session the proxy was set on. */
class ElectronProxyAuth implements ProxyAuth {
  private creds = new Map<number, { cred: ProxyCredential; partitions: Set<string> }>()
  private installed = false

  private install() {
    if (this.installed) return
    this.installed = true
    app.on('login', (event, contents: WebContents | null, _details, authInfo, callback) => {
      if (!authInfo.isProxy || authInfo.host !== '127.0.0.1') return
      const entry = this.creds.get(authInfo.port)
      if (!entry) return
      const own = contents && [...entry.partitions].some((p) => contents.session === session.fromPartition(p))
      if (!own) return
      event.preventDefault()
      callback(entry.cred.username, entry.cred.password)
    })
  }

  allow(cred: ProxyCredential, partition: string) {
    this.install()
    let entry = this.creds.get(cred.port)
    if (!entry || entry.cred.password !== cred.password) this.creds.set(cred.port, (entry = { cred, partitions: new Set() }))
    entry.partitions.add(partition)
  }

  revoke(port: number) {
    this.creds.delete(port)
  }
}

let electronAuth: ElectronProxyAuth | null = null
const electronProxyAuth = () => (electronAuth ??= new ElectronProxyAuth())

/** Whether a host is this machine's own name for itself: in a remote card's session, the remote machine. */
export function isLoopback(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase()
  return h === 'localhost' || h.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(h) || h === '::1'
}

/** Where a request for host:port goes: a local port (a forward), 'direct' (as it is), or 'refuse'. `tunnel`: a
 * CONNECT or an upgrade, as opposed to a plain request. `again`: nothing listened at the port given just before, so the
 * forward is checked and put back. */
export type Route = (host: string, port: number, tunnel: boolean, again: boolean) => Promise<number | 'direct' | 'refuse'>

interface Hop {
  host: string
  port: number
  /** Through a forward, which is asked for once more when nothing listens there. */
  forward: boolean
}

function defaultPort(protocol: string) {
  return protocol === 'https:' || protocol === 'wss:' ? 443 : 80
}

class Refused extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

/**
 * A small HTTP proxy on 127.0.0.1: plain requests (absolute-form), CONNECT tunnels and upgrades (websockets, for a
 * dev server's live reload). Every request carries the credential; `route` says where each one goes, if anywhere.
 */
export class SlotProxy {
  private server: Server | null = null
  private sockets = new Set<Socket | Duplex>()
  private expected: Buffer
  readonly username = 'flow'
  readonly password = randomBytes(24).toString('hex')
  port = 0

  constructor(private route: Route) {
    this.expected = Buffer.from(`Basic ${Buffer.from(`${this.username}:${this.password}`).toString('base64')}`)
  }

  async start(): Promise<number> {
    if (this.server) return this.port
    const server = createServer((req, res) => void this.plain(req, res))
    server.on('connect', (req, socket, head) => void this.tunnel(req, socket, head))
    server.on('upgrade', (req, socket, head) => void this.upgrade(req, socket, head))
    server.on('connection', (s) => {
      this.sockets.add(s)
      s.on('close', () => this.sockets.delete(s))
    })
    this.server = server
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
    this.port = (server.address() as { port: number }).port
    return this.port
  }

  /** Whether the request carries this run's credential (compared in constant time). */
  private authorized(req: IncomingMessage): boolean {
    const got = Buffer.from(String(req.headers['proxy-authorization'] ?? ''))
    return got.length === this.expected.length && timingSafeEqual(got, this.expected)
  }

  private async where(host: string, port: number, tunnel: boolean, again = false): Promise<Hop> {
    const r = await this.route(host, port, tunnel, again)
    if (r === 'refuse') throw new Refused(403, 'This proxy only reaches the card’s app.')
    return r === 'direct' ? { host, port, forward: false } : { host: '127.0.0.1', port: r, forward: true }
  }

  private async plain(req: IncomingMessage, res: ServerResponse) {
    // Origin-form ("GET / HTTP/1.1"): not a proxy request, e.g. a page whose name resolved to 127.0.0.1.
    if (!/^https?:\/\//i.test(req.url ?? '')) {
      res.writeHead(400, { 'Content-Type': 'text/plain' }).end('Not a page.')
      return
    }
    if (!this.authorized(req)) {
      res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="flow"', 'Content-Type': 'text/plain' }).end('Proxy authentication required.')
      return
    }
    const headers = { ...req.headers }
    delete headers['proxy-connection']
    delete headers['proxy-authorization']
    const failed = (e: unknown) => {
      if (!res.headersSent) res.writeHead(e instanceof Refused ? e.status : 502, { 'Content-Type': 'text/plain' })
      res.end(String((e as Error).message))
    }
    const send = async (again: boolean) => {
      const url = new URL(req.url!)
      const to = await this.where(url.hostname, Number(url.port || defaultPort(url.protocol)), false, again)
      const out = httpRequest({ host: to.host, port: to.port, method: req.method, path: `${url.pathname}${url.search}`, headers }, (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers)
        up.pipe(res)
      })
      out.on('error', (e) => (to.forward && !again && refused(e) ? void send(true).catch(failed) : failed(e)))
      // The body only once it is connected: a request nothing took still has its body to send again.
      const body = () => (req.destroyed ? out.destroy() : req.pipe(out))
      out.on('socket', (s) => (s.connecting ? s.once('connect', body) : body()))
    }
    await send(false).catch(failed)
  }

  /** The connection a CONNECT or an upgrade may have, or the status line that refuses it. */
  private async tunnelTarget(req: IncomingMessage, host: string, port: number): Promise<Socket | string> {
    if (!this.authorized(req)) return 'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="flow"\r\n\r\n'
    try {
      const to = await this.where(host, port, true)
      return await dial(to).catch(async (e) => {
        if (!to.forward || !refused(e)) throw e
        return dial(await this.where(host, port, true, true))
      })
    } catch (e) {
      return e instanceof Refused ? 'HTTP/1.1 403 Forbidden\r\n\r\n' : 'HTTP/1.1 502 Bad Gateway\r\n\r\n'
    }
  }

  private async tunnel(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const [host, portText] = splitHostPort(req.url ?? '')
    socket.on('error', () => socket.destroy())
    const up = await this.tunnelTarget(req, host, Number(portText || 443))
    if (typeof up === 'string') return void socket.end(up)
    this.join(up, socket, 'HTTP/1.1 200 Connection Established\r\n\r\n', head)
  }

  private async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    let url: URL
    try {
      if (!/^(https?|wss?):\/\//i.test(req.url ?? '')) throw new Error('origin-form')
      url = new URL(req.url!)
    } catch {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
      return
    }
    const up = await this.tunnelTarget(req, url.hostname, Number(url.port || defaultPort(url.protocol)))
    if (typeof up === 'string') return void socket.end(up)
    const lines = [`${req.method} ${url.pathname}${url.search} HTTP/1.1`]
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (!/^proxy-/i.test(req.rawHeaders[i])) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`)
    }
    up.write(`${lines.join('\r\n')}\r\n\r\n`)
    this.join(up, socket, '', head)
  }

  /** The two ends of a tunnel joined, `first` said to the client; one ending ends the other. */
  private join(up: Socket, socket: Duplex, first: string, head: Buffer) {
    this.sockets.add(up)
    const end = () => {
      up.destroy()
      socket.destroy()
    }
    up.on('error', end)
    socket.on('error', end)
    up.on('close', () => {
      this.sockets.delete(up)
      socket.destroy()
    })
    socket.on('close', () => up.destroy())
    // The client can have left while the connection was made.
    if (socket.destroyed) return void up.destroy()
    if (first) socket.write(first)
    if (head.length) up.write(head)
    up.pipe(socket)
    socket.pipe(up)
  }

  dispose() {
    for (const s of this.sockets) s.destroy()
    this.sockets.clear()
    this.server?.close()
    this.server = null
  }
}

/** A connection to `to`, once it is made. */
function dial(to: Hop): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = connect(to.port, to.host, () => {
      s.off('error', reject)
      resolve(s)
    })
    s.once('error', reject)
  })
}

function splitHostPort(text: string): [string, string] {
  const m = /^\[([^\]]+)\]:(\d+)$/.exec(text) ?? /^([^:]+):(\d+)$/.exec(text)
  return m ? [m[1], m[2]] : [text, '']
}

/** A remote card's session: one per machine, stack and slot, apart from this Mac's cards' sessions. */
export function remotePartition(machine: string, slot: EngineSlot): string {
  return partitionFor(`${machine}-${slot.stack ?? 'app'}`, slot.slot ?? null, slot.url)
}

/** The `ssh` resolver: one machine's cards' apps, through that machine's SSH connection. */
export class SshResolver implements PreviewResolver {
  readonly kind = 'ssh' as const
  private proxy: SlotProxy | null = null
  private proxied = new Set<string>()
  /** The machine's ports the cards' apps use (web, API and their pages): the only ones the proxy reaches. */
  private mapped = new Set<number>()
  private onStatus = (s: MachineStatus) => s.host === this.machine && s.state === 'closed' && this.dispose()
  private closedHandlers: (() => void)[] = []

  constructor(readonly machine: string, private ssh: SshManager, private setProxy: SetProxy = electronSetProxy,
    private auth: ProxyAuth = electronProxyAuth()) {
    // The machine closed for good: its proxy and its credential go with it.
    ssh.on('status', this.onStatus)
  }

  /** Called once when this resolver closes (its machine closed, or dispose). */
  onClose(f: () => void) {
    this.closedHandlers.push(f)
  }

  private route: Route = async (host, port, tunnel, again) => {
    if (isLoopback(host)) {
      if (!this.mapped.has(port)) return 'refuse'
      // A page is hundreds of requests: each goes to the forward as it is, which is checked only when nothing took one.
      return (again ? null : this.ssh.localPort(this.machine, port)) ?? this.ssh.forward(this.machine, port)
    }
    // Elsewhere (an outside sign-in) as it is; a tunnel only ever goes to the app.
    return tunnel ? 'refuse' : 'direct'
  }

  private async started(): Promise<SlotProxy> {
    if (!this.proxy) this.proxy = new SlotProxy(this.route)
    await this.proxy.start()
    return this.proxy
  }

  async resolve(slot: EngineSlot): Promise<Resolved | null> {
    if (slot.state !== 'running' || !slot.url || !/^https?:\/\//.test(slot.url)) return null
    // The app's own ports, forwarded first so the first page load does not wait on them, then its pages' (a mail
    // inbox, a database admin): each page's port joins the ports the proxy reaches, as a mock's does.
    for (const u of [slot.url, slot.api, ...toStackPages(slot.pages).map((p) => p.url)]) {
      if (!u) continue
      const x = new URL(u)
      if (!isLoopback(x.hostname)) continue
      const port = Number(x.port || defaultPort(x.protocol))
      this.mapped.add(port)
      await this.ssh.forward(this.machine, port)
    }
    const partition = remotePartition(this.machine, slot)
    if (!this.proxied.has(partition)) {
      const proxy = await this.started()
      this.auth.allow({ host: '127.0.0.1', port: proxy.port, username: proxy.username, password: proxy.password }, partition)
      await this.setProxy(partition, { mode: 'fixed_servers', proxyRules: `http=127.0.0.1:${proxy.port}`, proxyBypassRules: '<-loopback>' })
      this.proxied.add(partition)
    }
    return { url: firstPage(slot) ?? slot.url, partition }
  }

  /** The agent browser's debugging endpoint on the machine, through a forward of its port. */
  async cdpEndpoint(endpoint: string): Promise<string> {
    const u = new URL(endpoint)
    const local = await this.ssh.forward(this.machine, Number(u.port || defaultPort(u.protocol)))
    return `${u.protocol}//127.0.0.1:${local}${u.pathname === '/' ? '' : u.pathname}`
  }

  dispose() {
    this.ssh.off('status', this.onStatus)
    if (this.proxy) {
      this.auth.revoke(this.proxy.port)
      this.proxy.dispose()
      this.proxy = null
    }
    this.proxied.clear()
    this.mapped.clear()
    for (const f of this.closedHandlers.splice(0)) f()
  }
}

/** This Mac's cards through `local`, each other machine's through its own SshResolver, by the slot's `machine`. */
export class MachineResolvers implements PreviewResolver {
  readonly kind = 'machines' as const
  private remote = new Map<string, SshResolver>()

  constructor(private local: PreviewResolver, private ssh: SshManager, private setProxy: SetProxy = electronSetProxy,
    private auth: ProxyAuth = electronProxyAuth()) {}

  private of(machine: string | null | undefined): PreviewResolver {
    if (!machine) return this.local
    let r = this.remote.get(machine)
    if (!r) {
      const made = new SshResolver(machine, this.ssh, this.setProxy, this.auth)
      made.onClose(() => this.remote.get(machine) === made && this.remote.delete(machine))
      this.remote.set(machine, made)
      r = made
    }
    return r
  }

  resolve(slot: EngineSlot): Promise<Resolved | null> {
    return this.of(slot.machine).resolve(slot)
  }

  cdpEndpoint(endpoint: string, machine?: string | null): Promise<string> {
    return this.of(machine).cdpEndpoint(endpoint)
  }

  dispose() {
    for (const r of this.remote.values()) r.dispose()
    this.remote.clear()
    this.local.dispose()
  }
}
