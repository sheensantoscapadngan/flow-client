// Other machines (design.md section 13): the registry, adding one, placement and the queue, as the engine gives them
// (docs/shapes-machines.md), and the plain words the app shows for them. No Node, no DOM: unit-tested.
import { engineLine } from './display'
import { accountName, type ToolId } from './models'
import { lineWords, type SignInEnd } from './signins'
import { linkProblem, linkSentence } from './link'
import { HERE, THIS_MACHINE, thisMachine } from './platform'
import { homePath, TERMINAL } from './checks'
import type { Disk, MachineStorage } from './storage'
import type { LineReport } from './line'
import { updateWaitLine, updateWaitThen } from './waiting'

export interface Capacity {
  host?: string
  cpus?: number | null
  load?: number[] | null
  /** How busy the processors are, 0-100, over about a second; missing from a Flow older than the reading. */
  cpu_percent?: number | null
  memory?: { total: number; available: number } | null
  slots?: { repo: string; in_use: number | null; total: number }[]
  headroom?: number
  reason?: string
  /** What Flow runs there now: one row per running stage of a card (flowcapacity.running), [] when nothing runs. */
  running?: { task: string; stage: string; command: string; heavy: boolean }[]
  /** The fullest disk Flow uses there; missing from a Flow older than the reading. */
  disk?: Disk | null
  /** What the clean-up of Docker's storage there last did (shared/storage.ts); null where no app was ever set up. */
  storage?: MachineStorage | null
  /** Its line (shared/line.ts; design.md section 55): how many changes it works on at a time, and the cards working
   * and waiting there by folder name. Missing from a Flow older than the line. */
  line?: LineReport | null
}

export interface MachineEntry {
  /** "local" for this Mac, else the host as ssh knows it. */
  id: string
  host: string | null
  name: string
  this: boolean
  source: 'this' | 'sync' | 'added' | 'settings'
  reachable: boolean
  latency_ms: number | null
  error: string | null
  /** The Flow it runs: its commit, the app version it came with (a copy from the app), and the level of the routes it
   * has for the app (flowops.API_LEVEL). */
  flow?: { commit?: string | null; bundled?: boolean; app_version?: string | null; api?: number } | null
  /** Why a machine that answers gives no report: no Flow there, or Flow there didn't answer (`error` has its last line). */
  flow_problem?: 'missing' | 'failed' | null
  /** `signins`: Claude's and Codex's sign-ins there that end soon or have ended (lib/flowsignin.py). `warnings`: the
   * warnings its page shows too (flowcapacity.REMOTE_WARNINGS: Flow runs as root there); they never make it not ok. */
  doctor: { ok: boolean; failing: string[]; signins?: Partial<Record<ToolId, SignInEnd>>; warnings?: string[] } | null
  capacity: Capacity | null
  /** Where its Flow stands against this Mac's, as flow home keeps it (flowmachines.update_plan; flowLine says it). Null
   * when there is nothing to say (this Mac, one not reached); missing from a Flow older than flow home's updates. */
  update?: FlowUpdate | null
}

/**
 * flow home keeps every other machine on this Mac's Flow by itself (design.md section 13, "Every machine on this
 * Mac's Flow"): `current` the same; `newer` another computer put a newer one there, left as it is; `other` not known
 * to be older (or this Mac's Flow is a checkout), left to Update now; `checking` and `updating` its update is under
 * way; `waiting` for `cards` running there to finish; `away` it couldn't be reached and `failed` its update didn't
 * finish, each tried again by itself; `due` about to start. `to`: the Flow it is put on ("0.5.8").
 */
export interface FlowUpdate {
  state: 'current' | 'newer' | 'other' | 'checking' | 'updating' | 'waiting' | 'away' | 'failed' | 'due'
  to?: string | null
  cards?: number
}

export interface PlacedMachine {
  id: string
  name: string
  this: boolean
  eligible: boolean
  room: boolean
  reason: string | null
  why_not: string | null
  /** What follows the change there (flowmachines.judge): repositories cloned, stacks whose data is sent first. */
  follow?: { clone: string[]; data: string[] }
  /** When Flow isn't linked into its terminal: the `flow` the terminal there finds, null for none. */
  terminal?: string | null
  /** Its Flow is being updated: it takes a card once that ends (`room` is false until then). */
  updating?: boolean
}

export interface Placement {
  repos: string[]
  choice: string | null
  queued: boolean
  reason: string
  machines: PlacedMachine[]
}

