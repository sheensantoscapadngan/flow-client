// Terminals inside the app (design.md, "Terminals"): each one a lib/flowpty.py helper, which runs the person's login
// shell in a pseudo-terminal and relays its bytes in frames over its stdin and stdout. Python's standard library does
// the pseudo-terminal, so no native Node module has to be built per architecture. The terminals live here, in the main
// process: switching cards, closing the pane or reloading the window never ends one, and a window that comes back
// gets each one's recent output (Scrollback) before what follows. Quitting the app ends every shell.
//
// The window asks for a terminal by where it opens (shared/terminal.ts TermWhere): a card, which is resolved here to
// its folder and, for a card on another machine, to `ssh -tt <host> 'cd <folder> && exec "$SHELL" -l'` over the
// machine's own connection (ssh.ts); the home folder; a repository the app knows; another machine Flow has, which is
// its home folder there over the same connection (`ssh -tt <host> 'exec "$SHELL" -l'`); or a test of a card to replay
// (design.md section 41), whose command line is the card's own Flow's, never the window's. Never a folder or a command
// line of its own, and never a host that is not one of Flow's machines. What it sends after that is only the person's
// typing.
import type { ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { IpcMain } from 'electron'
import {
  nextNumber, paneOfWhere, replayPane, SCROLLBACK_BYTES, tildePath, toWhere, type TermInfo, type TermWhere
} from '../shared/terminal'
import { keptName, needsUpdate } from '../shared/termfiles'
import { KeyModes } from '../shared/termkeys'
import type { Repo } from '../shared/repos'
import type { TaskStatus } from '../shared/types'
import type { Upload } from './datasource'
import { parseKey } from './homes'
import { MachineError, shellQuote } from './ssh'

// ------------------------------------------------------------------------------------------------ frames

const HEAD = 5
const MAX_FRAME = 16 * 1024 * 1024

/** One frame to the helper: its type byte, a 4-byte big-endian length, the payload (lib/flowpty.py). */
export function encodeFrame(kind: string, payload: Uint8Array | string = ''): Buffer {
  const body = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : Buffer.from(payload)
  const head = Buffer.alloc(HEAD)
  head.write(kind.slice(0, 1), 0, 'ascii')
  head.writeUInt32BE(body.length, 1)
  return Buffer.concat([head, body])
}

/** The helper's frames, from its output as it arrives in pieces. */
export class FrameReader {
  private buf: Buffer = Buffer.alloc(0)

  push(chunk: Buffer): { kind: string; payload: Buffer }[] {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk
    const out: { kind: string; payload: Buffer }[] = []
    while (this.buf.length >= HEAD) {
      const size = this.buf.readUInt32BE(1)
      if (size > MAX_FRAME) throw new Error(`The terminal helper sent a frame of ${size} bytes.`)
      if (this.buf.length < HEAD + size) break
      out.push({ kind: String.fromCharCode(this.buf[0]), payload: this.buf.subarray(HEAD, HEAD + size) })
      this.buf = this.buf.subarray(HEAD + size)
    }
    return out
  }
}

/** A frame's JSON payload, or null when it is not JSON. */
function json<T>(payload: Buffer): T | null {
  try {
    return JSON.parse(payload.toString('utf8')) as T
  } catch {
    return null
  }
}

// ------------------------------------------------------------------------------------------------ scrollback

/** A terminal's recent output, the last `max` bytes, for a window that attaches again. `end` counts every byte ever
 * written, so a window drops what it already has from the output that follows. */
export class Scrollback {
  private chunks: Buffer[] = []
  private size = 0
  end = 0

  constructor(readonly max: number = SCROLLBACK_BYTES) {}

  push(b: Buffer) {
    if (!b.length) return
    this.chunks.push(Buffer.from(b))
    this.size += b.length
    this.end += b.length
    while (this.size > this.max && this.chunks.length > 1 && this.size - this.chunks[0].length >= this.max) {
      this.size -= this.chunks.shift()!.length
    }
    if (this.size > this.max * 2) {
      const all = Buffer.concat(this.chunks)
      this.chunks = [all.subarray(all.length - this.max)]
      this.size = this.max
    }
  }

  /** What is kept. Once the start has been cut, it starts after the first line break, so a cut colour code or
   * character never shows as noise. */
  snapshot(): { data: Buffer; end: number } {
    let data = Buffer.concat(this.chunks)
    if (data.length > this.max) data = data.subarray(data.length - this.max)
    if (this.end > data.length) {
      const nl = data.indexOf(0x0a)
      if (nl >= 0 && nl < data.length - 1) data = data.subarray(nl + 1)
    }
    return { data, end: this.end }
  }
}

// ------------------------------------------------------------------------------------------------ where

/** What a terminal starts as: the folder the helper starts in, what shows, and ssh's command for another machine. */
export interface Launch {
  cwd: string
  folder: string
  machine: string | null
  argv?: string[]
  /** The repository asked for that is not on this computer: this is the home folder instead. */
  missing?: string
}

/** The shell a terminal on another machine runs there: the card's folder, then the person's own login shell. */
export function remoteCommand(folder: string): string {
  return `cd ${shellQuote(folder)} && exec "$SHELL" -l`
}

/** The shell a terminal opened on a machine runs there: the person's own login shell, in their home folder (where a
 * connection starts). */
export const REMOTE_HOME = 'exec "$SHELL" -l'

/** How a card's Flow replays a test in a terminal: what to run on the card's machine, and the folder to start in. */
export interface ReplayCommand {
  argv: string[]
  cwd: string
}

/** What a terminal on another machine runs there for a replay. */
export function remoteReplay({ argv, cwd }: ReplayCommand): string {
  return `cd ${shellQuote(cwd)} && exec ${argv.map(shellQuote).join(' ')}`
}

/** A folder name for the demo's terminals: the card's name, without anything a path can't hold. */
export function demoName(card: string): string {
  return card.replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '').slice(0, 80) || 'card'
}

