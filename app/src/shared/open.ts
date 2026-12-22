// What needs the person on a card now, as one list (design.md "One list of what needs you", after "Answered once").
// The engine builds it once per status read (bin/flow open_items, status `open`): the serious findings still to
// decide and the rest to look at, the fixes decided and not made, the plan's open questions, the plan review's
// findings still to answer, the walkthrough's choices still to answer, the decision conflicts and the tests waiting on
// the person's step and the tests whose replay broke. Every place that counts reads it here (the tab counts, the Reviews label, the Next panel's notes
// and stops), so none says a number another does not. The app keeps its display grouping (which section lists an
// item, in which order) but counts nothing itself; an older engine without `open` keeps the app's own counts.
import type { TaskStatus } from './types'

/** `fault`: a fault the walkthrough marked that no failure showed and no point worth raising is at (0.5.1), on
 * Decisions until it is answered. `revise`: every plan review finding answered and the plan not revised with the answers yet: Flow's to do (needs
 * nothing of the person), holding approving, which starts it. `replay`: a test whose replay couldn't do a step, called
 * out until the person acts (design.md section 41): it needs them on Behaviour and holds nothing. `comment`: a
 * reviewer's comment on the person's own pull request still to decide, or decided with no reply to post (Reviewers
 * said). */
export type OpenKind = 'finding' | 'fix' | 'question' | 'plan_finding' | 'revise' | 'step' | 'choice' | 'conflict' | 'replay' | 'comment' | 'fault'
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
  /** A `step` item: every test the same blocker holds up, when more than one (keyed by the first). */
  scenarios?: string[] | null
  /** A `comment` item: every thread of the group asking the same thing, when more than one (keyed by the first). */
  threads?: string[] | null
  /** A `conflict` item: the decision it is on (its key is the pair, `decision|with`). */
  decision?: string
  /** A `fault` item (0.5.1): a fault the walkthrough marked that the Behaviour page does not show, answered as a
   * decision on a build (Raise it or Drop it) or a finding on a review (Comment on it or Drop it); `detail` says what
   * goes wrong when the title alone does not, `refs` where it is in the code. */
  ask?: 'decision' | 'finding'
  detail?: string | null
  refs?: string[]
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
  if (tab !== 'decisions') return own
  // The engine counts a group of comments asking the same thing once; the tab counts its comments, as the Next panel.
  // A decision in conflict with two others is two items (one per pair) and one row, which settles both: counted once.
  return own - needsOf(o, 'comment') + (commentsOpen(o) ?? 0) - needsOf(o, 'conflict') + conflictRows(o) + (o.choices_listed ? 0 : choicesLeft)
}

/**
 * The comments on the person's own pull request that need them, from the engine's list (API level 22, `comment`
 * items): each item is a group asking the same thing, counted by its comments, as Review comments counts them. Null
 * when the engine lists none (an older one, or a card whose comments were not read yet): the caller counts them then.
 */
export function commentsOpen(o: OpenView | null): number | null {
  if (!o?.counts.kinds?.comment) return null
  return o.items.reduce((n, i) => n + (i.kind === 'comment' && i.needs ? Math.max(1, i.threads?.length ?? 1) : 0), 0)
}

/** The Reviews label's split: the serious findings still to decide, and the rest to look at. */
export function findingSplit(o: OpenView): { need: number; more: number } {
  const k = o.counts.kinds?.finding
  return { need: k?.needs ?? 0, more: k?.look ?? 0 }
}

/** The Next panel's "N decisions are open": the plan's questions, the walkthrough's choices and the faults no test
 * showed, still to answer (the stops say the findings, the plan review's and the steps; conflicts have their own line).
 * With them, the Decisions tab's count (tabCount). */
export const decisionsOpen = (o: OpenView, choicesLeft = 0): number =>
  needsOf(o, 'question') + needsOf(o, 'choice') + needsOf(o, 'fault') + (o.choices_listed ? 0 : choicesLeft)

/** The open decisions by what they are: the plan's questions and the walkthrough's choices. */
export const openParts = (o: OpenView, choicesLeft = 0): { questions: number; choices: number } =>
  ({ questions: needsOf(o, 'question'), choices: needsOf(o, 'choice') + (o.choices_listed ? 0 : choicesLeft) })

/** The decisions with a conflict that needs the person on Decisions: each one row, however many it conflicts with. */
const conflictRows = (o: OpenView): number =>
  new Set(o.items.filter((i) => i.kind === 'conflict' && i.needs && i.tab === 'decisions').map((i) => i.decision ?? i.key.split('|')[0])).size

/** Decision conflicts still standing, each once. */
export const conflictsOpen = (o: OpenView): number => needsOf(o, 'conflict')

/** The plan review's findings still to answer. */
export const planFindingsOpen = (o: OpenView): number => needsOf(o, 'plan_finding')

/** The plan's open questions. */
export const questionsOpen = (o: OpenView): number => needsOf(o, 'question')

/** The items holding a step (approve, finish, pr). */
export const blocking = (o: OpenView, gate: OpenGate): OpenItem[] => o.items.filter((i) => i.blocks.includes(gate))

