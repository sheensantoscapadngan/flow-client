// Remote access, what the person does with it (docs/shapes-link.md): set it up on a relay server, add a machine with
// one pasted line, move a machine that was added by address onto it, forget one, remove it all, and keep each
// machine's own flow-link on this app's version. Each is a function of the main process over the program's control
// socket (link.ts) and the app's ssh (ssh.ts), with IPC for the window; the window's one state (`link-state`) is
// asked for and pushed on every change, as the app's own update is.
//
// What a machine prints never reaches a command line here: commands sent over ssh are built from checked pieces (the
// program's fixed path, a SHA-256, an address from assets.json), and what comes back is only compared or shown.
// Nothing here logs a ticket, the pasted line, or what a machine printed.
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ipcMain } from 'electron'
import { assetName, codeSentence, DEVICE_ID, hostFor, initCode, joinCommand, joinScript, LEAVING, linkArch, linkView, LINK_OFF, nameTaken, LinkListError, olderVersion, PIPE_PATH, relayAddress, relayDownload, sameView,
  saysPhrase, toJoin, toStatus, validHost, validKey,
  type JoinMode, type LinkArch, type LinkAssets, type LinkJoin, type LinkRequest, type LinkStatus, type LinkStatusHost, type LinkUpdateState, type LinkView, type LinkWork,
  type RelayDownload } from '../shared/link'
import { reachProblem } from '../shared/machines'
import { thisMachine } from '../shared/platform'
import { LinkClient, LinkClientError, linkConfigured, linkedHost, linkPaths, LinkSupervisor, readAssets, type LinkPaths, type LinkRun } from './link'
import { lastLine, MachineError, runProcess, shellQuote, sshSaid, type RunMore, type RunResult } from './ssh'

/** A flow that stopped: `message` is the plain sentence the window shows, `details` what a program said, for Details,
 * `code` the program's own name for why (shared/link.ts JOIN_CODES) when it gave one. */
export class LinkFlowError extends Error {
  constructor(message: string, readonly details: string | null = null, readonly code: string | null = null) {
    super(message)
    this.name = 'LinkFlowError'
  }
}

/** The part of the app's ssh (ssh.ts SshManager) the flows use. */
export interface LinkSsh {
  run(host: string, command: string, input?: string, timeout?: number, more?: RunMore): Promise<RunResult>
  alone(host: string, command: string, timeout?: number): Promise<RunResult>
  exitShared(host: string): Promise<void>
  refresh(host: string): Promise<void>
  close(host: string): void
}

/** Every wait and limit, in ms; the tests shorten them. */
export interface LinkTimes {
  /** How often the state is looked at while nothing is open, and while a join is. */
  poll: number
  joinPoll: number
  /** How long the program may take to start and answer. */
  start: number
  /** `flow-link init`: it may wait for Touch ID. */
  init: number
  /** After the machine that answered a move is known: how long its own output may take to show the same five words. */
  phrase: number
  /** A move's join from the line starting to the machine having joined. */
  join: number
  /** After a join ended: how long the line may take to finish on the machine. */
  exit: number
  /** One check that a machine answers through remote access, how many are made, and the wait between them. */
  verify: number
  verifyTries: number
  verifyGap: number
  /** The best-effort `leave` on a machine being forgotten, and once it said that it is leaving, how long the rest of
   * its session is waited for (reached through the remote access it removes, the session is cut and never ends). */
  leave: number
  left: number
  /** The program's `remove` (it tells every machine it reaches). */
  remove: number
  /** `update-apply` on a machine, then how long it may take to come back and how often that is tried. */
  apply: number
  back: number
  backGap: number
  /** How often every machine is asked whether it answers (`sync`: the program's `status` asks none by itself). */
  sync: number
}

const TIMES: LinkTimes = { poll: 5000, joinPoll: 1000, start: 15_000, init: 150_000, phrase: 10_000, join: 11 * 60_000, exit: 30_000,
  verify: 30_000, verifyTries: 2, verifyGap: 2000, leave: 20_000, left: 3000, remove: 90_000, apply: 120_000, back: 105_000, backGap: 3000, sync: 60_000 }

export interface LinkFlowsOptions {
  /** This computer's folder for remote access (link.ts linkDir). */
  dir: string
  paths: () => LinkPaths
  supervisor: LinkSupervisor
  client: LinkClient
  ssh: LinkSsh
  /** Takes a machine off Flow's own list: the Forget the Machines page always had. */
  forgetMachine?: (host: string) => Promise<void>
  /** The hosts on Flow's own list of machines. A machine that runs a pasted line may not join under one of them:
   * everything meant for that machine would go to the new one from then on. */
  machines?: () => Promise<string[]>
  /** ssh's known_hosts on this computer: a machine that leaves remote access has its host key taken out of it. */
  knownHosts?: string | null
  /** Flow's own public key as one line (ssh.ts flowPublicKey), the key pair made first if this computer has none: a
   * machine that joins lets in exactly this key, from itself only. Never the person's own keys. */
  flowKey: () => Promise<string>
  /** Whether a terminal or a setup step is open on a machine: its remote access is not updated meanwhile. */
  busy?: (host: string) => boolean
  env?: () => Promise<NodeJS.ProcessEnv> | NodeJS.ProcessEnv
  /** FLOW_APP_LINK_ALLOW_PRIVATE=1 (tests only): the relay's address may be a private one. */
  allowPrivate?: boolean
  /** FLOW_LINK_BASE_URL (tests only): where a machine downloads its flow-link from, instead of the release. */
  baseOverride?: string | null
  /** FLOW_APP_LINK_REMOTE (tests only): flow-link's path on a machine, instead of /usr/local/lib/flow-link/flow-link. */
  remoteProgram?: string | null
  /** Every change of the state, for the windows. */
  send?: (v: LinkView) => void
  /** The app's log: what failed, never a ticket, a line, a host or what a program printed. */
  log?: (line: string) => void
  times?: Partial<LinkTimes>
  now?: () => number
}

const REMOTE_PROGRAM = '/usr/local/lib/flow-link/flow-link'
const ENDED = ['joined', 'failed', 'expired', 'cancelled']
type Admin = 'root' | 'sudo' | 'none'

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
/** `p`'s value, or null when it has not come within `ms` (or failed). */
function within<T>(ms: number, p: Promise<T>): Promise<T | null> {
  return new Promise((done) => {
    const t = setTimeout(() => done(null), ms)
    p.then((v) => (clearTimeout(t), done(v)), () => (clearTimeout(t), done(null)))
  })
}
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && validHost(x)).slice(0, 1000) : [])