type Checkout = Pick<Repo, 'key' | 'name' | 'path'>

export interface ResolveContext {
  /** Demo data: every terminal opens in a throwaway folder (never a real repository). */
  demo: boolean
  home: string
  /** A card's status, from its own machine's flow home. */
  task: (key: string) => Promise<TaskStatus>
  /** The repositories the app knows, with their checkouts. */
  repos: () => Promise<Checkout[]>
  /** The checkouts the chats are about, asked first: Flow has them at hand, and a chat's may not be in `repos`. */
  chatRepos?: () => Promise<Checkout[]>
  /** What replays test `scenario` of a card, from the card's own Flow; throws a plain line when it can't be replayed. */
  replay: (card: string, scenario: string) => Promise<ReplayCommand>
  /** ssh and its arguments for a terminal on `host` running `command` there; throws (a MachineError) when it can't be
   * reached. `again` is the person's Try again: the machine is tried now, even while its connection waits to retry. */
  sshCommand: (host: string, command: string, again?: boolean) => Promise<string[]>
  /** How a machine the window named is reached: `ssh`, over its connection; `demo`, one of the demo data's, which is a
   * throwaway folder here; null when Flow has no such machine (nothing is ever opened on a host only the window named). */
  machine?: (id: string) => Promise<'ssh' | 'demo' | null>
  /** The demo's folder for a pane (made when missing). */
  demoFolder?: (name: string) => string
  /** Whether a folder is there. */
  isFolder?: (path: string) => boolean
}

const isFolder = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false

/** The demo's throwaway folder for a pane's terminals, in the system's temporary folder. */
export function demoFolder(name: string): string {
  const dir = join(tmpdir(), 'flow-demo-terminals', demoName(name))
  mkdirSync(dir, { recursive: true })
  return dir
}

/** What a terminal says when the machine it was asked for is not one of Flow's (forgotten since, most often). */
export const noMachine = (machine: string) => `Flow has no machine called ${machine} any more.`

