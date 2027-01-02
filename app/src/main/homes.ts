// Several flow homes as one (design.md section 13): this Mac's and each other machine's, so the Build and Review
// boards can show every machine's cards together. Each card gets a `machine` label (null for this Mac) and a `key`
// that names it across machines; per-card calls go to the card's own home by that key. Events are caught up per
// machine with an `after` cursor for each of its cards, so a laptop that slept, or a machine that was away, picks up
// exactly where it left off from that card's events.jsonl.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { EngineSlot } from '../shared/browser'
import type { RepoChat } from '../shared/chats'
import { keyChanges } from '../shared/chatchanges'
import type { QueuedCard } from '../shared/machines'
import type { BrowserInfo, FlowEvent, StreamLine, TaskStatus, TaskSummary } from '../shared/types'
import { withNothingRunning } from '../shared/running'
import { mergeSearch, type CardSearch } from '../shared/search'
import type { DataSource } from './datasource'
import { machinesOf, type MachinesApi } from './machines'
import { zonedSource } from './machinetime'
import { ServiceSource, type Endpoint } from './service'
import type { SshManager } from './ssh'

/** A card on a machine: its summary, where it runs (null: this Mac), and the key that names it across machines. */
export type MachineTask = TaskSummary & { machine: string | null; key: string }

export interface MachineEvents {
  key: string
  machine: string | null
  name: string
  events: FlowEvent[]
}

export interface Unreachable {
  machine: string
  error: string
}

/** The key of a card: its name on this Mac, `<machine>:<name>` elsewhere (a task name never has a colon). */
export function cardKey(machine: string | null, name: string): string {
  return machine ? `${machine}:${name}` : name
}

export function parseKey(key: string): { machine: string | null; name: string } {
  const i = key.lastIndexOf(':')
  return i < 0 ? { machine: null, name: key } : { machine: key.slice(0, i), name: key.slice(i + 1) }
}

/** A chat on a machine as the Chat page names it (design.md section 37, "On another machine"): by its key, as a card
 * there is, with the cards it started by theirs, and where it is. */
export function keyedChat(chat: RepoChat, machine: string): RepoChat {
  const key = (task: string) => cardKey(machine, task)
  return { ...chat, id: key(chat.id), machine, cards: chat.cards.map((c) => ({ ...c, task: key(c.task) })), changes: keyChanges(chat.changes, key) }
}

/** What Flow says when something is asked of a machine it no longer has (forgotten since, most often). */
export const noSuchMachine = (machine: string) => `Flow has no machine called ${machine} any more.`

/** A machine's flow home as a DataSource: the ServiceSource API over the SSH forward of its flow home, its times in
 * the machine's own zone (machinetime.ts), so they show in this Mac's. */
export function machineSource(host: string, ssh: SshManager, flow = 'flow'): ServiceSource {
  return zonedSource(new ServiceSource(flow, (fresh: boolean): Promise<Endpoint> => ssh.home(host, fresh)), () => ssh.timeZone(host))
}

/** Where the cursors live between runs: { "<machine>" or "": { "<task>": seq } }. */
export interface CursorStore {
  load(): Record<string, Record<string, number>>
  save(all: Record<string, Record<string, number>>): void
}

/** The cursors in a JSON file (written whole, through a temporary file, so a crash never leaves half of one). */
export function fileCursorStore(file: string): CursorStore {
  return {
    load() {
      try {
        const v = JSON.parse(readFileSync(file, 'utf8')) as unknown
        return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, Record<string, number>>) : {}
      } catch {
        return {}
      }
    },
    save(all) {
      mkdirSync(dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(all))
      renameSync(tmp, file)
    }
  }
}

/** The app's own cursor file, in its user data folder (Electron's app.getPath('userData')). */
export function appCursorStore(userData: string): CursorStore {
  return fileCursorStore(join(userData, 'machine-cursors.json'))
}

export interface HomesOptions {
  /** Keeps the cursors across restarts: restored at once, saved (debounced) as they move, and on flush(). */
  store?: CursorStore
  /** How long a moved cursor waits before it is saved (ms). */
  saveAfter?: number
}

export class Homes {
  private remotes = new Map<string, DataSource>()
  /** Per machine ('' for this Mac): each card's last event seq. */
  private cursors = new Map<string, Map<string, number>>()
  private known = new Map<string, MachineTask>()
  /** Each machine's chats as it last listed them, by their keys. */
  private chats = new Map<string, RepoChat[]>()
  /** The listing each machine is being asked for now, and the machines whose last one took too long (chatsElsewhere). */
  private chatAsks = new Map<string, Promise<boolean>>()
  private chatsLate = new Set<string>()
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  /** Who wants to know when the machines change (onMachines). */
  private changed = new Set<() => void>()

