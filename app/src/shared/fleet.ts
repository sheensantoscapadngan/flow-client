// What runs where (design.md section 13): which machine each card runs on, what every machine is running now and how
// loaded it is, its status in a word or two, and the boards' machine filter. No Node, no DOM: unit-tested.
import { isDone } from './done'
import { gb, machineAction, machineState, type Capacity, type MachineEntry } from './machines'
import { need } from './health'
import { active } from './progress'
import type { DoctorItem, TaskSummary } from './types'
import { THIS_MACHINE } from './platform'

/** This Mac's id, as the machine registry names it. */
export const LOCAL = 'local'

type Named = Pick<MachineEntry, 'id' | 'host' | 'name' | 'this'>
type Card = Pick<TaskSummary, 'machine'>

/** Whether a card runs on a machine: no machine is this Mac; another is named by its id, host or name. */
export function runsOn(t: Card, m: Named): boolean {
  if (!t.machine) return m.this
  return !m.this && (t.machine === m.id || t.machine === m.host || t.machine === m.name)
}

/** The id of the machine a card runs on, for its page: this Mac, a known machine, or the name the card gives. */
export function machineIdOf(t: Card, list: readonly Named[]): string {
  if (!t.machine) return LOCAL
  return list.find((m) => runsOn(t, m))?.id ?? t.machine
}

/** A card's command is working now (not stopped): the sidebar's running mark counts the same. */
export const workingNow = (t: Pick<TaskSummary, 'working'>) => active(t.working) && t.working!.state !== 'stopped'

export interface MachineWork {
  builds: TaskSummary[]
  reviews: TaskSummary[]
  /** How many of them are working now. */
  working: number
}

/** What a machine runs now: its changes and reviews that are not finished. */
export function workOn(m: Named, tasks: readonly TaskSummary[] | undefined): MachineWork {
  const here = (tasks ?? []).filter((t) => runsOn(t, m) && !isDone(t))
  return {
    builds: here.filter((t) => (t.kind ?? 'build') === 'build'),
    reviews: here.filter((t) => t.kind === 'review'),
    working: here.filter(workingNow).length
  }
}

/** A card as a short link: a review by its PR's number, a change by its title. */
export function cardShort(t: Pick<TaskSummary, 'kind' | 'pr' | 'title' | 'name'>): string {
  return t.kind === 'review' && t.pr ? `PR #${t.pr.number}` : t.title || t.name
}

/**
 * How loaded a machine is, in one line: the copies of the app running out of those it has room for, how many changes
 * are working now, memory free, and "Busy" when its processors are all in use ("2 of 6 app copies running · 1 working
 * now · 36 GB free"). Only what the engine reports; nothing is guessed.
 */
export function loadLine(c: Capacity | null | undefined, work: Pick<MachineWork, 'working'>): string {
  const parts: string[] = []
  const slots = (c?.slots ?? []).filter((s) => s.in_use !== null && s.in_use !== undefined)
  if (slots.length) {
    const used = slots.reduce((n, s) => n + (s.in_use ?? 0), 0)
    const total = slots.reduce((n, s) => n + s.total, 0)
    parts.push(`${used} of ${total} app ${total === 1 ? 'copy' : 'copies'} running`)
  }
  if (work.working) parts.push(`${work.working} working now`)
  if (c?.memory?.available) parts.push(`${gb(c.memory.available)} free`)
  if (c?.load?.length && c.cpus && c.load[0] >= c.cpus) parts.push('Busy')
  return parts.join(' · ')
}

export type StatusTone = 'ready' | 'needs' | 'failed' | 'neutral'
export interface MachineStatus {
  words: string
  tone: StatusTone
  /** It needs the person: not set up, not reachable, or something to fix (the sidebar's badge counts these). */
  attention: boolean
}

const READY: MachineStatus = { words: 'Ready', tone: 'ready', attention: false }

/** Another machine's status: not reachable, needs setup (what Set up settles), N to fix, or ready. */
export function remoteStatus(m: MachineEntry): MachineStatus {
  const state = machineState(m)
  if (state === 'away') return { words: 'Not reachable', tone: 'neutral', attention: true }
  if (state === 'ready') return READY
  if (machineAction(m) === 'setup') return { words: 'Needs setup', tone: 'needs', attention: true }
  const n = m.doctor?.failing.length ?? 0
  return { words: `${n} to fix`, tone: 'failed', attention: true }
}

/**
 * This Mac's status, from its own checks (as its page shows them, shared/health.ts): needs setup, N to fix, N to look
 * at (a warning, or a sign-in that ends soon), or ready. To look at never needs the person (only a required
 * check colours the sidebar). With no checks (demo data), the registry's word for it, else "Not checked".
 */
export function localStatus(doctor: readonly Pick<DoctorItem, 'level' | 'required' | 'id' | 'signin'>[], setupDone: boolean, entry?: MachineEntry): MachineStatus {
  if (!setupDone) return { words: 'Needs setup', tone: 'needs', attention: true }
  if (!doctor.length) return entry ? remoteStatus({ ...entry, this: true }) : { words: 'Not checked', tone: 'neutral', attention: false }
  const fails = doctor.filter((d) => d.level === 'fail')
  if (fails.length) return { words: `${fails.length} to fix`, tone: 'failed', attention: fails.some((d) => d.required !== false) }
  const looks = doctor.filter((d) => need(d) === 'look').length
  return looks ? { words: `${looks} to look at`, tone: 'needs', attention: false } : READY
}

/** The sidebar's badge: how many machines need the person, red when any has something to fix. */
export function attention(statuses: readonly MachineStatus[]): { count: number; tone: 'failed' | 'needs' } | null {
  const need = statuses.filter((s) => s.attention)
  if (!need.length) return null
  return { count: need.length, tone: need.some((s) => s.tone === 'failed') ? 'failed' : 'needs' }
}

export interface MachineOption {
  id: string
  name: string
  this: boolean
  /** The board's cards on it. */
  count: number
}

/**
 * The machines a board can be narrowed to: this Mac first, then every machine known, then any a card names that the
 * list doesn't (one forgotten while its cards still run there), each with how many of the board's cards run on it.
 */
export function boardMachines(tasks: readonly TaskSummary[], list: readonly MachineEntry[]): MachineOption[] {
  const known: Named[] = list.some((m) => m.this) ? [...list] : [{ id: LOCAL, host: null, name: THIS_MACHINE, this: true }, ...list]
  const named = [...new Set(tasks.map((t) => t.machine).filter((x): x is string => Boolean(x)))]
  for (const n of named) if (!known.some((m) => runsOn({ machine: n }, m))) known.push({ id: n, host: n, name: n, this: false })
  const sorted = [...known.filter((m) => m.this), ...known.filter((m) => !m.this)]
  return sorted.map((m) => ({ id: m.id, name: m.this ? THIS_MACHINE : m.name || m.host || m.id, this: m.this, count: tasks.filter((t) => runsOn(t, m)).length }))
}

/** The board's cards on one machine (by its id), or all of them. */
export function onMachine<T extends TaskSummary>(tasks: readonly T[], id: string | null, list: readonly MachineEntry[]): T[] {
  if (!id) return [...tasks]
  return tasks.filter((t) => machineIdOf(t, list) === id)
}
