// Other machines (design.md section 13): one SSH connection per machine, through the system `ssh` so the person's
// ~/.ssh/config, keys and agent apply as they do in a terminal. Everything to a machine rides one multiplexed
// connection (ControlMaster), as flow's own ssh_shared does, and by default on the same control socket, so the app
// and the flow CLI share it. The manager:
//   - keeps the connection up: when it drops it reconnects with backoff, and after the Mac wakes it checks at once;
//   - forwards remote ports to local ephemeral ones, and puts every forward back after a reconnect, on the same
//     local port when it is still free;
//   - runs commands on the machine (with flow's and Homebrew's folders on PATH, as flow's `remote` does);
//   - forwards the machine's `flow home` from `flow machine home <host> --json` (its port and token);
//   - learns the machine's time zone once per connection, so its times show in this Mac's (machinetime.ts).
// It has no Electron in it: the main process wires sleep and wake (powerMonitor) to wake().
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { reachProblem } from '../shared/machines'
import { parseZone, ZONE_COMMAND, type MachineZone } from './machinetime'

/**
 * Why a call to another machine failed, in the words the app shows (design.md section 13: never ssh's own words, ports
 * or commands in the main text); what ssh or flow said is kept in `details`, for a Details disclosure and the log.
 */
export class MachineError extends Error {
  constructor(message: string, readonly details: string | null) {
    super(message)
    this.name = 'MachineError'
  }
}

/** A connection to `host` that failed or dropped, as a MachineError: "Can't reach gpu-1. Is it on and on this network?" */
export function unreachable(host: string, raw: string | null): MachineError {
  return new MachineError(reachProblem({ this: false, name: host, host, id: host, error: raw }).line, raw)
}

/** What `flow machine home <host> --json` prints. */
/** Flow's own SSH key: Add a machine puts it on a machine it signed in to with the password, so nobody sets up SSH by
 * hand. As lib/flowmachines.py's identity_options: once it exists, ssh is told of it after the keys it tries by itself
 * (naming one key stops ssh trying the defaults). A machine's host key is taken the first time it is seen, and only
 * then. */
export const FLOW_KEY = 'flow_ed25519'
const DEFAULT_KEYS = ['id_rsa', 'id_ecdsa', 'id_ecdsa_sk', 'id_ed25519', 'id_ed25519_sk', 'id_xmss', 'id_dsa']

export function flowKeyPath(home = process.env.HOME || homedir()): string {
  return join(home, '.ssh', FLOW_KEY)
}

export function identityArgs(home = process.env.HOME || homedir()): string[] {
  const args = ['-o', 'StrictHostKeyChecking=accept-new']
  if (!existsSync(flowKeyPath(home))) return args
  for (const k of [...DEFAULT_KEYS, FLOW_KEY]) if (existsSync(join(home, '.ssh', k))) args.push('-i', join(home, '.ssh', k))
  return args
}

export interface HomeInfo {
  host: string
  remote_port: number
  token: string
  version?: string | null
  page_key?: string | null
}

/** A machine's flow home, as this Mac reaches it: a local port forwarded to it, and its token. */
export interface HomeEndpoint {
  port: number
  token: string
  version?: string
}

export type ConnectionState = 'connecting' | 'up' | 'down' | 'closed'

export interface MachineStatus {
  host: string
  state: ConnectionState
  /** Why it is down, in ssh's words (its last line of output). */
  error: string | null
  /** Reconnect attempts since it was last up. */
  attempt: number
  /** When it reconnects next (ms since epoch), while down. */
  retryAt: number | null
}

export interface RunResult {
  code: number
  stdout: string
  stderr: string
}

export interface RetryTimer {
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

const realTimer: RetryTimer = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
}