export interface QueuedCard {
  id: string
  state: 'queued' | 'starting' | 'started' | 'failed' | 'cancelled'
  reason: string | null
  repos: string[]
  queued_at: string | null
  machine: string | null
  task: string | null
  error: string | null
  ticket: string | null
  notes: string
  /** The machine it was asked for, when it waits for that machine's Flow update rather than for room. */
  on?: string | null
  position?: number
}

/** The registry's machines, this Mac first; a reply that is not one is no machines. */
export function toMachines(data: unknown): MachineEntry[] {
  const list = (data as { machines?: unknown })?.machines
  if (!Array.isArray(list)) return []
  return list.filter((m): m is MachineEntry => Boolean(m) && typeof (m as MachineEntry).id === 'string')
}

export function toPlacement(data: unknown): Placement | null {
  const p = data as Placement
  return p && Array.isArray(p.machines) && typeof p.reason === 'string' ? p : null
}

export function toQueue(data: unknown): QueuedCard[] {
  const list = (data as { cards?: unknown })?.cards
  return Array.isArray(list) ? list.filter((c): c is QueuedCard => Boolean(c) && typeof (c as QueuedCard).id === 'string') : []
}

/** The cards waiting for room, oldest first, with their place in line; ones starting now stay until they are cards. */
export function waiting(queue: QueuedCard[]): QueuedCard[] {
  let n = 0
  return queue
    .filter((c) => c.state === 'queued' || c.state === 'starting' || c.state === 'failed')
    .map((c) => (c.state === 'queued' ? { ...c, position: ++n } : c))
}

/** What a person calls a machine: this Mac, else the name it gives itself (its host when it has not said). */
/**
 * Repair with Claude (`flow fix` as a conversation, design.md section 13) is named as a card would be, so its turns
 * reach that machine's own Flow as a card's do: `@repair` on this Mac, `<machine>:@repair` on another. No task is
 * ever called this; the service sends its session to /api/machine/repair.
 */
export const REPAIR_TASK = '@repair'
export const repairTask = (machine: string | null) => (machine ? `${machine}:${REPAIR_TASK}` : REPAIR_TASK)
/** The machine a repair conversation's name is on (null: this Mac), or undefined when it is not one. */
export function repairMachine(name: string): string | null | undefined {
  if (name === REPAIR_TASK) return null
  return name.endsWith(`:${REPAIR_TASK}`) ? name.slice(0, -REPAIR_TASK.length - 1) : undefined
}

/**
 * Where a repair stands, from its conversation: started, its backup (what Undo puts back), undone, ended by Done, and on
 * a card's Fix it with Flow, `fixed`: the agent said the stop is fixed (bin/flow FIXED_FILE), so Try again is offered.
 */
export interface RepairStage {
  started: boolean
  backup: string | null
  undone: boolean
  ended: boolean
  fixed: boolean
}

export function repairStage(lines: readonly { type?: unknown; event?: unknown; backup?: unknown }[]): RepairStage {
  const out: RepairStage = { started: false, backup: null, undone: false, ended: false, fixed: false }
  for (const l of lines) {
    if (l.type === 'user_message') out.started = true
    if (l.type !== 'flow') continue
    if (l.event === 'backup') Object.assign(out, { started: true, backup: typeof l.backup === 'string' ? l.backup : null, undone: false, ended: false, fixed: false })
    else if (l.event === 'turn_start') Object.assign(out, { started: true, ended: false })
    else if (l.event === 'undone') out.undone = true
    else if (l.event === 'done') out.ended = true
    else if (l.event === 'fixed') out.fixed = true
  }
  return out
}

export function machineName(m: Pick<MachineEntry, 'this' | 'name' | 'host' | 'id'>): string {
  return m.this ? THIS_MACHINE : m.name || m.host || m.id
}

/** Gigabytes as a number alone: "9.2", "36" (whole from 10 up). */
const gbNumber = (b: number) => (b / 2 ** 30).toFixed(b >= 10 * 2 ** 30 ? 0 : 1)
export const gb = (b: number) => `${gbNumber(b)} GB`

/** The processors from this busy (percent), or memory with less than this share free, is nearly full: amber. */
export const CPU_HIGH = 85
export const MEMORY_LOW = 0.1

/** One of a machine's two readings: its words ("CPU 35%"), how full it is (0-1) for its bar, and whether it is nearly
 * full. */
export interface LoadMeter {
  kind: 'cpu' | 'memory'
  label: string
  /** The reading without its label: "35%", "9.2 of 32 GB free". */
  value: string
  fill: number
  high: boolean
}

