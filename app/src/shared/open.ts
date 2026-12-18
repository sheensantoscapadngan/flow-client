// What needs the person on a card now, as one list (design.md "One list of what needs you", after "Answered once").
// The engine builds it once per status read (bin/flow open_items, status `open`): the serious findings still to
// decide and the rest to look at, the fixes decided and not made, the plan's open questions, the plan review's
// findings still to answer, the walkthrough's choices still to answer, the decision conflicts and the tests waiting on
// the person's step and the tests whose replay broke. Every place that counts reads it here (the tab counts, the Reviews label, the Next panel's notes
// and stops), so none says a number another does not. The app keeps its display grouping (which section lists an
// item, in which order) but counts nothing itself; an older engine without `open` keeps the app's own counts.
import type { TaskStatus } from './types'

/** `revise`: every plan review finding answered and the plan not revised with the answers yet: Flow's to do (needs
 * nothing of the person), holding approving, which starts it. `replay`: a test whose replay couldn't do a step, called
 * out until the person acts (design.md section 41): it needs them on Behaviour and holds nothing. */
export type OpenKind = 'finding' | 'fix' | 'question' | 'plan_finding' | 'revise' | 'step' | 'choice' | 'conflict' | 'replay'
export type OpenGate = 'approve' | 'finish' | 'pr'

export interface OpenItem {
  kind: OpenKind
  key: string
  title: string
  /** The tab it is answered on, as the engine names it: `evidence` is Behaviour now (2026-12-18; tabCount). */
  tab: 'decisions' | 'evidence'
  /** Where it comes from: a finding's source (current, stale, own_review, deferred, merge, test), plan, plan-review,
   * walkthrough, record, discuss, change, walk. */
  source: string
  /** It waits on the person's answer on its tab: counted there. Otherwise it is to look at (a finding that holds
   * nothing) or Flow's to do (a fix decided and not made). */
  needs: boolean
  /** The steps it holds up: approving the plan, finishing, opening the PR. */
  blocks: OpenGate[]
  severity?: string
  verified?: string
  id?: string
  choice?: 'risk' | 'raise'
  earlier?: boolean
  point?: string
  /** A `revise` item's pass: due (or failed or stopped: Try again) or running. */
  status?: 'due' | 'running'
  /** A `replay` item: the step it broke at, of how many, and why. */
  step?: number
  of?: number
  reason?: string
}

export interface OpenCounts {
  /** Per tab, what needs the person there. */
  tabs: Partial<Record<string, number>>
  needs: number
  /** Findings to look at: open, holding nothing. */
  look: number
  kinds: Partial<Record<OpenKind, { needs: number; look: number }>>
  blocks: Partial<Record<OpenGate, number>>
}

export interface OpenView {
  items: OpenItem[]
  counts: OpenCounts
  /** Findings listed while the reviews still run: shown early, counted nowhere. */
  early?: string[]
  /** Open the PR now set aside what it passed over: nothing blocks. */
  skipped?: boolean
  /** Whether the engine listed the walkthrough's choices (a page from before their keys leaves them to the app). */
  choices_listed?: boolean
}

/** The status's open list, or null from an engine that does not send one. */
export function openOf(s: Pick<TaskStatus, 'open'> | null | undefined): OpenView | null {
  const o = s?.open
  return o && Array.isArray(o.items) && o.counts && typeof o.counts === 'object' ? o : null
}

const needsOf = (o: OpenView, kind: OpenKind) => o.counts.kinds?.[kind]?.needs ?? 0

/** Where the engine's tabs are in the app: what it counts on `evidence` (a test waiting on the person's step) is on
 * Behaviour, in the row of the behaviour the test shows, since the Evidence tab joined Behaviour (2026-12-18). The
 * engine still names it `evidence`. */
const TAB_HOLDS: Record<string, string[]> = { behaviour: ['behaviour', 'evidence'], evidence: [] }

/**
 * The count a tab shows: what needs the person there. `choicesLeft` is the walkthrough's choices the app counted
 * itself (ToDecide.tsx useChoicesLeft), added only when the engine could not list them.
 */
export function tabCount(o: OpenView, tab: string, choicesLeft = 0): number {
  const own = (TAB_HOLDS[tab] ?? [tab]).reduce((n, t) => n + (o.counts.tabs?.[t] ?? 0), 0)
  return own + (tab === 'decisions' && !o.choices_listed ? choicesLeft : 0)
}

/** The Reviews label's split: the serious findings still to decide, and the rest to look at. */
export function findingSplit(o: OpenView): { need: number; more: number } {
  const k = o.counts.kinds?.finding
  return { need: k?.needs ?? 0, more: k?.look ?? 0 }
}

/** The Next panel's "N decisions are open": the plan's questions and the walkthrough's choices still to answer (the
 * stops say the findings, the plan review's and the steps). */
export const decisionsOpen = (o: OpenView, choicesLeft = 0): number =>
  needsOf(o, 'question') + needsOf(o, 'choice') + (o.choices_listed ? 0 : choicesLeft)

/** Decision conflicts still standing, each once. */
export const conflictsOpen = (o: OpenView): number => needsOf(o, 'conflict')

/** The plan review's findings still to answer. */
export const planFindingsOpen = (o: OpenView): number => needsOf(o, 'plan_finding')

/** The plan's open questions. */
export const questionsOpen = (o: OpenView): number => needsOf(o, 'question')

/** The items holding a step (approve, finish, pr). */
export const blocking = (o: OpenView, gate: OpenGate): OpenItem[] => o.items.filter((i) => i.blocks.includes(gate))
