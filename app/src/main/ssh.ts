// Other machines (design.md section 13): one SSH connection per machine, through the system `ssh` so the person's
// ~/.ssh/config, keys and agent apply as they do in a terminal. Everything to a machine rides one multiplexed
// connection (ControlMaster), as flow's own ssh_shared does, and by default on the same control socket, so the app
// and the flow CLI share it. The manager:
//   - keeps the connection up: when it drops it reconnects with backoff, and after the Mac wakes it checks at once;
//   - forwards remote ports to local ephemeral ones, and puts every forward back after a reconnect, on the same
//     local port when it is still free. ssh can also lose a forward and keep the connection, so one is checked before
//     it is handed out, and after a wake, and put back the same way (ensure);
//   - runs commands on the machine (with flow's and Homebrew's folders on PATH, as flow's `remote` does);
//   - forwards the machine's `flow home` from `flow machine home <host> --json` (its port and token);
//   - learns the machine's time zone once per connection, so its times show in this Mac's (machinetime.ts).
// It has no Electron in it: the main process wires sleep and wake (powerMonitor) to wake().
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { homedir, hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { linkProblem, LinkListError } from '../shared/link'
import { reachProblem } from '../shared/machines'
import { linkArgs } from './link'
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

/**
 * What every ssh call to `host` carries besides its own options: Flow's key and its host-key rule (identityArgs),
 * and, for a machine reached through remote access, the pipe its connection goes through and the name its host key
 * is remembered under (link.ts linkArgs: exactly `-o ProxyCommand=<pipe> -o HostKeyAlias=flow-<device id>`, and
 * nothing for any other machine). Every ssh the app starts is built from this, or adds linkArgs itself where it must
 * not offer a key (tests/unit/link-guard.test.ts checks that). Throws LinkListError when the list of those machines
 * can't be read: such a machine is never dialled directly.
 */
export function hostArgs(host: string, home = process.env.HOME || homedir()): string[] {
  return [...identityArgs(home), ...linkArgs(host)]
}

/** Flow's own key on this computer, made the first time it is needed (as Set up's sign-in makes it, setup-remote.ts
 * ensureKey): a machine that joins remote access is told to take it, so Flow reaches it with no SSH set up by hand. */
export async function ensureFlowKey(env: NodeJS.ProcessEnv, home = process.env.HOME || homedir()): Promise<void> {
  const key = flowKeyPath(home)
  if (existsSync(key)) return
  mkdirSync(dirname(key), { recursive: true, mode: 0o700 })
  const r = await runProcess('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `flow@${hostname().replace(/\.local$/, '')}`, '-f', key], env, '', 30_000)
  if (r.code !== 0) throw new Error(`Couldn't make Flow's key on this computer: ${lastLine(r.stderr || r.stdout) ?? 'ssh-keygen stopped'}`)
}

/** Flow's own public key, as one line of authorized_keys; the key pair is made first when there is none. */
export async function flowPublicKey(env: NodeJS.ProcessEnv, home = process.env.HOME || homedir()): Promise<string> {
  await ensureFlowKey(env, home)
  const key = flowKeyPath(home)
  if (existsSync(`${key}.pub`)) return readFileSync(`${key}.pub`, 'utf8').trim()
  // The public half's file is gone: the key itself still says it.
  const r = await runProcess('ssh-keygen', ['-y', '-f', key], env, '', 30_000)
  if (r.code !== 0 || !r.stdout.trim()) throw new Error(`Couldn't read Flow's key on this computer: ${lastLine(r.stderr || r.stdout) ?? 'ssh-keygen stopped'}`)
  return r.stdout.trim()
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
  /** Where the forward is now: it follows one that had to move. */
  readonly port: number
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
  /** How often a connection someone else holds at the control socket is checked (ms). */
  sharedCheck?: number
  /** `flow machine home <host> --json` (default: run by the local flow CLI at `flow`). */
  homeInfo?: (host: string) => Promise<HomeInfo>
  /** The local flow CLI, for the default homeInfo. */
  flow?: string
  /** Flow's own log, for a forward found lost: what happened, never the machine's name or ssh's words. */
  log?: (line: string) => void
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

/** Whether anything on this Mac listens on `port`. A refused connection says no; one that is taken and then closed says
 * yes: ssh took it, and it is the service at the forward's other end that is down. */
export function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ host: '127.0.0.1', port })
    const done = (yes: boolean) => {
      s.destroy()
      resolve(yes)
    }
    s.setTimeout(2000, () => done(false))
    s.on('connect', () => done(true))
    s.on('error', (e: NodeJS.ErrnoException) => done(e.code !== 'ECONNREFUSED'))
  })
}