/** CPU in use and memory free of total, each when the engine reports it. */
export function loadMeters(c: Capacity | null | undefined): LoadMeter[] {
  const out: LoadMeter[] = []
  const cpu = c?.cpu_percent
  if (typeof cpu === 'number' && Number.isFinite(cpu)) {
    const p = Math.min(Math.max(Math.round(cpu), 0), 100)
    out.push({ kind: 'cpu', label: 'CPU', value: `${p}%`, fill: p / 100, high: p >= CPU_HIGH })
  }
  const mem = c?.memory
  if (mem && mem.total > 0 && mem.available >= 0) {
    const free = Math.min(mem.available / mem.total, 1)
    out.push({ kind: 'memory', label: 'Memory', value: `${gbNumber(Math.min(mem.available, mem.total))} of ${gbNumber(mem.total)} GB free`, fill: 1 - free, high: free < MEMORY_LOW })
  }
  return out
}

/**
 * What Flow runs there and the room it has, in words: "2 running · room for 4 more", "3 running · Full". What runs is
 * `running`, how many of the machine's cards Flow runs a command for now (shared/fleet.ts workOn, the cards its page
 * and row list), never the engine's slots in use: those are copies of the app, which a card waiting for the person
 * keeps running, so they say only how much room is left. The slots are never named: to the person a machine runs
 * things and has room or not. Empty when the engine can't tell the room.
 */
export function slotsLine(c: Capacity | null | undefined, running: number): string {
  const slots = (c?.slots ?? []).filter((s) => s.in_use !== null && s.in_use !== undefined)
  if (!slots.length) return ''
  const used = slots.reduce((n, s) => n + (s.in_use ?? 0), 0)
  const total = slots.reduce((n, s) => n + s.total, 0)
  return used >= total ? `${running} running · Full` : `${running} running · room for ${total - used} more`
}

/**
 * One line of how loaded a machine is: its processors, its memory and what Flow runs there ("CPU 35% · Memory 9.2 of
 * 32 GB free · 2 running · room for 4 more"; `running` as slotsLine). Only what the engine reports; never "load 2.1"
 * (QA fresh P11).
 */
export function capacityLine(c: Capacity | null | undefined, running: number): string {
  return [...loadMeters(c).map((m) => `${m.label} ${m.value}`), slotsLine(c, running)].filter(Boolean).join(' · ')
}

// The doctor's ids, said the way This Mac says them.
const CHECKS: Record<string, string> = {
  'docker.running': 'Docker isn’t running',
  'docker.installed': 'Docker isn’t installed',
  'signin.gh': 'GitHub isn’t signed in',
  'signin.claude': 'Claude isn’t signed in',
  'signin.codex': 'Codex isn’t signed in',
  'git.identity': 'Git has no name and email',
  'tool.claude': 'Claude Code isn’t installed',
  'tool.codex': 'Codex isn’t installed',
  'tool.gh': 'The GitHub CLI isn’t installed',
  'tool.npx': 'Node.js isn’t installed',
  'install.link': HERE === 'mac' ? 'Flow isn’t in Terminal' : 'Flow isn’t in your terminal',
  'install.skills.claude': 'Flow’s skills aren’t installed for Claude',
  'install.skills.codex': 'Flow’s skills aren’t installed for Codex',
  'security.root': 'Flow runs as root'
}

