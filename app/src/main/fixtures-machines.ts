// Demo machines for the fixture source (design.md section 13), in the engine's shapes (docs/shapes-machines.md).
// FLOW_APP_DEMO_MACHINES: unset, only this Mac (every other demo is unchanged); "1", this Mac and three more;
// "full", the same with every slot in use, so a card with "Auto" waits in the queue. FLOW_APP_DEMO_FREE_MS frees a
// slot that long after a card is queued, and the card starts by itself. FLOW_APP_DEMO_STEP_MS: how long each step of
// Add a machine takes.
import type { MachinesApi } from './machines'
import type { FlowUpdate, MachineEntry, Placement, PlacedMachine, QueuedCard } from '../shared/machines'
import type { CardRequest, StreamLine, TaskSummary } from '../shared/types'
import { placementRepos } from '../shared/machines'
import type { Disk, MachineStorage } from '../shared/storage'
import type { LineCard, MachineLine } from '../shared/line'
import { NEEDS_API, workOn } from '../shared/fleet'
import { runsNow } from '../shared/running'
import { thisMachine } from '../shared/platform'
import { reasonLine } from '../shared/reasons'

const GB = 2 ** 30
/** The Flow this demo app carries, which has every route the app asks for (its level is lib/flowops.py API_LEVEL's:
 * the newest any feature needs), and the older one inference-2 runs until it is updated: its
 * level (`api`) is below what Change what’s built, Keep both and Fix it with Flow need (shared/fleet.ts NEEDS_API), so
 * a card there is not offered them, and its uploads say nowhere. flow home updates it by itself once the cards running
 * there finish (`update`, design.md section 13). */
const APP_FLOW = { commit: 'a3f9c2e17b5d4c08e6f1a2b3c4d5e6f708192a3b', bundled: true, app_version: '0.5.8', api: Math.max(...Object.values(NEEDS_API)) }
const OLD_FLOW = { commit: '5b21d0e4c3a2f1908e7d6c5b4a39281706f5e4d3', bundled: true, app_version: '0.5.2', api: 16 }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Mode = 'one' | 'many' | 'full'

/** A demo machine: its slots [in use, total], memory [free, total] in GB, and its processors (load average, percent). */
function entry(id: string, name: string, over: Partial<MachineEntry>, slots: [number, number], [free, total]: [number, number], [load, cpu]: [number, number]): MachineEntry {
  return {
    id, host: id === 'local' ? null : id, name, this: id === 'local', source: id === 'local' ? 'this' : 'added',
    reachable: true, latency_ms: id === 'local' ? 0 : 40, error: null, flow: { ...APP_FLOW }, doctor: { ok: true, failing: [] },
    capacity: { host: name, cpus: 16, load: [load, load, load], cpu_percent: cpu, memory: { total: total * GB, available: free * GB },
      slots: [{ repo: 'app', in_use: slots[0], total: slots[1] }], headroom: slots[0] < slots[1] ? 40 : 0,
      reason: `${free} GB free after a 4.0 GB slot` },
    ...over
  }
}

/** Docker's storage on the demo's machines (shared/storage.ts): this Mac tidied two days ago with room to spare, and
 * mini, whose disk is nearly full. inference-2's Flow is older than the reading, so its page says nothing of it. */
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString()
const DISKS: Record<string, { disk: Disk; storage: MachineStorage }> = {
  local: {
    disk: { free: 212e9, total: 995e9, low: false },
    storage: { trim: true, limit: 20e9, checked: ago(3),
      cleaned: { at: ago(49), freed: 31.6e9, images: { count: 14, bytes: 22.4e9 }, volumes: { count: 3, bytes: 1.8e9 }, cache: { bytes: 7.4e9 } },
      using: { images: 18.2e9, cache: 19.1e9, data: 2.6e9, baselines: 1.3e9, unnamed: { count: 41, bytes: 3.2e9 } } }
  },
  mini: {
    disk: { free: 8.7e9, total: 245e9, low: true },
    storage: { trim: true, limit: 20e9, checked: ago(20), cleaned: null,
      using: { images: 11.8e9, cache: 16.4e9, data: 0.9e9, baselines: 1.3e9, unnamed: { count: 0, bytes: 0 } } }
  }
}