/** Takes a machine off Flow's own list. One that was never set up with Flow is not on it (the engine's words for
 * that), and there is nothing more to forget; anything else that went wrong is said. */
async function offList(host: string, forget: () => Promise<void>): Promise<void> {
  await forget().catch((e) => {
    if (!String((e as Error)?.message ?? e).toLowerCase().includes(`${host.toLowerCase()} is not on the list`)) throw e
  })
}

export class LinkFlows {
  private status: LinkStatus | null = null
  private join: { mode: JoinMode; join: LinkJoin; line: string | null; expiresAt: number; download: RelayDownload | null } | null = null
  private work: LinkWork | null = null
  /** Machines removed while they could not be reached, in this run of the app, and when. One leaves when a status
   * asked for after that no longer names it: it has heard since (the program tells it when it answers again). */
  private unreached: { host: string; since: number }[] = []
  /** Machines whose own remote access was removed in this run of the app, while their Forget did not end. */
  private gone = new Set<string>()
  /** When the status in hand was asked for. */
  private statusAsked = 0
  private updates: Record<string, { state: LinkUpdateState; words: string }> = {}
  /** When each was said: an update that did not go through is judged by what its machine says after that. */
  private updatesAt: Record<string, number> = {}
  /** Machines whose remote access this run already tried to update: once each. */
  private tried = new Set<string>()
  private last: LinkView = LINK_OFF
  /** Move, forget, remove and update take turns: each waits for the one before. */
  private turn: Promise<unknown> = Promise.resolve()
  /** The move under way: its join is Flow's own, not one the person answers. */
  private moving: { host: string; stop: AbortController; cancelled: boolean } | null = null
  private looking: Promise<LinkView> | null = null
  private ticker: ReturnType<typeof setInterval> | null = null
  private ticks = 0
  private t: LinkTimes
  private now: () => number
  private program: string
  private watching = false
  private syncing: Promise<void> | null = null
  private synced = 0
  private onRun = (r: LinkRun) => {
    this.tick()
    // Answering (again): looked at now, not at the next tick, and every machine asked whether it answers. Not
    // answering: what it last said no longer holds.
    if (r.state === 'running') {
      void this.refresh().catch(() => {})
      if (this.watching) void this.check().catch(() => {})
      return
    }
    this.status = null
    this.publish()
  }

  constructor(private o: LinkFlowsOptions) {
    this.t = { ...TIMES, ...o.times }
    this.now = o.now ?? Date.now
    this.program = o.remoteProgram && PIPE_PATH.test(o.remoteProgram) ? o.remoteProgram : REMOTE_PROGRAM
    o.supervisor.on('change', this.onRun)
  }

  // ----------------------------------------------------------------------------------------- state

  /** Whether this copy of the app has remote access in it and may run it. */
  available(): boolean {
    return this.o.supervisor.allowed() && existsSync(this.o.paths().link)
  }

  /** The state now, asked from the program (`link-state`). */
  state(): Promise<LinkView> {
    return this.refresh()
  }

  /** Looks again and tells the windows when something changed. Calls at once share one look. */
  refresh(): Promise<LinkView> {
    return (this.looking ??= this.look().finally(() => (this.looking = null)))
  }

  private async look(): Promise<LinkView> {
    const run = this.o.supervisor.run.state
    let status: LinkStatus | null = null
    let asked = this.now()
    if (run === 'running' || run === 'starting') {
      // The join first: once it says a machine joined, the status asked after it has that machine.
      if (this.join && !ENDED.includes(this.join.join.state) && !this.moving) {
        const j = toJoin(await this.o.client.ask({ op: 'join-state' }).catch(() => null))
        // The program started again meanwhile and knows no join: the line is dead.
        if (j && this.join && !this.moving) {
          this.join.join = j.state === 'none' ? { state: 'failed', candidate: null, host: null, error: 'remote access started again', code: null, expires: null } : j
          if (j.expires) this.join.expiresAt = j.expires * 1000
        }
      }
      asked = this.now()
      status = toStatus(await this.o.client.ask({ op: 'status' }).catch(() => null))
    }
    this.status = status
    this.statusAsked = asked
    return this.publish()
  }

  private publish(): LinkView {
    const run = this.o.supervisor.run
    const available = this.available()
    const problem = run.state === 'down' ? { words: `Remote access stopped on ${thisMachine}. Flow starts it again in a moment.`, detail: run.detail }
      : run.state === 'starting' ? { words: `Remote access is starting on ${thisMachine}…`, detail: null } : null
    this.settleUpdates()
    const untold = this.status?.untold
    if (untold) this.unreached = this.unreached.filter((u) => untold.includes(u.host) || u.since >= this.statusAsked)
    const view = linkView({
      available, setUp: this.status ? this.status.relay !== null : available && linkConfigured(this.o.dir), status: this.status, problem,
      join: this.moving ? null : this.join, work: this.work, unreached: this.unreached.map((u) => u.host), updates: this.updates, now: this.now()
    })
    const changed = !sameView(this.last, view)
    this.last = view
    if (changed) this.o.send?.(view)
    return view
  }

  /** Looks at the state by itself while the program runs: every second while a join is open, else every few. After a
   * look, a machine whose remote access is older than this app's is updated (one at a time). */
  watch(): void {
    this.watching = true
    this.tick()
  }

  /** The timer that looks, only while the program runs: someone without remote access has none. */
  private tick() {
    const run = this.o.supervisor.run.state
    const on = this.watching && run !== 'off' && run !== 'stopped'
    if (!on) {
      if (this.ticker) clearInterval(this.ticker)
      this.ticker = null
      return
    }
    if (this.ticker) return
    const every = Math.max(1, Math.round(this.t.poll / this.t.joinPoll))
    this.ticker = setInterval(() => {
      const now = this.o.supervisor.run.state
      if (now !== 'running' && now !== 'starting') return
      const open = this.join && !ENDED.includes(this.join.join.state)
      if (!open && ++this.ticks % every) return
      // Now and then every machine is asked whether it answers (the program's status only says what it last heard).
      // That can take a while, so the look below does not wait for it.
      if (now === 'running' && !open && !this.moving && this.now() - this.synced >= this.t.sync) void this.check().catch(() => {})
      void this.refresh().then(() => this.updateDue()).catch(() => {})
    }, this.t.joinPoll)
  }