export interface SshOptions {
  /** The ssh binary (default `ssh`, found on PATH). */
  ssh?: string
  /** The control socket's path, with ssh's %C / %h tokens (default ~/.ssh/flow-cm-%C, flow's own). Keep it short:
   * a unix socket's path has room for about 100 characters. */
  controlPath?: string
  /** The environment ssh runs in (the person's login environment: SSH_AUTH_SOCK, PATH). */
  env?: () => Promise<NodeJS.ProcessEnv> | NodeJS.ProcessEnv
  /** Reconnect backoff in ms: the first wait, doubled up to max. */
  backoff?: { first: number; max: number }
  /** The timer the backoff waits on (default setTimeout); a test passes its own to step through the retries. */
  timer?: RetryTimer
  /** How long a connection may take before it counts as failed (ms). */
  connectTimeout?: number
  /** `flow machine home <host> --json` (default: run by the local flow CLI at `flow`). */
  homeInfo?: (host: string) => Promise<HomeInfo>
  /** The local flow CLI, for the default homeInfo. */
  flow?: string
}

/** flow's `REMOTE_PATH`: a non-login SSH session leaves these out of PATH. */
const REMOTE_PATH = 'PATH="$HOME/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; export PATH; '
/** Room in a unix socket path (sun_path is 104 bytes on macOS, with a terminating NUL). */
const SOCKET_ROOM = 103

export function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'"'"'`)}'`
}

/** A free local port, from the system. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port
      s.close(() => resolve(port))
    })
  })
}

/** The control path with its tokens filled in as long as they can get: whether a socket fits. */
export function controlPathFits(template: string, host: string): boolean {
  const longest = template.replace(/%C/g, 'x'.repeat(40)).replace(/%h/g, host).replace(/%[a-zA-Z%]/g, 'x'.repeat(32))
  return Buffer.byteLength(longest) <= SOCKET_ROOM
}

/** ssh's last meaningful line: what to say when a connection fails. */
export function lastLine(text: string): string | null {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^Warning: Permanently added/.test(l))
  return lines.length ? lines[lines.length - 1] : null
}

interface Forward {
  remoteHost: string
  remotePort: number
  local: number
  /** In place on the current connection. */
  live: boolean
}

/** A forward's `-L` spec, bound to this Mac's loopback by name: without a bind address ssh follows GatewayPorts from
 * ~/.ssh/config, and `GatewayPorts yes` there would open the machine's flow home and its cards' apps to the network. */
export function forwardSpec(f: { local: number; remoteHost: string; remotePort: number }): string {
  return `127.0.0.1:${f.local}:${f.remoteHost}:${f.remotePort}`
}

/** Runs a command to its end with `input` on its stdin; never throws, its exit code and stderr say what failed. */
export function runProcess(cmd: string, args: string[], env: NodeJS.ProcessEnv, input?: string, timeout = 60_000): Promise<RunResult> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => p.kill('SIGTERM'), timeout)
    p.stdout.on('data', (d) => (stdout += d))
    p.stderr.on('data', (d) => (stderr += d))
    p.on('error', (e) => {
      clearTimeout(timer)
      resolve({ code: 127, stdout, stderr: stderr + String(e.message) })
    })
    p.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? 255, stdout, stderr })
    })
    // A child that exits before reading all its input makes the write fail (EPIPE). Unheard, that error would take
    // down the main process; the exit code and stderr already say what went wrong.
    p.stdin.on('error', () => {})
    p.stdin.end(input ?? '')
  })
}

/** One machine: its connection, its forwards, its flow home. */
class Machine {
  status: MachineStatus
  private master: ChildProcess | null = null
  private retry: unknown = null
  private ready: Promise<void> | null = null
  private settle: { ok: () => void; fail: (e: Error) => void } | null = null
  private forwards = new Map<string, Forward>()
  private home: Promise<HomeInfo> | null = null
  /** The machine's time zone, asked once per connection (machinetime.ts). */
  private zone: Promise<MachineZone | null> | null = null
  private closed = false
  private stderr = ''