/** How many changes a demo machine works on at a time until its page says otherwise (lib/flowcapacity.py AT_A_TIME). */
const AT_A_TIME = 3

export class DemoMachines implements MachinesApi {
  private machines: MachineEntry[]
  /** Each machine's own number of changes at a time, where its page changed it (design.md section 55). */
  private limits = new Map<string, number>()
  private queued: (QueuedCard & { req: CardRequest; at: number })[] = []
  /** The machines whose Flow is being updated now. */
  private updating = new Set<string>()
  /** Which demo card runs where: cards the demo placed elsewhere, and a few of the board's own. */
  readonly where = new Map<string, string>()
  private n = 0

  /** `cards`: the demo's boards, each card labelled with where it runs (src/main/fixtures.ts tasks), so what a machine
   * runs is counted as the app and the engine count it (shared/running.ts runsNow). */
  constructor(private mode: Mode, private speed: number, private make: (req: CardRequest, onLine: (l: StreamLine) => void) => Promise<string>,
    private cards: () => Promise<TaskSummary[]>) {
    const full = mode === 'full'
    // Plausible readings: this Mac fairly busy, inference-2's processors nearly full with its two app copies, mini short
    // of memory, so the Machines page shows both amber bars.
    this.machines = mode === 'one' ? [entry('local', 'tess-mbp', {}, [0, 3], [9.2, 32], [2.1, 35])] : [
      entry('local', 'tess-mbp', {}, full ? [3, 3] : [1, 3], [9.2, 32], [2.1, 35]),
      // A cloud server where Flow runs as root: its page has that as a warning to look at, and it still takes work.
      entry('inference-2', 'inference-2', { flow: { ...OLD_FLOW }, doctor: { ok: true, failing: [], warnings: ['security.root'] } },
        full ? [6, 6] : [2, 6], [36, 64], [14.2, 88]),
      entry('mini', 'mini', { doctor: { ok: false, failing: ['docker.running', 'signin.codex'] }, source: 'sync' }, [0, 2], [1.4, 16], [0.4, 6]),
      entry('build-box', 'build-box', { reachable: false, latency_ms: null, capacity: null, doctor: null,
        error: 'ssh: connect to host build-box port 22: Operation timed out' }, [0, 0], [0, 0], [0, 0])
    ]
    for (const m of this.machines) if (m.capacity && DISKS[m.id]) Object.assign(m.capacity, structuredClone(DISKS[m.id]))
    // inference-2 runs a change and a review of the board's own (its two app copies in use), so the Machines page,
    // the tiles and the boards' filter show work on another machine.
    if (mode === 'many') for (const name of ['login-rate-limit', 'review-search-filters']) this.where.set(name, 'inference-2')
  }

  static fromEnv(speed: number, make: (req: CardRequest, onLine: (l: StreamLine) => void) => Promise<string>, cards: () => Promise<TaskSummary[]>) {
    const v = process.env.FLOW_APP_DEMO_MACHINES
    return new DemoMachines(v === 'full' ? 'full' : v === '1' ? 'many' : 'one', speed, make, cards)
  }

  /** A machine's failing checks now (Repair with Claude fixed some, src/main/fixtures-repair.ts). */
  setFailing(id: string, failing: string[]) {
    const m = this.machines.find((x) => x.id === id)
    if (m) m.doctor = { ok: !failing.length, failing }
  }

  /** Docker's storage on a machine, and whether its build cache is trimmed. */
  storage(id: string | null, trim?: boolean): MachineStorage | null {
    const s = this.machines.find((m) => m.id === (id ?? 'local'))?.capacity?.storage
    if (s && trim !== undefined) s.trim = trim
    return s ? { ...s } : null
  }

  /** A machine's line (design.md section 55), from the demo's own cards so its page and the boards agree: the ones
   * Flow runs there now work, and the ones whose tile says they wait their turn wait, in the order of their places.
   * `limit` is a new number for it, kept for the session. Null for a machine that can't be reached, as from one that
   * does not answer. */
  async line(id: string | null, limit?: number): Promise<MachineLine | null> {
    const m = this.machines.find((x) => x.id === (id ?? 'local'))
    if (!m?.reachable || !m.capacity) return null
    if (limit !== undefined) this.limits.set(m.id, limit)
    return this.lineOf(m, await this.cards())
  }