/** Where a terminal opens, resolved here from what the window named. `again`: the person asked to try again. */
export async function resolveWhere(where: TermWhere, ctx: ResolveContext, again = false): Promise<Launch> {
  const demoDir = ctx.demoFolder ?? demoFolder
  const atHome = (): Launch => {
    const cwd = ctx.demo ? demoDir('home') : ctx.home
    return { cwd, folder: tildePath(cwd, ctx.home), machine: null }
  }
  if (where.kind === 'home') return atHome()
  if (where.kind === 'machine') {
    const how = (await ctx.machine?.(where.machine)) ?? null
    if (!how) throw new Error(noMachine(where.machine))
    if (how === 'demo') return { cwd: demoDir(where.machine), folder: '~', machine: where.machine }
    return { cwd: ctx.home, folder: '~', machine: where.machine, argv: await ctx.sshCommand(where.machine, REMOTE_HOME, again) }
  }
  if (where.kind === 'repo') {
    const asked = (r: Checkout) => Boolean(r.path) && (r.key === where.repo || r.path === where.repo)
    const repo = (await ctx.chatRepos?.().catch(() => []) ?? []).find(asked) ?? (await ctx.repos()).find(asked)
    // Moved, deleted or never here: an ordinary thing, so the person still gets a shell, in the home folder, and the
    // panel says which repository isn't here. A path the window names is never opened just because it named it.
    if (!repo?.path || !(ctx.demo || (ctx.isFolder ?? isFolder)(repo.path)))
      return { ...atHome(), missing: repo?.name ?? (where.repo.startsWith('/') ? where.repo.replace(/\/+$/, '').split('/').pop() || where.repo : where.repo) }
    const cwd = ctx.demo ? demoDir(repo.name) : repo.path
    return { cwd, folder: tildePath(cwd, ctx.home), machine: null }
  }
  const { machine } = parseKey(where.card)
  if (where.kind === 'replay') {
    const how = await ctx.replay(where.card, where.scenario)
    return machine ? { cwd: ctx.home, folder: how.cwd, machine, argv: await ctx.sshCommand(machine, remoteReplay(how), again) }
      : { cwd: how.cwd, folder: tildePath(how.cwd, ctx.home), machine: null, argv: how.argv }
  }
  const status = await ctx.task(where.card)
  const worktree = status.task?.worktree || status.worktree || ''
  if (!worktree) throw new Error('This change has no folder yet.')
  if (machine) {
    const argv = await ctx.sshCommand(machine, remoteCommand(worktree), again)
    const cwd = ctx.demo ? demoDir(where.card) : ctx.home
    return { cwd, folder: worktree, machine, argv }
  }
  const cwd = ctx.demo ? demoDir(where.card) : worktree
  return { cwd, folder: tildePath(cwd, ctx.home), machine: null }
}

// ------------------------------------------------------------------------------------------------ the terminals

export interface TerminalsOptions {
  /** Where a terminal opens. `again` is true when the person asked to start it again. */
  resolve: (where: TermWhere, again?: boolean) => Promise<Launch>
  /** Keeps a file pasted or dropped onto a terminal where its shell runs, and gives its absolute path there: a card's
   * through the card's upload (on its machine), the others' on this computer (`keepHere`). Throws with a plain line. */
  place?: (where: TermWhere, file: Upload) => Promise<string>
  /** Starts lib/flowpty.py with these arguments (stdin and stdout piped); throws with a plain line when it can't. */
  spawn: (args: string[]) => Promise<ChildProcess>
  /** To every window: `term-data` {id, at, data} and `term-state` (a TermInfo, or {id, closed: true}). */
  emit: (channel: 'term-data' | 'term-state', payload: unknown) => void
  scrollback?: number
  /** How long Close waits for the helper before it is killed (ms). */
  killAfter?: number
}