export function checkWords(id: string): string {
  return CHECKS[id] ?? id.replace(/[._]/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
}

export type MachineState = 'ready' | 'problem' | 'away'

/** A machine's state for its dot: away (not reachable, or flow not answering), a problem (doctor), or ready. */
export function machineState(m: MachineEntry): MachineState {
  if (!m.reachable || !m.capacity) return 'away'
  return m.doctor && !m.doctor.ok ? 'problem' : 'ready'
}

// What ssh says when it can't connect, as a person would say it: [pattern, sentence for the machine's name]. No
// commands and no SSH words: what ssh said goes under Details.
const SSH_ERRORS: [RegExp, (name: string) => string][] = [
  [/timed out/i, (n) => `Can't reach ${n}. Is it on and on this network?`],
  [/could not resolve hostname|nodename nor servname|name or service not known/i, (n) => `Can't find ${n}. Check its name or address.`],
  [/connection refused/i, (n) => `${n} is on but isn't letting Flow in. Check that remote login is turned on there.`],
  [/permission denied/i, (n) => `${n} doesn't know ${thisMachine} yet. Set up signs in to it once.`],
  [/host key verification failed|remote host identification has changed/i,
    (n) => `${n} isn't the machine Flow connected to before. If it was rebuilt, forget it and add it again.`],
  [/no route to host|network is unreachable/i, (n) => `Can't reach ${n} from this network. Check you're on the right network or VPN.`],
  [/closed by remote host|connection reset|broken pipe|connection dropped/i, (n) => `${n} dropped the connection. Try again in a moment.`]
]

/** Why a machine can't be reached, in a plain sentence; `details` is what ssh said, for a Details disclosure. A
 * machine reached through remote access says why in a line of its own (shared/link.ts linkProblem), whatever ssh
 * added after it: that reason's sentence, with only its words under Details. */
export function reachProblem(m: Pick<MachineEntry, 'this' | 'name' | 'host' | 'id' | 'error'>): { line: string; details: string | null } {
  const name = machineName(m)
  const raw = m.error?.trim().replace(/^ssh: /, '') || null
  const link = linkProblem(raw)
  if (link) return { line: linkSentence(link.code, name), details: link.words || null }
  const known = raw ? SSH_ERRORS.find(([re]) => re.test(raw)) : undefined
  return { line: known ? known[1](name) : `Can't reach ${name}. Is it on and on this network?`, details: raw }
}

/**
 * What ssh said, wherever it surfaces (a change made on another machine that couldn't be reached, a review started
 * there), as the plain line reachProblem gives; null when the text isn't ssh's. The host is the one ssh names.
 */
export function sshProblem(text: string): string | null {
  const t = text.trim()
  const link = linkProblem(t)
  if (link) return linkSentence(link.code, t.match(/(?:reach|flow home on|flow to) ([\w.@:-]+?)(?:[:\s]|$)/i)?.[1] ?? 'the machine')
  if (!/(^|\s)ssh: |connect to host |could not resolve hostname|connection closed by|kex_exchange_identification|host key verification failed|could not reach \S+ over ssh/i.test(t)) return null
  const host = t.match(/(?:connect to host|resolve hostname|closed by(?: remote host)?|reach) ([\w.@:-]+?)(?:[:\s]|$)/i)?.[1] ?? 'the machine'
  return reachProblem({ this: false, name: host, host, id: host, error: t }).line
}

/**
 * The one thing another machine's row offers (QA fresh P11: Set up sat beside Update and Repair on a healthy machine):
 * Set up while something is missing there and nothing else is wrong (Flow doesn't answer, a tool isn't installed, a
 * sign-in or Git's name), Repair with Claude while any check fails that setting up doesn't cover (Docker not running,
 * settings), and nothing once it is ready.
 */
export function machineAction(m: MachineEntry): 'setup' | 'repair' | null {
  if (m.this) return null
  const state = machineState(m)
  if (state === 'away') return 'setup'
  if (state === 'ready') return null
  const failing = m.doctor?.failing ?? []
  return failing.length && failing.every((id) => SETUP_CHECK.test(id)) ? 'setup' : 'repair'
}
/** The checks Set up's checklist settles: something not installed or not signed in. */
const SETUP_CHECK = /^(signin\.|tool\.|install\.|git\.identity$|docker\.installed$)/

/** Where a machine's Flow stands, in words for its row and its page; `action`: Update now (it asks first while cards run
 * there) or Try now (Flow's own update, again at once); `busy` while an update runs there. */
export interface FlowLine {
  state: FlowUpdate['state']
  words: string
  tone: 'ready' | 'needs' | 'neutral'
  action: 'update' | 'try' | null
  busy: boolean
}

/** An update under way: "Updating to 0.5.8…", or without a version to name, "Updating…". */
export const updatingWords = (to?: string | null) => (to ? `Updating to ${to}…` : 'Updating…')

/**
 * Where another machine's Flow stands against this Mac's, as flow home says it (`update`, flowmachines.update_plan):
 * the app only says it. A Flow older than flow home's updates says nothing of it, and the line is then the commit
 * alone: the same, or another with Update now. Null for this Mac and when there is nothing to say.
 */
export function flowLine(m: MachineEntry, list: MachineEntry[]): FlowLine | null {
  if (m.this) return null
  let u = m.update
  if (u === undefined) {
    const here = list.find((x) => x.this)?.flow?.commit
    u = m.reachable && here && m.flow?.commit ? { state: m.flow.commit === here ? 'current' : 'other' } : null
  }
  if (!u) return null
  const line = (words: string, tone: FlowLine['tone'], action: FlowLine['action'] = null, busy = false): FlowLine =>
    ({ state: u!.state, words, tone, action, busy })
  const n = u.cards ?? 0
  switch (u.state) {
    case 'current': return line('Up to date', 'ready')
    case 'newer': return line(`Newer than ${thisMachine}’s; left as it is`, 'neutral')
    case 'checking': return line('Checking its version…', 'neutral', null, true)
    case 'updating':
    case 'due': return line(updatingWords(u.to), 'neutral', null, true)
    case 'waiting': return line(n ? `Will update when ${n} ${n === 1 ? 'card finishes' : 'cards finish'}` : 'Will update when its cards finish', 'neutral', 'update')
    case 'away': return line('Couldn’t reach it; will try again', 'needs', 'try')
    case 'failed': return line('Couldn’t update it; will try again', 'needs', 'try')
    default: return line(`Not the same version as on ${thisMachine}`, 'needs', 'update')
  }
}

/** Whether what a click's update of a machine ended on is still so, against where its Flow stands now (flowLine): not
 * once it is on this Mac's Flow or a newer one, however it got there, nor while another update of it runs. A look at
 * its version (`checking`) or an update about to start (`due`) ends nothing: the machine is still behind. With nothing
 * said of its Flow, nothing is known to have changed. */
export const updateFailureStands = (line: FlowLine | null): boolean =>
  !line || !(['current', 'newer', 'updating'] as FlowUpdate['state'][]).includes(line.state)

/** What is wrong with a machine, in plain lines; nothing when it is fine. */
export function problems(m: MachineEntry): string[] {
  if (!m.reachable) return [reachProblem(m).line]
  if (!m.capacity) return [flowProblem(m).line]
  return (m.doctor?.failing ?? []).map(checkWords)
}

/**
 * Why a machine that answers gives no report, in the app's words: Flow isn't there yet (`missing`: flow home puts it
 * there by itself, flowLine), or it is there and didn't answer (`failed`; what it said goes under Details). Never the
 * engine's own text, which names commands for the terminal.
 */
export function flowProblem(m: Pick<MachineEntry, 'flow_problem' | 'error'>): { kind: 'missing' | 'failed'; line: string; details: string | null } {
  const kind = m.flow_problem ?? (/^flow is not installed/i.test(m.error ?? '') ? 'missing' : 'failed')
  if (kind === 'missing') return { kind, line: 'Flow isn’t on this machine yet.', details: null }
  return { kind, line: 'Flow is on this machine but didn’t answer.', details: m.error?.trim() || null }
}

// The sign-ins the doctor checks on every machine, and the command it names for each (flowops.SIGN_INS). The app
// never signs in for anyone: it shows the command to run on that machine, as Add a machine's sign_in_needed does.
export const SIGN_INS = [
  { tool: 'gh', title: 'GitHub', command: 'gh auth login' },
  { tool: 'claude', title: 'Claude', command: 'claude auth login' },
  { tool: 'codex', title: 'Codex', command: 'codex login --device-auth' }
] as const

/** `out` with why "expired": it was signed in, and the sign-in ended; `ending`: signed in, and it ends soon (why says
 * when: "ends by Dec 17"). */
export type SignIn = { state: 'in' | 'missing' } | { state: 'out'; why?: string } | { state: 'unknown' | 'ending'; why: string }

/**
 * Whether `tool` is signed in on a machine, from its doctor's report (`{ok, failing}`: the required checks that
 * aren't ok). The sign-in check is required, so `signin.<tool>` failing is signed out and `tool.<tool>` failing is not
 * installed; neither, from a doctor that ran, is signed in. Without a report it can't be told, and the why says so.
 */
export function signIn(m: MachineEntry, tool: string): SignIn {
  if (!m.reachable) return { state: 'unknown', why: 'not reachable' }
  if (!m.capacity) return { state: 'unknown', why: 'Flow isn’t answering there' }
  const failing = m.doctor?.failing
  if (!failing) return { state: 'unknown', why: 'Flow hasn’t checked it' }
  if (failing.includes('doctor')) return { state: 'unknown', why: 'Flow’s check didn’t finish' }
  if (failing.includes(`tool.${tool}`)) return { state: 'missing' }
  const end = m.doctor?.signins?.[tool as ToolId]
  if (failing.includes(`signin.${tool}`)) return end?.state === 'expired' ? { state: 'out', why: 'expired' } : { state: 'out' }
  const ends = end?.state === 'ends_soon' ? lineWords(end) : null
  return ends ? { state: 'ending', why: ends } : { state: 'in' }
}

/** "This Mac", "This Mac and mini", "This Mac, mini and build-box". */
export function names(list: string[]): string {
  return list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`
}

/** One line of a Connections row: the machines in one state, in the machines' order. */
export interface SignInLine { state: SignIn['state']; why: string | null; machines: string[]; thisMac: boolean
  /** The other machines' ids (their hosts), in the same order, for Sign in there. */
  hosts: string[] }

/** A sign-in on every machine, as lines: one per state (and per reason it can't be told), signed in first. */
export function signInLines(list: MachineEntry[], tool: string): SignInLine[] {
  const lines: SignInLine[] = []
  for (const m of list) {
    const s = signIn(m, tool)
    const why = 'why' in s ? s.why ?? null : null
    let line = lines.find((l) => l.state === s.state && l.why === why)
    if (!line) lines.push((line = { state: s.state, why, machines: [], thisMac: false, hosts: [] }))
    line.machines.push(machineName(m))
    line.thisMac ||= m.this
    if (!m.this) line.hosts.push(m.id)
  }
  const order = ['in', 'ending', 'out', 'missing', 'unknown']
  return lines.sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))
}

/** The checks a "flow doctor fails on X: a, b" names; none for any other reason. */
const failingIn = (text: string | null | undefined): string[] =>
  text?.trim().match(/^flow doctor fails on [^:]+: (.+)$/)?.[1].split(/,\s*/) ?? []

/**
 * Why a machine cannot run a card, in the app's words rather than the engine's (no commands, no check ids).
 * `terminal`: the flow its terminal finds when that is another one than the app's, which is said in place of the
 * link checks (one fix relinks all of them).
 */
export function plainWhyNot(text: string, terminal?: string | null): string {
  const t = text.trim()
  let m: RegExpMatchArray | null
  if (/^not reachable/i.test(t)) return "Can't reach it"
  if (/^flow on .+ is too old for this app/i.test(t)) return 'Its Flow is too old for this app: update it'
  if ((m = t.match(/^flow doctor fails on [^:]+: (.+)$/))) {
    const ids = m[1].split(/,\s*/)
    const other = terminal && ids.includes('install.link')
    const words = other ? [`${TERMINAL} runs another flow (${homePath(terminal)})`, ...ids.filter((id) => !id.startsWith('install.')).map(checkWords)]
      : ids.map(checkWords)
    return `Needs fixing: ${words.join(', ')}`
  }
  if (/^flow is not installed/i.test(t)) return "Flow isn't on it yet"
  if (/^flow (capacity|did not answer)/i.test(t)) return "Flow isn't answering there"
  if (/attachments are on this (Mac|computer)/.test(t)) return `Its files are on ${thisMachine}`
  if ((m = t.match(/^(.+?) is a checkout with no GitHub origin/))) return `Only ${thisMachine} has ${m[1].split('/').pop()}`
  if ((m = t.match(/^No machine can run it/))) return 'No machine can run it'
  return t.replace(/^\w/, (c) => c.toUpperCase())
}

/**
 * New change's quiet "Runs on …" line (design.md section 13): where it will run, whether Flow picked it or the
 * person did, so the line never asks for a choice. Null while Flow is still looking (nothing is shown then).
 */
export function runsOnLabel(p: Placement | null, picked: string): string | null {
  const named = (id: string) => {
    const m = p?.machines.find((x) => x.id === id)
    return m ? (m.this ? THIS_MACHINE : m.name) : id === 'local' ? THIS_MACHINE : id
  }
  if (picked !== 'auto') return `Runs on ${named(picked)}`
  if (!p) return null
  if (p.choice) return `Runs on ${named(p.choice)}`
  return p.queued ? 'Waits for room on your machines' : 'No machine can run it now'
}

/**
 * The check to fix when Flow's links are all that hold This Mac back (its terminal runs another flow, or the skills
 * aren't linked): its fix, install.sh, puts them right in one go. Null otherwise.
 */
export function linkFix(m: Pick<PlacedMachine, 'this' | 'eligible' | 'why_not'>): string | null {
  const ids = m.this && !m.eligible ? failingIn(m.why_not) : []
  if (!ids.length || !ids.every((id) => id.startsWith('install.'))) return null
  return ids.includes('install.link') ? 'install.link' : ids[0]
}

/** One machine's line in the Runs on menu, in plain words: why it can't, that it is full, or that it has room. */
export function placeLine(m: PlacedMachine): string {
  if (!m.eligible) return plainWhyNot(m.why_not ?? '', m.terminal)
  if (!m.room) return m.updating ? 'Updating its Flow' : 'No room now'
  const gets = [...new Set([...(m.follow?.clone ?? []), ...(m.follow?.data ?? [])])]
  return gets.length ? `Has room · gets ${names(gets)} first` : 'Has room'
}

/** New change's progress while what it needs follows it to another machine (`following` lines), or null. */
export function followingLine(lines: readonly { type?: unknown; event?: unknown; step?: unknown; repo?: unknown }[]): string | null {
  const last = [...lines].reverse().find((l) => l.type === 'flow' && l.event === 'following')
  if (!last || last.step === 'done') return null
  return last.step === 'data' ? `Copying ${String(last.repo)}'s data` : 'Copying your settings'
}

/** The machines a "No machine has room: inference-2 (all 6 app slots in use); this Mac (…)" names, with why. */
function full(reason: string | null): { name: string; why: string }[] {
  const m = reason?.match(/^No machine has room: (.+)$/)
  if (!m) return []
  return m[1].split(/;\s*/).map((part) => {
    const x = part.match(/^(.+?) \((.+)\)$/)
    return x ? { name: x[1], why: x[2] } : { name: part, why: '' }
  })
}

/** The machine a queued change waits on while its Flow is updated: the one it was asked for ("build-box is updating
 * its Flow to 0.5.8"), or the only one placement could pick ("No machine has room: build-box (updating its Flow …)"). */
function updatingOne(reason: string | null): string | null {
  const asked = reason?.match(/^(.+?) is updating its Flow\b/)
  if (asked) return asked[1]
  const list = full(reason)
  return list.length === 1 && /^updating its Flow\b/.test(list[0].why) ? list[0].name : null
}

/** The room a queued change waits for: "a change on inference-2 finishes" (one or two machines), else "a machine has
 * room". One waiting for its machine's Flow update says the shared line instead (queuedLine, queuedTileLine). */
function waitsFor(reason: string | null): string {
  const list = full(reason)
  const names = list.map((f) => f.name)
  if (list.some((f) => /^updating its Flow\b/.test(f.why))) return 'a machine has room'
  if (names.length === 1) return `a change on ${names[0]} finishes`
  if (names.length === 2) return `a change on ${names[0]} or ${names[1]} finishes`
  return 'a machine has room'
}

/** New change's line while it waits in the queue: for room, or for the machine's Flow update to end. */
export function queuedLine(reason: string | null): string {
  const updating = updatingOne(reason)
  return updating ? updateWaitThen(updating) : `Waiting for room. It starts by itself when ${waitsFor(reason)}.`
}

const place = (n: number) => (n === 1 ? 'Next in line' : `${n}${n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'} in line`)

/** A queued change's line on its Build board tile: the shared line while it waits for its machine's Flow update, else
 * its place in line and the room it waits for ("Next in line · starts when a change on inference-2 finishes"). */
export function queuedTileLine(c: Pick<QueuedCard, 'reason' | 'position'>): string {
  const updating = updatingOne(c.reason)
  return updating ? updateWaitLine(updating) : `${place(c.position ?? 1)} · starts when ${waitsFor(c.reason)}`
}

/** The engine's reason without its machine talk, for a tooltip: "inference-2: all 6 app slots in use; this Mac: …". */
export function roomDetails(reason: string | null): string | undefined {
  const list = full(reason)
  if (!list.length) return reason ?? undefined
  return list.map((f) => (f.why ? `${f.name}: ${f.why}` : f.name)).join('; ')
}

/** The repositories a card's placement is asked about: owner/name where known, else the checkout's path. */
export function placementRepos(req: { repo?: string; github?: string; repos?: { repo?: string; github?: string }[] }): string[] {
  const list = req.repos?.length ? req.repos : [{ repo: req.repo, github: req.github }]
  return list.map((r) => r.github || r.repo || '').filter(Boolean)
}

// ---------------------------------------------------------------------------------------------- adding a machine

export const ADD_STEPS: { id: string; title: string }[] = [
  { id: 'install', title: 'Install what Flow needs' },
  { id: 'sign-ins', title: 'Sign in' },
  { id: 'clone', title: 'Get Flow' },
  { id: 'autoupdate', title: 'Turn on updates' },
  { id: 'sync', title: 'Send your settings' },
  { id: 'doctor', title: 'Check the machine' }
]

export interface AddStep {
  id: string
  title: string
  state: 'pending' | 'running' | 'done' | 'failed'
  error?: string
}

export interface AddProgress {
  steps: AddStep[]
  signIns: { tool: string; command: string }[]
  output: string[]
  done: boolean
  ok: boolean
  error: string | null
  failing: string[]
}

/** An error from adding, setting up or updating a machine, as a plain line and, apart, what ssh said: "Couldn't reach
 * x over SSH: <ssh's words>" (the engine's and Set up's) reads as reachProblem does. Anything else is the engine's
 * line in the app's words (shared/display.ts engineLine). */
export function addError(text: string): { line: string; details: string | null } {
  const reach = /^could(?:n't| not) reach (\S+) over SSH(?::\s*(.*))?$/is.exec(text.trim())
  if (reach) return reachProblem({ this: false, name: reach[1], host: reach[1], id: reach[1], error: (reach[2] ?? '').replace(/[.]$/, '') || null })
  // Words that were only where a log is leave nothing to say but that it did not finish.
  const s = engineLine(text.trim()).replace(/^could not /i, "Couldn't ") || 'It did not finish'
  return { line: /[.!?]$/.test(s) ? s : `${s}.`, details: null }
}

/**
 * Add a machine's first step, in words: what adding one is for, what to type, what the machine needs and what happens
 * after Connect. Only what holds for every machine Flow takes: the systems are those scripts/setup-machine.sh sets up
 * (tests/unit/machines.test.ts keeps the two the same), and an address is what ssh takes, a name of ~/.ssh/config
 * included. How much memory it takes is up to the person's own software, so no amount is named.
 */
export const ADD_ABOUT = `Flow can run your changes on it, and they keep going while ${thisMachine} sleeps.`
export const ADD_USER = 'ubuntu'
export const ADD_HELP = `Its IP address, or the name you use with SSH. If your user name there isn't the same as on ${thisMachine}, put it in front, like ${ADD_USER}@10.0.0.5.`
export const ADD_NEEDS: readonly { what: string; more: string }[] = [
  { what: 'SSH', more: `Turned on, and reachable from ${thisMachine}. On ${HERE === 'mac' ? 'another' : 'a'} Mac, it's Remote Login, in System Settings > General > Sharing.` },
  { what: 'System', more: 'macOS, or Linux: Debian, Ubuntu, Fedora, Red Hat or Amazon Linux 2023' }
]
export const ADD_NEXT: readonly string[] = [
  "Flow signs in. If it asks for your password there, it isn't saved.",
  "Flow installs what's missing, step by step.",
  `You sign in to GitHub and your AI tools there, from ${thisMachine}.`
]

/** A sign-in the machine refused, with no user in the address: most often it was tried as the wrong one. */
export const otherUser = (host: string): string | null =>
  host.includes('@') ? null : `If you sign in there as another user, put that user in the address, like ${ADD_USER}@${host}.`

export const toolName = (t: string) => (t === 'gh' ? 'GitHub' : accountName(t) ?? t)

/** Where adding a machine stands, from the lines of POST /api/machines so far. */
export function addProgress(lines: Record<string, unknown>[]): AddProgress {
  const steps: AddStep[] = ADD_STEPS.map((s) => ({ ...s, state: 'pending' }))
  const out: AddProgress = { steps, signIns: [], output: [], done: false, ok: false, error: null, failing: [] }
  const step = (id: unknown) => steps.find((s) => s.id === id)
  for (const l of lines) {
    if (l.event === 'machine_step') {
      const s = step(l.id)
      if (s) s.state = 'running'
    } else if (l.event === 'machine_step_end') {
      const s = step(l.id)
      // The doctor's own verdict is the machine's state, not this step's: it ran.
      if (s) s.state = l.ok || l.id === 'doctor' ? 'done' : 'failed'
      if (s && !l.ok && l.error) s.error = String(l.error)
    } else if (l.event === 'sign_in_needed') {
      out.signIns.push({ tool: String(l.tool), command: String(l.command) })
    } else if (l.event === 'output' && typeof l.text === 'string') {
      out.output.push(l.text)
    } else if (l.event === 'machine_added') {
      out.done = true
      out.ok = Boolean(l.ok)
      out.error = l.ok ? null : String(l.error ?? 'It did not finish.')
      out.failing = ((l.doctor as { failing?: string[] } | null)?.failing ?? []).filter((f) => !/^signin\./.test(f))
    } else if (l.event === 'exit' && !out.done) {
      out.done = true
      out.ok = !Number(l.code ?? 0)
      out.error = out.ok ? null : String(l.error ?? 'It stopped before the end.')
    }
  }
  if (out.done && !out.ok) {
    const running = steps.find((s) => s.state === 'running')
    if (running) {
      running.state = 'failed'
      running.error = running.error ?? out.error ?? undefined
    }
  }
  return out
}