  private lineOf(m: MachineEntry, cards: TaskSummary[]): MachineLine {
    const work = workOn(m, cards)
    const here = [...work.builds, ...work.reviews]
    const card = (t: TaskSummary): LineCard => ({ name: t.name, title: t.title || t.name, kind: t.kind === 'review' ? 'review' : 'build' })
    const place = (t: TaskSummary) => t.line?.n ?? Infinity
    return {
      limit: this.limits.get(m.id) ?? AT_A_TIME,
      working: here.filter((t) => !t.line && runsNow(t)).map(card),
      waiting: here.filter((t) => t.line).sort((a, b) => place(a) - place(b)).map(card)
    }
  }

  /** The demo board's cards that run elsewhere (labels on tiles). */
  label(name: string): string | null | undefined {
    if (this.mode === 'one') return undefined
    return this.where.get(name) ?? null
  }

  /** The level of routes (`flow.api`) of the Flow a demo card runs on: the machine's it was placed on, else the app's. */
  apiOf(name: string): number {
    const at = this.label(name)
    return (at && this.machines.find((m) => m.id === at)?.flow?.api) || APP_FLOW.api
  }

  async list(_fresh: boolean) {
    // Only this Mac: the Machines page lists it alone, and nothing asks where a change runs.
    const cards = await this.cards()
    return this.machines.map((m) => this.withLine(m, cards)).map((m) => (m.this ? m : { ...m, update: this.updateOf(m, this.runningOn(m, cards).length) }))
  }

  /** A machine as listed, its report carrying its line as the engine's does: the cards by folder name. */
  private withLine(m: MachineEntry, cards: TaskSummary[]): MachineEntry {
    if (!m.reachable || !m.capacity) return { ...m }
    const l = this.lineOf(m, cards)
    return { ...m, capacity: { ...m.capacity, line: { limit: l.limit, working: l.working.map((c) => c.name), waiting: l.waiting.map((c) => c.name) } } }
  }

  /** The names of the demo's cards Flow runs on a machine now, as the engine finds them there (bin/flow FLOW_THERE):
   * the ones its page and row count as running. */
  private runningOn(m: MachineEntry, cards: TaskSummary[]): string[] {
    const work = workOn(m, cards)
    return [...work.builds, ...work.reviews].filter(runsNow).map((t) => t.name)
  }

  /** Where a machine's Flow stands, as flow home says it: build-box couldn't be reached on its last try, inference-2
   * waits for the cards running there (`running`, the demo's own two), and one with nothing running is updated now, as
   * flow home does. */
  private updateOf(m: MachineEntry, running: number): FlowUpdate | null {
    const to = APP_FLOW.app_version
    if (this.updating.has(m.id)) return { state: 'updating', to }
    if (!m.reachable) return m.id === 'build-box' ? { state: 'away', to } : null
    if (m.flow?.commit === APP_FLOW.commit) return { state: 'current', to }
    if (running) return { state: 'waiting', to, cards: running }
    void this.update(m.id, false, () => {}, true)
    return { state: 'updating', to }
  }

  /** Whether a machine's Flow is being updated now: a review started there waits for it (fixtures-inbox.ts). */
  isUpdating(id: string): boolean {
    return this.updating.has(id)
  }

  async add(host: string, onLine: (l: StreamLine) => void) {
    const say = (l: Record<string, unknown>) => onLine({ type: 'flow', host, ...l } as StreamLine)
    // FLOW_APP_DEMO_STEP_MS: each step's time, for a screenshot while the steps go.
    const wait = () => sleep(Number(process.env.FLOW_APP_DEMO_STEP_MS) || 350 / this.speed)
    if (host === 'nowhere') {
      say({ event: 'machine_step', step: 1, of: 6, id: 'install', title: `Installing what flow needs on ${host}` })
      await wait()
      const error = `could not reach ${host} over SSH: ssh: Could not resolve hostname ${host}: nodename nor servname provided, or not known`
      say({ event: 'machine_step_end', step: 1, id: 'install', ok: false, error })
      say({ event: 'machine_added', ok: false, error, doctor: null, notes: [] })
      throw new Error(error)
    }
    const steps: [string, string, string[]][] = [
      ['install', 'Installing what flow needs', ['Installed git, gh, docker']],
      ['sign-ins', 'Signing in and git identity', ['ok    gh is signed in', 'set   git user.name to Tess (copied from this machine)']],
      ['clone', 'Cloning flow', ['cloned flow']],
      ['autoupdate', 'Turning on automatic updates', ['Automatic updates are on.']],
      ['sync', 'Your private folder, app env files and baselines', ['Synced.', 'Sent 1 baseline(s).']],
      ['doctor', 'flow doctor', []]
    ]
    for (const [i, [id, title, out]] of steps.entries()) {
      say({ event: 'machine_step', step: i + 1, of: steps.length, id, title: `${title} on ${host}` })
      await wait()
      for (const text of out) say({ event: 'output', step: i + 1, text })
      if (id === 'sign-ins') say({ event: 'sign_in_needed', step: 2, tool: 'claude', command: 'claude auth login' })
      say({ event: 'machine_step_end', step: i + 1, id, ok: true })
    }
    say({ event: 'machine_added', ok: true, doctor: { ok: false, failing: ['signin.claude'] }, notes: ['claude is not signed in'] })
    if (!this.machines.some((m) => m.id === host)) this.machines.push(entry(host, host, {}, [0, 4], [28, 32], [0.2, 3]))
  }

