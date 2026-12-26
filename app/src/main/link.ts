// Remote access in the main process (docs/shapes-link.md; shared/link.ts has the pure part): where its program and
// its files are, the list of machines ssh reaches through it (hosts.json, read here for every ssh call the app
// makes), the client for the program's control socket, and the supervisor that keeps the program running while the
// app runs. The flows built on these (set up, add, move, forget, update) are in link-flows.ts.
//
// Nothing here runs, and no file is made, for someone who has not set up remote access: with no hosts.json every ssh
// call is what it always was, and with no relay in config.json the program is never started.
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { HOSTS_MAX_BYTES, linkArgsFor, LinkListError, parseHosts, toAssets, type LinkAssets, type LinkHost, type LinkRequest } from '../shared/link'

// ------------------------------------------------------------------------------------------- where things are

/** This computer's folder for remote access: `~/.local/state/flow/link`, the engine's too (lib/flowlink.py). It does
 * not follow the engine's `stack_state_dir` setting. FLOW_APP_LINK_DIR names another one, for tests. */
export function linkDir(): string {
  return process.env.FLOW_APP_LINK_DIR || join(process.env.HOME || homedir(), '.local', 'state', 'flow', 'link')
}

export interface LinkPaths {
  /** The program itself. */
  link: string
  /** The Touch ID helper (a file named `Flow`, so the system's prompt names Flow), on a Mac that has it. */
  signer: string | null
  /** assets.json: where a machine downloads its own copy, and each copy's SHA-256. */
  assets: string
}

const BUILDS: Record<string, string> = { 'darwin-arm64': 'mac-arm64', 'darwin-x64': 'mac-x64', 'linux-x64': 'linux-x64', 'linux-arm64': 'linux-arm64' }

/**
 * Where the program, its helper and assets.json are: beside a packaged app (`Resources/link`), in the build folder
 * when run from source (`build/link/<system>-<processor>`, made by scripts/build-link.mjs), or in the folder
 * FLOW_APP_LINK names (tests). Nothing is made executable here: the build and the package ship them so, and a
 * packaged app is never written to.
 */
export function linkPaths(o: { appPath: string; resourcesPath: string; packaged: boolean; override?: string | null; platform?: string; arch?: string }): LinkPaths {
  const platform = o.platform ?? process.platform
  const folder = o.override ? o.override
    : o.packaged ? join(o.resourcesPath, 'link')
    : join(o.appPath, 'build', 'link', BUILDS[`${platform}-${o.arch ?? process.arch}`] ?? `${platform}-${o.arch ?? process.arch}`)
  const signer = join(folder, 'Flow')
  return {
    link: join(folder, 'flow-link'),
    signer: platform === 'darwin' && existsSync(signer) ? signer : null,
    assets: o.override || o.packaged ? join(folder, 'assets.json') : join(o.appPath, 'build', 'link', 'assets.json')
  }
}

/** assets.json, checked (shared/link.ts toAssets); throws when this copy of the app has none it can use. */
export function readAssets(path: string): LinkAssets {
  return toAssets(JSON.parse(readFileSync(path, 'utf8')))
}

/** Whether remote access is set up here: config.json names a relay. A config.json that can't be read counts as set
 * up, so the program starts and says what is wrong with it. Its contents (the relay's secret) go nowhere. */
export function linkConfigured(dir = linkDir()): boolean {
  let text: string
  try {
    text = readFileSync(join(dir, 'config.json'), 'utf8')
  } catch (e) {
    return !['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')
  }
  try {
    const c = JSON.parse(text) as { relay?: unknown }
    return !c || typeof c !== 'object' || (c.relay !== null && c.relay !== undefined)
  } catch {
    return true
  }
}

// ------------------------------------------------------------------------------------------- hosts.json

let cache: { path: string; key: string; hosts: Map<string, LinkHost | null> } | null = null

/**
 * The machines ssh reaches through remote access (hosts.json), or null when there is no such file: remote access is
 * off. Read again only when the file changed (the program replaces it by renaming a new one over it). Throws, with
 * words for Details, when the file is there and can't be read or trusted: callers then connect to nothing.
 */