/** The card's status with one item of the open list answered at a click, as the engine will list it: out of the list
 * and out of each count that held it (its kind's, its tab's, what needs the person, the steps it held up), so the
 * tab's count drops in the frame of the click. Each click's overlay that answers an item goes through it (a fault's
 * answer, a plan question's: shared/attention.ts withFaultAnswered, shared/planquestions.ts withPlanAnswer).
 * Unchanged when no item matches. */
export function withoutOpen<S extends Pick<TaskStatus, 'open'>>(s: S, match: (i: OpenItem) => boolean): S {
  const o = openOf(s)
  const item = o?.items.find(match)
  return o && item ? { ...s, open: { ...o, items: o.items.filter((i) => i !== item), counts: counted(o.counts, item, -1) } } : s
}

/** The card's status with an item back on the open list (an answer taken back at a click), counted as withoutOpen
 * stopped counting it. Unchanged when the list already has it, or there is no list (an older engine's status). */
export function withOpen<S extends Pick<TaskStatus, 'open'>>(s: S, item: OpenItem): S {
  const o = openOf(s)
  return o && !o.items.some((i) => i.kind === item.kind && i.key === item.key)
    ? { ...s, open: { ...o, items: [...o.items, item], counts: counted(o.counts, item, 1) } } : s
}

function counted(c: OpenCounts, item: OpenItem, by: 1 | -1): OpenCounts {
  const n = (x: number | undefined) => Math.max(0, (x ?? 0) + by)
  const k = c.kinds?.[item.kind] ?? { needs: 0, look: 0 }
  const blocks = { ...c.blocks }
  for (const g of item.blocks) blocks[g] = n(blocks[g])
  return {
    ...c, blocks,
    kinds: { ...c.kinds, [item.kind]: item.needs ? { ...k, needs: n(k.needs) } : { ...k, look: n(k.look) } },
    tabs: item.needs ? { ...c.tabs, [item.tab]: n(c.tabs?.[item.tab]) } : c.tabs,
    needs: item.needs ? n(c.needs) : c.needs,
    look: item.needs ? c.look : n(c.look)
  }
}

/** What needs the person on a card, as every view counts it (design.md section 43, "One list of what needs you"). */
export interface CardNeeds {
  /** Everything waiting on the person: the open list's, the comments on their pull request, and the stops that hold
   * the card (an engine without the open list). */
  total: number
  /** Per app tab (tabCount), what needs the person there. */
  byTab: Partial<Record<string, number>>
  /** Comments on the person's own pull request still to address. */
  comments: number
  /** The tests waiting on the person's step (Your step), by scenario id. */
  steps: string[]
  /** Nothing needs the person: the only time a sentence may say "Nothing needed from you". */
  nothingNeeded: boolean
}

const TABS = ['decisions', 'behaviour', 'findings', 'comments', 'read', 'plan']

/**
 * The one count of what needs the person, read by the Next panel's sentence (stages.ts), the tab counts, the banner and
 * Your step, so none says what another does not (#84: the summary said nothing was needed while Your step had one).
 * `inboxComments`: the comments on the card's pull request that need the person as the app read them (Review comments,
 * or the inbox's count before that), for an engine that does not list them.
 */
export function cardNeeds(s: Pick<TaskStatus, 'open' | 'needs_you'> | null | undefined, inboxComments = 0): CardNeeds {
  const o = openOf(s)
  const listed = commentsOpen(o)
  const comments = listed ?? inboxComments
  if (!o) {
    // An older engine: its stops that hold the card are what needs the person.
    const stops = (s?.needs_you ?? []).filter((n) => n.blocks !== false)
    const total = stops.length + comments
    return { total, byTab: comments ? { decisions: comments } : {}, comments, steps: [], nothingNeeded: total === 0 }
  }
  const byTab: Partial<Record<string, number>> = {}
  for (const t of TABS) {
    const n = tabCount(o, t)
    if (n) byTab[t] = n
  }
  if (listed == null && comments) byTab.decisions = (byTab.decisions ?? 0) + comments
  const total = o.counts.needs - needsOf(o, 'comment') + comments
  const steps = o.items.filter((i) => i.kind === 'step' && i.needs).flatMap((i) => i.scenarios?.length ? i.scenarios : [i.key])
  return { total, byTab, comments, steps, nothingNeeded: total === 0 }
}

/** Every test with a step to do, those that need the person first: cardNeeds' `steps`, then the ones Open the PR now
 * passed over, which ask for nothing and can still be done from their row. */
export function cardSteps(o: OpenView): string[] {
  const ids = (needs: boolean) => o.items.filter((i) => i.kind === 'step' && i.needs === needs).flatMap((i) => (i.scenarios?.length ? i.scenarios : [i.key]))
  return [...ids(true), ...ids(false)]
}

/** "Nothing needed from you", said only when it is true. */
export const nothingNeeded = (n: CardNeeds): string => (n.nothingNeeded ? ' Nothing needed from you.' : '')