  /** Asks every machine whether it answers (`sync`), then looks at the state. Calls at once share one go. */
  async check(): Promise<LinkView> {
    if (this.o.supervisor.run.state === 'running') {
      this.synced = this.now()
      await (this.syncing ??= this.o.client.ask({ op: 'sync' }, this.t.remove).then(() => {}, () => {}).finally(() => (this.syncing = null)))
    }
    return this.refresh()
  }

  /** The app quits: nothing looks any more. */
  unwatch(): void {
    this.watching = false
    this.tick()
    this.o.supervisor.off('change', this.onRun)
    this.moving?.stop.abort()
  }

  // ----------------------------------------------------------------------------------------- the pieces

  private ask(req: LinkRequest, timeout?: number): Promise<Record<string, unknown>> {
    return this.o.client.ask(req, timeout).catch((e) => {
      throw this.asked(e)
    })
  }

  /** A request the program did not take, as a flow's error. */
  private asked(e: unknown): LinkFlowError {
    if (e instanceof LinkFlowError) return e
    const kind = e instanceof LinkClientError ? e.kind : 'malformed'
    const words = String((e as Error)?.message ?? e)
    if (kind === 'not-running') return new LinkFlowError(`Remote access isn't running on ${thisMachine}. Try again in a moment.`, words)
    if (kind === 'timeout') return new LinkFlowError(`Remote access didn't answer on ${thisMachine}. Try again in a moment.`, words)
    if (kind === 'refused') {
      const code = (e as LinkClientError).code
      const sentence = codeSentence(code, this.join?.mode)
      return new LinkFlowError(sentence ?? "Remote access couldn't do that. Try again.", words, sentence ? code : null)
    }
    return new LinkFlowError(`Remote access gave an answer Flow can't read. Restart Flow, then try again.`, words)
  }

  private need(): { paths: LinkPaths; assets: LinkAssets } {
    if (!this.available()) throw new LinkFlowError('This copy of Flow has no remote access in it.')
    const paths = this.o.paths()
    try {
      return { paths, assets: readAssets(paths.assets) }
    } catch (e) {
      this.o.log?.(`Remote access's assets.json can't be used: ${String((e as Error).message ?? e)}`)
      throw new LinkFlowError('This copy of Flow has no remote access in it.', String((e as Error).message ?? e))
    }
  }

  /** The program running and answering, started when it was not. */
  private async up(force = false): Promise<void> {
    if (!this.available()) throw new LinkFlowError('This copy of Flow has no remote access in it.')
    this.o.supervisor.ensure(force)
    try {
      await this.o.supervisor.running(this.t.start)
    } catch {
      throw new LinkFlowError(`Remote access didn't start on ${thisMachine}. Restart Flow, then try again.`, this.o.supervisor.run.detail)
    }
  }

  private async statusNow(): Promise<LinkStatus> {
    const asked = this.now()
    const s = toStatus(await this.ask({ op: 'status' }))
    if (!s) throw this.asked(new LinkClientError('malformed', 'status was not as it should be'))
    this.status = s
    this.statusAsked = asked
    return s
  }

  private async joinNow(): Promise<LinkJoin> {
    const j = toJoin(await this.ask({ op: 'join-state' }))
    if (!j) throw this.asked(new LinkClientError('malformed', 'join-state was not as it should be'))
    return j
  }

  /** Flow's own public key, for the machine that joins. */
  private async key(): Promise<string> {
    let key: string
    try {
      key = (await this.o.flowKey()).trim()
    } catch (e) {
      throw new LinkFlowError(`Flow couldn't make its key on ${thisMachine}.`, String((e as Error)?.message ?? e))
    }
    if (validKey(key)) return key
    // Its comment is this computer's name, which may hold letters a key's line can't: the key goes without it.
    const [type, body, ...comment] = key.split(' ')
    if (comment.length && !/[\r\n]/.test(key) && validKey(`${type} ${body}`)) return `${type} ${body}`
    throw new LinkFlowError(`Flow couldn't make its key on ${thisMachine}.`, "Flow's public key is not one line of ssh-ed25519")
  }

  /** Opens a join and makes its line. The ticket goes to the caller only: a move writes it to its ssh's stdin. */
  private async open(mode: JoinMode, req: LinkRequest, assets: LinkAssets, download: RelayDownload | null = null): Promise<{ line: string; expiresAt: number; ticket: string }> {
    const a = await this.ask(req)
    const expires = typeof a.expires === 'number' && Number.isFinite(a.expires) ? a.expires * 1000 : this.now() + 600_000
    const ticket = String(a.ticket ?? '')
    let line: string
    try {
      line = joinCommand(assets, ticket, this.o.baseOverride)
    } catch (e) {
      await this.o.client.ask({ op: 'join-cancel' }).catch(() => {})
      throw new LinkFlowError(String((e as Error).message ?? e))
    }
    this.join = { mode, join: { state: 'waiting', candidate: null, host: null, error: null, code: null, expires: null }, line, expiresAt: expires, download }
    this.publish()
    return { line, expiresAt: expires, ticket }
  }

  /** Move, forget, remove and update one after the other. */
  private inTurn<T>(run: () => Promise<T>): Promise<T> {
    const next = this.turn.then(run, run)
    this.turn = next.catch(() => {})
    return next
  }

  private step(kind: LinkWork['kind'], host: string, words: string) {
    this.work = { kind, host, words, error: null, detail: null, done: false }
    this.publish()
  }

  private ended(error?: unknown, words?: string) {
    if (!this.work) return
    const e = error === undefined ? null : this.flowError(error)
    this.work = { ...this.work, words: e ? this.work.words : words ?? this.work.words, error: e?.message ?? null, detail: e?.details ?? null, done: true }
    this.publish()
  }

  private flowError(e: unknown): LinkFlowError {
    if (e instanceof LinkFlowError) return e
    if (e instanceof MachineError) return new LinkFlowError(e.message, e.details)
    if (e instanceof LinkListError) return new LinkFlowError(e.message, e.words)
    if (e instanceof LinkClientError) return this.asked(e)
    return new LinkFlowError(String((e as Error)?.message ?? e))
  }

  /** An ssh call that failed, in plain words: ssh's own failure (255) as the Machines page says it, anything else as
   * the machine not doing what Flow asked. */
  private sshFailed(host: string, r: RunResult, what: string): LinkFlowError {
    if (r.code === 255) {
      const p = reachProblem({ this: false, name: host, host, id: host, error: sshSaid(r.stderr) })
      return new LinkFlowError(p.line, p.details)
    }
    return new LinkFlowError(what, lastLine(r.stderr || r.stdout))
  }