/** The control path with its tokens filled in as long as they can get: whether a socket fits. */
export function controlPathFits(template: string, host: string): boolean {
  const longest = template.replace(/%C/g, 'x'.repeat(40)).replace(/%h/g, host).replace(/%[a-zA-Z%]/g, 'x'.repeat(32))
  return Buffer.byteLength(longest) <= SOCKET_ROOM
}

/** ssh's last meaningful line: what to say when a connection fails. */
export function lastLine(text: string): string | null {
  // What a machine wrote is shown to the person: no control character of it, and no more than a line's worth (as
  // lib/flowmachines.py last_line).
  // eslint-disable-next-line no-control-regex
  const lines = text.split(/\r?\n/).map((l) => l.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim()).filter((l) => l && !/^Warning: Permanently added/.test(l))
  return lines.length ? lines[lines.length - 1].slice(0, LAST_LINE_MAX) : null
}
const LAST_LINE_MAX = 300

/** Why an ssh call failed, from what it wrote: remote access's own line when there is one (`flow-link: <code>: …`,
 * which ssh follows with lines of its own that say less), else ssh's last line. As lib/flowmachines.py ssh_said. */
export function sshSaid(text: string): string | null {
  return linkProblem(text)?.line ?? lastLine(text)
}

/** How long remote access is given to say why (linkWhy), in ms. Its program answers a pipe within 20 s: a machine
 * that is not connected takes its 15 s dial, and that is the reason asked for most often, so a shorter wait would
 * lose it. As lib/flowlink.py WHY_TIMEOUT. */
export const LINK_WHY_TIMEOUT = 25_000

/**
 * Why remote access can't reach `host`, asked of remote access itself: its line (`flow-link: <code>: <words>`), or
 * null when the machine is not on remote access, when the connection through it works, and when it did not say.
 * For an ssh call that failed and wrote no such line. ssh hides the line on a shared connection that persists: with
 * ControlPath and ControlPersist set (the setup's calls, setup-remote.ts) it sends the pipe's stderr to /dev/null,
 * and only its own "Connection closed by UNKNOWN port 65535" is left. So the machine's pipe is run by itself, with
 * nothing to carry: its input is closed, and it gets `timeout` ms. It fails as it did under ssh and writes its line;
 * when the connection works it connects, sees the end of its input and exits 0. A list that can't be read gives the
 * line of that. Nothing is run for a machine that is not on the list. As lib/flowlink.py `why`.
 */
export async function linkWhy(host: string, env: NodeJS.ProcessEnv = process.env, timeout = LINK_WHY_TIMEOUT): Promise<string | null> {
  let pipe: string | undefined
  try {
    pipe = linkArgs(host).find((a) => a.startsWith('ProxyCommand='))?.slice('ProxyCommand='.length)
  } catch (e) {
    return e instanceof LinkListError ? e.line : null
  }
  if (!pipe) return null
  // A pipe that ended well carried a connection: there is nothing wrong with remote access to say.
  const asked = saidBy(pipe, env, timeout).then((r) => (r.code === 0 ? null : linkProblem(r.said)?.line ?? null))
  // The pipe is ended when its time is up, and its output is then waited for. Something the pipe started and left
  // running would hold that open, so the wait itself ends a moment later.
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((ok) => (timer = setTimeout(() => ok(null), timeout + 1000)))
  return Promise.race([asked, late]).finally(() => clearTimeout(timer))
}

/** As much of what a pipe says for itself as is kept (linkWhy): its line is a short one. */
const WHY_SAID_MAX = 64 * 1024

/** Runs a machine's pipe with nothing to carry and gives what it wrote for itself (stderr). What comes through it
 * from the machine (its stdout) is not read at all, and no more than WHY_SAID_MAX of its own words are kept: a
 * machine decides how much it sends. Never throws. */