  /** `local`: this Mac's home, or how to get it (the app reconnects to it now and then). */
  constructor(private local: DataSource | (() => Promise<DataSource>), private opts: HomesOptions = {}) {
    for (const [machine, cursor] of Object.entries(opts.store?.load() ?? {})) {
      if (cursor && typeof cursor === 'object') this.restore(machine || null, cursor)
    }
  }

  private localSource(): Promise<DataSource> {
    return typeof this.local === 'function' ? this.local() : Promise.resolve(this.local)
  }

  private moved() {
    if (!this.opts.store || this.saveTimer) return
    this.saveTimer = setTimeout(() => this.flush(), this.opts.saveAfter ?? 1000)
  }

  /** Saves the cursors now (on quit, say). */
  flush() {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    this.opts.store?.save(Object.fromEntries([...this.cursors].map(([m, c]) => [m, Object.fromEntries(c)])))
  }

  /** Adds (or replaces) a machine's home. */
  set(machine: string, source: DataSource) {
    this.remotes.set(machine, source)
    for (const cb of this.changed) cb()
  }

  remove(machine: string) {
    this.remotes.delete(machine)
    this.cursors.delete(machine)
    this.chats.delete(machine)
    this.chatAsks.delete(machine)
    this.chatsLate.delete(machine)
    for (const k of this.known.keys()) if (parseKey(k).machine === machine) this.known.delete(k)
    for (const cb of this.changed) cb()
  }

  /** Calls `cb` after a machine is added, replaced or removed (the push opens and closes its streams by them). */
  onMachines(cb: () => void): () => void {
    this.changed.add(cb)
    return () => this.changed.delete(cb)
  }

  /** A machine's home, or this Mac's (null); null for a machine that is not one of them (the demo data's). */
  async sourceOf(machine: string | null): Promise<DataSource | null> {
    return machine ? (this.remotes.get(machine) ?? null) : this.localSource()
  }

  machines(): string[] {
    return [...this.remotes.keys()]
  }

  /** A machine's home. */
  home(machine: string): DataSource {
    const source = this.remotes.get(machine)
    if (!source) throw new Error(`${machine} is not one of the machines.`)
    return source
  }

  /** The home a card lives in, and its name there. */
  async source(key: string): Promise<{ source: DataSource; machine: string | null; name: string }> {
    const { machine, name } = parseKey(key)
    if (machine && !this.remotes.has(machine)) {
      // The demo data stands in for its demo machines (Repair with Claude on one): the key goes to it whole.
      const local = await this.localSource()
      if (local.kind === 'fixtures') return { source: local, machine: null, name: key }
    }
    return { source: machine ? this.home(machine) : await this.localSource(), machine, name }
  }

  /** Every machine's cards, newest first. A machine that does not answer keeps its known cards, marked offline, and
   * says why; this
   * Mac's failure is an error, as it is without other machines. `answerWithin` (ms): a slower machine counts as not
   * answering this time (its call carries on, so a first connection still gets made). */
  async tasks(answerWithin?: number): Promise<{ tasks: MachineTask[]; unreachable: Unreachable[] }> {
    const homes: [string | null, DataSource][] = [[null, await this.localSource()], ...[...this.remotes].map(([m, s]) => [m, s] as [string, DataSource])]
    const results = await Promise.allSettled(homes.map(([m, s]) => (m && answerWithin ? within(s.tasks(), answerWithin, m) : s.tasks())))
    const tasks: MachineTask[] = []
    const unreachable: Unreachable[] = []
    results.forEach((r, i) => {
      const machine = homes[i][0]
      if (r.status === 'rejected') {
        if (!machine) throw r.reason
        unreachable.push({ machine, error: String((r.reason as Error)?.message ?? r.reason) })
        // Its cards stay on the boards as it last listed them, marked offline, with nothing shown running: a machine
        // that misses one listing never takes its cards away.
        for (const t of this.known.values())
          if (t.machine === machine) tasks.push(withNothingRunning({ ...t, offline: true }))
        return
      }
      // A machine that answered without a card it had: that card is gone there (deleted, cleaned up).
      if (machine) {
        const listed = new Set(r.value.map((t) => cardKey(machine, t.name)))
        for (const k of [...this.known.keys()]) if (parseKey(k).machine === machine && !listed.has(k)) this.known.delete(k)
      }
      // This Mac's cards keep a label their source gave (the demo data places cards on its demo machines).
      for (const t of r.value) tasks.push({ ...t, machine: machine ?? t.machine ?? null, key: cardKey(machine, t.name) })
    })
    const order = (t: MachineTask) => Date.parse(t.created ?? '') || 0
    tasks.sort((a, b) => order(b) - order(a))
    // Cards of a machine that did not answer stay known, so their cursors carry on when it is back.
    for (const t of tasks) if (!t.offline) this.known.set(t.key, t)
    return { tasks, unreachable }
  }