interface Term {
  info: TermInfo
  where: TermWhere
  size: { cols: number; rows: number }
  proc: ChildProcess | null
  back: Scrollback
  asks: ((v: { busy: boolean; name: string | null }) => void)[]
  stderr: string
  /** What was typed before the shell started: its input once it has, so a command typed for the person, or by them the
   * moment the terminal shows, is never lost. */
  early: Buffer[]
  /** What its programs asked its keys to be: kept here, so it holds while no window shows the terminal. */
  keys: KeyModes
  /** Counts starts, so a late answer from an earlier one is ignored. */
  run: number
}

/** The most input taken at once, and held for a shell that is still starting. */
const INPUT_MAX = 4 * 1024 * 1024

const clamp = (n: unknown, lo: number, hi: number, dflt: number) => {
  const v = Math.floor(Number(n))
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : dflt
}

export class Terminals {
  private terms = new Map<string, Term>()
  private ids = 0

  constructor(private opts: TerminalsOptions) {}

  list(pane?: string): TermInfo[] {
    return [...this.terms.values()].map((t) => t.info).filter((i) => pane == null || i.pane === pane)
  }

  /** A new terminal at `where`, numbered after the pane's others; it starts in the background (`term-state` says how).
   * A card has one replay at a time: a new one closes the one before it. */
  open(where: TermWhere, size?: { cols?: unknown; rows?: unknown }): TermInfo {
    const pane = paneOfWhere(where)
    if (where.kind === 'replay') this.closePane(pane)
    const n = nextNumber(this.list(pane).map((i) => i.n))
    const id = `term-${++this.ids}-${Date.now().toString(36)}`
    const t: Term = {
      info: { id, pane, n, folder: '', machine: where.kind === 'machine' ? where.machine : where.kind === 'card' || where.kind === 'replay' ? parseKey(where.card).machine : null,
        repo: where.kind === 'repo' ? where.repo : null, missing: null, state: 'starting', code: null, error: null, details: null, keys: 0 },
      where, size: { cols: clamp(size?.cols, 2, 1000, 80), rows: clamp(size?.rows, 1, 1000, 24) },
      proc: null, back: new Scrollback(this.opts.scrollback), asks: [], stderr: '', early: [], keys: new KeyModes(), run: 0
    }
    this.terms.set(id, t)
    void this.start(t)
    return { ...t.info }
  }

  private set(t: Term, patch: Partial<TermInfo>) {
    t.info = { ...t.info, ...patch }
    if (this.terms.get(t.info.id) === t) this.opts.emit('term-state', { ...t.info })
  }

  private async start(t: Term, again = false) {
    const run = ++t.run
    t.early = []
    const live = () => this.terms.get(t.info.id) === t && t.run === run
    let launch: Launch
    let proc: ChildProcess
    try {
      launch = await this.opts.resolve(t.where, again)
      if (!live()) return
      this.set(t, { folder: launch.folder, machine: launch.machine, missing: launch.missing ?? null })
      proc = await this.opts.spawn(['--cwd', launch.cwd, '--cols', String(t.size.cols), '--rows', String(t.size.rows),
        ...(launch.argv?.length ? ['--', ...launch.argv] : [])])
    } catch (e) {
      if (live()) this.set(t, { state: 'failed', error: String((e as Error)?.message ?? e), details: e instanceof MachineError ? e.details : null })
      return
    }
    if (!live()) {
      proc.kill('SIGTERM')
      return
    }
    t.proc = proc
    t.stderr = ''
    const reader = new FrameReader()
    proc.stdin?.on('error', () => {})
    proc.stderr?.on('data', (d: Buffer) => (t.stderr = (t.stderr + d.toString('utf8')).slice(-2000)))
    proc.stdout?.on('data', (chunk: Buffer) => {
      let got: { kind: string; payload: Buffer }[]
      try {
        got = reader.push(chunk)
      } catch {
        proc.kill('SIGTERM')
        return
      }
      for (const f of got) this.frame(t, run, f.kind, f.payload)
    })
    proc.on('error', (e) => t.run === run && this.set(t, { state: 'failed', error: 'This terminal didn’t start.', details: e.message }))
    proc.on('close', (code) => {
      if (t.proc === proc) t.proc = null
      for (const ask of t.asks.splice(0)) ask({ busy: false, name: null })
      if (t.run !== run || t.info.state === 'ended' || t.info.state === 'failed') return
      // Gone without saying how: the helper itself failed.
      this.set(t, { state: 'failed', error: 'This terminal stopped unexpectedly.', details: t.stderr.trim().split('\n').pop() || `exit ${code}` })
    })
  }