export function linkHosts(dir = linkDir()): Map<string, LinkHost | null> | null {
  const path = join(dir, 'hosts.json')
  let fd: number
  try {
    // Not blocking: a pipe put where the file should be must not hang the app.
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? 'error'
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw new Error(`hosts.json can't be opened (${code})`)
  }
  try {
    const st = fstatSync(fd, { bigint: true })
    if (!st.isFile()) throw new Error('hosts.json is not a file')
    if (st.size > BigInt(HOSTS_MAX_BYTES)) throw new Error('hosts.json is too big')
    const key = `${st.mtimeNs}:${st.size}:${st.ino}`
    if (cache && cache.path === path && cache.key === key) return cache.hosts
    let bytes: Buffer
    try {
      bytes = readFileSync(fd)
    } catch (e) {
      throw new Error(`hosts.json can't be read (${(e as NodeJS.ErrnoException).code ?? 'error'})`)
    }
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      throw new Error('hosts.json is not text')
    }
    const hosts = parseHosts(text)
    cache = { path, key, hosts }
    return hosts
  } finally {
    closeSync(fd)
  }
}

/**
 * What every ssh call to `host` adds for remote access: nothing for a machine that is not in hosts.json (and when
 * there is no hosts.json), exactly `-o ProxyCommand=<its pipe> -o HostKeyAlias=flow-<its device id>` for one that
 * is (shared/link.ts linkArgsFor says why the alias). A machine in the list is never dialled directly, so when the
 * list or the machine's entry can't be read this throws (LinkListError: a plain sentence, and the line the error
 * words read) and the call is not made. lib/flowlink.py `options` is the engine's.
 */
export function linkArgs(host: string, dir = linkDir()): string[] {
  let hosts: Map<string, LinkHost | null> | null
  try {
    hosts = linkHosts(dir)
  } catch (e) {
    throw new LinkListError(host, String((e as Error).message ?? e))
  }
  return linkArgsFor(hosts, host)
}

/** The machine's entry in hosts.json: undefined for one that is not in it, null for one whose entry can't be used.
 * Throws LinkListError when the list can't be read. */
export function linkedHost(host: string, dir = linkDir()): LinkHost | null | undefined {
  let hosts: Map<string, LinkHost | null> | null
  try {
    hosts = linkHosts(dir)
  } catch (e) {
    throw new LinkListError(host, String((e as Error).message ?? e))
  }
  return hosts?.has(host) ? hosts.get(host) ?? null : undefined
}

// ------------------------------------------------------------------------------------------- the control socket

/** Why a request to the program got no usable answer. `refused`: it answered `ok: false` (`words` is what it said). */
export type LinkClientProblem = 'not-running' | 'timeout' | 'malformed' | 'oversized' | 'refused'

export class LinkClientError extends Error {
  constructor(readonly kind: LinkClientProblem, readonly words: string, readonly code: string | null = null) {
    super(words)
    this.name = 'LinkClientError'
  }
}

/**
 * The program's control socket (`link.sock`): one JSON line in, one JSON line out, one connection per request. Every
 * call has a time limit and an answer has a size limit; nothing here waits on the main thread. A request's contents
 * and its answer are never logged (a join's answer holds the ticket).
 */
export class LinkClient {
  private timeout: number
  private maxBytes: number

  constructor(private sock: string | (() => string), opts: { timeout?: number; maxBytes?: number } = {}) {
    this.timeout = opts.timeout ?? 10_000
    this.maxBytes = opts.maxBytes ?? 4 * 1024 * 1024
  }