  constructor(readonly host: string, private mgr: SshManager) {
    this.status = { host, state: 'connecting', error: null, attempt: 0, retryAt: null }
  }

  private set(patch: Partial<MachineStatus>) {
    this.status = { ...this.status, ...patch }
    this.mgr.emit('status', this.status)
  }

  private get path() {
    return this.mgr.controlPath
  }

  private base(): string[] {
    return ['-o', `ControlPath=${this.path}`, '-o', 'BatchMode=yes', ...identityArgs()]
  }

  /** Resolves once the connection is up; rejects when this attempt fails (the machine keeps retrying). */
  connected(): Promise<void> {
    if (this.closed) return Promise.reject(new Error(`${this.host} is closed`))
    if (this.status.state === 'up') return Promise.resolve()
    if (this.ready) return this.ready
    // Down and waiting out the backoff: say why now rather than hammer the machine.
    if (this.retry) return Promise.reject(unreachable(this.host, this.status.error))
    this.ready = this.start()
    return this.ready
  }

  private async start(): Promise<void> {
    if (this.retry) this.mgr.timer.clear(this.retry)
    this.retry = null
    this.set({ state: 'connecting', retryAt: null })
    // A connection to this host closed a moment ago may still be exiting: joining it would end with it.
    await this.mgr.exited(this.host)
    const env = await this.mgr.environment()
    this.stderr = ''
    const args = [
      '-N', ...this.base(),
      '-o', 'ControlMaster=auto', '-o', 'ControlPersist=no',
      '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
      '-o', `ConnectTimeout=${Math.ceil(this.mgr.connectTimeout / 1000)}`,
      this.host
    ]
    const p = spawn(this.mgr.ssh, args, { env, stdio: ['ignore', 'ignore', 'pipe'] })
    this.master = p
    p.stderr?.on('data', (d) => (this.stderr = (this.stderr + d).slice(-4000)))
    const done = new Promise<void>((ok, fail) => (this.settle = { ok, fail }))
    p.on('error', (e) => this.lost(p, e.message))
    // 'close', not 'exit': by then ssh's last stderr line, the reason, has been read.
    p.on('close', () => this.lost(p, lastLine(this.stderr) ?? 'The connection closed.'))
    // Up once the control socket answers; the master process stays as the connection.
    const deadline = Date.now() + this.mgr.connectTimeout
    void (async () => {
      while (this.master === p && Date.now() < deadline) {
        if (await this.check(env)) {
          if (this.master !== p) return
          this.set({ state: 'up', error: null, attempt: 0, retryAt: null })
          await this.restoreForwards(env)
          this.settle?.ok()
          this.settle = null
          return
        }
        await new Promise((r) => setTimeout(r, 150))
      }
      if (this.master === p) {
        this.stderr += '\nThe connection timed out.'
        p.kill('SIGTERM')
      }
    })()
    return done
  }

  private async check(env?: NodeJS.ProcessEnv): Promise<boolean> {
    const r = await runProcess(this.mgr.ssh, ['-O', 'check', ...this.base(), this.host], env ?? (await this.mgr.environment()), '', 5000)
    return r.code === 0
  }

  /** The master ended: down, and try again after the backoff (unless closed). */
  private lost(p: ChildProcess, why: string) {
    if (this.master !== p) return
    this.master = null
    this.ready = null
    this.zone = null
    for (const f of this.forwards.values()) f.live = false
    if (this.closed) {
      this.set({ state: 'closed', retryAt: null })
      return
    }
    const attempt = this.status.attempt + 1
    const wait = Math.min(this.mgr.backoff.max, this.mgr.backoff.first * 2 ** (attempt - 1))
    this.set({ state: 'down', error: why, attempt, retryAt: Date.now() + wait })
    this.settle?.fail(unreachable(this.host, why))
    this.settle = null
    this.retry = this.mgr.timer.set(() => {
      this.retry = null
      if (this.closed || this.master) return
      this.ready = this.start()
      this.ready.catch(() => {})
    }, wait)
  }