function saidBy(pipe: string, env: NodeJS.ProcessEnv, timeout: number): Promise<{ code: number; said: string }> {
  return new Promise((resolve) => {
    const p = spawn(pipe, [], { env, stdio: ['ignore', 'ignore', 'pipe'] })
    let said = ''
    const timer = setTimeout(() => p.kill('SIGTERM'), timeout)
    p.stderr.on('data', (d) => {
      if (said.length < WHY_SAID_MAX) said = (said + String(d)).slice(0, WHY_SAID_MAX)
    })
    p.on('error', () => (clearTimeout(timer), resolve({ code: 127, said })))
    p.on('close', (code) => (clearTimeout(timer), resolve({ code: code ?? 255, said })))
  })
}

/** sshSaid for a call to `host` in which ssh itself failed (exit 255) on a shared connection that persists: when
 * what it wrote has no line of remote access's, remote access is asked why (linkWhy) before ssh's last line stands.
 * Once for that failure. As lib/flowmachines.py ssh_said with its host. */
export async function sshSaidTo(host: string, text: string, env?: NodeJS.ProcessEnv, timeout?: number): Promise<string | null> {
  return linkProblem(text)?.line ?? (await linkWhy(host, env, timeout)) ?? lastLine(text)
}

interface Forward {
  remoteHost: string
  remotePort: number
  /** Its port on this Mac; 0 until it is first in place. */
  local: number
  /** Placed on the current connection. ssh can still lose it, so `ensure` checks before anyone is given it. */
  live: boolean
  /** When it was placed (ms since epoch). */
  since: number
  /** Being checked or put in place; everyone who needs it meanwhile waits on this one. */
  ensuring: Promise<void> | null
}

/** A forward's `-L` spec, bound to this Mac's loopback by name: without a bind address ssh follows GatewayPorts from
 * ~/.ssh/config, and `GatewayPorts yes` there would open the machine's flow home and its cards' apps to the network. */
export function forwardSpec(f: { local: number; remoteHost: string; remotePort: number }): string {
  return `127.0.0.1:${f.local}:${f.remoteHost}:${f.remotePort}`
}

/** What a caller may add to a run: its output as it comes (both streams), and a signal that ends it early. */
export interface RunMore {
  onText?: (text: string) => void
  signal?: AbortSignal
}

/** Runs a command to its end with `input` on its stdin; never throws, its exit code and stderr say what failed. */
export function runProcess(cmd: string, args: string[], env: NodeJS.ProcessEnv, input?: string, timeout = 60_000, more: RunMore = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => p.kill('SIGTERM'), timeout)
    const stop = () => p.kill('SIGTERM')
    if (more.signal?.aborted) stop()
    else more.signal?.addEventListener('abort', stop, { once: true })
    p.stdout.on('data', (d) => {
      stdout += d
      more.onText?.(String(d))
    })
    p.stderr.on('data', (d) => {
      stderr += d
      more.onText?.(String(d))
    })
    p.on('error', (e) => {
      clearTimeout(timer)
      more.signal?.removeEventListener('abort', stop)
      resolve({ code: 127, stdout, stderr: stderr + String(e.message) })
    })
    p.on('close', (code) => {
      clearTimeout(timer)
      more.signal?.removeEventListener('abort', stop)
      resolve({ code: code ?? 255, stdout, stderr })
    })
    // A child that exits before reading all its input makes the write fail (EPIPE). Unheard, that error would take
    // down the main process; the exit code and stderr already say what went wrong.
    p.stdin.on('error', () => {})
    p.stdin.end(input ?? '')
  })
}

/** Ends `p`, an ssh; resolves once it has exited. One that won't end within 2 s is killed: left to exit later, it would
 * take the control socket of the connection that replaced it. */
