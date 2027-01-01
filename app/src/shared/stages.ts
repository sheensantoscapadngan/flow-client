// Where a change or a review is, and what the person should do next (design.md section 24). One mapping from the
// engine's phase to the stages the board's columns and the page's steps both name, and the Next panel: one plain
// sentence, what else needs the person, and at most two buttons. The engine says the panel's state
// (`next.state`, `next.stopped`); an older engine (another machine's) is read from its phase. No I/O: unit tested.
import type { NeedsYou, Phase, Reached, TaskStatus, TaskSummary } from './types'
import { asked, goesOnBeside, type Asked } from './intent'
import { TURN_LEAVE, turnFirst, turnNote, turnSays, turnWait, type TurnWait } from './turn'
import { entryOfRun, progressOf, runs, runsInTurn, underWay, waitingRun } from './running'
import { unreadNote } from './readmarks'
import { besideDocRun, onlyDocRuns } from './autodoc'
import { asRework, commandWords, retestWords, runWords, toWorking, type Working } from './progress'
import { lastLine, resumedLine, resumeLine, toLast } from './attempt'
import type { Primary, TabId } from './logic'
import { autoReviewSoon, drafting, draftsDueKey, newToDecide, REVIEW_AGAIN, reviewPrimary, triageCounts, triageLeft, type ReviewPhase, type ReviewPrimary, type ReviewView } from './review'
import { currentRound, reviewConversations, sinceLine, stateCounts } from './rounds'
import { changingView } from './replan'
import { stopOnceText, stopText } from './signins'
import { buildLeft, tallyLine, type Tally } from './findings'
import { claimedFindings, pageEntity, pageOf } from './page'
import { findingsStopSays, fixesWaiting } from './deciding'
import { baseLine, lookWords, toBase } from './base'
import { failedNames, failedReviews, failedSays, failedSwitch } from './failed'
import { firstSays, firstTests } from './early'
import { settingUp } from './unblock'
import { planFindingKey, planReviewSection, planReviewWalk } from './planreview'
import { onlyChangesPending } from './change'
import { cardNeeds, nothingNeeded, openOf, planFindingsOpen, questionsOpen } from './open'
import { afterPrLine, openedEarly, PR_NOW_LABEL, prNowLine, prNowWaiting } from './prnow'
import { cardNames } from './chatrefs'
import { engineLine, withNames } from './display'
import { refusedModelStop, type RefusedModel, type SwitchModelAct, type ToolId } from './models'
import { reviewsOwed, testsOnly, testsOnlyNote } from './owes'
import { privateNote } from './private'

// ------------------------------------------------------------------------------------------------ stages

/** A build change's stages, in the person's own words (2026-12-13). Merging ends it: it leaves the board. */
export const BUILD_STAGES = [
  { id: 'planning', label: 'Planning' },
  { id: 'building', label: 'Building' },
  { id: 'discussion', label: 'Discussion' },
  { id: 'in_review', label: 'In review' }
] as const
export type BuildStage = (typeof BUILD_STAGES)[number]['id']

/** A review's steps: Flow reads and runs the pull request, then it is your turn (read it, try it, decide what to raise,
 * post your review), then the author's. The Review board's columns are these, after the PRs waiting for you. */
export const REVIEW_STAGES = [
  { id: 'reviewing', label: 'Reviewing' },
  { id: 'your_turn', label: 'Your turn' },
  { id: 'waiting_on_author', label: 'Waiting on author' }
] as const
export type ReviewStage = (typeof REVIEW_STAGES)[number]['id']

export type Stage = BuildStage | ReviewStage

/** What the engine's `next` carries (bin/flow next_action, with_next). `state` and `stopped` are absent from an older
 * engine. */
export interface EngineNext {
  action: string
  why: string
  state?: NextState
  /** `signin_expired`: an agent was refused because Claude's or Codex's sign-in ended (`tool`); `error` is its line. */
  stopped?: { command: string; why: 'interrupted' | 'failed' | 'signin_expired'; tool?: ToolId | null; error: string | null; action: string | null
    /** The run's tool refused the model a role is set to: the role, the model and what to switch to (shared/models.ts). */
    model?: RefusedModel | null
    /** The card the same ended sign-in stopped first: it carries the stop, this one only carries on (signins.ts). */
    first?: { name: string; title: string } | null
    /** On that first card: how many more cards it stopped. */
    others?: number } | null
  /** The last attempt that did not finish, when the card's stop does not already say it (shared/attempt.ts toLast). */
  last?: unknown
}

const PHASE_STAGE: Partial<Record<Phase, BuildStage>> = {
  planning: 'planning', approved: 'building', building: 'building',
  ready_to_test: 'discussion', discussing: 'discussion', finishing: 'discussion', finished: 'in_review'
}
// The engine's next step says where a change is when its phase alone does not: a test run from Prove it holds the
// card's lock (phase "building") while the change is in Discussion, and a stop (phase "needs_you") can come in any.
const ACTION_STAGE: Record<string, BuildStage> = {
  plan: 'planning', approve: 'planning', run: 'building', 'needs-you': 'building',
  finish: 'discussion', discuss: 'discussion', pr: 'discussion', done: 'in_review'
}

/** Where a build change's work is now, from the engine's phase and next step: what the Next panel says and offers. It
 * can be behind the stage the card shows (shownStage) while earlier work is redone. */
export function buildStage(s: { phase?: Phase | null; next?: { action?: string } | null }): BuildStage {
  const phase = s.phase ?? 'planning'
  if (phase === 'planning' || phase === 'finished') return PHASE_STAGE[phase]!
  return ACTION_STAGE[s.next?.action ?? ''] ?? PHASE_STAGE[phase] ?? 'building'
}

const rank = (stage: string | null | undefined) => BUILD_STAGES.findIndex((x) => x.id === stage)

/**
 * The stage a build change shows, on its stage strip and as its board column (design.md section 24): the furthest it
 * has reached (the engine's `reached`). Stages are milestones, not modes: it never goes back, from any path. Going back
 * to earlier work (another build attempt, a re-check of edits made in Discussion, the plan reopened to change it, the
 * build started over) is rework inside this stage, said by the Next panel and the progress line. An older engine says
 * nothing reached: where the work is.
 */
export function shownStage(s: { phase?: Phase | null; next?: { action?: string } | null; reached?: Reached | null }): BuildStage {
  const now = buildStage(s)
  const reached = s.reached?.stage
  return rank(reached) > rank(now) ? (reached as BuildStage) : now
}

/**
 * The stage whose actions the Next panel and the top bar offer: where the work is (buildStage), as rework inside the
 * stage the card shows (shownStage). Never Planning once the change shows Discussion or later: a built change's plan is
 * settled by the work and never approved again (design.md section 25), unless the person reopened it to change it
 * (`replan`, said by its own banner). Before the build, a plan changed or sent back is approved as ever.
 */
export function actStage(s: { phase?: Phase | null; next?: { action?: string } | null; reached?: Reached | null; replan?: { open?: boolean } | null }): BuildStage {
  const now = buildStage(s)
  const shown = shownStage(s)
  return now === 'planning' && !s.replan?.open && rank(shown) >= rank('discussion') ? shown : now
}

/** A review's step, from where the review is (reviewView's stage) and whether Flow is working on it. */
export function reviewStage(stage: ReviewPhase | string, running = false): ReviewStage {
  if (stage === 'reviewing' || (stage === 'round' && running)) return 'reviewing'
  if (stage === 'waiting_on_author') return 'waiting_on_author'
  return 'your_turn'
}

/** A board tile's column: its stage, by kind. A review's round is Reviewing while Flow works on it, from the moment
 * the work is asked for (shared/running.ts underWay). */
export function columnOf(t: Pick<TaskSummary, 'kind' | 'phase' | 'next' | 'running' | 'settingUp' | 'reached'>): Stage {
  return (t.kind ?? 'build') === 'review' ? reviewStage(t.phase, underWay(t)) : shownStage(t)
}

/** Whether a board card waits on the person: its tile says Needs you, and the sidebar counts it. A stop, a run that
 * stopped before it finished, a plan ready to build, or a review in Your turn, while no work is under way on it
 * (shared/running.ts underWay): a card never says it needs the person while what was asked for starts or runs. The
 * engine lists no stop for the middle two, whose Next panel asks for them all the same (nextView). */
export function waitsOnYou(t: Pick<TaskSummary, 'kind' | 'phase' | 'next' | 'running' | 'settingUp' | 'reached' | 'needsYou'>): boolean {
  return !underWay(t) && (t.needsYou > 0 || t.next?.state === 'stopped' || (t.next?.state === 'needs_you' && t.next.action === 'approve')
    || ((t.kind ?? 'build') === 'review' && columnOf(t) === 'your_turn'))
}

/** A board tile with the work its card's own clicks asked for and Flow does not show yet (shared/intent.ts asked, read
 * from the requests as the card's page reads them): under way, as the engine's `next` says once it holds the request.
 * So the tile, a review's round and the sidebar's counts move with the click, as the card's page does. */
export function withAsked(t: TaskSummary, going: readonly Asked[] | undefined): TaskSummary {
  return going?.length ? { ...t, next: { action: '', why: '', ...t.next, state: 'running' } } : t
}

export interface StepView {
  id: string
  label: string
  /** done (ticked), now (highlighted), needs (now, and it needs the person) or later. */
  /** skipped: passed over when the person opened the PR before Flow's checks finished (shared/prnow.ts passedOver). */
  status: 'done' | 'now' | 'needs' | 'later' | 'skipped'
  /** A word beside the label, for a step being redone in part ("Changing": the plan reopened, shared/replan.ts). */
  note?: string
  /** Done before the plan was reopened, and kept: ticked, quieter, saying only what the change touches is redone. */
  kept?: boolean
}

/** The stepper: every step named, those before the current one done, the current one now (or needs). `skipped`: steps
 * before the current one that were passed over (the PR opened before Flow's checks finished): skipped, not done. */
export function steps(list: readonly { id: string; label: string }[], current: string, needsYou: boolean, ended = false,
  skipped: readonly string[] = []): StepView[] {
  const at = list.findIndex((x) => x.id === current)
  return list.map((x, i) => ({
    id: x.id,
    label: x.label,
    status: (ended || i < at) && skipped.includes(x.id) ? 'skipped' : ended || i < at ? 'done' : i === at ? (needsYou ? 'needs' : 'now') : 'later'
  }))
}

// ------------------------------------------------------------------------------------------------ the Next panel

export type NextState = 'running' | 'needs_you' | 'ready' | 'stopped'

/** On a card that waits its turn (shared/turn.ts): move it first among the ones that wait (Build next), or take it out
 * of the line (`leave`: its saved request is taken back, or the work that waits in place is stopped). */
export type LineAct = { kind: 'line'; label: string; go: 'first' } | { kind: 'line'; label: string; go: 'leave'; intent: string | null; entry: string | null }