  /** A command on the machine over the app's shared connection; a connection that can't be made is a flow's error. */
  private async onMachine(host: string, command: string, timeout: number, more?: RunMore): Promise<RunResult> {
    try {
      return await this.o.ssh.run(host, command, undefined, timeout, more)
    } catch (e) {
      throw this.flowError(e)
    }
  }

  /** Whether Flow can act as an administrator on the machine without a password, and its processor. */
  private async facts(host: string): Promise<{ admin: Admin; arch: LinkArch | null }> {
    const r = await this.onMachine(host, 'if [ "$(id -u)" = 0 ]; then echo root; elif sudo -n true 2>/dev/null; then echo sudo; else echo none; fi; uname -m', 30_000)
    if (r.code !== 0) throw this.sshFailed(host, r, `${host} didn't answer as Flow expected.`)
    // Its last two lines: an account whose shell prints something first does not change the answer.
    const lines = r.stdout.trim().split('\n').map((l) => l.trim())
    const admin = lines[lines.length - 2] ?? ''
    return { admin: admin === 'root' || admin === 'sudo' ? admin : 'none', arch: linkArch(lines[lines.length - 1] ?? '') }
  }

  /** flow-link on the machine with these arguments, as an administrator: every piece quoted. */
  private remote(admin: Admin, ...args: string[]): string {
    return `${admin === 'sudo' ? 'sudo -n ' : ''}${[this.program, ...args].map(shellQuote).join(' ')}`
  }

  /**
   * `flow-link leave` on a machine, whoever Flow is there; best effort, within its time limit. True when it ran: it
   * ended well, or it said that it is leaving. That line is all that arrives from a machine reached through the
   * remote access it removes: stopping that cuts the session, and the removal goes on there by itself.
   */
  private async leave(host: string): Promise<boolean> {
    const program = shellQuote(this.program)
    const command = `if [ "$(id -u)" = 0 ]; then exec ${program} leave; else exec sudo -n ${program} leave; fi`
    const stop = new AbortController()
    let said = ''
    let rest: ReturnType<typeof setTimeout> | null = null
    let waited = (): void => {}
    const enough = new Promise<null>((done) => (waited = () => done(null)))
    const leaving = () => said.split('\n').some((l) => l.trim() === LEAVING)
    const running = this.o.ssh.run(host, command, undefined, this.t.leave, {
      signal: stop.signal,
      onText: (t) => {
        said = (said + t).slice(-4000)
        if (leaving()) rest ??= setTimeout(waited, this.t.left)
      }
    })
    const r = await within(this.t.leave, Promise.race([running, enough]))
    if (rest) clearTimeout(rest)
    // A session that is still there is ended here; the removal on the machine does not end with it.
    stop.abort()
    return r?.code === 0 || leaving()
  }

  // ----------------------------------------------------------------------------------------- set up, add, confirm

  /**
   * Sets up remote access on a relay server at `address` (a public IPv4 address): makes this computer's keys the
   * first time, starts the program, and opens the join for the server. Returns the line to paste there.
   */
  async setupRelay(address: unknown): Promise<{ line: string; expiresAt: number }> {
    const a = relayAddress(address, this.o.allowPrivate)
    if (!a.ok) throw new LinkFlowError(a.reason)
    const { paths, assets } = this.need()
    this.notMoving()
    // What the server downloads as its relay: without it the server could not be set up.
    const download = relayDownload(assets)
    if (!download) throw new LinkFlowError('This copy of Flow has no remote access in it.', 'assets.json names no download for the relay')
    if (!existsSync(join(this.o.dir, 'config.json'))) await this.init(paths)
    await this.up(true)
    if ((await this.statusNow()).relay) throw new LinkFlowError('Remote access is already set up. Remove it first to use another server.')
    const { line, expiresAt } = await this.open('relay', { op: 'join-open', mode: 'relay', addr: a.address, download }, assets, download)
    return { line, expiresAt }
  }

  /** `flow-link init`: this computer's keys and first list. Its approval (Touch ID, where the Mac has it) may take a while. */
  private async init(paths: LinkPaths): Promise<void> {
    mkdirSync(this.o.dir, { recursive: true, mode: 0o700 })
    const env = await (this.o.env ? this.o.env() : process.env)
    const r = await runProcess(paths.link, ['init', '--dir', this.o.dir, ...(paths.signer ? ['--signer', paths.signer] : [])], env, '', this.t.init)
    if (r.code === 0) return
    this.o.log?.(`Remote access could not be set up on this computer (flow-link init, exit ${r.code}).`)
    // The approval that did not go through is named by the program (`flow-link: sign-cancelled: …`), never guessed from its words.
    const said = lastLine(r.stderr)
    const code = initCode(said)
    if (code) throw new LinkFlowError(codeSentence(code, 'relay')!, said, code)
    throw new LinkFlowError(`Flow couldn't set up remote access on ${thisMachine}.`, said)
  }

  /** Opens the join for a machine. Returns the line to paste there. */
  async addMachine(): Promise<{ line: string; expiresAt: number }> {
    const { assets } = this.need()
    this.notMoving()
    if (!linkConfigured(this.o.dir)) throw new LinkFlowError('Set up remote access first.')
    await this.up()
    if (!(await this.statusNow()).relay) throw new LinkFlowError('Set up remote access first.')
    const { line, expiresAt } = await this.open('machine', { op: 'join-open', mode: 'machine' }, assets)
    return { line, expiresAt }
  }

  private notMoving() {
    if (this.moving) throw new LinkFlowError(`Flow is moving ${this.moving.host} onto remote access. Wait for that to end, then try again.`)
  }