  private frame(t: Term, run: number, kind: string, payload: Buffer) {
    if (t.run !== run) return
    if (kind === 'o') {
      t.back.push(payload)
      if (this.terms.get(t.info.id) === t) this.opts.emit('term-data', { id: t.info.id, at: t.back.end - payload.length, data: new Uint8Array(payload) })
      const answer = t.keys.read(payload)
      if (answer) t.proc?.stdin?.write(encodeFrame('i', answer))
      if (t.keys.flags !== t.info.keys) this.set(t, { keys: t.keys.flags })
    } else if (kind === 's') {
      this.set(t, { state: 'running' })
      for (const b of t.early.splice(0)) t.proc?.stdin?.write(encodeFrame('i', b))
    } else if (kind === 'b') {
      const v = json<{ busy?: boolean; name?: string | null }>(payload)
      t.asks.shift()?.({ busy: Boolean(v?.busy), name: typeof v?.name === 'string' ? v.name : null })
    } else if (kind === 'x') {
      const v = json<{ code?: number }>(payload)
      this.set(t, { state: 'ended', code: typeof v?.code === 'number' ? v.code : null })
    } else if (kind === 'e') {
      const v = json<{ error?: string }>(payload)
      this.set(t, { state: 'failed', error: v?.error ?? 'This terminal didn’t start.' })
    }
  }

  /** The terminal and its recent output, for a window showing it (again). */
  attach(id: string): { info: TermInfo; data: Uint8Array; end: number } | null {
    const t = this.terms.get(id)
    if (!t) return null
    const { data, end } = t.back.snapshot()
    return { info: { ...t.info }, data: new Uint8Array(data), end }
  }

  /** What the person typed or pasted. */
  input(id: string, data: unknown) {
    const t = this.terms.get(id)
    if (!t) return
    const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data instanceof Uint8Array ? Buffer.from(data) : null
    if (!bytes?.length || bytes.length > INPUT_MAX) return
    if (t.info.state === 'starting') {
      if (t.early.reduce((n, b) => n + b.length, bytes.length) <= INPUT_MAX) t.early.push(bytes)
    } else if (t.info.state === 'running') t.proc?.stdin?.write(encodeFrame('i', bytes))
  }

  resize(id: string, cols: unknown, rows: unknown) {
    const t = this.terms.get(id)
    if (!t) return
    const size = { cols: clamp(cols, 2, 1000, t.size.cols), rows: clamp(rows, 1, 1000, t.size.rows) }
    if (size.cols === t.size.cols && size.rows === t.size.rows) return
    t.size = size
    if (!t.proc?.stdin) return
    const p = Buffer.alloc(4)
    p.writeUInt16BE(size.cols, 0)
    p.writeUInt16BE(size.rows, 2)
    t.proc.stdin.write(encodeFrame('r', p))
  }

  /** Whether a program other than the shell is running in front (vim, less, a build), and its name. */
  busy(id: string, timeout = 2000): Promise<{ busy: boolean; name: string | null }> {
    const t = this.terms.get(id)
    if (!t?.proc?.stdin || t.info.state !== 'running') return Promise.resolve({ busy: false, name: null })
    return new Promise((done) => {
      const ask = (v: { busy: boolean; name: string | null }) => (clearTimeout(timer), done(v))
      const timer = setTimeout(() => {
        const at = t.asks.indexOf(ask)
        if (at >= 0) t.asks.splice(at, 1)
        done({ busy: false, name: null })
      }, timeout)
      t.asks.push(ask)
      t.proc!.stdin!.write(encodeFrame('q'))
    })
  }