  /** The answer to `req` when the program said `ok: true`; rejects with a LinkClientError otherwise. */
  ask(req: LinkRequest, timeout = this.timeout): Promise<Record<string, unknown>> {
    const path = typeof this.sock === 'function' ? this.sock() : this.sock
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      let size = 0
      let done = false
      const s = connect({ path })
      const end = (err: LinkClientError | null, value?: Record<string, unknown>) => {
        if (done) return
        done = true
        clearTimeout(timer)
        s.destroy()
        if (err) reject(err)
        else resolve(value!)
      }
      const timer = setTimeout(() => end(new LinkClientError('timeout', 'remote access did not answer in time')), timeout)
      const answer = () => {
        const all = Buffer.concat(chunks)
        const at = all.indexOf(0x0a)
        const line = (at < 0 ? all : all.subarray(0, at)).toString('utf8').trim()
        if (!line) return end(new LinkClientError('malformed', 'remote access closed the connection without an answer'))
        let value: unknown
        try {
          value = JSON.parse(line)
        } catch {
          return end(new LinkClientError('malformed', 'remote access gave an answer that is not JSON'))
        }
        const o = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
        if (!o || typeof o.ok !== 'boolean') return end(new LinkClientError('malformed', 'remote access gave an answer that is not as it should be'))
        if (!o.ok) return end(new LinkClientError('refused', typeof o.error === 'string' ? o.error.slice(0, 300) : 'refused', typeof o.code === 'string' ? o.code.slice(0, 40) : null))
        end(null, o)
      }
      s.on('connect', () => s.write(`${JSON.stringify(req)}\n`))
      s.on('data', (d: Buffer) => {
        size += d.length
        if (size > this.maxBytes) return end(new LinkClientError('oversized', 'remote access gave an answer that is too long'))
        chunks.push(d)
        if (d.includes(0x0a)) answer()
      })
      s.on('end', answer)
      s.on('error', (e: NodeJS.ErrnoException) =>
        end(new LinkClientError(['ENOENT', 'ECONNREFUSED', 'ENOTDIR'].includes(e.code ?? '') ? 'not-running' : 'malformed',
          e.code === 'ENOENT' || e.code === 'ECONNREFUSED' || e.code === 'ENOTDIR' ? 'remote access is not running' : `remote access could not be asked (${e.code ?? 'error'})`)))
    })
  }
}

// ------------------------------------------------------------------------------------------- the supervisor

export interface LinkTimer {
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

const realTimer: LinkTimer = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) }

/** `off`: not set up, or not allowed in this run. `starting`: started, not answering yet. `running`: answering.
 * `down`: it ended, and is started again after the wait. `stopped`: stopped by the app. */
export type LinkRunState = 'off' | 'starting' | 'running' | 'down' | 'stopped'

export interface LinkRun {
  state: LinkRunState
  /** What the program last wrote as it ended (its last line), for Details. */
  detail: string | null
  /** Starts since it last answered. */
  attempt: number
  /** When it is started next (ms since epoch), while down. */
  retryAt: number | null
}

export interface SupervisorOptions {
  dir: string
  /** The program and its helper (linkPaths). */
  paths: () => Pick<LinkPaths, 'link' | 'signer'>
  /** Whether it may run in this copy of the app at all: never with demo data or in a test run, unless the test
   * brought a stand-in (FLOW_APP_LINK). */
  allowed?: () => boolean
  /** Whether remote access is set up, so the program should run (default: config.json names a relay). */
  wanted?: () => boolean
  spawn?: (cmd: string, args: string[], opts: { env: NodeJS.ProcessEnv; stdio: ['pipe', 'ignore', 'pipe'] }) => ChildProcess
  env?: () => Promise<NodeJS.ProcessEnv> | NodeJS.ProcessEnv
  /** The timer the wait before a restart runs on (default setTimeout); a test passes its own to step through. */
  timer?: LinkTimer
  /** The wait before a restart in ms: the first, doubled up to max. */
  backoff?: { first: number; max: number }
  /** Whether the program answers on its socket. */
  ready: () => Promise<boolean>
  /** How long it may take to answer after it started, and how often that is asked (ms). */
  readyTimeout?: number
  readyEvery?: number
  /** The app's log: that it stopped and when it is started again, never what it wrote, a host or a secret. */
  log?: (line: string) => void
  now?: () => number
}

/**
 * Keeps `flow-link run` going while the app runs, as ssh.ts keeps a machine's connection: started when remote access
 * is set up, started again with a growing wait when it ends, checked at once after the computer wakes, and stopped
 * when the app quits or restarts. It is started with `--watch-stdin` and holds its stdin, so it also ends if the app
 * dies. Emits `change` (LinkRun) on every change.
 */