  /** "Yes, it's mine": the machine that ran the line joins, under the account it runs as and the name Flow suggests.
   * Answers at once; the state shows it being approved, set up and joined. */
  async confirm(phrase?: unknown): Promise<{ host: string }> {
    this.notMoving()
    const j = await this.joinNow()
    if (this.join) this.join.join = j
    const host = j.state === 'candidate' && j.candidate ? hostFor(j.candidate.user, j.candidate.name) : null
    if (!host) throw new LinkFlowError('No machine is waiting for your answer.')
    // The yes is for the machine whose words the window showed, and no other.
    if (phrase !== undefined && phrase !== j.candidate?.phrase) throw new LinkFlowError('Another machine is waiting now. Check its words, then answer again.')
    // A name Flow already has for a machine: the one that ran the line calls itself the same, and what is meant for
    // the machine Flow knows would reach this one instead. Not knowing is no yes.
    let taken: boolean
    try {
      taken = this.o.machines ? (await this.o.machines()).includes(host) : false
    } catch (e) {
      throw new LinkFlowError("Flow couldn't check its machines, so it added nothing. Try again.", String((e as Error)?.message ?? e))
    }
    if (taken) throw new LinkFlowError(nameTaken(host))
    const download = this.join?.mode === 'relay' ? this.join.download : null
    await this.ask({ op: 'join-confirm', host, ssh_keys: [await this.key()], ...(download ? { download } : {}) })
    await this.refresh()
    return { host }
  }

  /** "Not mine", Cancel, or closing a join that ended: the line stops working and the join leaves the state. A move
   * under way is stopped, and its machine left as it was. Once the approval has begun the program no longer takes
   * a cancel: that is said, and the join (or the move) goes on. */
  async cancel(): Promise<void> {
    const mode = this.join?.mode ?? 'machine'
    const stop = () => this.o.client.ask({ op: 'join-cancel' }).catch((e) => {
      if (e instanceof LinkClientError && e.kind === 'refused' && e.code === 'too-late') throw new LinkFlowError(codeSentence('too-late', mode)!, e.words, 'too-late')
    })
    if (this.moving) {
      const moving = this.moving
      await stop()
      moving.cancelled = true
      moving.stop.abort()
      return
    }
    if (this.join && !ENDED.includes(this.join.join.state)) {
      try {
        await stop()
      } catch (e) {
        await this.refresh().catch(() => {})
        throw e
      }
    }
    this.join = null
    this.publish()
  }

  /** Clears what Flow did by itself once it ended (a move, a removal, an update), so the state no longer shows it. */
  dismiss(): void {
    if (this.work?.done) this.work = null
    this.publish()
  }

  // ----------------------------------------------------------------------------------------- move

  /**
   * Moves a machine that was added by its address, and answers over ssh, onto remote access under the same host
   * string (so it keeps its name and its cards): Flow runs the join there itself, checks that the machine that
   * answered shows the same five words as the one at the other end of its ssh, and only then lets it join. After, the
   * shared connection is ended so the next one goes through remote access, and one command checks that it does. When
   * anything fails the join is cancelled and the machine is left as it was.
   */
  move(host: unknown): Promise<{ host: string }> {
    if (!validHost(host)) return Promise.reject(new LinkFlowError('That is not a machine Flow knows.'))
    return this.inTurn(async () => {
      this.step('move', host, `Checking ${host}…`)
      const stop = new AbortController()
      let joined = false
      // Whether this move opened a join: one the person has open is theirs, and is left alone.
      let opened = false
      try {
        const { assets } = this.need()
        if (linkedHost(host, this.o.dir) !== undefined) throw new LinkFlowError(`${host} is already reached through remote access.`)
        if (this.join && !ENDED.includes(this.join.join.state)) throw new LinkFlowError('Finish or cancel adding the other machine first.')
        this.join = null
        this.moving = { host, stop, cancelled: false }
        if (!linkConfigured(this.o.dir)) throw new LinkFlowError('Set up remote access first.')
        await this.up()
        if (!(await this.statusNow()).relay) throw new LinkFlowError('Set up remote access first.')
        const { admin, arch } = await this.facts(host)
        if (!arch) throw new LinkFlowError('Flow needs a 64-bit Intel/AMD or ARM Linux machine for remote access.')
        if (admin === 'none') {
          throw new LinkFlowError(`${host} asks for a password before it changes system settings, so Flow can't move it by itself. ` +
            'Let your account there use sudo without a password, then try again.')
        }
        const key = await this.key()
        // The script that joins, without the ticket: that goes to its stdin, so no command line holds it.
        const script = joinScript(assets, this.o.baseOverride, 'sudo -n')
        if (this.moving?.cancelled) throw new LinkFlowError('Cancelled.')
        opened = true
        const { ticket } = await this.open('machine', { op: 'join-open', mode: 'machine' }, assets)
        this.step('move', host, `Setting up remote access on ${host}…`)
        await this.joinOver(host, script, ticket, key, stop)
        joined = true
        this.step('move', host, `Switching Flow's connection to ${host}…`)
        await this.o.ssh.exitShared(host).catch(() => {})
        await this.o.ssh.refresh(host).catch(() => {})
        const check = await this.reached(host)
        if (!check.ok) throw new LinkFlowError(`${check.words} Flow put ${host} back as it was.`, check.detail)
        this.join = null
        this.moving = null
        await this.refresh().catch(() => {})
        this.ended(undefined, `${host} is now reached through remote access.`)
        return { host }
      } catch (e) {
        const cancelled = this.moving?.cancelled
        stop.abort()
        // A join that can no longer be cancelled may still let the machine in: then it is put back too.
        if (joined || (opened && (await this.cancelOwn()) === 'joined')) await this.unjoin(host)
        if (opened) this.join = null
        this.moving = null
        const err = cancelled && !joined ? new LinkFlowError(`Cancelled. ${host} is as it was.`) : this.flowError(e)
        await this.refresh().catch(() => {})
        this.ended(err)
        throw err
      }
    })
  }

  /** Cancels the join a move opened. Once the approval began the program takes no cancel: the join is waited out,
   * and `joined` is the answer when the machine got in after all. */
  private async cancelOwn(): Promise<'cancelled' | 'joined'> {
    try {
      await this.o.client.ask({ op: 'join-cancel' })
      return 'cancelled'
    } catch (e) {
      if (!(e instanceof LinkClientError && e.kind === 'refused' && e.code === 'too-late')) return 'cancelled'
    }
    const until = this.now() + this.t.join
    for (;;) {
      const j = toJoin(await this.o.client.ask({ op: 'join-state' }).catch(() => null))
      if (j?.state === 'joined') return 'joined'
      if (!j || j.state === 'none' || ENDED.includes(j.state) || this.now() > until) return 'cancelled'
      await sleep(this.t.joinPoll)
    }
  }