function ended(p: ChildProcess): Promise<void> {
  if (p.pid === undefined || p.exitCode !== null || p.signalCode !== null) return Promise.resolve()
  return new Promise((ok) => {
    const t = setTimeout(() => p.kill('SIGKILL'), 2000)
    p.once('exit', () => {
      clearTimeout(t)
      ok()
    })
    p.kill('SIGTERM')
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
  /** Counts the starts: one that waited while another began leaves the connecting to it. */
  private starts = 0
  /** Resolves once the connection dropped last has exited. */
  private leaving: Promise<void> = Promise.resolve()
  private stderr = ''
  /** Whether the connection is one someone else holds at the socket (`borrow`), and the timer of its next check. */
  private borrowed = false
  private watching: ReturnType<typeof setTimeout> | null = null
  /** Counts the starts in a row whose ssh ended cleanly with no connection left at the socket. */
  private joins = 0

  constructor(readonly host: string, private mgr: SshManager) {
    this.status = { host, state: 'connecting', error: null, attempt: 0, retryAt: null }
  }

  /** Which connection there is now: the count of the start that made it (or found it, `borrow`); 0 with none. */
  private get current(): number {
    return this.master || this.borrowed ? this.starts : 0
  }

  private set(patch: Partial<MachineStatus>) {
    this.status = { ...this.status, ...patch }
    this.mgr.emit('status', this.status)
  }

  private get path() {
    return this.mgr.controlPath
  }

  private base(): string[] {
    return ['-o', `ControlPath=${this.path}`, '-o', 'BatchMode=yes', ...hostArgs(this.host)]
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
    const turn = ++this.starts
    // A connection to this host dropped or closed a moment ago may still be exiting: joining it would end with it, and
    // as it exits it removes the control socket, which by then would be this one's.
    await Promise.all([this.leaving, this.mgr.exited(this.host)])
    const env = await this.mgr.environment()
    // Closed, or begun again, meanwhile: only the last start makes a connection.
    if (this.closed || this.starts !== turn) {
      if (!this.closed && this.ready) return this.ready
      throw unreachable(this.host, 'The connection closed.')
    }
    this.stderr = ''
    let base: string[]
    try {
      base = this.base()
    } catch (e) {
      // Reached through remote access, and its list can't be read: not dialled, and tried again after the wait, as a
      // connection that failed is (the list is written again when remote access next starts).
      if (!(e instanceof LinkListError)) throw e
      this.lost(null, e.line)
      throw unreachable(this.host, e.line)
    }
    const args = [
      '-N', ...base,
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
    p.on('close', (code) => {
      // Ended cleanly, by itself: ssh found a connection at the socket already and left it there (`borrow`).
      if (code === 0 && this.master === p && !this.closed) void this.borrow(turn, env)
      else this.lost(p, sshSaid(this.stderr) ?? 'The connection closed.')
    })
    // Up once the control socket answers; the master process stays as the connection.
    const deadline = Date.now() + this.mgr.connectTimeout
    void (async () => {
      while (this.master === p && Date.now() < deadline) {
        if (await this.check(env)) {
          if (this.master !== p) return
          this.joins = 0
          this.set({ state: 'up', error: null, attempt: 0, retryAt: null })
          await this.ensureAll()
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
    let base: string[]
    try {
      base = this.base()
    } catch {
      // Its list can't be read: a connection that is up is dropped, since nothing may be checked or sent on it.
      return false
    }
    const r = await runProcess(this.mgr.ssh, ['-O', 'check', ...base, this.host], env ?? (await this.mgr.environment()), '', 5000)
    return r.code === 0
  }

  /**
   * This connection's ssh ended cleanly, by itself: a connection was at the socket already, someone else's (a setup's
   * or the engine's own, which stays a while after its last command, or another Flow's), and ssh joins that one and
   * exits at once. It is this machine's connection for as long as it answers, as one made here would be, and when it
   * no longer answers one is made here, now: nothing went down, so nothing waits out a backoff. Taking the socket from
   * it instead would end what runs on it, and two Flows would take it from each other in turn.
   */
  private async borrow(turn: number, env: NodeJS.ProcessEnv) {
    this.master = null
    this.borrowed = true
    const there = await this.check(env)
    // Closed, or begun again, meanwhile: that start has the connection.
    if (this.closed || this.starts !== turn || !this.borrowed) return
    if (!there) {
      // It went in that moment (or someone ended this ssh): made here now. A few times in a row, it counts as lost.
      if (++this.joins > 3) return this.down('The connection closed.')
      return this.remake()
    }
    this.joins = 0
    this.set({ state: 'up', error: null, attempt: 0, retryAt: null })
    await this.ensureAll()
    if (this.closed || this.starts !== turn || !this.borrowed) return
    this.settle?.ok()
    this.settle = null
    this.watch(turn)
  }

  /** Checks a borrowed connection again in a while: its end is not heard, as the end of one made here is. */
  private watch(turn: number) {
    this.watching = setTimeout(async () => {
      this.watching = null
      const there = await this.check()
      if (this.closed || this.starts !== turn || !this.borrowed) return
      if (there) this.watch(turn)
      else this.remake()
    }, this.mgr.sharedCheck)
    this.watching.unref()
  }

  /** No longer on someone else's connection. */
  private unborrow() {
    this.borrowed = false
    if (this.watching) clearTimeout(this.watching)
    this.watching = null
  }

  /** The master ended (or, with none, the connection could not be tried): down, and try again after the backoff
   * (unless closed). */
  private lost(p: ChildProcess | null, why: string) {
    if (this.master !== p) return
    this.down(why)
  }

  private down(why: string) {
    this.unborrow()
    this.joins = 0
    this.master = null
    this.ready = null
    this.zone = null
    this.forwardsGone()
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

  /** After a sleep: a connection that no longer answers is dropped and made again now, not after its keepalives. One
   * that does answer may still have lost forwards: those are put back. */
  async wake() {
    if (this.closed) return
    if (this.status.state === 'up' && (await this.check())) return this.ensureAll()
    this.remake()
  }

  /** Drops the connection, if there is one, and makes it again now. */
  private remake() {
    if (this.closed) return
    const p = this.master
    // Whoever waits for the one being dropped gets the new one.
    const waiting = this.settle
    this.settle = null
    if (p || this.borrowed) {
      this.master = null
      this.ready = null
      this.zone = null
      if (p) this.leaving = ended(p)
      this.forwardsGone()
      this.unborrow()
    }
    if (this.retry) this.mgr.timer.clear(this.retry)
    this.retry = null
    this.status = { ...this.status, attempt: 0 }
    this.ready = this.start()
    this.ready.then(waiting?.ok, waiting?.fail ?? (() => {}))
  }

  /** The connection went, and every forward with it; one being put in place was for that connection. */
  private forwardsGone() {
    for (const f of this.forwards.values()) {
      f.live = false
      f.ensuring = null
    }
  }

  private key(remoteHost: string, remotePort: number) {
    return `${remoteHost}:${remotePort}`
  }

  /** Asks the connection to place or cancel a forward. */
  private async ask(what: 'forward' | 'cancel', f: Pick<Forward, 'local' | 'remoteHost' | 'remotePort'>): Promise<RunResult> {
    return runProcess(this.mgr.ssh, ['-O', what, '-L', forwardSpec(f), ...this.base(), this.host],
      await this.mgr.environment(), '', what === 'forward' ? 10_000 : 5000)
  }

  /** `f` in place and working on the connection that is up, or not `live` when ssh won't place it. The one way a
   * forward is placed, checked and put back, whoever needs it (a caller, a reconnect, a wake); callers at once share
   * one go. */
  private ensure(f: Forward): Promise<void> {
    if (f.ensuring) return f.ensuring
    const p: Promise<void> = this.putInPlace(f).finally(() => {
      if (f.ensuring === p) f.ensuring = null
    })
    f.ensuring = p
    return p
  }

  private async ensureAll(): Promise<void> {
    await Promise.all([...this.forwards.values()].map((f) => this.ensure(f).catch(() => {})))
  }

  private async putInPlace(f: Forward): Promise<void> {
    // A connection that goes meanwhile takes this go with it: the next one starts its own (forwardsGone).
    const on = this.current
    const lost = f.live && !(await listening(f.local))
    if (!on || this.current !== on || (f.live && !lost)) return
    const was = f.local
    const age = Math.round((Date.now() - f.since) / 1000)
    let listed = false
    if (lost) {
      f.live = false
      // Off ssh's list first: it says yes to a forward it still lists, without placing it again. One it doesn't list
      // cancels as well, with exit 0 and "port not forwarded".
      const r = await this.ask('cancel', f)
      listed = r.code === 0 && !/not forwarded/.test(r.stderr)
    }
    // On the same local port, which others hold; another one only when that one is taken.
    for (let i = 0, local = was; i < 3 && !f.live; i++) {
      if (i || !local) local = await freePort()
      const r = await this.ask('forward', { ...f, local })
      if (this.current !== on) return
      if (r.code === 0) Object.assign(f, { local, live: true, since: Date.now() })
      else this.stderr = (this.stderr + '\n' + r.stderr).slice(-4000)
    }
    if (lost) {
      const now = !f.live ? 'ssh would not put it back' : f.local === was ? 'put back on the same port' : 'put back on another port'
      this.mgr.log(`A forward was lost while its connection stayed up, ${age} s after it was placed (ssh ${listed ? 'still' : 'no longer'} listed it): ${now}.`)
    }
    if (f.live && was && f.local !== was) this.mgr.emit('forward', { host: this.host, remotePort: f.remotePort, local: f.local, was })
  }

  /** A local port forwarded to remoteHost:remotePort as the machine sees it, checked now; the same one on every call. */
  async forward(remotePort: number, remoteHost = '127.0.0.1'): Promise<number> {
    await this.connected()
    const key = this.key(remoteHost, remotePort)
    let f = this.forwards.get(key)
    if (!f) this.forwards.set(key, (f = { remoteHost, remotePort, local: 0, live: false, since: 0, ensuring: null }))
    await this.ensure(f)
    if (!f.live) {
      const why = lastLine(this.stderr) ?? 'ssh refused it.'
      // Refused because nothing answers for the connection any more, though it looks up: made again now, for the next call.
      if (this.status.state === 'up' && !(await this.check()) && this.status.state === 'up') this.remake()
      throw new MachineError(`Couldn't connect to it on ${this.host}. Try again in a moment.`,
        `Couldn't forward port ${remotePort} from ${this.host}: ${why}`)
    }
    return f.local
  }

  /** Where a forward in place is now (it can move when it is put back), not checked; null when it isn't in place. */
  localPort(remotePort: number, remoteHost = '127.0.0.1'): number | null {
    const f = this.forwards.get(this.key(remoteHost, remotePort))
    return f?.live ? f.local : null
  }

  async unforward(remotePort: number, remoteHost = '127.0.0.1') {
    const key = this.key(remoteHost, remotePort)
    const f = this.forwards.get(key)
    if (!f) return
    this.forwards.delete(key)
    // One being put in place is cancelled once it is there.
    await f.ensuring?.catch(() => {})
    if (f.live && this.status.state === 'up') await this.ask('cancel', f)
  }

  /** ssh's arguments for an interactive terminal on the machine (design.md, "Terminals"): a pseudo-terminal there
   * (`-tt`), over this connection, running `command` in the person's own shell. `now` is the person asking again: a
   * connection waiting out its backoff is tried now, not answered with what failed before. */
  async ttyArgs(command: string, now = false): Promise<string[]> {
    if (now && this.retry && !this.closed) this.remake()
    await this.connected()
    return [...this.base(), '-o', 'ControlMaster=no', '-tt', this.host, command]
  }

  async run(command: string, input?: string, timeout?: number, more?: RunMore): Promise<RunResult> {
    await this.connected()
    const args = [...this.base(), '-o', 'ControlMaster=no', this.host, `sh -c ${shellQuote(REMOTE_PATH + command)}`]
    return runProcess(this.mgr.ssh, args, await this.mgr.environment(), input, timeout, more)
  }

  /** The machine's time zone, asked once per connection; null when it gives none (its times then show as they come).
   * Not reaching it (ssh's 255, or no connection) is not kept: the next call asks again. */
  timeZone(): Promise<MachineZone | null> {
    if (!this.zone) {
      const p = this.run(ZONE_COMMAND, undefined, 10_000).then((r) => {
        if (r.code === 255) throw new Error(sshSaid(r.stderr) ?? 'ssh failed')
        return r.code === 0 ? parseZone(r.stdout) : null
      })
      this.zone = p
      p.catch(() => this.zone === p && (this.zone = null))
    }
    return this.zone.catch(() => null)
  }

  /** The machine's flow home through a forward. The machine's answer (port, token) is kept until `fresh` (it
   * restarted, or its token changed); the forward is checked each time, and the port given follows it if it moves. */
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
    const remote = Number(info.remote_port)
    const port = await this.forward(remote)
    const now = () => this.localPort(remote) ?? port
    return { get port() { return now() }, token: info.token, version: info.version ?? undefined }
  }

  /** Closes for good; resolves once the connection's process has exited. */
  close(): Promise<void> {
    this.closed = true
    // On a connection someone else holds, this machine's forwards would stay for as long as that one does: taken off
    // it. One made here ends, and they with it.
    const off = this.borrowed ? [...this.forwards.values()].filter((f) => f.live).map((f) => this.ask('cancel', f).catch(() => {})) : []
    this.forwardsGone()
    this.unborrow()
    if (this.retry) this.mgr.timer.clear(this.retry)
    this.retry = null
    const p = this.master
    this.master = null
    this.ready = null
    const gone = Promise.all([this.leaving, p && ended(p), ...off]).then(() => {})
    this.settle?.fail(unreachable(this.host, 'The connection closed.'))
    this.settle = null
    this.set({ state: 'closed', retryAt: null })
    return gone
  }
}

/**
 * Every machine's SSH connection. Events: `status` (MachineStatus) on every change, and `forward`
 * ({host, remotePort, local, was}) when a forward had to move to another local port as it was put back.
 */
export class SshManager extends EventEmitter {
  readonly ssh: string
  readonly controlPath: string
  readonly backoff: { first: number; max: number }
  readonly timer: RetryTimer
  readonly connectTimeout: number
  readonly sharedCheck: number
  readonly log: (line: string) => void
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
    this.sharedCheck = opts.sharedCheck ?? 3000
    this.log = opts.log ?? (() => {})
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
    // ssh not reaching it says so plainly (remote access's own reason too); anything else is Flow there not answering.
    throw linkProblem(said) || /could not reach|ssh:|connect to host|resolve hostname|timed out|refused|denied/i.test(said) ? unreachable(host, said)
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

  run(host: string, command: string, input?: string, timeout?: number, more?: RunMore): Promise<RunResult> {
    return this.get(host).run(command, input, timeout, more)
  }

  /**
   * A command on `host` over a connection of its own, not the shared one: what shows that a machine answers the way
   * it is reached now (after it moved onto remote access, or its remote access restarted), whatever the shared
   * connection holds. Never throws for ssh's own failures: its exit code (255) and stderr say what failed.
   */
  async alone(host: string, command: string, timeout = 30_000): Promise<RunResult> {
    if (!/^[\w.@:%+-]+$/.test(host) || host.startsWith('-')) throw new Error(`Not a machine name: ${host}`)
    const args = ['-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'BatchMode=yes', '-o', `ConnectTimeout=${Math.ceil(this.connectTimeout / 1000)}`,
      ...hostArgs(host), host, `sh -c ${shellQuote(REMOTE_PATH + command)}`]
    return runProcess(this.ssh, args, await this.environment(), '', timeout)
  }

  /**
   * Ends the shared connection to `host`, whoever holds it (this app, its setup, or the engine: they share one control
   * socket), so the next call connects afresh, the way the machine is reached now. The app's own connection then
   * makes itself again (`refresh` does it at once).
   */
  async exitShared(host: string): Promise<void> {
    if (!/^[\w.@:%+-]+$/.test(host) || host.startsWith('-')) throw new Error(`Not a machine name: ${host}`)
    await runProcess(this.ssh, ['-O', 'exit', '-o', `ControlPath=${this.controlPath}`, ...hostArgs(host), host], await this.environment(), '', 5000)
  }

  /** One machine's connection checked now and made again when it no longer answers, as `wake` does for all. */
  async refresh(host: string): Promise<void> {
    await this.machines.get(host)?.wake()
  }

  /** The command line for an interactive terminal on `host`, running `command` there: ssh and its arguments. It
   * connects first, so a machine that can't be reached says so (a MachineError) before anything starts. `now` is the
   * person asking again: a connection that is down and waiting to retry is tried at once. */
  async ttyCommand(host: string, command: string, now = false): Promise<string[]> {
    return [this.ssh, ...(await this.get(host).ttyArgs(command, now))]
  }

  /** The machine's flow home as this Mac reaches it. */
  home(host: string, fresh = false): Promise<HomeEndpoint> {
    return this.get(host).flowHome(fresh)
  }

  /** The machine's time zone (machinetime.ts), learned once per connection; null when it can't be learned. */
  timeZone(host: string): Promise<MachineZone | null> {
    return this.get(host).timeZone()
  }

  /** After the Mac wakes (or the network changes): every connection and its forwards checked now, the dead made again. */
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