  /** After a sleep: a connection that no longer answers is dropped and made again now, not after its keepalives. */
  async wake() {
    if (this.closed) return
    if (this.status.state === 'up' && (await this.check())) return
    const p = this.master
    if (p) {
      this.master = null
      this.ready = null
      this.zone = null
      p.kill('SIGTERM')
      for (const f of this.forwards.values()) f.live = false
    }
    if (this.retry) this.mgr.timer.clear(this.retry)
    this.retry = null
    this.status = { ...this.status, attempt: 0 }
    this.ready = this.start()
    this.ready.catch(() => {})
  }

  private key(remoteHost: string, remotePort: number) {
    return `${remoteHost}:${remotePort}`
  }

  private async place(f: Forward, env: NodeJS.ProcessEnv): Promise<boolean> {
    const r = await runProcess(this.mgr.ssh, ['-O', 'forward', '-L', forwardSpec(f), ...this.base(), this.host], env, '', 10_000)
    f.live = r.code === 0
    if (!f.live) this.stderr = (this.stderr + '\n' + r.stderr).slice(-4000)
    return f.live
  }

  private async restoreForwards(env: NodeJS.ProcessEnv) {
    for (const f of this.forwards.values()) {
      if (f.live) continue
      if (!(await this.place(f, env))) {
        // Its local port was taken while the machine was away: another one, and say so.
        const was = f.local
        f.local = await freePort()
        if (await this.place(f, env)) this.mgr.emit('forward', { host: this.host, remotePort: f.remotePort, local: f.local, was })
      }
    }
  }

  /** A local port forwarded to remoteHost:remotePort as the machine sees it; the same one on every call. */
  async forward(remotePort: number, remoteHost = '127.0.0.1'): Promise<number> {
    await this.connected()
    const key = this.key(remoteHost, remotePort)
    let f = this.forwards.get(key)
    if (f?.live) return f.local
    const env = await this.mgr.environment()
    if (!f) {
      f = { remoteHost, remotePort, local: await freePort(), live: false }
      this.forwards.set(key, f)
    }
    for (let i = 0; i < 3 && !f.live; i++) {
      if (await this.place(f, env)) break
      f.local = await freePort()
    }
    if (!f.live) {
      throw new MachineError(`Couldn't connect to it on ${this.host}. Try again in a moment.`,
        `Couldn't forward port ${remotePort} from ${this.host}: ${lastLine(this.stderr) ?? 'ssh refused it.'}`)
    }
    return f.local
  }

  /** Where a forward is now (it can move after a reconnect), or null. */
  localPort(remotePort: number, remoteHost = '127.0.0.1'): number | null {
    return this.forwards.get(this.key(remoteHost, remotePort))?.local ?? null
  }

  async unforward(remotePort: number, remoteHost = '127.0.0.1') {
    const key = this.key(remoteHost, remotePort)
    const f = this.forwards.get(key)
    if (!f) return
    this.forwards.delete(key)
    if (f.live && this.status.state === 'up') {
      await runProcess(this.mgr.ssh, ['-O', 'cancel', '-L', forwardSpec(f), ...this.base(), this.host],
        await this.mgr.environment(), '', 5000)
    }
  }

  /** ssh's arguments for an interactive terminal on the machine (design.md, "Terminals"): a pseudo-terminal there
   * (`-tt`), over this connection, running `command` in the person's own shell. */
  async ttyArgs(command: string): Promise<string[]> {
    await this.connected()
    return [...this.base(), '-o', 'ControlMaster=no', '-tt', this.host, command]
  }

  async run(command: string, input?: string, timeout?: number): Promise<RunResult> {
    await this.connected()
    const args = [...this.base(), '-o', 'ControlMaster=no', this.host, `sh -c ${shellQuote(REMOTE_PATH + command)}`]
    return runProcess(this.mgr.ssh, args, await this.mgr.environment(), input, timeout)
  }