  /** Runs the join's script on the machine, the ticket on its stdin, and sees the join through: the machine that answers must print the same five words
   * the program shows for it, and only then is it let in, under the host string it has. */
  private async joinOver(host: string, script: string, ticket: string, key: string, stop: AbortController): Promise<void> {
    let said = ''
    let exit: RunResult | null = null
    const running = this.o.ssh.run(host, script, `${ticket}\n`, this.t.join + this.t.exit, { signal: stop.signal, onText: (t) => (said = (said + t).slice(-20_000)) })
      .catch((e) => {
        throw this.flowError(e)
      })
      .then((r) => (exit = r), (e) => (exit = { code: 255, stdout: '', stderr: String((e as LinkFlowError).details ?? (e as Error).message) }))
    const until = this.now() + this.t.join
    let seen: number | null = null
    let confirmed = false
    let exitedAt: number | null = null
    for (;;) {
      if (this.moving?.cancelled) throw new LinkFlowError('Cancelled.')
      const j = await this.joinNow()
      if (j.state === 'joined') break
      if (j.state === 'failed' || j.state === 'expired' || j.state === 'cancelled' || j.state === 'none') {
        throw new LinkFlowError(j.state === 'expired' ? `${host} took too long to answer, so Flow changed nothing. Try again.`
          : j.code === 'sign-cancelled' ? `You didn't approve it, so Flow changed nothing on ${host}.`
          : `Remote access couldn't be set up on ${host}, so Flow changed nothing. Try again.`, j.error ?? lastLine(said))
      }
      if (j.state === 'candidate' && !confirmed) {
        seen ??= this.now()
        if (j.candidate && saysPhrase(said, j.candidate.phrase)) {
          await this.ask({ op: 'join-confirm', host, ssh_keys: [key] })
          confirmed = true
        } else if (this.now() - seen > this.t.phrase) {
          throw new LinkFlowError(`The machine that answered isn't ${host}, so Flow changed nothing. Try again.`)
        }
      }
      const done = exit as RunResult | null
      if (done) {
        exitedAt ??= this.now()
        // The line ended before the machine was let in, or failed after: nothing joins.
        if (!confirmed || done.code !== 0 || this.now() - exitedAt > this.t.exit) {
          throw this.sshFailed(host, done, /Flow needs a 64-bit/.test(said) ? 'Flow needs a 64-bit Intel/AMD or ARM Linux machine for remote access.'
            : `Remote access couldn't be set up on ${host}, so Flow changed nothing. Try again.`)
        }
      }
      if (this.now() > until) throw new LinkFlowError(`${host} took too long to answer, so Flow changed nothing. Try again.`)
      await sleep(this.t.joinPoll)
    }
    // Joined: the line ends by itself; one that hangs is ended.
    await within(this.t.exit, running)
    stop.abort()
  }

  /** Whether the machine answers through remote access: a command on a connection of its own, which the machine sees
   * coming from itself (its own flow-link hands it over), not from the network. */
  private async reached(host: string): Promise<{ ok: true } | { ok: false; words: string; detail: string | null }> {
    let last: RunResult | null = null
    for (let i = 0; i < this.t.verifyTries; i++) {
      if (i) await sleep(this.t.verifyGap)
      try {
        last = await this.o.ssh.alone(host, 'echo "$SSH_CONNECTION"', this.t.verify)
      } catch (e) {
        const err = this.flowError(e)
        return { ok: false, words: err.message, detail: err.details }
      }
      if (last.code === 0 && /^(127\.0\.0\.1|::1)\s/.test(last.stdout.trim().split('\n').pop()?.trim() ?? '')) return { ok: true }
    }
    if (last && last.code === 255) {
      const p = reachProblem({ this: false, name: host, host, id: host, error: sshSaid(last.stderr) })
      return { ok: false, words: p.line, detail: p.details }
    }
    return { ok: false, words: `${host} joined remote access, but Flow couldn't reach it that way.`, detail: last ? lastLine(last.stderr || last.stdout) : null }
  }

  /** A machine that joined in a move that then failed, put back: off the list, its connection direct again, and its
   * own remote access removed over that connection (best effort). */
  private async unjoin(host: string): Promise<void> {
    await this.o.client.ask({ op: 'remove', host }, this.t.remove).catch(() => {})
    await this.o.ssh.exitShared(host).catch(() => {})
    await this.o.ssh.refresh(host).catch(() => {})
    let direct = false
    try {
      direct = linkedHost(host, this.o.dir) === undefined
    } catch {
      direct = false
    }
    if (direct) await this.leave(host)
  }

  // ----------------------------------------------------------------------------------------- forget, remove

  /**
   * Forget machine, for every machine: one that is not reached through remote access is forgotten as it always was
   * (`plain`). One that is first removes its own remote access (best effort, within 20 seconds), is then taken off the
   * list every machine trusts, and then forgotten as the others are. A machine that could not be reached is still
   * removed; the state's `pending` names the machines that have not taken the new list yet.
   */
  async forget(host: unknown, plain: () => Promise<void>): Promise<void> {
    if (!validHost(host)) return plain()
    let entry: ReturnType<typeof linkedHost>
    try {
      entry = linkedHost(host, this.o.dir)
    } catch (e) {
      throw this.flowError(e)
    }
    if (entry === undefined) return plain()
    if (entry?.kind === 'relay') throw new LinkFlowError(`${host} is the relay. Remove remote access to take it away.`)
    return this.inTurn(async () => {
      this.step('remove', host, `Removing ${host}…`)
      try {
        await this.up()
        // One whose own remote access is gone has nothing left to tell: it is not waited for, and has heard. That
        // is kept for this run of the app, for a Forget that stopped after it and is asked again.
        const left = (await this.leave(host)) || this.gone.has(host)
        if (left) this.gone.add(host)
        // Off Flow's own list first: a machine still on it and no longer on remote access would be dialled by its
        // name alone, outside remote access. So a forget that fails there leaves the machine on remote access.
        await offList(host, plain)
        const a = await this.ask({ op: 'remove', host, ...(left ? { left: true } : {}) }, this.t.remove)
        this.gone.delete(host)
        await this.forgetHostKey(entry?.id)
        const pending = strings(a.pending)
        if (pending.includes(host)) this.unreached = [...this.unreached.filter((u) => u.host !== host), { host, since: this.now() }]
        delete this.updates[host]
        await this.o.ssh.exitShared(host).catch(() => {})
        this.o.ssh.close(host)
        await this.refresh().catch(() => {})
        this.ended(undefined, pending.includes(host) ? `${host} is removed. It could not be reached, so it has not heard yet.` : `${host} is removed.`)
      } catch (e) {
        const err = this.flowError(e)
        await this.refresh().catch(() => {})
        this.ended(err)
        throw err
      }
    })
  }