  /**
   * Every other machine's chats, named by their keys and saying where they are. A machine that does not answer keeps
   * the chats it last listed, marked offline with nothing shown running, as its cards are kept; one whose Flow keeps
   * no chats has none. This computer's chats never wait on a machine twice: one that took longer than `answerWithin`
   * (asleep, off the network) is asked without waiting from then on, and its chats show as they were until it has
   * answered, which the next listing shows.
   */
  async chatsElsewhere(answerWithin: number): Promise<RepoChat[]> {
    const lists = await Promise.all([...this.remotes].map(async ([machine, source]) => {
      const asIs = () => this.chats.get(machine) ?? []
      const last = () => asIs().map((c) => ({ ...c, running: false, offline: true }))
      let ask = this.chatAsks.get(machine)
      if (!ask) {
        ask = Promise.resolve().then(() => (source.repoChats ? source.repoChats() : null)).then((list) => {
          // Asked of a machine forgotten meanwhile: nothing of it is kept.
          if (this.remotes.get(machine) !== source) return false
          this.chats.set(machine, (list ?? []).map((c) => keyedChat(c, machine)))
          this.chatsLate.delete(machine)
          return true
        }, () => false).finally(() => this.chatAsks.delete(machine))
        this.chatAsks.set(machine, ask)
      }
      if (this.chatsLate.has(machine)) return last()
      let timer: ReturnType<typeof setTimeout> | undefined
      const answer = await Promise.race([ask, new Promise<'late'>((done) => (timer = setTimeout(() => done('late'), answerWithin)))])
      clearTimeout(timer)
      if (answer === 'late') this.chatsLate.add(machine)
      return answer === true ? asIs() : last()
    }))
    return lists.flat()
  }

  private cursorMap(machine: string | null) {
    const id = machine ?? ''
    let m = this.cursors.get(id)
    if (!m) this.cursors.set(id, (m = new Map()))
    return m
  }

  /** A card's events after `after` (default: where this layer left off), and the cursor moves past them. */
  async events(key: string, after?: number): Promise<FlowEvent[]> {
    const { source, machine, name } = await this.source(key)
    const cursors = this.cursorMap(machine)
    const from = after ?? cursors.get(name) ?? 0
    const events = await source.events(name, from)
    const last = events.reduce((n, e) => Math.max(n, e.seq), from)
    if (last > (cursors.get(name) ?? 0)) {
      cursors.set(name, last)
      this.moved()
    }
    return events
  }

  /** Every card the boards have listed, by key. */
  keys(): string[] {
    return [...this.known.keys()]
  }

  /** Everything new on every known card (after a wake, or a machine coming back): one entry per card with events.
   * A machine that does not answer is skipped; its cursors stay, so the next catch-up gets the rest. */
  async catchUp(keys: string[] = [...this.known.keys()]): Promise<{ events: MachineEvents[]; unreachable: Unreachable[] }> {
    const out: MachineEvents[] = []
    const failed = new Map<string, string>()
    await Promise.all(keys.map(async (key) => {
      const { machine, name } = parseKey(key)
      if (machine && failed.has(machine)) return
      try {
        const events = await this.events(key)
        if (events.length) out.push({ key, machine, name, events })
      } catch (e) {
        if (machine) failed.set(machine, String((e as Error)?.message ?? e))
        else throw e
      }
    }))
    return { events: out, unreachable: [...failed].map(([machine, error]) => ({ machine, error })) }
  }

  /** A machine's cursors (this Mac's with null), to keep across restarts; restore() puts them back. */
  cursor(machine: string | null): Record<string, number> {
    return Object.fromEntries(this.cursorMap(machine))
  }

  restore(machine: string | null, cursor: Record<string, number>) {
    const m = this.cursorMap(machine)
    for (const [name, seq] of Object.entries(cursor)) if (Number.isInteger(seq) && seq > (m.get(name) ?? 0)) m.set(name, seq)
  }

  /** The agent browser of a card's machine, labelled with it, so the live view reaches it through that machine. */
  async browser(key: string): Promise<BrowserInfo> {
    const { source, machine } = await this.source(key)
    const info = await source.browser()
    return machine ? { ...info, machine } : info
  }

  /** A card's app, labelled with its machine so the preview resolver goes through that machine's connection. */
  async app(key: string): Promise<EngineSlot> {
    const { source, machine, name } = await this.source(key)
    if (!source.app) throw new Error('This flow has no app route.')
    const slot = await source.app(name)
    return machine ? { ...slot, machine } : slot
  }
}

// ------------------------------------------------------------------------------------------------ as the app's source