  /** The machine's time zone, asked once per connection; null when it gives none (its times then show as they come).
   * Not reaching it (ssh's 255, or no connection) is not kept: the next call asks again. */
  timeZone(): Promise<MachineZone | null> {
    if (!this.zone) {
      const p = this.run(ZONE_COMMAND, undefined, 10_000).then((r) => {
        if (r.code === 255) throw new Error(lastLine(r.stderr) ?? 'ssh failed')
        return r.code === 0 ? parseZone(r.stdout) : null
      })
      this.zone = p
      p.catch(() => this.zone === p && (this.zone = null))
    }
    return this.zone.catch(() => null)
  }

  /** The machine's flow home through a forward. The machine's answer (port, token) is kept until `fresh` (it
   * restarted, or its token changed); the forward is looked up each time, since it can move after a reconnect. */
  async flowHome(fresh = false): Promise<HomeEndpoint> {
    if (!this.home || fresh) {
      const p = this.mgr.homeInfo(this.host).then((info) => {
        if (!info?.remote_port || !info.token) throw new MachineError(`Flow on ${this.host} isn't answering. Set up on Machines checks it.`, `${this.host} gave no flow home port and token.`)
        return info
      })
      this.home = p
      p.catch(() => this.home === p && (this.home = null))
    }
    const info = await this.home
    const port = await this.forward(Number(info.remote_port))
    return { port, token: info.token, version: info.version ?? undefined }
  }

  /** Closes for good; resolves once the connection's process has exited. */
  close(): Promise<void> {
    this.closed = true
    if (this.retry) this.mgr.timer.clear(this.retry)
    this.retry = null
    const p = this.master
    this.master = null
    this.ready = null
    const gone = p && p.exitCode === null && p.signalCode === null
      ? new Promise<void>((ok) => {
          const t = setTimeout(ok, 5000)
          p.once('exit', () => {
            clearTimeout(t)
            ok()
          })
        })
      : Promise.resolve()
    p?.kill('SIGTERM')
    this.set({ state: 'closed', retryAt: null })
    return gone
  }
}

/**
 * Every machine's SSH connection. Events: `status` (MachineStatus) on every change, and `forward`
 * ({host, remotePort, local, was}) when a forward had to move to another local port after a reconnect.
 */
export class SshManager extends EventEmitter {
  readonly ssh: string
  readonly controlPath: string
  readonly backoff: { first: number; max: number }
  readonly timer: RetryTimer
  readonly connectTimeout: number
  private machines = new Map<string, Machine>()
  /** Hosts whose closed connection is still exiting. */
  private closing = new Map<string, Promise<void>>()
  private envFn: () => Promise<NodeJS.ProcessEnv> | NodeJS.ProcessEnv
  private homeFn: ((host: string) => Promise<HomeInfo>) | undefined
  private flowCli: string

  constructor(opts: SshOptions = {}) {
    super()
    this.ssh = opts.ssh ?? 'ssh'
    this.controlPath = opts.controlPath ?? join(homedir(), '.ssh', 'flow-cm-%C')
    this.backoff = opts.backoff ?? { first: 1000, max: 30_000 }
    this.timer = opts.timer ?? realTimer
    this.connectTimeout = opts.connectTimeout ?? 15_000
    this.envFn = opts.env ?? (() => process.env)
    this.homeFn = opts.homeInfo
    this.flowCli = opts.flow ?? 'flow'
  }

  async environment(): Promise<NodeJS.ProcessEnv> {
    return this.envFn()
  }

