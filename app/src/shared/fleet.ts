// What runs where (design.md section 13): which machine each card runs on, what every machine is running now, its
// status in a word or two, and the boards' machine filter. How loaded a machine is: machines.ts capacityLine. No Node,
// no DOM: unit-tested.
import { isDone } from './done'
import { flowProblem, machineAction, machineState, type MachineEntry } from './machines'
import { linkBroken, need } from './health'
import { runsNow } from './running'
import type { DoctorItem, TaskSummary } from './types'
import { THIS_MACHINE, thisMachine } from './platform'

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

/**
 * The level of the app's routes (lib/flowops.py API_LEVEL, a machine's `flow.api`) each feature needs from the Flow a
 * card runs on. An older Flow takes the request as something else (a plain decision instead of a change Flow makes, a
 * new decision instead of a settled conflict) or has no route for it, so the app offers it only where it is there.
 * `searchCards`: search inside every card (GET /api/search, design.md section 44), ⌘K's "In cards".
 * `feed`: push from flow home (GET /api/feed, shared/feed.ts): an older Flow's views poll.
 * `liveSessions`: a conversation's agent kept running between messages (design.md section 45): the box taking focus
 * gets it ready (POST .../warm), and a message held behind a terminal session offers to take it over.
 * `keepChoice`: Keep it and Fine as is on a choice worth a second look (POST /api/decisions/keep, 0.5.1): an older Flow
 * has no route for it, so its rows offer only Change it or Comment on it.
 * `signedInStep`: I'm signed in on Your step (a test's unblock of kind `sign-in`): an older Flow refuses it, so its step
 * takes only a key or login pasted in.
 * `endsWork`: Mark done and Merge stop what runs on the card (design.md section 23): an older Flow waits for it to finish
 * first and says nothing meanwhile, so the confirm says that it waits.
 * `changeThis`: Change on anything a card shows (design.md section 49): an older Flow would take it as a question.
 */
export const NEEDS_API = { changeWhatItDoes: 19, settleConflict: 19, fixWithFlow: 19, searchCards: 21, feed: 22, liveSessions: 23, keepChoice: 25, signedInStep: 30, endsWork: 31, changeThis: 32 } as const
export type ApiFeature = keyof typeof NEEDS_API

/** What the Flow a card runs on can do, and that machine's name, for "Update Flow on <machine> to use this." */
export interface CardEngine {
  has: (f: ApiFeature) => boolean
  machine: string
}

/** The Flow of the machine a card runs on (`machine` null: this Mac). A level not known (the list not read yet, the
 * machine not answering, a Flow that doesn't say) offers everything, as before: only a Flow known to be older is
 * held back. */
export function cardEngine(machine: string | null, list: readonly MachineEntry[] | undefined): CardEngine {
  const id = machineIdOf({ machine }, list ?? [])
  const m = (list ?? []).find((x) => x.id === id)
  const api = m?.flow?.api
  return {
    has: (f) => typeof api !== 'number' || api >= NEEDS_API[f],
    machine: m ? (m.this ? thisMachine : m.name || m.host || m.id) : machine ?? thisMachine
  }
}

/** What a feature the card's Flow is too old for says instead. */
export const updateToUse = (machine: string) => `Update Flow on ${machine} to use this.`

export interface MachineWork {
  builds: TaskSummary[]
  reviews: TaskSummary[]
  /** How many of them Flow runs something for now (shared/running.ts runsNow): the one count of what runs there, on
   * its page, its row and its Flow line. Never the machine's app copies in use (capacity `slots`): a card waiting for
   * the person keeps its copy running. Work asked for and not running yet is under way on its card, never running
   * here. */
  running: number
}

/** The cards on a machine: its changes and reviews that are not finished, a finished one only while Flow still runs
 * something for it, and how many of them run now. */
export function workOn(m: Named, tasks: readonly TaskSummary[] | undefined): MachineWork {
  const here = (tasks ?? []).filter((t) => runsOn(t, m) && (!isDone(t) || runsNow(t)))
  return {
    builds: here.filter((t) => (t.kind ?? 'build') === 'build'),
    reviews: here.filter((t) => t.kind === 'review'),
    running: here.filter(runsNow).length
  }
}

/** A card as a short link: a review by its PR's number, a change by its title. */
export function cardShort(t: Pick<TaskSummary, 'kind' | 'pr' | 'title' | 'name'>): string {
  return t.kind === 'review' && t.pr ? `PR #${t.pr.number}` : t.title || t.name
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
  // One that answers without a report is reachable: it needs Flow there, or Flow there isn't answering.
  if (state === 'away' && m.reachable) {
    return flowProblem(m).kind === 'missing' ? { words: 'Needs setup', tone: 'needs', attention: true } : { words: 'Flow isn’t answering', tone: 'failed', attention: true }
  }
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
  const fails = doctor.filter((d) => d.level === 'fail' || linkBroken(d))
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