  /** A file pasted or dropped onto it, kept where its shell runs: its path there (design.md, "Terminals"). */
  async place(id: string, file: { name?: unknown; type?: unknown; bytes?: unknown }): Promise<string> {
    const t = this.terms.get(id)
    if (!t) throw new Error('This terminal is closed.')
    if (!this.opts.place) throw new Error('This copy of the app can’t send files to a terminal.')
    const bytes = file?.bytes instanceof Uint8Array ? file.bytes : file?.bytes instanceof ArrayBuffer ? new Uint8Array(file.bytes) : null
    const name = typeof file?.name === 'string' && file.name.trim() ? file.name.trim().slice(0, 200) : 'pasted'
    if (!bytes) throw new Error(`${name} could not be read.`)
    return this.opts.place(t.where, { name, type: typeof file?.type === 'string' ? file.type : '', bytes, anyKind: true })
  }

  /** Starts it again in the same place (Try again, Start again): its earlier output stays above. */
  restart(id: string): TermInfo | null {
    const t = this.terms.get(id)
    if (!t) return null
    this.stop(t)
    t.keys.reset()
    this.set(t, { state: 'starting', code: null, error: null, details: null, keys: 0 })
    void this.start(t, true)
    return { ...t.info }
  }

  /** Ends the shell and what runs in it, and forgets the terminal. */
  close(id: string) {
    const t = this.terms.get(id)
    if (!t) return
    this.terms.delete(id)
    this.stop(t)
    this.opts.emit('term-state', { id, closed: true })
  }

  /** Closes every terminal of a pane. */
  closePane(pane: string) {
    for (const i of this.list(pane)) this.close(i.id)
  }

  /** Closes a card's terminals and its replay's: the card is marked done or deleted, before its worktree goes (its
   * shells, here or over ssh on its machine, would otherwise outlive it in a folder that no longer exists). */
  closeCard(card: string) {
    this.closePane(card)
    this.closePane(replayPane(card))
  }

  private stop(t: Term) {
    t.run++
    t.early = []
    const proc = t.proc
    t.proc = null
    for (const ask of t.asks.splice(0)) ask({ busy: false, name: null })
    if (!proc) return
    try {
      proc.stdin?.write(encodeFrame('k'))
      proc.stdin?.end()
    } catch {
      // already gone
    }
    const timer = setTimeout(() => proc.kill('SIGKILL'), this.opts.killAfter ?? 4000)
    proc.once('close', () => clearTimeout(timer))
  }

  /** The app quits: every helper ends its shell (SIGTERM; each one ends what runs in it, then exits). */
  dispose() {
    for (const t of this.terms.values()) {
      t.run++
      try {
        t.proc?.stdin?.end()
      } catch {
        // already gone
      }
      t.proc?.kill('SIGTERM')
      t.proc = null
    }
    this.terms.clear()
  }
}

// ------------------------------------------------------------------------------------------------ IPC

/** The window's calls (preload/index.ts `terminal`). Input and resizes are one-way messages: typing never waits. */
export function registerTerminalIpc(ipc: Pick<IpcMain, 'handle' | 'on'>, terms: Terminals) {
  ipc.handle('term-list', (_e, pane: unknown) => terms.list(typeof pane === 'string' ? pane : undefined))
  ipc.handle('term-open', (_e, where: unknown, size: { cols?: unknown; rows?: unknown } | undefined) => {
    const w = toWhere(where)
    if (!w) return { ok: false, error: 'A terminal opens for a change, the home folder, a repository or one of your machines.' }
    return { ok: true, value: terms.open(w, size) }
  })
  ipc.handle('term-attach', (_e, id: unknown) => (typeof id === 'string' ? terms.attach(id) : null))
  ipc.handle('term-busy', (_e, id: unknown) => (typeof id === 'string' ? terms.busy(id) : { busy: false, name: null }))
  ipc.handle('term-restart', (_e, id: unknown) => (typeof id === 'string' ? terms.restart(id) : null))
  ipc.handle('term-close', (_e, id: unknown) => void (typeof id === 'string' && terms.close(id)))
  ipc.handle('term-place', async (_e, id: unknown, file: { name?: unknown; type?: unknown; bytes?: unknown }) => {
    try {
      if (typeof id !== 'string') throw new Error('No such terminal.')
      return { ok: true, value: await terms.place(id, file) }
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) }
    }
  })
  ipc.on('term-input', (_e, id: unknown, data: unknown) => typeof id === 'string' && terms.input(id, data))
  ipc.on('term-resize', (_e, id: unknown, cols: unknown, rows: unknown) => typeof id === 'string' && terms.resize(id, cols, rows))
}