/** The calls that name a card first: each goes to the card's own home, with its name there. */
const PER_CARD = new Set<keyof DataSource>([
  'task', 'progress', 'transcript', 'turn', 'upload', 'stopTurn', 'done', 'action', 'intent', 'cancelIntent', 'stopEntry', 'fix', 'decide', 'decideBatch', 'rename', 'dismissStop', 'lineFirst', 'readMarks', 'markRead', 'keepChoice', 'readMeaning', 'editDraft', 'refreshPr',
  'mergeCheck', 'merge', 'markDone', 'reopen', 'doneBrowser', 'deleteCheck', 'deleteCard',
  'relatedPr', 'file', 'chatFile', 'chatPicture', 'diff', 'appAction', 'appLog', 'appMocks', 'doc', 'commentDraft', 'ownFinding', 'keepPoint', 'fileAt', 'repairUndo',
  'address', 'addressDecide', 'addressRedraft', 'addressPushBack', 'addressUndo', 'logins', 'saveLogins', 'addressPost', 'tryRun', 'tryStop', 'prAdd', 'prDrop', 'postReplies', 'postComments', 'raiseFinding',
  // Replaying a test (design.md section 41) runs on the card's machine, with its own browser and stack.
  'replay', 'replayStart', 'replayTerminal', 'replayStop', 'replayStandIn',
  // A card's extra chats (design.md section 37) live with the card. A repository chat is named the way a card is
  // (this Mac's by its id, another machine's by its key), so its transcript, turns and files reach its own home by the
  // same routing; the calls that are only a chat's are below (mergedSource, `chats`).
  'chats', 'chatNew', 'chatSet'
])

type Raw = Record<string, unknown>
const raws = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter((x): x is Raw => Boolean(x) && typeof x === 'object') : [])

/**
 * A machine's record answer as the boards name its cards: each card (`card`, `task`) by its key, and each entity's
 * `uid` (`<card>/<id>`) on that key too, so the feed matches its items to the record's entities and a behaviour's
 * history is asked of that machine.
 */
export function keyedRecord(answer: unknown, machine: string): unknown {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk)
    if (!v || typeof v !== 'object') return v
    return Object.fromEntries(Object.entries(v as Raw).map(([k, x]) => [k,
      typeof x === 'string' && x && (k === 'card' || k === 'task') ? cardKey(machine, x)
        : typeof x === 'string' && k === 'uid' && x.includes('/') ? cardKey(machine, x) : walk(x)]))
  }
  return walk(answer)
}

/**
 * A decision's or evidence's thread on a card elsewhere (`thread:<machine>:<card>/<id>`, as the app keys it) is
 * `thread:<card>/<id>` on that machine, whose Flow knows the card by its own name: as a session, or a draft's.
 */
export function threadThere(arg: unknown, key: string, name: string): unknown {
  const here = `thread:${key}/`
  const bare = (s: string) => (s.startsWith(here) ? `thread:${name}/${s.slice(here.length)}` : s)
  if (typeof arg === 'string') return bare(arg)
  if (arg && typeof arg === 'object' && !Array.isArray(arg) && typeof (arg as Raw).session === 'string')
    return { ...(arg as Raw), session: bare((arg as Raw).session as string) }
  return arg
}

/** A card elsewhere's thread counts, keyed as the app asks for them: `<card>/<id>` there is `<machine>:<card>/<id>`. */
export function threadsHere(threads: Record<string, number>, key: string, name: string): Record<string, number> {
  return Object.fromEntries(Object.entries(threads).map(([k, n]) => [k.startsWith(`${name}/`) ? `${key}/${k.slice(name.length + 1)}` : k, n]))
}

/** The machine a keyed uid (`<machine>:<card>/<id>`) is on, and the uid there; null for this Mac's. */
function uidMachine(uid: string, machines: string[]): { machine: string; uid: string } | null {
  const m = machines.find((h) => uid.startsWith(`${h}:`) && !uid.slice(h.length + 1, uid.indexOf('/')).includes(':'))
  return m ? { machine: m, uid: uid.slice(m.length + 1) } : null
}

/** A machine's search answer as the boards name its cards: each by its key. */
export function keyedSearch(answer: CardSearch | null, machine: string): CardSearch | null {
  return answer ? { ...answer, hits: answer.hits.map((h) => ({ ...h, card: cardKey(machine, h.card) })) } : null
}

/** A time as a moment, for ordering across homes: one from another machine carries its zone, this Mac's is local. */
const time = (x: Raw, k: string) => (typeof x[k] === 'string' ? Date.parse(x[k] as string) || 0 : 0)

/**
 * GET /api/record (or /recent) from every home as one answer, in the engine's own orders: cards in progress first,
 * then newest; hits by score, then newest; the feed's conflicts first, then newest. This Mac's answer alone is as it was.
 */