  /** The host key ssh remembered for a machine that left remote access goes with it (it is kept under the machine's
   * device id, shared/link.ts linkArgsFor), as Forget does for a machine reached by its address. Best effort. */
  private async forgetHostKey(id: string | null | undefined): Promise<void> {
    const known = this.o.knownHosts
    if (!known || !id || !DEVICE_ID.test(id) || !existsSync(known)) return
    const env = await (this.o.env ? this.o.env() : process.env)
    await runProcess('ssh-keygen', ['-R', `flow-${id}`, '-f', known], env, '', 15_000).catch(() => {})
  }

  /**
   * Removes remote access, once no machine is reached through it: the relay server removes its own part (best
   * effort), this computer forgets the relay, and the program stops. This computer's keys stay, for a later setup.
   */
  removeRelay(): Promise<void> {
    return this.inTurn(async () => {
      this.need()
      this.notMoving()
      this.step('remove-relay', '', 'Removing remote access…')
      try {
        await this.up(true)
        const status = await this.statusNow()
        if (status.hosts.some((h) => h.kind === 'machine')) throw new LinkFlowError('Machines are still reached through remote access. Forget them first.')
        const relay = status.hosts.find((h) => h.kind === 'relay')?.host ?? null
        const relayId = relay ? status.hosts.find((h) => h.host === relay)?.id : null
        // A server whose own remote access is gone has nothing left to tell, and no relay left to tell it through:
        // the program does not wait for it (as in `forget`).
        const left = relay ? (await this.leave(relay)) || this.gone.has(relay) : false
        if (relay && left) this.gone.add(relay)
        await this.ask({ op: 'join-cancel' }).catch(() => {})
        // Off Flow's own list before this computer forgets the relay, as Forget does: never a name Flow would dial
        // outside remote access. One that was never on the list is no failure.
        if (relay && this.o.forgetMachine) await offList(relay, () => this.o.forgetMachine!(relay))
        // A server that could not be asked to leave is told by the program, which waits for it as long as a dial takes.
        if (status.relay || relay) await this.ask({ op: 'relay-forget', ...(left ? { left: true } : {}) }, this.t.remove)
        if (relay) this.gone.delete(relay)
        await this.forgetHostKey(relayId)
        if (relay) {
          await this.o.ssh.exitShared(relay).catch(() => {})
          this.o.ssh.close(relay)
        }
        await this.o.supervisor.stop()
        this.status = null
        this.join = null
        this.unreached = []
        this.updates = {}
        this.ended(undefined, 'Remote access is removed.')
      } catch (e) {
        const err = this.flowError(e)
        await this.refresh().catch(() => {})
        this.ended(err)
        throw err
      }
    })
  }

  // ----------------------------------------------------------------------------------------- updates

  /** After a look at the state: the first machine whose remote access is older than this app's, and that nobody is
   * working on, is updated. One machine at a time, and each at most once in a run of the app. */
  updateDue(): Promise<void> | null {
    const status = this.status
    if (!status || this.moving || this.work?.done === false) return null
    let assets: LinkAssets
    try {
      assets = this.need().assets
    } catch {
      return null
    }
    for (const h of status.hosts) {
      if (h.state !== 'connected' || !h.version || this.tried.has(h.host)) continue
      const { link, relay } = this.older(h, assets)
      if (!link && !relay) continue
      if (this.o.busy?.(h.host)) continue
      this.tried.add(h.host)
      return this.inTurn(() => this.update(h, link, relay, assets)).catch(() => {})
    }
    return null
  }

  /** What of a machine's remote access is older than this app's: its own, and on the relay server the relay's own
   * program too, whose version the status carries. */
  private older(h: LinkStatusHost, assets: LinkAssets): { link: boolean; relay: boolean } {
    return {
      link: !!h.version && olderVersion(h.version, assets.version),
      relay: h.kind === 'relay' && !!h.relayVersion && !!assets.relay.version && olderVersion(h.relayVersion, assets.relay.version)
    }
  }

  private said(host: string, state: LinkUpdateState, words: string) {
    this.updates = { ...this.updates, [host]: { state, words } }
    this.updatesAt[host] = this.now()
  }

  /** An update that did not go through is said while its machine is still behind this app's version. Once the machine
   * says, in a status asked for after it, that it is on that version (another computer's Flow updated it, or someone
   * did there), it is over for good: the row says how the machine stands now, and a later update is its own. */
  private settleUpdates() {
    let assets: LinkAssets | null = null
    for (const h of this.status?.hosts ?? []) {
      const u = this.updates[h.host]
      if (!u || u.state === 'updating' || u.state === 'done') continue
      if (h.state !== 'connected' || !h.version || this.statusAsked <= (this.updatesAt[h.host] ?? 0)) continue
      try {
        assets ??= this.need().assets
      } catch {
        return
      }
      const { link, relay } = this.older(h, assets)
      if (link || relay) continue
      const { [h.host]: _over, ...rest } = this.updates
      this.updates = rest
    }
  }

  private async update(h: LinkStatusHost, link: boolean, relay: boolean, assets: LinkAssets): Promise<void> {
    const host = h.host
    const set = (state: LinkUpdateState, words: string) => this.said(host, state, words)
    let started = false
    try {
      const { admin, arch } = await this.facts(host)
      const base = (this.o.baseOverride || assets.base).replace(/\/+$/, '')
      const jobs: { what: 'link' | 'relay'; url: string; sha256: string }[] = []
      if (link && arch) jobs.push({ what: 'link', url: `${base}/${assetName(arch)}`, sha256: assets.files[assetName(arch)].sha256 })
      if (relay && arch && assets.relay[arch]) jobs.push({ what: 'relay', ...assets.relay[arch]! })
      // Nothing this app has fits the machine's processor: not worth a word.
      if (!jobs.length) return
      started = true
      set('updating', `Updating remote access on ${host}…`)
      this.step('update', host, `Updating remote access on ${host}…`)
      if (admin === 'none') {
        set('no-admin', `Flow can't update remote access on ${host}: your account there needs a password for sudo.`)
        return this.ended(new LinkFlowError(this.updates[host].words))
      }
      for (const job of jobs) await this.apply(host, admin, job)
      set('done', `Remote access on ${host} is up to date.`)
      await this.refresh().catch(() => {})
      this.ended(undefined, this.updates[host].words)
    } catch (e) {
      const err = this.flowError(e)
      if (!started) {
        // It could not even be asked what it is. That is said on its row, and it is left for the next run of the app.
        if (link || relay) set('failed', `Flow couldn't update remote access on ${host}. It tries again the next time Flow starts.`)
        this.publish()
        return
      }
      if (this.updates[host]?.state === 'updating') set('failed', `Flow couldn't update remote access on ${host}. Nothing changed there.`)
      this.o.log?.('An update of remote access on a machine did not go through.')
      await this.refresh().catch(() => {})
      this.ended(new LinkFlowError(this.updates[host].words, err.details ?? err.message))
    }
  }