export class LinkSupervisor extends EventEmitter {
  run: LinkRun = { state: 'off', detail: null, attempt: 0, retryAt: null }
  private child: ChildProcess | null = null
  private retry: unknown = null
  private stderr = ''
  /** Counts the starts: one that waited (for the environment) while another began, or a stop came, does not spawn. */
  private starts = 0
  private halted = false
  private disposed = false
  /** Started for a setup that has no relay yet: kept running although config.json names none. */
  private forced = false
  private startedAt = 0
  private timer: LinkTimer
  private backoff: { first: number; max: number }
  private now: () => number

  constructor(private o: SupervisorOptions) {
    super()
    this.timer = o.timer ?? realTimer
    this.backoff = o.backoff ?? { first: 1000, max: 30_000 }
    this.now = o.now ?? Date.now
  }

  private set(patch: Partial<LinkRun>) {
    this.run = { ...this.run, ...patch }
    this.emit('change', this.run)
  }

  private wanted(): boolean {
    return this.forced || (this.o.wanted ? this.o.wanted() : linkConfigured(this.o.dir))
  }

  /** Whether it may run here at all. */
  allowed(): boolean {
    return !this.disposed && (this.o.allowed ? this.o.allowed() : true)
  }

  /**
   * Starts the program when remote access is set up and it is not running (the app's launch, and the flows before
   * they ask it something). `force`: start it although no relay is set up yet, for the setup that is about to add one.
   */
  ensure(force = false): void {
    if (!this.allowed()) return
    if (force) this.forced = true
    this.halted = false
    if (this.child || !this.wanted()) return
    this.startNow()
  }

  /**
   * Resolves once a start in progress has ended (it answers, or it is down), at once when none is in progress, and
   * after `ms` at the latest. For whoever is about to reach a machine through it: asked as the app starts, the
   * program would not be there yet, and the machine would read as one that can't be reached.
   */
  settled(ms: number): Promise<void> {
    if (this.run.state !== 'starting') return Promise.resolve()
    return new Promise((done) => {
      const end = () => {
        this.off('change', on)
        clearTimeout(wait)
        done()
      }
      const on = (run: LinkRun) => {
        if (run.state !== 'starting') end()
      }
      const wait = setTimeout(end, ms)
      this.on('change', on)
    })
  }

  private startNow() {
    if (this.retry) this.timer.clear(this.retry)
    this.retry = null
    void this.start()
  }

  private async start(): Promise<void> {
    const turn = ++this.starts
    this.set({ state: 'starting', retryAt: null })
    let env: NodeJS.ProcessEnv
    try {
      env = await (this.o.env ? this.o.env() : process.env)
    } catch {
      env = process.env
    }
    if (this.starts !== turn || this.halted || this.disposed || this.child) return
    const { link, signer } = this.o.paths()
    const args = ['run', '--dir', this.o.dir, ...(signer ? ['--signer', signer] : []), '--watch-stdin']
    this.stderr = ''
    let p: ChildProcess
    try {
      p = (this.o.spawn ?? spawn)(link, args, { env, stdio: ['pipe', 'ignore', 'pipe'] })
    } catch (e) {
      this.down(null, String((e as Error).message ?? e), null)
      return
    }
    this.child = p
    this.startedAt = this.now()
    p.stderr?.on('data', (d) => (this.stderr = (this.stderr + d).slice(-4000)))
    // Its stdin is only held open; a write to one that already ended must not reach the main process.
    p.stdin?.on('error', () => {})
    p.on('error', (e) => this.down(p, e.message, null))
    // 'close', not 'exit': by then its last line, the reason, has been read.
    p.on('close', (code, signal) => this.down(p, lastOf(this.stderr), signal ?? code))
    const deadline = this.now() + (this.o.readyTimeout ?? 15_000)
    void (async () => {
      while (this.child === p && this.now() < deadline) {
        if (await this.o.ready().catch(() => false)) {
          if (this.child === p) this.set({ state: 'running', detail: null, attempt: 0, retryAt: null })
          return
        }
        await new Promise((r) => setTimeout(r, this.o.readyEvery ?? 150))
      }
      // Started, and never answered: ended, so the next start is a fresh one.
      if (this.child === p) {
        this.stderr += '\nIt did not answer.'
        p.kill('SIGTERM')
      }
    })()
  }