export function mergeRecord({ mine, theirs }: { mine: unknown; theirs: { machine: string; answer: unknown }[] }): unknown {
  const others = theirs.filter((t) => t.answer && typeof t.answer === 'object').map((t) => keyedRecord(t.answer, t.machine) as Raw)
  if (!others.length || !mine || typeof mine !== 'object') return mine
  const all = [mine as Raw, ...others]
  const out: Raw = { ...(mine as Raw) }
  const joined = (k: string) => all.flatMap((a) => raws(a[k]))
  for (const k of ['behaviours', 'decisions', 'evidence']) if (Array.isArray(out[k])) out[k] = joined(k)
  if (Array.isArray(out.cards)) out.cards = joined('cards').sort((a, b) => Number(Boolean(b.live)) - Number(Boolean(a.live)) || time(b, 'saved') - time(a, 'saved'))
  if (Array.isArray(out.hits)) out.hits = joined('hits').sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0) || time(b, 'at') - time(a, 'at'))
  if (Array.isArray(out.items)) {
    out.items = joined('items').sort((a, b) => Number(b.kind === 'conflict') - Number(a.kind === 'conflict') || time(b, 'at') - time(a, 'at'))
    out.more = all.some((a) => a.more)
  }
  return out
}

export interface MergedOptions {
  /** The other machines to merge, as ssh knows them; asked again at most every `hostsEvery` ms. */
  hosts: () => Promise<string[]>
  /** A machine's home (machineSource in the app). */
  remote: (host: string) => DataSource
  hostsEvery?: number
  /** How long the board waits for a machine's answer before it shows the others without it. */
  answerWithin?: number
}

const within = <T>(p: Promise<T>, ms: number, host: string): Promise<T> =>
  Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error(`${host} did not answer in ${Math.round(ms / 1000)} s.`)), ms).unref?.())])

/**
 * The app's DataSource over several homes: the boards list every machine's cards (a card elsewhere is named by its
 * key and carries `machine`), each card's calls go to its own home, its events come through the per-machine cursors,
 * and the queue holds every machine's waiting cards. Everything else is this Mac's. With no other machine it is
 * this Mac's source as it was, cards without `machine`.
 */