/** A button on the panel: one of the card's primaries, or one the panel adds. */
export type NextAct =
  | Primary
  | { kind: 'stop'; label: string }
  | { kind: 'merge'; label: string }
  | { kind: 'clean'; label: string }
  | { kind: 'plan'; label: string }
  /** While the approved plan is open again: close it with nothing changed (`flow plan --keep`). */
  | { kind: 'keep'; label: string }
  | { kind: 'prove'; label: string; behaviour: string }
  /** A tab, at the row the button is about (the decision a conflict is on). */
  | { kind: 'tab'; label: string; tab: TabId; focus: string }
  /** A decision not followed: Fix the code (Fix it's path, told what to make true), or Change the decision. */
  | { kind: 'follow'; label: string; decision: string }
  | { kind: 'change'; label: string; decision: string }
  /** A test waiting on a step only the person can do: Your step, at the top of Evidence (components/YourStep.tsx). */
  | { kind: 'step'; label: string }
  /** The last attempt that did not finish: its log, under the panel (shared/attempt.ts). */
  | { kind: 'attempt'; label: string; log: string }
  /** That attempt's command started again: as it is (it carries on where it can), or with the flag that makes it do
   * all of its work again (Start over). */
  | { kind: 'again'; label: string; action: string; args: string[] }
  /** The next behaviour or decision not read yet (design.md section 28). */
  | { kind: 'read'; label: string }
  /** What Flow did bringing in the base branch, with Push and Undo (design.md section 36). */
  | { kind: 'base'; label: string }
  /** A run was refused because a sign-in ended: sign in again here (the setup checklist's own sign-in), then carry on. */
  | { kind: 'signin'; label: string; tool: ToolId }
  /** A run's tool refused the model a role is set to: switch the role to its family's current model, then try again. */
  | SwitchModelAct
  /** A review that did not finish: its log, under the panel (components/FailedReviews.tsx). */
  | { kind: 'details'; label: string }
  | LineAct
  /** The end-to-end pass by itself, every test on the code as it is (the `test.again` request, shared/owes.ts): what
   * the card owes when its reviews are current. */
  | { kind: 'tests'; label: string }
  /** A change decided after the build that changes what the change is for: New change, with its words (design.md
   * section 25); once that card exists, this change leaves this one decision (`flow change --new-card --decision`). */
  | { kind: 'newcard'; label: string; text: string; decision?: string | null }

/** Something else that needs the person, or would surprise them: one short line, opening where it is settled. */
export interface NextNote {
  text: string
  tab?: TabId
  focus?: string
  needs?: boolean
  /** A note that is settled by doing something (set up how to run it, check a merge), not by reading a tab. */
  act?: NextAct
  /** A second way to settle it, beside `act` (Undo my edit beside Make the code match). */
  second?: NextAct
}

export interface NextView {
  state: NextState
  /** The one sentence. */
  says: string
  notes: NextNote[]
  primary: NextAct | null
  secondary: NextAct | null
  /** While it runs: the progress the panel shows under the sentence. */
  working: Working | null
  /** While it runs: the entry the sentence names (its id on the card's registry), which the panel's list leaves out,
   * or, while that one only waits its turn, lists as what it waits for (shared/intent.ts workRows). Absent: not known. */
  leads?: string
  /** Fix it with Flow, beside the buttons of a stop whose cause is Flow's own running (set only then). */
  fix?: FixWithFlow
  /** Its work only waits for one of its machine's turns (shared/turn.ts): nothing runs, so nothing pulses, and the
   * panel's buttons are the ways out of the wait; the request or entry that waits is not listed again under it. */
  turn?: TurnWait
}