  /** The program ended (or never started): down, and started again after the wait, unless the app stopped it. */
  private down(p: ChildProcess | null, why: string | null, how: number | string | null) {
    if (this.child !== p) return
    this.child = null
    if (this.halted || this.disposed) {
      this.set({ state: 'stopped', retryAt: null })
      return
    }
    if (!this.wanted()) {
      this.set({ state: 'off', detail: null, attempt: 0, retryAt: null })
      return
    }
    const attempt = this.run.attempt + 1
    const wait = Math.min(this.backoff.max, this.backoff.first * 2 ** (attempt - 1))
    const ran = p ? Math.max(0, Math.round((this.now() - this.startedAt) / 1000)) : 0
    // The first few, then now and then: a program that can't start would otherwise fill the log.
    if (attempt <= 3 || attempt % 20 === 0) {
      this.o.log?.(`Remote access's program ${p ? `ended (${how === null ? 'no exit code' : typeof how === 'number' ? `exit ${how}` : how}) after ${ran} s` : 'could not be started'}; ` +
        `starting it again in ${Math.round(wait / 1000)} s (try ${attempt}).`)
    }
    this.set({ state: 'down', detail: why, attempt, retryAt: this.now() + wait })
    this.retry = this.timer.set(() => {
      this.retry = null
      if (this.halted || this.disposed || this.child) return
      if (!this.wanted()) return this.set({ state: 'off', detail: null, attempt: 0, retryAt: null })
      void this.start()
    }, wait)
  }

  /** Resolves once the program answers; rejects when it has not within `ms`. */
  running(ms = 15_000): Promise<void> {
    if (this.run.state === 'running') return Promise.resolve()
    return new Promise((ok, fail) => {
      const done = (err?: Error) => {
        clearTimeout(t)
        this.off('change', heard)
        if (err) fail(err)
        else ok()
      }
      const heard = (r: LinkRun) => {
        if (r.state === 'running') done()
        else if (r.state === 'off' || r.state === 'stopped') done(new Error('Remote access is not running.'))
      }
      const t = setTimeout(() => done(new Error('Remote access did not start.')), ms)
      this.on('change', heard)
    })
  }

  /**
   * After the computer wakes: a program that is gone is started now, not after the rest of its wait, and one that is
   * there but no longer answers is ended and started again.
   */
  async wake(): Promise<void> {
    if (!this.allowed() || this.halted) return
    if (!this.child) {
      if (this.wanted()) {
        this.run = { ...this.run, attempt: 0 }
        this.startNow()
      }
      return
    }
    const p = this.child
    if (this.run.state !== 'running' || (await this.o.ready().catch(() => false)) || this.child !== p) return
    this.child = null
    void ended(p)
    this.run = { ...this.run, attempt: 0 }
    this.startNow()
  }

  /**
   * Stops the program: SIGTERM at once (before this returns, so a caller that exits right after still stopped it),
   * its stdin closed, and SIGKILL if it has not gone within 2 s. Resolves once it has exited. `ensure` starts it again.
   */
  stop(): Promise<void> {
    this.halted = true
    this.forced = false
    this.starts++
    if (this.retry) this.timer.clear(this.retry)
    this.retry = null
    const p = this.child
    this.child = null
    if (this.run.state !== 'off') this.set({ state: 'stopped', retryAt: null })
    if (!p) return Promise.resolve()
    const gone = ended(p)
    p.stdin?.end()
    return gone
  }

  /** The app quits: stopped for good. */
  dispose(): Promise<void> {
    const gone = this.stop()
    this.disposed = true
    this.removeAllListeners()
    return gone
  }
}

/** The last line of what a program wrote, shortened. */
function lastOf(text: string): string | null {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  return lines.length ? lines[lines.length - 1].slice(0, 300) : null
}

/** Ends `p`; resolves once it has exited. One that won't end within 2 s is killed. */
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