  /** `flow machine home <host> --json`, by the local flow CLI (it starts flow home there when needed). */
  async homeInfo(host: string): Promise<HomeInfo> {
    if (this.homeFn) return this.homeFn(host)
    const r = await runProcess(this.flowCli, ['machine', 'home', host, '--json'], await this.environment(), '', 120_000)
    const last = r.stdout.trim().split('\n').pop() ?? ''
    try {
      const info = JSON.parse(last) as HomeInfo
      if (r.code === 0 && info.remote_port && info.token) return info
    } catch {
      // not JSON: the error below says what flow said
    }
    const said = lastLine(r.stderr || r.stdout) ?? `flow machine home ${host} failed (exit ${r.code}).`
    // ssh not reaching it says so plainly; anything else is Flow there not answering.
    throw /could not reach|ssh:|connect to host|resolve hostname|timed out|refused|denied/i.test(said) ? unreachable(host, said)
      : new MachineError(`Flow on ${host} isn't answering. Set up on Machines checks it.`, said)
  }

  private get(host: string): Machine {
    if (!/^[\w.@:%+-]+$/.test(host) || host.startsWith('-')) throw new Error(`Not a machine name: ${host}`)
    let m = this.machines.get(host)
    if (!m) {
      if (!controlPathFits(this.controlPath, host)) {
        throw new Error(`The SSH control path for ${host} is too long for a socket; set a shorter one.`)
      }
      mkdirSync(dirname(this.controlPath.replace(/%[a-zA-Z%]/g, 'x')), { recursive: true, mode: 0o700 })
      m = new Machine(host, this)
      this.machines.set(host, m)
    }
    return m
  }

  /** Connects (once) and resolves when the connection is up. */
  connect(host: string): Promise<void> {
    return this.get(host).connected()
  }

  status(host: string): MachineStatus | null {
    return this.machines.get(host)?.status ?? null
  }

  list(): MachineStatus[] {
    return [...this.machines.values()].map((m) => m.status)
  }

  forward(host: string, remotePort: number, remoteHost?: string): Promise<number> {
    return this.get(host).forward(remotePort, remoteHost)
  }

  localPort(host: string, remotePort: number, remoteHost?: string): number | null {
    return this.machines.get(host)?.localPort(remotePort, remoteHost) ?? null
  }

  unforward(host: string, remotePort: number, remoteHost?: string): Promise<void> {
    return this.machines.get(host)?.unforward(remotePort, remoteHost) ?? Promise.resolve()
  }

  run(host: string, command: string, input?: string, timeout?: number): Promise<RunResult> {
    return this.get(host).run(command, input, timeout)
  }

  /** The command line for an interactive terminal on `host`, running `command` there: ssh and its arguments. It
   * connects first, so a machine that can't be reached says so (a MachineError) before anything starts. */
  async ttyCommand(host: string, command: string): Promise<string[]> {
    return [this.ssh, ...(await this.get(host).ttyArgs(command))]
  }

  /** The machine's flow home as this Mac reaches it. */
  home(host: string, fresh = false): Promise<HomeEndpoint> {
    return this.get(host).flowHome(fresh)
  }

  /** The machine's time zone (machinetime.ts), learned once per connection; null when it can't be learned. */
  timeZone(host: string): Promise<MachineZone | null> {
    return this.get(host).timeZone()
  }

  /** After the Mac wakes (or the network changes): every connection checked now, the dead ones made again. */
  async wake(): Promise<void> {
    await Promise.all([...this.machines.values()].map((m) => m.wake()))
  }

  /** Resolves once a closed connection to `host` has exited (at once when there is none). */
  exited(host: string): Promise<void> {
    return this.closing.get(host) ?? Promise.resolve()
  }

  /** Closes one machine's connection, for good (a later connect makes a new one). */
  close(host: string) {
    const m = this.machines.get(host)
    if (!m) return
    this.machines.delete(host)
    const gone = m.close().finally(() => this.closing.get(host) === gone && this.closing.delete(host))
    this.closing.set(host, gone)
  }

  dispose() {
    for (const host of [...this.machines.keys()]) this.close(host)
    this.removeAllListeners()
  }
}