/** What the page knows beyond the status: the record, the PR on GitHub, the setup. */
export interface NextContext {
  /** Behaviours not proven (and failing), each with why, from the record; `yours`: a test that shows it is the
   * person's to try (Your step, shared/step.ts). */
  unproven?: { id: string; title: string; why: string | null; fails: boolean; yours?: boolean }[]
  /** Decisions the built change was seen not to follow. */
  /** Decisions what was built doesn't follow, with what the test saw instead. */
  notFollowed?: { id: string; title: string; instead?: string | null }[]
  /** The choices Flow made while building that are worth a second look (shared/attention.ts), not answered yet. */
  chose?: { id: string; title: string }[]
  /** Open decisions and conflicts in the record (beyond the stops). */
  open?: number
  /** The open decisions by what they are, from the engine's one list: the plan's questions and the walkthrough's
   * choices, said apart ("2 plan questions and 1 walkthrough choice to answer"). */
  openParts?: { questions: number; choices: number } | null
  conflicts?: number
  /** Comments on the person's own pull request that need them: the one count (shared/open.ts cardNeeds), the engine's
   * list or, from an engine without it, Review comments' (shared/address.ts commentsNeed). */
  comments?: number
  /** The PR on GitHub: can it merge now, and if not why (lib/flowmerge.py). */
  merge?: { ready: boolean; why: string | null } | null
  /** The PR merged on GitHub and not cleaned up yet, or closed there without merging (closedView). */
  closed?: 'merged' | 'closed' | null
  /** It changes what lies under the screens (the walkthrough's What changed underneath). */
  underneath?: { database: boolean; api: boolean } | null
  /** How to run it is being set up, in the pane. */
  settingUp?: boolean
  /** Prove it can run (the change is built). */
  canProve?: boolean
  /** Stop is offered while this runs (logic.ts secondaryAction). */
  canStop?: boolean
  /** The engine's error words made plain (the card's own `plain`). */
  plainError?: (text: string) => string
  /** Behaviours and decisions not read yet (design.md section 28): said before the PR is opened. */
  unread?: number
  /** The machine the card runs on, when it is not this Mac: a sign-in that ended is signed in again there. */
  elsewhere?: string | null
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** "2 plan questions to answer", "2 walkthrough choices to make", "2 plan questions and 1 walkthrough choice to
 * answer": the open decisions by what they are, so the count does not read as the comments' (group 2 item 6). */
export function openWords({ questions, choices }: { questions: number; choices: number }): string {
  if (questions && choices) return `${plural(questions, 'plan question')} and ${plural(choices, 'walkthrough choice')} to answer`
  return questions ? `${plural(questions, 'plan question')} to answer` : `${plural(choices, 'walkthrough choice')} to make`
}
/** A test Flow couldn't finish by itself (Your step); `tried`: each is one Flow ran and couldn't, the person's to try. */
const stepSays = (n: number, tried = false) =>
  tried ? (n === 1 ? 'Flow needs you to try a test yourself.' : `Flow needs you to try ${n} tests yourself.`)
    : n === 1 ? 'Flow needs you to finish a test.' : `Flow needs you to finish ${n} tests.`

/**
 * A step stop's sentence, counting the tests Flow is setting up by itself now (status `self_setup`, shared/unblock.ts):
 * while it works on every one, nothing is asked of the person yet (`working`); once an attempt ends and the test still
 * waits on them, it is theirs again.
 */
function stepStopSays(s: TaskStatus, ids: string[] | undefined, n: number): { says: string; working: boolean } {
  const busy = settingUp(s, ids ?? [])
  const rest = (ids ?? []).filter((id) => !busy.includes(id))
  // One that passed with a stand-in passed, and says what is left (shared/page.ts standInLine).
  const stoodIn = n === 1 && s.test?.scenarios?.find((x) => x.id === rest[0])?.stand_in
  if (stoodIn && !busy.length) return { says: `A test passed with a stand-in for ${stoodIn}; the real check waits on you.`, working: false }
  if (!busy.length) return { says: stepSays(n, allTried(s, ids)), working: false }
  if (!rest.length)
    return { says: busy.length === 1 ? "Flow is setting up a test it couldn't finish by itself." : `Flow is setting up ${busy.length} tests it couldn't finish by itself.`, working: true }
  const others = busy.length === 1 ? 'another' : `${busy.length} others`
  return { says: `${stripEnd(stepSays(rest.length, allTried(s, rest)))}, and is setting up ${others} by itself.`, working: false }
}
// A name keeps its capital inside a sentence: "…failed: Flow couldn't resolve the conflicts".
const lowerFirst = (s: string) => s.replace(/^(?!(?:Flow|GitHub|Claude|Codex|Gemini|Antigravity|Docker|Chrome)\b)[A-Z](?=[a-z])/, (c) => c.toLowerCase())
const stripEnd = (s: string) => s.trim().replace(/[.\s]+$/, '')
const conflictAt = (focus: string | undefined): NextAct =>
  focus ? { kind: 'tab', label: 'See the conflict', tab: 'decisions', focus } : { kind: 'tab', label: 'See the conflict', tab: 'decisions' }
/** An error inside a sentence: its first line, starting lower case, without its full stop. */
// The engine's error in the app's words: no IDs, no `flow` commands, no Flow file names (shared/display.ts engineLine).
export const errorLine = (s: string) => lowerFirst(stripEnd(engineLine(s.trim().split('\n')[0])))

/**
 * The panel of a card whose work only waits for one of its machine's turns (shared/turn.ts): where it stands, why,
 * and the two ways out, never a step or a clock. Moving it first stops nothing that works; taking it out of the line
 * leaves the card as it was before its work was asked for.
 */
function turnView(t: TurnWait): { says: string; notes: NextNote[]; primary: LineAct | null; secondary: LineAct | null; turn: TurnWait } {
  const first = turnFirst(t)
  const leave: LineAct | null = t.intent || t.entry ? { kind: 'line', label: TURN_LEAVE, go: 'leave', intent: t.intent, entry: t.entry } : null
  return { says: turnSays(t), notes: [{ text: turnNote(t) }], primary: first ? { kind: 'line', label: first, go: 'first' } : null, secondary: leave, turn: t }
}

/** The engine's state, or for an older engine the same rules from what its status has. */
export function nextState(s: TaskStatus): NextState {
  const n = s.next as EngineNext | undefined
  // A request on its way for the card's work is work under way from the moment it is asked for (shared/intent.ts
  // asked), whatever the last run's progress says: the click's own before Flow answers, as the engine says once it
  // holds the request (bin/flow next_state). Once a command holds the card, its own progress says.
  if (!runs(s).length && asked(s).length) return 'running'
  // A step that stopped on the person (its progress ended failed, with a stop that holds the card) while its command
  // finishes the rest, the walkthrough say: the stop is what the card is at, not "running" (an older engine said so).
  if (n?.state === 'running' && stoppedOnYou(s)) return 'needs_you'
  if (n?.state) return n.state
  const w = toWorking(s.working)
  if (runs(s).length && w?.state !== 'stopped' && !stoppedOnYou(s)) return 'running'
  if (stoppedOf(s)) return 'stopped'
  if ((s.needs_you ?? []).some((x) => x.blocks !== false)) return 'needs_you'
  if (s.task?.kind === 'review') return s.phase === 'waiting_on_author' ? 'ready' : 'needs_you'
  return ['plan', 'approve', 'needs-you', 'discuss'].includes(n?.action ?? 'plan') ? 'needs_you' : 'ready'
}

/** " Nothing needed from you." after a running sentence, only when nothing does (the engine's one list); an older
 * engine without the list said it whenever its command ran. */
const quietTail = (s: TaskStatus): string => (openOf(s) ? nothingNeeded(cardNeeds(s)) : ' Nothing needed from you.')

/** Whether something needs the person while work is under way, so the Next panel's sentence says it, with what runs
 * under it (design.md section 43, #84): the engine's one list says; an older engine's stops hold nothing while its
 * command runs, and still hold while work is only asked for, with nothing holding the card yet (as nextState reads
 * them). */
function needsWhileUnderWay(s: TaskStatus): boolean {
  if (openOf(s)) return !cardNeeds(s).nothingNeeded
  return !runs(s).length && (s.needs_you ?? []).some((x) => x.blocks !== false)
}

/** The card as it is apart from what runs on it: what the Next panel would say once that ends, for what needs the
 * person meanwhile. */
function besideRuns(s: TaskStatus): TaskStatus {
  return { ...s, running: [], entries: [], intents: (s.intents ?? []).filter((i) => i.state !== 'saved'), working: null, line: null,
    next: s.next ? { ...s.next, state: undefined, stopped: null } : s.next }
}

/** Whether the running command's step ended failed on a stop that holds the card (bin/flow run_test: It didn't
 * start), so the card waits on the person even while the command goes on. */
function stoppedOnYou(s: TaskStatus): boolean {
  return toWorking(s.working)?.state === 'failed' && (s.needs_you ?? []).some((x) => x.blocks !== false)
}

/** Why the last command stopped (the engine's `next.stopped`; an older engine's progress says interrupted). */
export function stoppedOf(s: TaskStatus): NonNullable<EngineNext['stopped']> | null {
  const n = s.next as EngineNext | undefined
  if (n && 'stopped' in n) return n.stopped ?? null
  const w = toWorking(s.working)
  if (w?.state === 'stopped' && !runs(s).length)
    return { command: w.command, why: 'interrupted', error: null, action: ['approve', 'run', 'test', 'finish', 'merge-check', 'doc', 'review', 'followup', 'update-base'].includes(w.command) ? w.command : null }
  return null
}

/**
 * How far a review's reading has got, for the Behaviour tab before the walkthrough: its steps, how many are done, the
 * one running now and whether Flow is reading at all. A step the engine last marked running is not running once its
 * command stopped (Stop, or the process ended): only a live command, or a running step with no stop recorded, is
 * reading (flow#4).
 */
export function reviewReading(s: TaskStatus) {
  const stages = (s.stages ?? []).filter((st) => !st.skipped)
  const done = stages.filter((st) => st.status === 'done').length
  const live = runs(s).length > 0
  const stopped = !live && Boolean(stoppedOf(s))
  const now = stopped ? undefined : stages.find((st) => st.status === 'running')
  return { stages, done, now, running: live || Boolean(now), stopped }
}

/**
 * The last attempt in the panel's quiet lines (shared/attempt.ts), under whatever the panel says. A run that follows
 * an attempt that did not finish says what it keeps of it ("Carrying on: 6 of 10 reviews were done"). Otherwise the
 * last attempt has one line ("You stopped the last review after 12 min"), opening its log, and one that says what
 * starting it again keeps, with the two ways to: Carry on, and Start over where that differs. A stop the card still
 * alerts on says it itself.
 */
function withLast<V extends { state: NextState; notes: NextNote[] }>(v: V, s: TaskStatus, plain: (t: string) => string = (t) => t): V {
  if (v.state === 'stopped') return v
  if (v.state === 'running') {
    const resumed = toWorking(s.working)?.resumed
    return resumed ? { ...v, notes: [...v.notes, { text: resumedLine(resumed) }] } : v
  }
  const l = toLast((s.next as EngineNext | undefined)?.last)
  if (!l) return v
  const said: NextNote = { text: lastLine(l, (e) => errorLine(plain(e))), ...(l.log ? { act: { kind: 'attempt', label: 'See what it did', log: l.log } } : {}) }
  const start = (label: string, args: string[]): NextAct => ({ kind: 'again', label, action: l.command, args })
  const carries = l.resume?.mode === 'carry_on'
  const again: NextNote[] = l.resume ? [{ text: resumeLine(l.resume), act: start(carries ? 'Carry on' : 'Start again', []),
    ...(carries && l.startOver ? { second: start('Start over', [l.startOver]) } : {}) }] : []
  return { ...v, notes: [...v.notes, said, ...again] }
}

/** The stop's sentence and the button that settles it (the card's own stops, in the order the engine lists them). */
/** Show details, beside Try again on a review that did not finish: its log under the panel. */
const SHOW_DETAILS = { kind: 'details', label: 'Show details' } as const

/**
 * Fix it with Flow (design.md section 13): beside a stop whose cause is Flow's own running rather than a decision about
 * the change, a conversation with Flow's repair agent about it (components/Repair.tsx, `flow fix --task`). `retry` is
 * the stop's own Try again, which the conversation offers once the agent says it is fixed.
 */
export interface FixWithFlow<A = NextAct> {
  /** The stop's code, or `failed` / `signin_expired` for a command that stopped (bin/flow FIX_STOPS, FIX_STOPPED). */
  code: string
  /** What it is fixing, after "Fixing: " in the conversation's title. */
  title: string
  retry: A | null
}

/** The stops Fix it with Flow is offered on: never one the person decides (questions, findings, the plan, a step). */
const FIX_STOPS = new Set(['app_not_started', 'review_failed'])

/** Fix it with Flow for a stop that holds the card, when it is one of Flow's own running. */
function fixStop<A>(n: NonNullable<TaskStatus['needs_you']>[number] | undefined, act: A | null | undefined): { fix: FixWithFlow<A> } | object {
  if (!n || !FIX_STOPS.has(n.code)) return {}
  const title = n.code === 'app_not_started' ? "the app didn't start" : `${lowerFirst(failedNames(failedReviews(n)))} didn't finish`
  return { fix: { code: n.code, title, retry: isAction(act) ? act : null } }
}

/** Fix it with Flow for a command that stopped on an error, or because a sign-in ended; not one that was interrupted. */
function fixStopped<A>(st: NonNullable<EngineNext['stopped']> | null, act: A | null | undefined): { fix: FixWithFlow<A> } | object {
  if (st?.why !== 'failed' && st?.why !== 'signin_expired') return {}
  // "Claude's sign-in expired", the stop's own first sentence; "building stopped", "final checks stopped".
  const title = st.why === 'signin_expired' ? stripEnd(stopText(st.tool, null, st.error).split('. ')[0]) : `${lowerFirst(commandWords(st.command))} stopped`
  return { fix: { code: st.why, title, retry: isAction(act) ? act : null } }
}

const isAction = <A>(a: A | null | undefined): a is A => Boolean(a) && (a as { kind?: string }).kind === 'action'

/**
 * The plan review asking for changes (design.md section 24): each finding is a row on Decisions, answered there (Change
 * the plan, Keep the plan, Ask); Answer them opens it at the first one still to answer. Once every serious one is
 * answered Flow revises the plan by itself; when that could not start (Flow was busy) or stopped, Revise the plan.
 */
function planReviseSays(s: TaskStatus): { says: string; act: NextAct | null; second?: NextAct | null } {
  const section = planReviewSection(s.plan)
  const revise: NextAct = { kind: 'action', label: 'Revise the plan', action: 'revise-plan' }
  const rows: NextAct = { kind: 'tab', label: 'See the answers', tab: 'decisions' }
  if (section?.phase === 'due')
    return { says: s.plan?.review?.flow_due ? 'What the plan review raises changes nothing about what your software does. Flow revises the plan for it, and the plan review checks it again.'
      : 'Every finding from the plan review has your answer. Revise the plan with them, and the plan review checks it again.', act: revise, second: rows }
  if (section?.phase === 'failed')
    return { says: `Flow couldn't revise the plan with your answers${section.error && errorLine(section.error) ? `: ${errorLine(section.error)}` : ''}.`, act: { ...revise, label: 'Try again' }, second: rows }
  const first = section?.rows.find((r) => r.serious && r.state === 'open') ?? section?.rows.find((r) => r.state === 'open')
  // How many still need an answer: the card's open list (shared/open.ts), as the tab counts them.
  const o = openOf(s)
  const n = o ? planFindingsOpen(o) : section?.needed ?? 0
  const answer: NextAct = first ? { kind: 'tab', label: n === 1 ? 'Answer it' : 'Answer them', tab: 'decisions', focus: first.key } : { kind: 'tab', label: 'Answer them', tab: 'decisions' }
  return { says: section?.answered && n ? `The plan review asked for changes to the plan. ${plural(n, 'finding')} still need${n === 1 ? 's' : ''} your answer.` : 'The plan review asked for changes to the plan.', act: answer }
}

function stopSays(code: string, s: TaskStatus, ctx: NextContext): { says: string; act: NextAct | null; second?: NextAct | null; working?: boolean } | null {
  const n = (s.needs_you ?? []).find((x) => x.code === code)
  if (!n) return null
  const many = (k: string[] | undefined) => k?.length ?? n.items?.length ?? 1
  switch (code) {
    case 'open_decisions': {
      const o = openOf(s)
      const q = (o ? questionsOpen(o) : (s.plan?.open_decisions ?? []).filter((d) => !d.answer).length) || many(undefined)
      return { says: `Flow needs your answer to ${plural(q, 'question')} before the plan can go on.`, act: { kind: 'tab', label: q === 1 ? 'Answer it' : 'Answer them', tab: 'decisions' } }
    }
    case 'plan_revise':
      return planReviseSays(s)
    case 'plan_invalid':
      return { says: "The plan isn't complete yet.", act: { kind: 'tab', label: 'Keep planning', tab: 'conversation' } }
    case 'implement_blocked':
      return { says: 'The build is blocked: the plan needs a change first.', act: { kind: 'tab', label: 'Change the plan', tab: 'conversation' } }
    case 'high_findings': {
      // Each button only records the choice; the fixes chosen start once the rest are decided, or now if asked.
      const waiting = fixesWaiting(s)
      // Decide opens where the first one still to decide is decided: Decisions, at it, below the open questions and the
      // walkthrough's choices, in whatever stage the card is (Planning too); else the Doesn't work row on Behaviour that
      // a seen failure shows it on (shared/findings.ts Left), where it is decided.
      const claimed = claimedFindings(s)
      const first = (n.keys ?? []).find((k) => !claimed.has(k) && !(s.findings?.open ?? []).some((f) => f.key === k && f.pending_fix))
      const row = first ? null : buildLeft(s, pageOf(s)).rows[0]
      const act: NextAct = first ? { kind: 'tab', label: 'Decide', tab: 'decisions', focus: first }
        : row ? { kind: 'tab', label: 'Decide', tab: 'behaviour', focus: pageEntity(row.key) } : { kind: 'tab', label: 'Decide', tab: 'decisions' }
      return { says: findingsStopSays(many(n.keys), waiting), act, second: waiting ? { kind: 'fix', label: 'Make the fixes now' } : null }
    }
    case 'decision_conflict':
      return { says: `${many(undefined) === 1 ? 'A decision goes' : `${many(undefined)} decisions go`} against one made before.`, act: conflictAt(n.items?.[0]?.key ?? n.decisions?.[0]) }
    case 'fixes_pending':
      // Only changes decided after the build (shared/change.ts): said as such, made the same way.
      if (onlyChangesPending(s, n)) return { says: "What you changed after the build isn't made yet.", act: { kind: 'fix', label: 'Make it now' } }
      return { says: "Fixes you decided on aren't made yet.", act: { kind: 'fix', label: 'Make the fixes' } }
    case 'rework_alarm':
      return { says: 'The fixes keep needing fixes. Keep patching that code, or rethink it?', act: { kind: 'tab', label: 'Decide in the chat', tab: 'conversation' } }
    case 'review_failed':
      // Try again is `flow run`: it reruns only the reviews that are not current, then goes on. A review whose tool
      // refused its model has the card stop's own switch in its place (shared/failed.ts failedSwitch).
      return { says: failedSays(failedReviews(n)), act: failedSwitch(failedReviews(n), 'run') ?? { kind: 'action', label: 'Try again', action: 'run' }, second: SHOW_DETAILS }
    case 'test_needs_you': {
      // It needs the person, at least to unblock it (shared/step.ts), unless Flow is setting it up by itself now.
      const x = stepStopSays(s, n.scenarios, many(n.scenarios))
      return { ...x, act: { kind: 'step', label: x.working ? 'See how it goes' : 'See what it needs' } }
    }
    case 'verify_failed':
      // The checks ran and found problems: what failed is the one place to go (QA L8).
      return { says: 'Final checks found problems.', act: { kind: 'tab', label: 'See what failed', tab: 'behaviour' } }
    case 'no_stack':
      return ctx.settingUp
        ? { says: 'Setting up how it runs, in the pane.', act: { kind: 'setup', label: 'Show the setup' } }
        : { says: "Flow can't run it yet, so nothing was tried live.", act: { kind: 'setup', label: 'Set up how it runs' } }
    case 'app_not_started':
      // Why, when Flow could tell from the service's log (a missing package, after a rebuild): bin/flow app_not_started_stop.
      return { says: n.cause ? `It didn't start for the tests: ${stripEnd(n.cause)}.` : "It didn't start for the tests.", act: { kind: 'action', label: 'Try again', action: 'test' } }
    case 'added_test_failed':
      return n.action === 'discuss'
        ? { says: 'A case you added fails.', act: { kind: 'tab', label: n.action_label || 'Fix it', tab: 'conversation', message: `The case I added fails: ${n.items?.map((i) => i.label).join('; ') || n.detail || ''}. Fix it, then run it again.` } }
        : { says: 'A case you added fails.', act: { kind: 'tab', label: n.action_label || 'Raise it', tab: 'decisions' } }
    case 'merges_unchecked':
      return { says: "A merge from the base branch isn't checked yet.", act: { kind: 'action', label: n.action_label || 'Check the merge', action: 'merge-check' } }
    case 'replay_broke': {
      // A replay that couldn't do a step (design.md section 41): never a failure, never retried by itself. The button
      // opens Behaviour at the test, where the call-out has Test again beside it.
      const first = n.scenarios?.[0] ?? n.items?.[0]?.key
      const item = openOf(s)?.items.find((i) => i.kind === 'replay' && i.id === first)
      const name = n.items?.[0]?.label
      const at = item?.step ? ` at step ${item.step}` : ''
      const says = many(n.scenarios) === 1 && name ? `The replay of “${stripEnd(name)}” broke${at}.` : `${plural(many(n.scenarios), 'replay')} broke.`
      return { says, act: first ? { kind: 'tab', label: 'See where it broke', tab: 'behaviour', focus: `test:${first}` } : { kind: 'tab', label: 'See where it broke', tab: 'behaviour' } }
    }
    case 'plan_changed':
      // plan.md edited by hand after the change was built on it (bin/flow plan_changed_stop): a note that never holds
      // the card, which keeps its stage and what's built. After the build nobody changes the plan (design.md section
      // 25): an edit of its criteria is made into a decision the code follows (Make the code match), or undone. A
      // wording edit is accepted with no note; a plan approved by an older Flow is approved as before.
      if (n.action === 'change-match')
        return { says: 'You edited the plan after the build.', act: { kind: 'action', label: n.action_label || 'Make the code match', action: 'change-match' },
          second: n.undo ? { kind: 'action', label: 'Undo my edit', action: 'change-undo' } : { kind: 'plan', label: 'Read the plan' } }
      return { says: 'The plan changed since you approved it.',
        act: { kind: 'action', label: n.action_label || 'Approve the change', action: 'approve' }, second: { kind: 'plan', label: 'Read the plan' } }
    case 'change_of_direction':
      // A change decided after the build that changes what the change is for (bin/flow change_of_direction_stop): its
      // own card, or here anyway. One line; it never holds the card.
      return { says: n.chosen ? `“${stripEnd(n.chosen)}” changes what this change is for.` : 'What you changed changes what this change is for.',
        act: { kind: 'newcard', label: 'Start a new card', text: n.chosen ?? '', decision: n.decision ?? null },
        second: { kind: 'action', label: n.action_label || 'Make it here anyway', action: 'change-here' } }
    case 'base_update_waiting': {
      // Flow brought the base in and resolved what conflicted: what it kept, then Push or Undo; or the update stopped
      // with what it resolved kept, to use or discard. What it deleted or marked comes first (design.md section 36).
      const look = lookWords(toBase(s.base)?.update ?? null)
      return { says: `${stripEnd(n.title)}.${look ? ` ${look}.` : ''}`, act: { kind: 'base', label: n.action_label || 'Review the update' } }
    }
    case 'decision_not_followed':
      return null
    default: {
      // A stop the app has no words of its own for: the chat, where Flow can say what it needs (the card has no
      // history tab to look in), with the question ready in the box.
      const says = stripEnd((n as { label?: string }).label || n.title) + '.'
      return { says, act: n.action === 'discuss' ? { kind: 'tab', label: 'Discuss', tab: 'conversation' }
        : { kind: 'tab', label: 'Ask Flow', tab: 'conversation', message: `${says} What does this need from me?` } }
    }
  }
}

/** Whether every scenario a test_needs_you stop lists is one Flow ran and couldn't (`untestable`). */
function allTried(s: TaskStatus, ids: string[] | undefined): boolean {
  const results = (ids ?? []).map((id) => s.test?.scenarios?.find((x) => x.id === id)?.result)
  return results.length > 0 && results.every((r) => r === 'untestable')
}

/** What is not read yet, as a quiet line with the way to the next one: the person's own tool, never something that
 * needs them or stands before the pull request. */
function readNote(n: number | undefined): NextNote[] {
  const text = unreadNote(n ?? 0)
  return text ? [{ text, act: { kind: 'read', label: 'Next unread' } }] : []
}

/** While the build's reviews and tests still run: what Flow chose without the person, once the simplicity check let the
 * build stand, so it can be changed before the build ends. Quiet, as nothing waits on it. */
function choseNote(ctx: NextContext): NextNote[] {
  const chose = ctx.chose ?? []
  if (!chose.length) return []
  return [{ text: chose.length === 1 ? `Flow made a choice worth a second look (${stripEnd(chose[0].title)})` : `Flow made ${chose.length} choices worth a second look`, tab: 'decisions', focus: chose[0].id }]
}

/** What the first tests showed, once they are in (early.ts): quiet too, as the build goes on whatever they saw. */
function firstNote(s: TaskStatus): NextNote[] {
  const first = firstTests(s)
  const says = first?.state === 'done' ? firstSays(first) : null
  return says ? [{ text: says, tab: 'behaviour' }] : []
}

/** The notes: what needs the person or would surprise them, never a routine count. */
function notesOf(stage: BuildStage, ctx: NextContext, skip: Set<string>): NextNote[] {
  const notes: NextNote[] = []
  const unproven = ctx.unproven ?? []
  const fails = unproven.filter((b) => b.fails)
  const yours = unproven.filter((b) => !b.fails && b.yours)
  const gaps = unproven.filter((b) => !b.fails && !b.yours)
  if (fails.length)
    notes.push({ text: fails.length === 1 ? `1 behavior fails (${fails[0].title})` : `${fails.length} behaviors fail`, tab: 'behaviour', focus: fails[0].id, needs: true })
  // A test Flow couldn't run is the person's to try: one short line, opening Behaviour at the first such row (Your
  // step is open inside it). Never the tests' names or Flow's reasons: those are the row's and the step's. Unless the
  // card's step stop already says it (the sentence and See what it needs).
  if (yours.length && !skip.has('test_needs_you'))
    notes.push({ text: yours.length === 1 ? '1 behavior needs you to try it' : `${yours.length} behaviors need you to try them`, tab: 'behaviour', focus: yours[0].id, needs: true })
  // The rest: one short line, never why.
  if (gaps.length && (stage === 'discussion' || stage === 'in_review'))
    notes.push({ text: gaps.length === 1 ? "1 behavior isn't proven yet" : `${gaps.length} behaviors aren't proven yet`, tab: 'behaviour', focus: gaps[0].id })
  if (ctx.notFollowed?.length && !skip.has('not_followed'))
    notes.push({ text: ctx.notFollowed.length === 1 ? `A decision isn't followed (${ctx.notFollowed[0].title})` : `${ctx.notFollowed.length} decisions aren't followed`, tab: 'decisions', focus: ctx.notFollowed[0].id, needs: true })
  if (ctx.conflicts && !skip.has('decision_conflict'))
    notes.push({ text: `${plural(ctx.conflicts, 'decision')} conflict${ctx.conflicts === 1 ? 's' : ''} with earlier ones`, tab: 'decisions', needs: true })
  if (ctx.open && !skip.has('open_decisions'))
    notes.push({ text: ctx.openParts && ctx.openParts.questions + ctx.openParts.choices === ctx.open ? openWords(ctx.openParts)
      : `${plural(ctx.open, 'decision')} ${ctx.open === 1 ? 'is' : 'are'} open`, tab: 'decisions', needs: true })
  if (ctx.underneath?.database && (stage === 'discussion' || stage === 'in_review'))
    notes.push({ text: 'It changes the database', tab: 'behaviour' })
  if (ctx.underneath?.api && (stage === 'discussion' || stage === 'in_review'))
    notes.push({ text: 'It changes the API', tab: 'behaviour' })
  return notes
}

/**
 * The Next panel of a build change (design.md section 24): running, stopped, needs you or ready, with the sentence,
 * the notes and the buttons. `ended`: merged and cleaned up (the kept record, opened from Done · N). Open the PR now
 * (shared/prnow.ts) joins whatever the panel says: one line of what isn't done, settled by one click while it is
 * offered; "Opening the pull request" while it opens; and once it opened the PR, one quiet line while what was still
 * running goes on. A pull request that only waits its turn is not opening yet: the panel says what goes on, and the
 * pull request is one line of its list, with what it waits for and Cancel (shared/running.ts waitingRun). Its
 * sentences are made with the card's names (shared/display.ts withNames), on a board as on the card.
 */
export function nextView(s: TaskStatus, ctx: NextContext = {}, ended: string | null = null): NextView {
  return withNames(cardNames(s), () => nextViewOf(s, ctx, ended))
}

function nextViewOf(s: TaskStatus, ctx: NextContext = {}, ended: string | null = null): NextView {
  const v = openNextView(s, ctx, ended)
  return ctx.closed === 'closed' && !ended && !s.replan?.open ? closedView(v, 'Its pull request was closed without merging.', 'This change') : v
}

/**
 * The panel of a card whose PR was closed without merging (design.md section 23): nothing ends by itself, so it says so
 * and leads with Mark done. What it would lead with otherwise (Stop while Flow works on it, the comments to go through)
 * is the button beside it, with its sentence as the first note when it asks something of the person.
 */
function closedView<A, V extends { state: NextState; says: string; notes: NextNote[]; primary: A | { kind: 'clean'; label: string } | null; secondary: A | null }>(
  v: V, closed: string, card: string): V {
  const says = v.state === 'running' ? `${v.says} ${closed}` : `${closed} ${card} stays here until you mark it done.`
  const asked: NextNote[] = v.state === 'needs_you' || v.state === 'stopped' ? [{ text: stripEnd(v.says) }] : []
  return { ...v, says, notes: [...asked, ...v.notes], primary: { kind: 'clean', label: 'Mark done' }, secondary: v.state === 'running' ? v.secondary ?? v.primary : v.primary ?? v.secondary }
}

/** An open pull request whose title or description went up with private details replaced (design.md section 54)
 * says so, as a note: the person wrote or read a draft that named them. */
function withPrivate<V extends { notes: NextNote[] }>(v: V, s: TaskStatus): V {
  const text = s.pr?.url && s.pr.state !== 'merged' && s.pr.state !== 'closed' ? privateNote(s.pr.private) : null
  return text ? { ...v, notes: [...v.notes, { text }] } : v
}

function openNextView(s: TaskStatus, ctx: NextContext, ended: string | null): NextView {
  if (ended) return changeNextView(s, ctx, ended)
  const v = withPrivate(withLast(changeNextView(s, ctx, ended), s, ctx.plainError), s)
  const pr = runs(s).find((r) => r.command === 'pr')
  const prWaits = pr && waitingRun(s, pr)
  // Its row says what it waits for; from an engine that lists none, a note does.
  if (prWaits) return prWaits.entry ? v : { ...v, notes: [...v.notes, ...[prNowWaiting(s)].flatMap((text) => (text ? [{ text }] : []))] }
  if (pr) {
    // Its own progress when the engine writes it (0.4.1 on: commit, push, write the description, open it), with what
    // its agent is doing; an older engine's says only the sentence.
    // Beside a test pass it reports in `drafting` instead.
    const own = [toWorking(s.working), toWorking(s.drafting), progressOf(s, pr)].find((w) => w && (w.command === 'pr' || w.command === 'pr-now')) ?? null
    return { ...v, state: 'running', says: `Opening the pull request.${quietTail(s)}`, notes: [],
      primary: null, secondary: null, working: own, leads: entryOfRun(s, pr), fix: undefined }
  }
  if (openedEarly(s)) {
    const line = afterPrLine(s)
    if (!line) return v
    if (v.state === 'running')
      return { ...v, says: 'The pull request is open.', notes: [{ text: line }], primary: prLink(s), secondary: null, working: null }
    return { ...v, notes: [...v.notes, { text: line }] }
  }
  const line = prNowLine(s)
  return line ? { ...v, notes: [...v.notes, { text: line, act: { kind: 'action', label: PR_NOW_LABEL, action: 'pr-now' } }] } : v
}

function changeNextView(s: TaskStatus, ctx: NextContext, ended: string | null): NextView {
  const stage = actStage(s)
  const base = { notes: [] as NextNote[], primary: null as NextAct | null, secondary: null as NextAct | null, working: null as Working | null }
  if (ended) return { ...base, state: 'ready', says: ended }
  const state = nextState(s)
  const plain = ctx.plainError ?? ((t: string) => t)
  // The fix of a change the person decided after the build, and nothing else waiting to be made, is Flow's to make
  // (a decision made after the build starts it): a quiet note with Make it now, never what the card waits on
  // (Card.tsx blockingStop).
  const flowMakes = (n: NeedsYou) => n.code === 'fixes_pending' && onlyChangesPending(s, n)
  // A decision not followed is said from the record (ctx.notFollowed), with its evidence and its two ways on.
  const blocking = (s.needs_you ?? []).filter((n) => n.blocks !== false && !flowMakes(n) && !(n.code === 'decision_not_followed' && ctx.notFollowed?.length))

  if (state === 'running') {
    // Its work only waits for one of its machine's turns: that is what the card is at (design.md section 55).
    // What needs the person meanwhile is the sentence, as while work runs; the one that waits keeps its row under it.
    const turn = turnWait(s)
    if (turn) {
      const then = needsWhileUnderWay(s) ? changeNextView(besideRuns(s), ctx, ended) : null
      return then?.state === 'needs_you' ? then : { ...base, ...turnView(turn), state }
    }
    // The walkthrough being written is no reason to wait while something else is there to do (shared/autodoc.ts), and
    // no note: Behaviour's own quiet mark says it is updating.
    if (onlyDocRuns(s)) {
      const beside = changeNextView(besideDocRun(s), ctx, ended)
      if (beside.state === 'needs_you' || beside.primary) return beside
    }
    // `flow approve` goes on into the run in the same process, so its lock still says approve: once the run's own steps
    // show, it is building. A request still starting is named for what it starts; the progress there is the last run's.
    // Of several, the one at work is named, never one that waits its turn; while they all wait, what goes on beside
    // them (an edit in the chat, the fixes being made, the check of them) is.
    const first = runsInTurn(s)[0]
    const lead = first?.command
    const waits = first ? waitingRun(s, first) : null
    const beside = waits ? goesOnBeside(s) : null
    // A run on a change already in Discussion is a re-check, said so from its first progress event (asRework).
    const working = asRework(first ? progressOf(s, first) : toWorking(s.working), s.reached?.stage)
    const what = (lead === 'approve' && working?.command === 'run' ? 'run' : lead) ?? asked(s)[0]?.command ?? working?.command ?? ''
    const ran = beside ? beside.working : lead && !waits ? working : null
    // A run on a change already in Discussion is rework inside it, said as such ("Re-checking your edits"), never
    // "Building" (shownStage).
    const doing = beside ? beside.says : what === 'test' && shownStage(s) === 'discussion' ? 'Testing it again'
      : what === 'run' || what === 'next' ? runWords(ran) : commandWords(what)
    const going = ran && ran.state !== 'done' && ran.state !== 'failed' ? ran : null
    // The step and the time left are the progress line's, under the sentence (the engine's progress.json). Without
    // one (an older engine), the sentence names the step from the stages (QA fresh P14).
    const step = going || !lead || waits ? null : stepNow(s)
    // One that waits its turn has Cancel on its row, and what goes on beside it its own Stop, where it runs.
    const stop: NextAct | null = ctx.canStop && !waits?.entry ? { kind: 'stop', label: 'Stop' } : null
    const leads = beside ? beside.entry ?? undefined : waits ? waits.entry ?? undefined : first && entryOfRun(s, first)
    // What needs the person is the sentence whatever runs (design.md section 43, #84): the panel says it, with what
    // runs on the line under it.
    if (needsWhileUnderWay(s)) {
      const then = changeNextView(besideRuns(s), ctx, ended)
      if (then.state === 'needs_you') return { ...then, working: going, secondary: then.secondary ?? stop }
      return { ...base, state, working: going, leads, says: `${doing}${step ? `: ${step}` : ''}.`, notes: then.notes.filter((n) => n.needs), secondary: stop }
    }
    return { ...base, state, working: going, leads, says: `${doing}${step ? `: ${step}` : ''}.${quietTail(s)}`, secondary: stop,
      notes: ['run', 'next', 'approve'].includes(what) ? [...firstNote(s), ...choseNote(ctx)] : [] }
  }

  if (state === 'stopped') {
    const st = stoppedOf(s)
    const what = commandWords(st?.command ?? 'run')
    // A sign-in that ended (signins.ts): Sign in again, here; Carry on runs the same step again once it holds.
    if (st?.why === 'signin_expired') {
      const carry: NextAct | null = st.action ? { kind: 'action', label: 'Carry on', action: st.action as 'run' } : null
      // Said once: the card it stopped first carries the stop; another it stopped only waits on it, with Carry on.
      if (st.first) return { ...base, state, says: stopOnceText(st.tool, ctx.elsewhere ?? null, st.error, st.first, 0), primary: carry, secondary: null }
      const signin: NextAct | null = !ctx.elsewhere && st.tool ? { kind: 'signin', label: 'Sign in again', tool: st.tool } : null
      return { ...base, state, says: stopOnceText(st.tool, ctx.elsewhere ?? null, st.error, null, st.others), primary: signin ?? carry, secondary: signin ? carry : null,
        ...fixStopped(st, carry) }
    }
    const refused = st?.model ? refusedModelStop(st.model, what, st.action) : null
    const says = refused ? refused.says
      : st?.why === 'failed' && st.error && errorLine(plain(st.error)) ? `${what} stopped: ${errorLine(plain(st.error))}.` : `${what} stopped before finishing.`
    // While the plan is being changed, a stop is a line in its banner, which keeps Done changing and Cancel.
    if (s.replan?.open) return { ...base, ...changingView(s, says) }
    const retry: NextAct | null = st?.action ? { kind: 'action', label: 'Try again', action: st.action as 'run' } : null
    // The tool refused the role's model: one click moves the role to the family's current one and starts it again.
    if (refused) return { ...base, state, says, primary: refused.act, secondary: retry }
    return { ...base, state, says, primary: retry,
      secondary: st?.why === 'failed' ? { kind: 'tab', label: 'Ask Flow', tab: 'conversation', message: `${what} stopped${errorLine(plain(st.error ?? '')) ? `: ${errorLine(plain(st.error ?? ''))}` : ''}. What went wrong, and what should we do?` } : null,
      ...fixStopped(st, retry) }
  }

  // The approved plan reopened (design.md section 25): the page's banner, on every tab, until Done changing or Cancel.
  // The old build's stops (a test step, a finding) wait until then: they may not hold for the new plan.
  if (s.replan?.open) return { ...base, ...changingView(s) }

  const skip = new Set(blocking.map((n) => n.code))
  // A step stop, blocking or not, already says what the person has to try (its sentence or its own note).
  if ((s.needs_you ?? []).some((n) => n.code === 'test_needs_you')) skip.add('test_needs_you')
  // A stop that does not hold the card (no way to run it yet, a merge not checked) is a note, settled by its button.
  const quiet = (s.needs_you ?? []).filter((n) => n.blocks === false || flowMakes(n)).flatMap((n): NextNote[] => {
    const x = stopSays(n.code, s, ctx)
    // A change after the build is settled one of two ways, both on the note (Make the code match or Undo my edit;
    // Start a new card or Make it here anyway).
    const second = x?.second && (n.code === 'change_of_direction' || (n.code === 'plan_changed' && n.action === 'change-match')) ? { second: x.second } : {}
    // A change Flow makes by itself needs nothing of the person: its note only offers to make it now.
    return x ? [{ text: stripEnd(x.says), needs: !flowMakes(n), ...(x.act ? { act: x.act } : {}), ...second }] : []
  })
  // Only Flow's own changes wait to be made: the engine's "make the fixes" step is not the person's either.
  const flowsOnly = (s.needs_you ?? []).some(flowMakes) && !blocking.some((n) => n.code === 'fixes_pending')
  const notes = [...quiet, ...notesOf(stage, ctx, skip)]
  // The reviews are current and only the end-to-end pass is owed (shared/owes.ts): running the tests is offered, in
  // one line, unless a stop already offers it (the app didn't start: Try again).
  const owed = stage === 'discussion' || stage === 'in_review' ? testsOnlyNote(s) : null
  if (owed && !(s.needs_you ?? []).some((n) => n.code === 'app_not_started')) notes.push(owed)

  // Comments on the person's own pull request come first in review: they are what the reviewers are waiting on.
  if (stage === 'in_review' && ctx.comments) {
    return { ...base, state: 'needs_you', notes, says: `${plural(ctx.comments, 'review comment')} ${ctx.comments === 1 ? 'waits' : 'wait'} on you.`,
      primary: { kind: 'tab', label: ctx.comments === 1 ? 'Go to it' : 'Go through them', tab: 'decisions' }, secondary: prLink(s) }
  }

  if (state === 'needs_you' && blocking.length) {
    const said = blocking.map((n) => [n.code, stopSays(n.code, s, ctx)] as const).find(([, x]) => x)
    const first = said?.[1] ?? null
    const more = blocking.length - 1
    // Flow setting up every blocked test by itself, and nothing else holding the card: it is working, not waiting.
    return { ...base, state: first?.working && more === 0 ? 'running' : state, notes: more > 0 ? [{ text: `${plural(more, 'other thing')} also need${more === 1 ? 's' : ''} you`, tab: 'decisions', needs: true }, ...notes] : notes,
      says: first?.says ?? 'Flow needs you before it can go on.', primary: first?.act ?? null, secondary: first?.second ?? null,
      ...fixStop(blocking.find((n) => n.code === said?.[0]), first?.act) }
  }
  if (ctx.notFollowed?.length && stage !== 'planning') {
    const d = ctx.notFollowed
    const rest = notes.filter((x) => x.tab !== 'decisions' || !x.text.includes('followed'))
    // The first one, settled from here in one click; the evidence it rests on opens at the decision.
    const seen: NextNote[] = d[0].instead ? [{ text: `Seen instead: ${stripEnd(d[0].instead)}`, tab: 'decisions', focus: d[0].id }] : []
    const more: NextNote[] = d.length > 1 ? [{ text: `${plural(d.length - 1, 'other decision')} not followed`, tab: 'decisions', needs: true }] : []
    return { ...base, state: 'needs_you', notes: [...seen, ...more, ...rest],
      says: `What was built doesn't follow a decision: ${stripEnd(d[0].title)}.`,
      primary: { kind: 'follow', label: 'Fix the code', decision: d[0].id },
      secondary: { kind: 'change', label: 'Change the decision', decision: d[0].id } }
  }

  const action = (s.next as EngineNext | undefined)?.action ?? ''
  switch (stage) {
    case 'planning': {
      const plan = s.plan
      if (!plan?.exists) return { ...base, state: 'needs_you', notes, says: 'Tell Flow about the change. It asks what it needs, then writes the plan.', primary: { kind: 'tab', label: 'Open the chat', tab: 'conversation' } }
      // One button for the whole step (design.md section 56): Flow has the plan reviewed and goes on to the build, and
      // stops only on what the person has to settle. Nothing asks them to read the plan or to approve it; the plan
      // is one click away in the card's header.
      const build: NextAct = { kind: 'action', label: 'Build', action: 'approve' }
      const approve = plan.review?.verdict === 'approve' || (plan.ready && !plan.plan_review_enabled)
      if (plan.valid && approve) return { ...base, state: 'needs_you', notes, says: 'The plan is ready to build.', primary: build }
      // The review stands only on findings the person kept, each with its reason: that is answered (shared/planreview.ts).
      if (plan.valid && plan.review?.verdict === 'revise' && plan.review.answered)
        return { ...base, state: 'needs_you', notes, says: 'You kept the plan on what the plan review still raises. It is ready to build.', primary: build }
      const unanswered = plan.unanswered ?? (plan.open_decisions ?? []).filter((d) => !d.answer).map((d) => d.id)
      // The plan changed after the plan review asked for changes (in the chat, or Flow revised it and the review after
      // did not finish): the rest answered on their rows, then Build has it reviewed again.
      const walk = !unanswered.length ? planReviewWalk(plan) : null
      if (walk?.state === 'going')
        return { ...base, state: 'needs_you', notes, says: `${walk.settled} of ${plural(walk.findings.length, 'finding')} from the plan review answered.`,
          primary: walk.needed[0] ? { kind: 'tab', label: 'Answer the rest', tab: 'decisions', focus: planFindingKey(walk.needed[0]) } : { kind: 'tab', label: 'Answer the rest', tab: 'decisions' },
          secondary: build }
      if (walk?.state === 'settled') {
        const why = planReviewSection(plan)?.phase === 'revised' ? "Flow revised the plan with your answers, but the plan review didn't finish." : 'Every finding from the plan review is answered.'
        return { ...base, state: 'needs_you', notes, says: `${why} Flow has the plan reviewed again, then builds it.`, primary: build }
      }
      if (plan.valid && (plan.ready || !unanswered.length)) return { ...base, state: 'needs_you', notes, says: 'Every question is answered. Flow has the plan reviewed, then builds it.', primary: build }
      return { ...base, state: 'needs_you', notes, says: 'Flow is writing the plan with you. Answer in the chat.', primary: { kind: 'tab', label: 'Open the chat', tab: 'conversation' } }
    }
    case 'building':
      if (action === 'merge-check') return { ...base, state: 'ready', notes, says: "A merge from the base branch isn't checked yet.", primary: { kind: 'action', label: 'Check the merge', action: 'merge-check' } }
      // On a change in Discussion, what is left to build is a check inside Discussion, never a build: the code changed
      // after Flow tested it (edits made while discussing it), or Flow never built or tested it (its code came with
      // the branch, and the discussion settled the plan).
      if (shownStage(s) === 'discussion') {
        const never = (s.stages ?? []).some((x) => x.name === 'implement' && x.status === 'pending')
        return { ...base, state: 'ready', notes, says: never ? "Flow hasn't reviewed or tested this code yet. It checks it before the pull request."
          : 'The code changed after Flow tested it. Flow re-checks the changes before the pull request.', primary: { kind: 'action', label: never ? 'Check it' : 'Re-check it', action: 'run' } }
      }
      if (s.phase === 'approved') return { ...base, state: 'ready', notes, says: 'Flow builds, reviews and tests it next.', primary: { kind: 'action', label: 'Build', action: 'run' } }
      return { ...base, state: 'ready', notes, says: "The build hasn't finished.", primary: { kind: 'action', label: 'Resume', action: 'run' } }
    case 'discussion': {
      const prove: NextAct | null = ctx.canProve && ctx.unproven?.length ? { kind: 'prove', label: 'Prove it', behaviour: ctx.unproven[0].id } : null
      // What is not read yet: a quiet line last, never before the PR (design.md section 28).
      notes.push(...readNote(ctx.unread))
      if (action === 'pr')
        return { ...base, state: 'ready', notes, says: 'Final checks passed. It is ready for its pull request.', primary: { kind: 'action', label: 'Open the pull request', action: 'pr' }, secondary: prove }
      if (action === 'discuss' && !flowsOnly)
        return { ...base, state: 'needs_you', notes, says: 'Fixes you decided on are waiting to be made.', primary: { kind: 'tab', label: 'Make them in the chat', tab: 'conversation' } }
      // The code moved on since the last full test pass: nothing reruns it by itself (design.md section 18), and
      // finishing does, so the panel says so rather than "tested".
      const stale = s.test?.full?.fresh === false
      return { ...base, state: 'ready', notes, says: stale
        ? 'The code changed after the last test pass. Opening the pull request tests it again first.'
        : 'Built and tested by Flow. Try it, ask about it, then open the pull request.',
        primary: { kind: 'action', label: 'Open the pull request', action: 'finish' }, secondary: prove }
    }
    case 'in_review': {
      if (ctx.closed === 'merged') return { ...base, state: 'ready', notes, says: 'Merged on GitHub. Mark it done to remove its worktree and test files; the record stays.', primary: { kind: 'clean', label: 'Mark done' } }
      if (ctx.merge?.ready) return { ...base, state: 'ready', notes, says: 'Approved, checks pass, no conflicts.', primary: { kind: 'merge', label: 'Merge' }, secondary: prLink(s) }
      const why = ctx.merge?.why ? ` ${stripEnd(ctx.merge.why)}.` : ''
      // Conflicts with its base branch hold the merge up: Flow resolves them here, in one click (design.md section 36).
      if (baseLine(toBase(s.base))?.state === 'conflicts')
        return { ...base, state: 'ready', notes, says: `The pull request is open.${why || ' It has conflicts with its base branch.'}`,
          primary: { kind: 'action', label: 'Resolve the conflicts', action: 'update-base' }, secondary: prLink(s) }
      return { ...base, state: 'ready', notes, says: `The pull request is open.${why}`, primary: prLink(s) }
    }
  }
}

// What each stage is doing, as the Next panel names it while it runs.
const STEP_DOING: Record<string, string> = {
  plan: 'writing the plan', 'plan-review': 'reviewing the plan', implement: 'writing the code', gate: 'checking it is as simple as it can be',
  autofix: 'fixing what the reviews found', test: 'trying it end to end', finish: 'running the final checks', pr: 'opening the pull request'
}

/** The step a running command is on, from the stages: the one running, else the first not done yet. */
function stepNow(s: TaskStatus): string | null {
  const stages = s.stages ?? []
  const st = stages.find((x) => x.status === 'running') ?? stages.find((x) => x.status === 'pending' && !x.skipped)
  if (!st) return null
  return /^review-/.test(st.name) ? 'reviewing it' : STEP_DOING[st.name] ?? null
}

/** The PR on GitHub, as a button. */
function prLink(s: TaskStatus): NextAct | null {
  const url = s.pr?.url
  return url ? { kind: 'link', label: 'Open the pull request', url } : null
}

// ------------------------------------------------------------------------------------------------ reviews

/** A review's Next panel buttons: its own actions and tabs (shared/review.ts), its tests again, Stop, and its end. */
export type ReviewAct = Exclude<ReviewPrimary, { kind: 'wait' }> | { kind: 'action'; label: string; action: 'test' } | SwitchModelAct
  | { kind: 'stop'; label: string } | { kind: 'merge'; label: string } | { kind: 'clean'; label: string } | { kind: 'step'; label: string } | { kind: 'read'; label: string }
  | { kind: 'details'; label: string } | { kind: 'tests'; label: string } | LineAct

export interface ReviewNextView {
  state: NextState
  says: string
  notes: NextNote[]
  primary: ReviewAct | null
  secondary: ReviewAct | null
  working: Working | null
  /** The entry the sentence names, as on a change's panel. */
  leads?: string
  /** Fix it with Flow, as on a change's panel. */
  fix?: FixWithFlow<ReviewAct>
  /** Its work only waits for one of its machine's turns, as on a change's panel. */
  turn?: TurnWait
}

/**
 * A review page's Next panel (design.md section 24), in the same four states as a change's: what Flow is doing, the
 * one thing the person does next on the pull request, or what it waits for. It never posts: each comment and reply
 * goes up from its own Post on Comments, so the panel says what is left to look at and leads there. `merge` and
 * `closed` are the review's end, when the person can merge it, GitHub merged it, or it was closed without merging.
 * Its sentences are made with the card's names (shared/display.ts withNames).
 */
export function reviewNextView(s: TaskStatus, v: ReviewView, ctx: ReviewNextContext = {}, ended: string | null = null): ReviewNextView {
  return withNames(cardNames(s), () => reviewNextViewOf(s, v, ctx, ended))
}

function reviewNextViewOf(s: TaskStatus, v: ReviewView, ctx: ReviewNextContext = {}, ended: string | null = null): ReviewNextView {
  const view = reviewStepView(s, v, ctx, ended)
  if (ended) return view
  const last = withLast(view, s, ctx.plainError)
  return ctx.closed === 'closed' ? closedView(last, 'The pull request was closed without merging.', 'This review') : last
}
type ReviewNextContext = NonNullable<Parameters<typeof reviewStepView>[2]>

function reviewStepView(s: TaskStatus, v: ReviewView, ctx: {
  canStop?: boolean
  plainError?: (t: string) => string
  merge?: { ready: boolean; canMerge?: boolean } | null
  closed?: 'merged' | 'closed' | null
  /** How far the reading is, for the quiet progress note ("12 of 30 read · Next unread"). */
  read?: { read: number; total: number } | null
  /** The Findings tab's tally (shared/findings.ts): what is left to decide, and what your review holds so far. */
  findings?: Tally | null
} = {}, ended: string | null = null): ReviewNextView {
  const working = toWorking(s.working)
  const base = { notes: [] as NextNote[], primary: null as ReviewAct | null, secondary: null as ReviewAct | null, working: null as Working | null }
  if (ended) return { ...base, state: 'ready', says: ended }
  // Drafting the comments is running from the moment it is asked for (shared/review.ts drafting), as Flow asks for it
  // the moment the drafts are due: before its command holds the card, it is starting, never "didn't finish".
  const draftingNow = drafting(s, v)
  const state = draftingNow ? 'running' : nextState(s)
  const plain = ctx.plainError ?? ((t: string) => t)
  const p = reviewPrimary(s, v)
  const primary: ReviewAct | null = p.kind === 'wait' ? null : p
  const author = v.pr?.author ?? 'the author'

  if (state === 'running') {
    // Its review only waits for one of its machine's turns, as a change's build does (design.md section 55).
    const turn = draftingNow ? null : turnWait(s)
    if (turn) {
      const then = needsWhileUnderWay(s) ? reviewStepView(besideRuns(s), v, ctx, ended) : null
      return then?.state === 'needs_you' ? then : { ...base, ...turnView(turn), state }
    }
    // Drafting the comments beside a test pass: the test pass is what runs, with the drafting said beside it. A request
    // still starting is named for what it starts; the progress there is the last run's.
    // What only waits its turn is named last, as on a change's panel, and shows no step (shared/running.ts).
    const inTurn = runsInTurn(s)
    const going = [...inTurn.filter((r) => !waitingRun(s, r)), ...asked(s)].map((r) => r.command)
    const what = going.find((c) => c !== 'comments') ?? going[0] ?? inTurn[0]?.command ?? (draftingNow ? 'comments' : working?.command ?? 'review')
    const first = inTurn.find((r) => r.command === what) ?? inTurn[0]
    const waits = first ? waitingRun(s, first) : null
    const beside = waits ? goesOnBeside(s) : null
    const besides = what !== 'comments' && draftingNow ? ', and drafting your comments' : ''
    // A test pass after the author's new commits (a follow-up's, or a review run again) says how much it reruns and how
    // far it is: "Retesting 10 of 59 scenarios the new commits could affect, 4 done".
    const ran = beside ? beside.working : first && !waits ? progressOf(s, first) : null
    const retest = ran?.phase === 'test' && ran.state !== 'done' && what !== 'comments' ? retestWords(ran.detail, 'the new commits') : null
    const doing = (retest ?? beside?.says ?? (what === 'followup' ? 'Checking the new commits' : what === 'comments' ? 'Drafting your comments' : commandWords(what))) + besides
    const stop: ReviewAct | null = ctx.canStop && what !== 'followup' && !waits?.entry ? { kind: 'stop', label: 'Stop' } : null
    const leads = beside ? beside.entry ?? undefined : waits ? waits.entry ?? undefined : first && entryOfRun(s, first)
    const shown = ran && ran.state !== 'done' && ran.state !== 'failed' ? ran : null
    // The comments are text only: drafted and posted while a test pass runs. The drafts to look at, or Draft again,
    // stay the next thing to do.
    if ((primary?.kind === 'action' && primary.action === 'draft') || (v.stage === 'comments' && primary?.kind === 'tab')) {
      const n = v.drafts.filter((d) => !d.posted).length
      const then = primary.kind === 'tab' ? `${plural(n, 'drafted comment')} to look at.` : "Flow didn't finish drafting your comments."
      return { ...base, state, working: shown, leads, says: `${doing}. ${then}`, primary, secondary: stop }
    }
    // What needs the person is the sentence whatever runs (as on a change's panel).
    if (needsWhileUnderWay(s)) {
      const then = reviewStepView(besideRuns(s), v, ctx, ended)
      if (then.state === 'needs_you') return { ...then, working: shown, secondary: then.secondary ?? stop }
      return { ...base, state, working: shown, leads, says: `${doing}.`, notes: then.notes.filter((n) => n.needs), secondary: stop }
    }
    return { ...base, state, working: shown, leads, says: `${doing}.${quietTail(s)}`, secondary: stop }
  }
  if (state === 'stopped') {
    const st = stoppedOf(s)
    const what = commandWords(st?.command ?? 'review')
    const says = st?.why === 'signin_expired' ? stopOnceText(st.tool, null, st.error, st.first, st.others)
      : st?.why === 'failed' && st.error && errorLine(plain(st.error)) ? `${what} stopped: ${errorLine(plain(st.error))}.` : `${what} stopped before finishing.`
    const again = st?.action && ['review', 'followup', 'draft', 'post'].includes(st.action) ? st.action as 'review' : 'review'
    const retry: ReviewAct = { kind: 'action', label: 'Try again', action: again }
    if (st?.model) {
      const refused = refusedModelStop(st.model, what, again)
      return { ...base, state, says: refused.says, primary: refused.act, secondary: retry }
    }
    return { ...base, state, says, primary: retry, ...fixStopped(st, retry) }
  }
  if (ctx.closed === 'merged') return { ...base, state: 'ready', says: 'Merged on GitHub. Mark it done to remove its worktree and test files; the record stays.', primary: { kind: 'clean', label: 'Mark done' } }

  // The review's stops (bin/flow review_status): one that holds it is the sentence; one that does not is a note. No way
  // to run the app is the page's own line in the panel, with Set up and Not needed.
  const stops = (s.needs_you ?? []).filter((n) => n.code !== 'no_stack')
  // What the running app does against what the change sets out to do is something to read, never what holds a review:
  // a note to Behaviour (the review's `read` tab), as is a case you added that fails, which opens the finding it shows
  // (`scenario:<id>`).
  const quiet = stops.filter((n) => n.blocks === false || n.code === 'decision_not_followed')
  const notesOf = (list: typeof stops) => list.flatMap((n): NextNote[] => {
    const x = reviewStopSays(n, s)
    const failed = n.code === 'added_test_failed' ? n.scenarios?.[0] : undefined
    return x ? [{ text: stripEnd(x.says), tab: x.act?.kind === 'tab' ? x.act.tab as TabId : 'behaviour', needs: true, ...(failed ? { focus: `scenario:${failed}` } : {}) }] : []
  })
  const notes = notesOf(quiet)
  const holding = stops.find((n) => n.blocks !== false && n.code !== 'decision_not_followed')
  if (holding) {
    const x = reviewStopSays(holding, s)
    return { ...base, state: x?.working && stops.filter((n) => n.blocks !== false && n.code !== 'decision_not_followed').length === 1 ? 'running' : 'needs_you', notes, says: x?.says ?? 'Flow needs you before it can go on.', primary: x?.act ?? null, secondary: x?.second ?? null,
      ...fixStop(holding, x?.act) }
  }
  const stage = reviewStageView(v, primary, author, ctx.merge, ctx.findings ?? null)
  const out = reviewsOwedView(s, v, stage) ?? stage
  // The findings are what you post; reading is the person's own tool, never a step before posting (design.md section
  // 28): how far it is stays a quiet line with the way to the next unread.
  const r = ctx.read
  const reading: NextNote[] = ['ready_to_read', 'triage', 'comments'].includes(v.stage) && r && r.total > 0 && r.read < r.total
    ? [{ text: progressRead(r), act: { kind: 'read', label: 'Next unread' } }] : []
  // The panel offers what the card owes (shared/owes.ts): with the reviews current and only the end-to-end pass owed,
  // running the tests is the way on, said first. Before your review is up it is the button, with what was the way on
  // beside it; after, a line of its own. The stop that says the same (the app didn't start) is not said twice.
  const owed = testsOnly(s)
  if (!owed) return { ...base, ...out, notes: [...reading, ...notes] }
  const rest = notesOf(quiet.filter((n) => n.code !== 'app_not_started'))
  if (!['reviewing', 'ready_to_read', 'triage'].includes(v.stage))
    return { ...base, ...out, notes: [...reading, { text: stripEnd(owed.says), act: owed.act }, ...rest] }
  return { ...base, state: 'needs_you', says: [owed.says, v.stage === 'reviewing' ? '' : out.says].filter(Boolean).join(' '),
    primary: owed.act as ReviewAct, secondary: out.primary ?? null, notes: [...reading, ...rest] }
}

/** Whether the panel already offers running the tests (its button, or a line's): the last full retest's own row
 * (components/record/Retest.tsx FullRetest) steps aside then, so it is offered once. */
export const offersTests = (v: { primary?: { kind: string } | null; notes?: NextNote[] }): boolean =>
  v.primary?.kind === 'tests' || (v.notes ?? []).some((n) => n.act?.kind === 'tests')

const progressRead = (r: { read: number; total: number }) => `${r.read} of ${r.total} read`

/** "Your review so far: 3 comments · 2 dropped · 6 to go", or "6 findings to go through" before anything is decided. */
function findingsSays(t: Tally): string {
  return tallyLine(t) ? `${tallyLine(t)}.` : `${plural(t.left, 'finding')} to go through.`
}

/** What waits on Comments once your review is up: "3 drafted replies and 1 new comment", or '' with nothing. */
function waitingWords(v: ReviewView, list = reviewConversations(v)): string {
  const replies = list.filter((x) => x.draft).length
  const comments = v.drafts.filter((d) => !d.posted).length
  return [replies && plural(replies, 'drafted reply', 'drafted replies'), comments && plural(comments, 'new comment')].filter(Boolean).join(' and ')
}

/** A review's stop: its sentence and the button that settles it. */
/** A stop's line on a review, always a whole sentence: it shows alone and is joined after what is owed first. */
function reviewStopSays(n: NonNullable<TaskStatus['needs_you']>[number], s: TaskStatus): ReturnType<typeof reviewStopWords> {
  const x = reviewStopWords(n, s)
  return x.says && !/[.!?…]$/.test(x.says.trim()) ? { ...x, says: stripEnd(x.says) + '.' } : x
}

function reviewStopWords(n: NonNullable<TaskStatus['needs_you']>[number], s: TaskStatus): { says: string; act: ReviewAct | null; second?: ReviewAct | null; working?: boolean } {
  const many = n.items?.length ?? 1
  switch (n.code) {
    case 'review_failed':
      // Which reviews, and why; Try again is `flow review`, which reruns only the reviews that are not current.
      return { says: failedSays(failedReviews(n)), act: failedSwitch(failedReviews(n), 'review') ?? { kind: 'action', label: 'Try again', action: 'review' }, second: SHOW_DETAILS }
    case 'test_needs_you': {
      const x = stepStopSays(s, n.scenarios, many)
      return { ...x, act: { kind: 'step', label: x.working ? 'See how it goes' : 'See what it needs' } }
    }
    case 'app_not_started':
      return { says: n.cause ? `It didn't start for the tests (${stripEnd(n.cause)}), so only the code was reviewed.` : "It didn't start for the tests, so only the code was reviewed.", act: { kind: 'action', label: 'Try again', action: 'test' } }
    case 'untrusted_author':
      // Someone else's PR whose author Flow does not trust: the reason, leading to Behaviour, where Run their code is.
      return { says: n.title, act: { kind: 'tab', label: 'See why', tab: 'read' } }
    case 'added_test_failed':
      return { says: many === 1 ? 'A case you added fails' : `${many} cases you added fail`, act: { kind: 'tab', label: 'See the finding', tab: 'decisions' } }
    case 'decision_not_followed':
      return { says: many === 1 ? "One thing the change sets out to do doesn't hold in the running app" : `${many} things the change sets out to do don't hold in the running app`,
        act: { kind: 'tab', label: 'See which', tab: 'read' } }
    default:
      return { says: stripEnd((n as { label?: string }).label || n.title) + '.', act: null }
  }
}

type ReviewStageView = Pick<ReviewNextView, 'state' | 'says' | 'primary'> & { secondary?: ReviewAct | null }

/**
 * The panel offers what the card owes (shared/owes.ts), for the reviews: null when they are current, once your review
 * is up (the author's commits are then a follow-up round's), and from an engine with no account.
 *  - Each finished, on code that changed since: said as that, never "didn't finish", with Review again. What they
 *    confirmed stays listed and decidable (design.md section 32), so past the Review step the step's own sentence and
 *    button stay beside it.
 *  - One never finished for this code: at the Review step that is the sentence. After a stop the person chose it is
 *    the ordinary next step, with no word of failure (the quiet line under it says what became of the attempt and
 *    what starting again keeps, withLast). Past that step it is said only where the step would otherwise say the
 *    review is done; a review that failed has its own stop.
 */
function reviewsOwedView(s: TaskStatus, v: ReviewView, at: ReviewStageView): ReviewStageView | null {
  const why = reviewsOwed(s)
  const posted = v.posted.length > 0 || v.drafts.some((d) => d.posted)
  if (!why || posted || !['reviewing', 'ready_to_read', 'triage', 'comments'].includes(v.stage)) return null
  const again: ReviewAct = { kind: 'action', label: REVIEW_AGAIN, action: 'review' }
  if (why === 'older') {
    const says = "The code changed since Flow's review, so the review is of older code."
    return at.primary && v.stage !== 'reviewing' ? { state: 'needs_you', says: `${says} ${at.says}`, primary: again, secondary: at.primary } : { state: 'needs_you', says, primary: again }
  }
  if (v.stage !== 'reviewing' && (at.primary || v.stage === 'comments')) return null
  const l = toLast((s.next as EngineNext | undefined)?.last)
  return { state: 'needs_you', says: l?.why === 'you' && l.command === 'review' ? "Flow's review isn't finished yet." : "Flow's review didn't finish.", primary: again }
}

/** A review's sentence and buttons at its step, once nothing holds it. */
function reviewStageView(v: ReviewView, primary: ReviewAct | null, author: string, merge?: { ready: boolean; canMerge?: boolean } | null,
  found: Tally | null = null): ReviewStageView {
  // Go through findings opens the Findings tab at the first one not decided (ReviewCard).
  const through: ReviewAct = { kind: 'tab', label: 'Go through findings', tab: 'decisions' }
  // Once your review is up, what came after it (a case you added that fails, a round's own findings) is new to decide.
  const posted = v.posted.length > 0 || v.drafts.some((d) => d.posted)
  const news = found ? found.left : newToDecide(v).length
  const them: ReviewAct = { kind: 'tab', label: 'Go through them', tab: 'decisions' }
  const sincePosted = `${news === 1 ? '1 new finding' : `${news} new findings`} since you posted.`
  switch (v.stage) {
    case 'reviewing':
      // What an engine with no account of what the card owes leaves to say (reviewsOwedView says it otherwise).
      return { state: 'needs_you', says: "Flow's review didn't finish.", primary }
    case 'ready_to_read':
    case 'triage': {
      if (posted && news > 0) return { state: 'needs_you', says: sincePosted, primary: them }
      // The Findings tab's own count when the page has it (one row per problem); flow's count of findings otherwise.
      const counts = triageCounts(v)
      const left = found ? found.left : counts.total - counts.decided
      if (left > 0) return { state: 'needs_you', says: found ? findingsSays(found) : `${plural(left, 'finding')} to go through.`, primary: through }
      if (!triageLeft(v).findings && !found?.total) return { state: 'needs_you', says: "Flow's review is ready. It found nothing to raise.", primary: null }
      return { state: 'needs_you', says: found && tallyLine(found) ? `${tallyLine(found)}.` : 'Every finding is decided.', primary: null }
    }
    case 'comments': {
      if (draftsDueKey(v)) return { state: 'needs_you', says: "Flow didn't finish drafting your comments.", primary }
      const unposted = v.drafts.filter((d) => !d.posted)
      // What is left to look at: the drafted comments, each posted from its own Post on Comments. Once some are up,
      // the rest are more of them.
      if (primary) return { state: 'needs_you', says: `${plural(unposted.length, posted ? 'more drafted comment' : 'drafted comment')} to look at.`, primary }
      return { state: 'needs_you', says: 'Nothing to post.', primary: { kind: 'tab', label: 'Open comments', tab: 'comments' } }
    }
    case 'waiting_on_author': {
      // Never "waiting" over something new to decide (an older engine's phase).
      if (news > 0) return { state: 'needs_you', says: sincePosted, primary: them }
      const url = v.pr?.url
      if (merge?.ready && merge.canMerge) return { state: 'ready', says: 'Approved, checks pass, no conflicts.', primary: { kind: 'merge', label: 'Merge' }, secondary: url ? { kind: 'link', label: 'Open the pull request', url } : null }
      return { state: 'ready', says: `Waiting on ${author}. Flow says when they push or reply.`, primary: url ? { kind: 'link', label: 'Open the pull request', url } : null }
    }
    case 'round': {
      // The author pushed. Flow reviews what changed by itself once the push has settled (design.md section 18):
      // nothing asked of the person, and what Flow will do later is not said (section 30); doing it now stays a quiet
      // second button. Your drafted comments and replies are never held by the push (section 31): with some to look
      // at, the panel says so beside the push, and Read them leads there.
      if (v.followup.author_pushed) {
        const waiting = waitingWords(v)
        const read: ReviewAct = { kind: 'tab', label: 'Read them', tab: 'comments' }
        const round: ReviewAct = { kind: 'action', label: 'Review what changed', action: 'followup' }
        if (primary?.kind === 'action' && primary.action === 'draft')
          return { state: 'needs_you', says: `${sinceLine(v)} Flow didn't finish drafting your comments.`, primary, secondary: round }
        const says = waiting ? `${sinceLine(v)} ${waiting} to look at.` : sinceLine(v)
        if (autoReviewSoon(v.followup)) return waiting ? { state: 'needs_you', says, primary: read, secondary: primary }
          : { state: 'ready', says, primary: null, secondary: primary }
        return { state: 'needs_you', says, primary, secondary: waiting ? read : null }
      }
      const list = reviewConversations(v)
      const c = stateCounts(list)
      const read = [c.fixed && `${c.fixed} fixed`, c.answered && `${c.answered} answered`, c.open && `${c.open} still open`, c.new && `${c.new} new`].filter(Boolean).join(', ')
      // What is left to look at: the round's new findings first (on Findings), then the drafted replies and new
      // comments on Comments, each posted from its own Post.
      const found = news ? (news === 1 ? '1 new finding' : `${news} new findings`) : ''
      const drafts = waitingWords(v, list)
      const then = found ? `${found} to go through${drafts ? `, then ${drafts} to look at` : ''}.` : drafts ? `${drafts} to look at.` : 'Nothing left to look at.'
      const conversation: ReviewAct = { kind: 'tab', label: 'Read them', tab: 'comments' }
      return { state: 'needs_you', says: `Round ${currentRound(v)} is read${read ? `: ${read}` : ''}. ${then}`,
        primary: found ? them : primary, secondary: found && drafts ? conversation : null }
    }
  }
  return { state: 'needs_you', says: '', primary }
}