export function mergedSource(homes: Homes, local: DataSource, opts: MergedOptions): DataSource {
  const wait = opts.answerWithin ?? 8000
  let asked = 0
  let syncing: Promise<void> | null = null
  const sync = () => (syncing ??= (async () => {
    try {
      const want = new Set((await opts.hosts()).filter(Boolean))
      for (const h of homes.machines()) if (!want.has(h)) homes.remove(h)
      for (const h of want) if (!homes.machines().includes(h)) homes.set(h, opts.remote(h))
      asked = Date.now()
    } catch {
      // The registry did not answer: keep the machines as they were and ask again next time.
    }
  })().finally(() => (syncing = null)))
  const fresh = async () => {
    if (!asked || Date.now() - asked >= (opts.hostsEvery ?? 30_000)) await sync()
  }
  // Something on another machine asked for before the machines were first read (a card or a chat open from the last
  // time the app ran): they are read first, so it reaches its machine instead of being refused.
  const known = async (key: string) => {
    const on = parseKey(key).machine
    if (on && !homes.machines().includes(on)) await fresh()
  }
  const routed = (k: keyof DataSource) => async (key: string, ...rest: unknown[]) => {
    await known(key)
    const { source, machine, name } = await homes.source(key)
    const fn = source[k] as ((...a: unknown[]) => Promise<unknown>) | undefined
    if (typeof fn !== 'function') throw new Error(`${machine ?? 'This Mac'}'s Flow cannot do that yet. Update Flow there.`)
    const out = await fn.call(source, name, ...(machine ? rest.map((a) => threadThere(a, key, name)) : rest))
    // A card's status names it as the boards do, its threads too.
    if (k === 'task' && machine && out && typeof out === 'object' && (out as TaskStatus).task) {
      const s = out as TaskStatus
      return { ...s, task: { ...s.task, name: key }, ...(s.threads ? { threads: threadsHere(s.threads, key, name) } : {}) }
    }
    return out
  }
  // Not a spread: a source's MachinesApi may be a class, its calls on the prototype.
  // A chat (design.md section 37, "On another machine") is on one machine from start to end: named by its key, as a
  // card there is, so what is asked of it goes to that machine's Flow, and what comes back is named the same way.
  const chatAt = async (id: string) => {
    await known(id)
    const { source, machine, name } = await homes.source(id)
    const need = <K extends keyof DataSource>(k: K): NonNullable<DataSource[K]> => {
      const fn = source[k]
      if (typeof fn !== 'function') throw new Error(`${machine ?? 'This Mac'}'s Flow can't keep chats yet. Update Flow there.`)
      return (fn as (...a: unknown[]) => unknown).bind(source) as NonNullable<DataSource[K]>
    }
    return { machine, name, need, keyed: <T extends RepoChat | null>(c: T): T => (c && machine ? (keyedChat(c, machine) as T) : c) }
  }
  const newest = (c: RepoChat) => Date.parse(c.updated ?? c.created ?? '') || 0
  const chats: Partial<DataSource> = !local.repoChats ? {} : {
    // One list: this Mac's as its Flow orders them, and with any from other machines, all newest first.
    repoChats: async () => {
      await fresh()
      const mine = await local.repoChats!()
      if (mine === null || !homes.machines().length) return mine
      const theirs = await homes.chatsElsewhere(wait)
      return theirs.length ? [...mine, ...theirs].sort((a, b) => newest(b) - newest(a)) : mine
    },
    repoChatNew: async (repos, machine) => {
      if (!machine || machine === 'local') return local.repoChatNew!(repos)
      await fresh()
      // A machine added since the registry was last read.
      if (!homes.machines().includes(machine) && local.kind !== 'fixtures') await sync()
      // The demo data stands in for its demo machines.
      if (!homes.machines().includes(machine)) {
        if (local.kind === 'fixtures') return local.repoChatNew!(repos, machine)
        throw new Error(noSuchMachine(machine))
      }
      const there = homes.home(machine)
      if (!there.repoChatNew) throw new Error(`${machine}'s Flow can't keep chats yet. Update Flow there.`)
      return keyedChat(await there.repoChatNew(repos), machine)
    },
    repoChatAddRepos: async (id, repos) => {
      const c = await chatAt(id)
      return c.keyed(await c.need('repoChatAddRepos')(c.name, repos))
    },
    repoChatSetBranch: async (id, repo) => {
      const c = await chatAt(id)
      return c.keyed(await c.need('repoChatSetBranch')(c.name, repo))
    },
    repoChatDismiss: async (id, change) => {
      const c = await chatAt(id)
      return c.keyed(await c.need('repoChatDismiss')(c.name, change))
    },
    repoChatSet: async (id, op, title) => {
      const c = await chatAt(id)
      return c.keyed(await c.need('repoChatSet')(c.name, op, title))
    },
    repoChatNewer: async (id) => {
      await known(id)
      const { source, name } = await homes.source(id)
      return source.repoChatNewer ? source.repoChatNewer(name) : []
    },
    repoChatUpload: async (id, file) => {
      const c = await chatAt(id)
      return c.need('repoChatUpload')(c.name, file)
    },
    repoChatBrief: async (id) => {
      const c = await chatAt(id)
      const { machine } = c
      const offer = await c.need('repoChatBrief')(c.name)
      const key = (task: string) => cardKey(machine, task)
      return machine ? { ...offer, changes: keyChanges(offer.changes, key) ?? [], cards: offer.cards.map((x) => ({ ...x, task: key(x.task) })) } : offer
    },
    // Build this happens where the chat is: each card is that machine's, named by its key, its lines too.
    repoChatBuild: async (id, start, onLine) => {
      const c = await chatAt(id)
      const { machine } = c
      const keyed = (l: StreamLine): StreamLine => {
        if (!machine || l.type !== 'flow') return l
        const card = (l as { card?: { task?: unknown } }).card
        return { ...l, ...(typeof l.task === 'string' ? { task: cardKey(machine, l.task) } : {}),
          ...(card && typeof card.task === 'string' ? { card: { ...card, task: cardKey(machine, card.task) } } : {}) }
      }
      const task = await c.need('repoChatBuild')(c.name, start, (l) => onLine(keyed(l)))
      return task && machine ? cardKey(machine, task) : task
    },
    // The branches a chat there can read are that machine's to say: its own checkout, and GitHub as it signs in.
    repoChatBranches: async (repo, after, machine) => {
      if (!machine || machine === 'local' || !homes.machines().includes(machine)) return local.repoChatBranches ? local.repoChatBranches(repo, after) : null
      const there = homes.home(machine)
      return there.repoChatBranches ? there.repoChatBranches(repo, after) : null
    }
  }
  // Getting an answer ready ahead of a message happens where the conversation is, whether or not this computer's
  // Flow can do it too.
  const warm: Partial<DataSource> = {
    warmTurn: async (key, session) => {
      await known(key)
      const { source, machine, name } = await homes.source(key)
      return source.warmTurn?.(name, (machine ? threadThere(session, key, name) : session) as typeof session)
    }
  }
  const queue = (base: MachinesApi): MachinesApi => ({
    list: (fresh) => base.list(fresh),
    add: (host, onLine) => base.add(host, onLine),
    update: (host, force, onLine, auto) => base.update(host, force, onLine, auto),
    forget: (host) => base.forget(host),
    placement: (repos) => base.placement(repos),
    queue: async () => {
      const remotes = homes.machines()
      const [mine, ...theirs] = await Promise.all([
        base.queue(),
        ...remotes.map((host) => within(machinesOf(homes.home(host)).queue(), wait, host).catch(() => [] as QueuedCard[]))
      ])
      return [...mine, ...theirs.flatMap((cards, i) => cards.map((c) => ({
        ...c, id: cardKey(remotes[i], c.id), machine: c.machine ?? remotes[i], task: c.task ? cardKey(remotes[i], c.task) : null
      })))]
    },
    cancel: async (id) => {
      const { machine, name } = parseKey(id)
      if (!machine) return base.cancel(id)
      return machinesOf(homes.home(machine)).cancel(name)
    }
  })
  const own: Partial<DataSource> = {
    ...chats,
    ...warm,
    tasks: async () => {
      await fresh()
      if (!homes.machines().length) return local.tasks()
      const { tasks } = await homes.tasks(wait)
      return tasks.map(({ key, ...t }) => ({ ...t, name: key }))
    },
    events: (key: string, after: number) => homes.events(key, after),
    // A card made on another machine (placed there, or "auto" chose it) comes back by its key, its lines too, so the
    // board and the card it opens find it at once.
    createCard: async (req, onLine) => {
      let machine: string | null = null
      const there = (m: string | null): m is string => Boolean(m) && m !== 'local' && homes.machines().includes(m!)
      const name = await local.createCard(req, (l) => {
        const m = l.type === 'flow' ? (l as { machine?: unknown }).machine : undefined
        if (typeof m === 'string' && m !== machine) {
          machine = m
          // A machine added since the last look at the registry.
          if (m !== 'local' && !there(m)) void sync()
        }
        onLine(there(machine) && l.type === 'flow' && typeof l.task === 'string' ? { ...l, task: cardKey(machine, l.task) } : l)
      })
      if (machine && machine !== 'local' && !there(machine)) await sync()
      return name && there(machine) ? cardKey(machine, name) : name
    },
    browser: (key?: string) => (key ? homes.browser(key) : local.browser()),
    // A machine's own choice of AI (design.md section 33): asked of that machine's Flow. The demo data stands in for
    // its demo machines, so a machine it doesn't hold goes to this Mac's source by name.
    models: async (machine) => {
      await fresh()
      const s = machine && homes.machines().includes(machine) ? homes.home(machine) : local
      if (!s.models) throw new Error(`${machine ?? 'This Mac'}'s Flow cannot choose models yet. Update Flow there.`)
      return s.models(machine)
    },
    setModels: async (machine, patch) => {
      const s = machine && homes.machines().includes(machine) ? homes.home(machine) : local
      if (!s.setModels) throw new Error(`${machine ?? 'This Mac'}'s Flow cannot choose models yet. Update Flow there.`)
      return s.setModels(machine, patch)
    },
    checkModel: async (machine, runner, model) => {
      const s = machine && homes.machines().includes(machine) ? homes.home(machine) : local
      return s.checkModel ? s.checkModel(machine, runner, model) : null
    },
    lanes: async (machine, repos) => {
      await fresh()
      const s = machine && homes.machines().includes(machine) ? homes.home(machine) : local
      if (!s.lanes) throw new Error(`${machine ?? 'This Mac'}'s Flow cannot choose review lanes yet. Update Flow there.`)
      return s.lanes(machine, repos)
    },
    setLanes: async (machine, patch, repos) => {
      const s = machine && homes.machines().includes(machine) ? homes.home(machine) : local
      if (!s.setLanes) throw new Error(`${machine ?? 'This Mac'}'s Flow cannot choose review lanes yet. Update Flow there.`)
      return s.setLanes(machine, patch, repos)
    },
    testing: async (machine) => {
      await fresh()
      const s = machine && homes.machines().includes(machine) ? homes.home(machine) : local
      return s.testing ? s.testing(machine) : null
    },
    setTesting: async (machine, patch) => {
      const s = machine && homes.machines().includes(machine) ? homes.home(machine) : local
      if (!s.setTesting) throw new Error(`${machine ?? 'This Mac'}'s Flow cannot change how it tests yet. Update Flow there.`)
      return s.setTesting(machine, patch)
    },
    storage: async (machine) => {
      await fresh()
      const s = machine && homes.machines().includes(machine) ? homes.home(machine) : local
      return s.storage ? s.storage(machine) : null
    },
    setStorage: async (machine, patch) => {
      const s = machine && homes.machines().includes(machine) ? homes.home(machine) : local
      if (!s.setStorage) throw new Error(`${machine ?? 'This Mac'}'s Flow cannot change this yet. Update Flow there.`)
      return s.setStorage(machine, patch)
    },
    // A machine's line is its own home's (design.md section 55): each machine keeps its own number.
    line: async (machine) => {
      await fresh()
      const s = machine && homes.machines().includes(machine) ? homes.home(machine) : local
      return s.line ? s.line(machine) : null
    },
    setLine: async (machine, limit) => {
      const s = machine && homes.machines().includes(machine) ? homes.home(machine) : local
      if (!s.setLine) throw new Error(`${machine ?? 'This Mac'}'s Flow cannot change this yet. Update Flow there.`)
      return s.setLine(machine, limit)
    },
    app: (key: string) => homes.app(key),
    machines: local.machines ? () => queue(machinesOf(local)) : undefined,
    // The record (design.md section 19): a card finished on another machine is kept in that machine's store, so a
    // repository's record is every home's, a card elsewhere named by its key. What is written to it goes to the card's
    // own home, and a card's media comes from there.
    record: local.record ? (repo, q) => everyHome((s) => s.record?.(repo, q)).then(mergeRecord) : undefined,
    recordRecent: local.recordRecent ? (repo) => everyHome((s) => s.recordRecent?.(repo)).then(mergeRecord) : undefined,
    // Words inside the cards (design.md section 44): every home's, a card elsewhere named by its key. A home whose Flow
    // has no such route answers null and is left out; none has it, and ⌘K shows no "In cards".
    searchCards: local.searchCards ? (q) => everyHome((s) => s.searchCards?.(q)).then(({ mine, theirs }) =>
      mergeSearch([mine as CardSearch | null, ...theirs.map((t) => keyedSearch(t.answer as CardSearch | null, t.machine))])) : undefined,
    // A behaviour of a card on another machine: its history from that machine, named as the Record names it.
    recordBehaviour: local.recordBehaviour ? async (repo, uid) => {
      const there = uidMachine(uid, homes.machines())
      if (!there) return local.recordBehaviour!(repo, uid)
      const source = homes.home(there.machine)
      if (!source.recordBehaviour) throw new Error(`${there.machine}'s Flow cannot do that yet. Update Flow there.`)
      return keyedRecord(await source.recordBehaviour(repo, there.uid), there.machine)
    } : undefined,
    recordMedia: local.recordMedia ? async (repo, card, path, range) => {
      const { source, name } = await homes.source(card)
      if (!source.recordMedia) return new Response('Not found', { status: 404 })
      return source.recordMedia(repo, name, path, range)
    } : undefined,
    recordDecision: local.recordDecision ? async (d) => {
      const { source, name } = await homes.source(d.task)
      if (!source.recordDecision) return { recorded: false }
      return source.recordDecision({ ...d, task: name })
    } : undefined,
    addEvidence: local.addEvidence ? async (e) => {
      const { source, name } = await homes.source(e.task)
      if (!source.addEvidence) return { recorded: false }
      return source.addEvidence({ ...e, task: name })
    } : undefined,
    draftRecord: local.draftRecord ? async (card, ask) => {
      const { source, machine, name } = await homes.source(card)
      return source.draftRecord ? source.draftRecord(name, machine ? (threadThere(ask, card, name) as typeof ask) : ask) : null
    } : undefined,
    cases: local.cases ? async (card, op) => {
      const { source, name } = await homes.source(card)
      return source.cases ? source.cases(name, op) : null
    } : undefined,
    markStep: local.markStep ? async (card, id, mark) => {
      const { source, name } = await homes.source(card)
      return source.markStep ? source.markStep(name, id, mark) : false
    } : undefined,
    unblockStep: local.unblockStep ? async (card, id, unblock) => {
      const { source, name } = await homes.source(card)
      return source.unblockStep ? source.unblockStep(name, id, unblock) : false
    } : undefined
  }
  /** Each home's answer to one call, this Mac's first; a machine that fails or does not answer in time is left out. */
  const everyHome = async (ask: (s: DataSource) => Promise<unknown> | undefined) => {
    await fresh()
    const remotes = homes.machines()
    const [mine, ...theirs] = await Promise.all([
      ask(local),
      ...remotes.map((h) => within(Promise.resolve(ask(homes.home(h))), wait, h).catch(() => null))
    ])
    return { mine, theirs: theirs.map((answer, i) => ({ machine: remotes[i], answer })) }
  }
  // A card on another machine reaches its own home even where this Mac's source lacks the call (the demo data).
  const has = (k: keyof DataSource) => typeof local[k] === 'function' || homes.machines().length > 0
  return new Proxy(local, {
    get(t, k, receiver) {
      if (k === 'app') return has('app') ? own.app : undefined
      if (k in own) return own[k as keyof DataSource]
      if (PER_CARD.has(k as keyof DataSource) && has(k as keyof DataSource)) return routed(k as keyof DataSource)
      const v = Reflect.get(t, k, receiver)
      return typeof v === 'function' ? v.bind(t) : v
    },
    has: (t, k) => (k === 'app' ? has('app') : k in own ? own[k as keyof DataSource] !== undefined : k in t)
  })
}