  /** Set up put Flow on a new machine: it joins the demo's list, ready and empty. */
  async remember(host: string) {
    if (this.mode !== 'one' && !this.machines.some((m) => m.id === host)) this.machines.push(entry(host, host, {}, [0, 4], [28, 32], [0.2, 3]))
  }

  /** Update now: inference-2 moves onto the app's Flow; one with demo cards running on it asks first (`running`). Try
   * now on build-box: still not reached. */
  async update(host: string, force: boolean, onLine: (l: StreamLine) => void, _auto = false) {
    const say = (l: Record<string, unknown>) => onLine({ type: 'flow', host, ...l } as StreamLine)
    const m = this.machines.find((x) => x.id === host)
    if (m && !m.reachable) {
      const error = `could not reach ${host} over SSH: ${m.error?.replace(/^ssh: /, '') ?? 'it did not answer'}`
      say({ event: 'machine_updated', ok: false, error, reason: 'unreachable' })
      throw new Error(error)
    }
    const running = m ? this.runningOn(m, await this.cards()) : []
    if (running.length && !force) {
      say({ event: 'machine_updated', ok: false, running, error: `cards are running on ${host}: ${running.join(', ')}` })
      return { running }
    }
    this.updating.add(host)
    try {
      say({ event: 'machine_step', step: 1, of: 1, id: 'update', title: `Updating flow on ${host}` })
      await sleep(Number(process.env.FLOW_APP_DEMO_STEP_MS) || 350 / this.speed)
      say({ event: 'output', step: 1, text: `on flow ${APP_FLOW.commit.slice(0, 12)}` })
      say({ event: 'machine_step_end', step: 1, id: 'update', ok: true })
      this.machines = this.machines.map((x) => (x.id === host ? { ...x, flow: { ...APP_FLOW } } : x))
      say({ event: 'machine_updated', ok: true, commit: APP_FLOW.commit })
    } finally {
      this.updating.delete(host)
    }
    return {}
  }

  async forget(host: string) {
    this.machines = this.machines.filter((m) => m.id !== host || m.this)
  }

  private placed(m: MachineEntry): PlacedMachine {
    const name = m.this ? thisMachine : m.name
    if (!m.reachable || !m.capacity) return { id: m.id, name: m.name, this: m.this, eligible: false, room: false, reason: null, why_not: `not reachable: ${m.error}` }
    if (m.doctor && !m.doctor.ok) return { id: m.id, name: m.name, this: m.this, eligible: false, room: false, reason: null, why_not: `flow doctor fails on ${name}: ${m.doctor.failing.join(', ')}` }
    if (this.updating.has(m.id)) return { id: m.id, name: m.name, this: m.this, eligible: true, room: false, updating: true, reason: `updating its Flow to ${APP_FLOW.app_version}`, why_not: null }
    const s = m.capacity.slots![0]
    const room = (s.in_use ?? 0) < s.total
    return { id: m.id, name: m.name, this: m.this, eligible: true, room, reason: room ? `${s.in_use} of ${s.total} slots in use` : `all ${s.total} app slots in use`, why_not: null }
  }