/** How long a file kept for a terminal on this computer stays: the program it was pasted into has read it by then. */
const KEEP_MS = 14 * 24 * 3600 * 1000

/**
 * Keeps a file pasted into a terminal on this computer in `dir` (an app-owned folder, never a repository), named as
 * lib/flowattach.py keeps one on a card's machine (shared/termfiles.ts keptName), and gives its path. Files kept
 * longer than two weeks go as a new one comes, so the folder never grows without end.
 */
export function keepHere(dir: string, file: Pick<Upload, 'name' | 'bytes'>, now = new Date()): string {
  const kept = keptName(file.name, file.bytes, now, randomBytes(2).toString('hex'))
  if ('refused' in kept) throw new Error(kept.refused)
  mkdirSync(dir, { recursive: true })
  for (const f of readdirSync(dir)) {
    try {
      if (now.getTime() - statSync(join(dir, f)).mtimeMs > KEEP_MS) unlinkSync(join(dir, f))
    } catch {
      // gone already, or not ours to remove
    }
  }
  const path = join(dir, kept.name)
  writeFileSync(path, file.bytes)
  return path
}

/**
 * Where a file pasted into a terminal is kept, and its path there: a card's terminal sends it to the card, whose Flow
 * keeps it as a chat's upload is kept (on the card's machine for a card elsewhere) and says where; one opened on a
 * machine sends it to that machine's Flow, which keeps it with the files waiting for a new card (`toMachine`; null
 * for a demo machine, whose shell is here); the others' (home, a repository: always this computer) are kept in `dir`,
 * the app's own folder. A Flow older than API level 29 says nowhere: it then says plainly that Flow there needs an
 * update, and nothing is typed.
 */
export async function placeFile(where: TermWhere, file: Upload, at: {
  dir: string
  upload: (card: string, file: Upload) => Promise<{ path?: string }>
  toMachine?: (machine: string, file: Upload) => Promise<{ path?: string } | null>
  here: string
}): Promise<string> {
  if (where.kind === 'machine') {
    const kept = at.toMachine ? await at.toMachine(where.machine, { ...file, anyKind: true }) : null
    if (kept === null) return keepHere(at.dir, file)
    if (!kept.path) throw new Error(needsUpdate(where.machine))
    return kept.path
  }
  if (where.kind !== 'card' && where.kind !== 'replay') return keepHere(at.dir, file)
  const kept = await at.upload(where.card, { ...file, anyKind: true })
  if (!kept.path) throw new Error(needsUpdate(parseKey(where.card).machine ?? at.here))
  return kept.path
}

/** The helper's environment: the person's login environment, without the app's own variables. */
export function terminalEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(env)) if (v != null && !/^(ELECTRON_|FLOW_APP_)/.test(k)) out[k] = v
  return out
}

/** lib/flowpty.py: in the engine the app runs (the bundled copy, or FLOW_APP_ENGINE's checkout); run from source
 * without one (the e2e tests' build folder), the checkout's, found above the app's folder. */
export function helperScript(engineRoot: string | null, appPath: string, packaged: boolean): string | null {
  if (engineRoot && existsSync(join(engineRoot, 'lib', 'flowpty.py'))) return join(engineRoot, 'lib', 'flowpty.py')
  if (packaged) return null
  for (let dir = appPath, i = 0; i < 5; i++, dir = dirname(dir)) {
    const p = join(dir, 'lib', 'flowpty.py')
    if (existsSync(p)) return p
  }
  return null
}