  /** One update on a machine: applied there, then confirmed once the machine answers through remote access again.
   * One that does not come back is not confirmed, and the machine puts the version it had back by itself. */
  private async apply(host: string, admin: Admin, job: { what: 'link' | 'relay'; url: string; sha256: string }): Promise<void> {
    const r = await this.onMachine(host, this.remote(admin, 'update-apply', '--url', job.url, '--sha256', job.sha256, ...(job.what === 'relay' ? ['--what', 'relay'] : [])), this.t.apply)
    // 255: the connection went with the restart, before the answer; whether it applied shows when it comes back.
    if (r.code !== 0 && r.code !== 255) {
      this.said(host, 'failed', `Flow couldn't update remote access on ${host}. Nothing changed there.`)
      throw new LinkFlowError(this.updates[host].words, lastLine(r.stderr || r.stdout))
    }
    const until = this.now() + this.t.back
    for (;;) {
      const c = await this.o.ssh.alone(host, this.remote(admin, 'update-confirm'), 30_000).catch(() => null)
      if (c?.code === 0) return
      if (this.now() > until) {
        this.said(host, 'undone', `${host} didn't come back after its remote access was updated, so it went back to the version it had.`)
        throw new LinkFlowError(this.updates[host].words, c ? sshSaid(c.stderr) : null)
      }
      await sleep(this.t.backGap)
    }
  }
}

// ----------------------------------------------------------------------------------------------- IPC

type Result<T> = Promise<{ ok: boolean; value?: T; error?: string; details?: string | null; code?: string }>

async function result<T>(run: () => Promise<T> | T): Result<T> {
  try {
    const value = await run()
    return value === undefined ? { ok: true } : { ok: true, value }
  } catch (err) {
    const details = err instanceof LinkFlowError ? err.details : null
    const code = err instanceof LinkFlowError ? err.code : null
    return { ok: false, error: String((err as Error)?.message ?? err), ...(details ? { details } : {}), ...(code ? { code } : {}) }
  }
}

/**
 * The window's calls (preload `link`): `link-state` (also pushed on every change), `link-relay-setup` (address),
 * `link-machine-add`, `link-join-confirm`, `link-join-cancel`, `link-machine-move` (host), `link-relay-remove`,
 * `link-check` and `link-work-dismiss`. Each answers {ok, value?, error?, details?}; arguments are checked by the flows. Forgetting a
 * machine stays `machine-forget` (machines.ts), which goes through `LinkFlows.forget`.
 */
export function registerLinkIpc(flows: LinkFlows) {
  ipcMain.handle('link-state', () => result(() => flows.state()))
  ipcMain.handle('link-relay-setup', (_e, address: unknown) => result(() => flows.setupRelay(address)))
  ipcMain.handle('link-machine-add', () => result(() => flows.addMachine()))
  ipcMain.handle('link-join-confirm', (_e, phrase: unknown) => result(() => flows.confirm(typeof phrase === 'string' ? phrase : undefined)))
  ipcMain.handle('link-join-cancel', () => result(() => flows.cancel()))
  ipcMain.handle('link-machine-move', (_e, host: unknown) => result(() => flows.move(host)))
  ipcMain.handle('link-relay-remove', () => result(() => flows.removeRelay()))
  ipcMain.handle('link-check', () => result(() => flows.check()))
  ipcMain.handle('link-work-dismiss', () => result(() => flows.dismiss()))
}

export interface LinkStart {
  appPath: string
  resourcesPath: string
  packaged: boolean
  /** False with demo data and in a test run that brought no stand-in (FLOW_APP_LINK): nothing is started or asked. */
  allowed: boolean
  ssh: LinkSsh
  env: () => Promise<NodeJS.ProcessEnv> | NodeJS.ProcessEnv
  forgetMachine?: (host: string) => Promise<void>
  /** The hosts on Flow's own list of machines (not this Mac). */
  machines?: () => Promise<string[]>
  /** Flow's own public key line, the key pair made first when there is none. */
  flowKey: () => Promise<string>
  busy?: (host: string) => boolean
  log: (line: string) => void
  send: (v: LinkView) => void
  dir: string
}

/**
 * Remote access for the app: the program started when it is set up (and never otherwise), its state watched, and the
 * window's calls registered. `stop` is for every way the app ends (quit, and the restarts that skip `before-quit`);
 * `wake` for the computer waking.
 */
export function startLink(o: LinkStart): { flows: LinkFlows; stop: () => void; wake: () => void; settled: (ms: number) => Promise<void> } {
  const paths = () => linkPaths({ appPath: o.appPath, resourcesPath: o.resourcesPath, packaged: o.packaged, override: process.env.FLOW_APP_LINK || null })
  const client = new LinkClient(join(o.dir, 'link.sock'))
  const supervisor = new LinkSupervisor({
    dir: o.dir, paths, env: o.env, log: o.log,
    allowed: () => o.allowed && existsSync(paths().link),
    ready: () => client.ask({ op: 'status' }, 2000).then(() => true, () => false)
  })
  const flows = new LinkFlows({
    dir: o.dir, paths, supervisor, client, ssh: o.ssh, env: o.env, log: o.log, send: o.send, busy: o.busy,
    forgetMachine: o.forgetMachine, machines: o.machines, flowKey: o.flowKey, knownHosts: join(process.env.HOME || homedir(), '.ssh', 'known_hosts'),
    allowPrivate: process.env.FLOW_APP_LINK_ALLOW_PRIVATE === '1', baseOverride: process.env.FLOW_LINK_BASE_URL || null,
    remoteProgram: process.env.FLOW_APP_LINK_REMOTE || null
  })
  registerLinkIpc(flows)
  supervisor.ensure()
  flows.watch()
  return {
    flows,
    settled: (ms) => supervisor.settled(ms),
    stop: () => {
      flows.unwatch()
      void supervisor.dispose()
    },
    wake: () => void supervisor.wake()
  }
}