  async placement(repos: string[]): Promise<Placement> {
    const all = this.machines.map((m) => this.placed(m))
    const score = (p: PlacedMachine) => (p.room ? 0 : p.eligible ? 1 : 2) * 10 + (p.this ? 1 : 0)
    const ranked = [...all].sort((a, b) => score(a) - score(b))
    const best = ranked[0]?.room ? ranked[0] : null
    const eligible = ranked.filter((p) => p.eligible)
    const reason = best ? `${best.this ? thisMachine : best.name}, ${best.reason}`
      : `No machine has room: ${eligible.map((p) => `${p.this ? thisMachine : p.name} (${p.reason})`).join('; ')}`
    return { repos: repos.map((r) => r.split('/').pop()!.toLowerCase()), choice: best?.id ?? null, queued: !best && eligible.length > 0, reason, machines: ranked }
  }

  /** New card's `machine`: the card made here (the demo board is this Mac's), labelled where it was placed; or
   * queued when nothing has room. */
  async create(req: CardRequest & { machine?: string }, onLine: (l: StreamLine) => void): Promise<string> {
    const p = await this.placement(placementRepos(req))
    const machine = req.machine === 'auto' ? p.choice : req.machine ?? 'local'
    if (!machine) {
      const id = `Q${++this.n}`
      const card = { id, state: 'queued' as const, reason: p.reason, repos: p.repos, queued_at: new Date().toISOString(), machine: null, task: null,
        error: null, ticket: req.ticket ?? null, notes: (req.description ?? '').slice(0, 200), req, at: Date.now() }
      this.queued.push(card)
      onLine({ type: 'flow', event: 'queued', queued: { ...card, req: undefined, position: this.queued.filter((c) => c.state === 'queued').length } } as StreamLine)
      return ''
    }
    const m = p.machines.find((x) => x.id === machine)
    onLine({ type: 'flow', event: 'placed', machine, auto: req.machine === 'auto', reason: req.machine === 'auto' ? p.reason : null, name: m?.name ?? machine } as StreamLine)
    // Your settings follow the change to that machine first (flow machine prepare), as the engine streams it.
    if (machine !== 'local') {
      onLine({ type: 'flow', event: 'following', machine, step: 'settings' } as StreamLine)
      await sleep(250 / this.speed)
      onLine({ type: 'flow', event: 'following', machine, step: 'done', ok: true, notes: [] } as StreamLine)
    }
    const task = await this.make(req, (l) => {
      if (machine !== 'local' && l.type === 'flow' && l.event === 'card_created' && typeof l.branch === 'string') this.where.set(l.branch, machine)
      onLine(machine !== 'local' && l.type === 'flow' && (l.event === 'card_created' || l.event === 'card_ready') ? { ...l, machine } as StreamLine : l)
    })
    if (machine !== 'local') this.where.set(task, machine)
    return task
  }

  async queue(): Promise<QueuedCard[]> {
    const free = Number(process.env.FLOW_APP_DEMO_FREE_MS || 0)
    for (const c of this.queued) {
      if (c.state !== 'queued' || !free || Date.now() - c.at < free) continue
      // A slot freed up on inference-2: the oldest waiting card starts there, by itself.
      c.state = 'starting'
      c.machine = 'inference-2'
      // Labelled as soon as the card exists, as the merged boards would show it.
      const created = (l: StreamLine) => {
        if (l.type === 'flow' && l.event === 'card_created' && typeof l.branch === 'string') this.where.set(l.branch, 'inference-2')
      }
      void this.make({ ...c.req }, created).then((task) => {
        c.state = 'started'
        c.task = task
        this.where.set(task, 'inference-2')
      }, (e) => {
        c.state = 'failed'
        c.error = e instanceof Error ? e.message : String(e)
      })
      break
    }
    return this.queued.filter((c) => c.state !== 'cancelled').map(({ req: _r, at: _a, ...c }) => c)
  }

  /** As flow home refuses it (lib/flowmachines.py Queue.cancel), in the words the app has for its reason. */
  async cancel(id: string) {
    const c = this.queued.find((x) => x.id === id)
    if (c?.state === 'starting' || c?.state === 'started') throw new Error(reasonLine('failed.queue_started'))
    if (!c || (c.state !== 'queued' && c.state !== 'failed')) throw new Error(reasonLine('failed.queue_gone'))
    c.state = 'cancelled'
  }
}
