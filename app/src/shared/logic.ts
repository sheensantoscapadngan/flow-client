// Pure logic shared by the main process and the renderer: how a task's engine state becomes one
// primary button, a stage strip, an activity feed, a decisions list, and a rendered conversation. No I/O here, so
// it is unit tested directly (tests/unit).
import { ticketRef } from './tickets'
import { cardTitle, noTicks } from './display'
import type {
  Decision,
  FlowEvent,
  Phase,
  RunView,
  StageInfo,
  TaskStatus,
  TaskSummary
} from './types'
import { toCardRepos } from './multi'
import { isDone, toDone } from './done'
import { prRef, reviewProgress, reviewView } from './review'
import { runs } from './running'
import { commandWords, stepLabel, toWorking } from './progress'
import { cardRecord, recordNeeds } from './record'
import { testedLine } from './tests'
import { boardStops, settingUp } from './unblock'
export { runs }

// ------------------------------------------------------------------------------------------------ board

// A change's column and its page's step are its stage: shared/stages.ts.

export const PHASE_LABEL: Record<Phase, string> = {
  planning: 'Planning',
  approved: 'Approved',
  building: 'Building',
  needs_you: 'Needs you',
  ready_to_test: 'Ready to test',
  discussing: 'Discussing',
  finishing: 'Finishing',
  finished: 'Finished',
  reviewing: 'Reviewing',
  triage: 'Findings',
  ready_to_read: 'Ready to read',
  comments: 'Comments',
  waiting_on_author: 'Waiting on author',
  round: 'New round'
}

// ------------------------------------------------------------------------------------------------ stages

export interface StageGroup {
  id: string
  label: string
  status: 'pending' | 'running' | 'done' | 'attention' | 'stale' | 'skipped'
  detail: string
}

const REVIEW = /^review-/

function groupStatus(stages: StageInfo[]): StageGroup['status'] {
  if (!stages.length) return 'pending'
  const s = stages.map((x) => x.status)
  if (s.some((x) => ['failed', 'blocked', 'revise'].includes(x))) return 'attention'
  if (s.some((x) => x === 'running' || x === 'incomplete')) return 'running'
  if (s.some((x) => x === 'stale')) return 'stale'
  if (s.every((x) => x === 'done')) return stages.every((x) => x.skipped) ? 'skipped' : 'done'
  if (s.some((x) => x === 'done')) return 'running'
  return 'pending'
}

/**
 * The card's stage strip: the engine's stages folded into the steps a person follows. The ten reviews are one step.
 * While a run holds the task's lock and no stage says running yet, the next pending step shows as running.
 */
export function stageGroups(stages: StageInfo[] = [], running = false): StageGroup[] {
  const by = (names: string[]) => stages.filter((s) => names.includes(s.name))
  const reviews = stages.filter((s) => REVIEW.test(s.name))
  const ran = reviews.filter((s) => !s.skipped)
  const findings = ran.reduce((n, s) => n + (s.findings ?? 0), 0)
  const steps: [string, string, StageInfo[], string][] = [
    ['plan', 'Plan', by(['plan']), ''],
    ['plan-review', 'Plan review', by(['plan-review']), ''],
    ['approve', 'Approve', by(['approve']), ''],
    ['implement', 'Build', by(['implement']), ''],
    ['gate', 'Simplicity', by(['gate']), ''],
    ['reviews', 'Reviews', reviews,
      ran.some((s) => s.status !== 'pending') ? `${ran.filter((s) => s.status === 'done').length} of ${ran.length} reviews, ${findings} finding${findings === 1 ? '' : 's'}` : ''],
    ['autofix', 'Fixes', by(['autofix']), ''],
    ['test', 'Test', by(['test']), ''],
    ['discuss', 'Discuss', by(['discuss']), ''],
    ['finish', 'Finish', by(['finish']), ''],
    ['pr', 'PR', by(['pr']), '']
  ]
  const groups: StageGroup[] = steps
    .filter(([, , list]) => list.length)
    .map(([id, label, list, detail]) => {
      const one = list.length === 1 ? list[0] : undefined
      let status = groupStatus(list)
      if (id === 'test' && one?.skipped) status = 'skipped'
      return {
        id,
        label,
        status,
        detail: detail || one?.error || one?.skipped || (one?.verdict ? verdictWords(one.verdict) : '') || ''
      }
    })
  if (running && !groups.some((g) => g.status === 'running')) {
    const next = groups.find((g) => g.status === 'pending')
    if (next) next.status = 'running'
  }
  return groups
}

/** A stage's verdict as a person would say it: "Approved", "Passed", "Changes asked"; an unknown one, capitalised. */
export function verdictWords(verdict: string): string {
  const v = verdict.toLowerCase().replace(/[\s-]+/g, '_')
  const words: Record<string, string> = {
    approve: 'Approved', approved: 'Approved', pass: 'Passed', passed: 'Passed', ok: 'Passed',
    request_changes: 'Changes asked', changes_requested: 'Changes asked', changes: 'Changes asked', revise: 'Changes asked',
    fail: 'Did not pass', failed: 'Did not pass', reject: 'Not approved', rejected: 'Not approved'
  }
  return words[v] ?? verdict.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
}

export function progressOf(stages: StageInfo[] = []): number {
  const groups = stageGroups(stages)
  if (!groups.length) return 0
  const done = groups.filter((g) => g.status === 'done' || g.status === 'skipped').length
  return done / groups.length
}

/** The repository a worktree belongs to, by folder: `~/src/app-worktrees/x` and `~/src/app` are both "app". */
export function repoName(worktree: string | undefined): string | null {
  if (!worktree) return null
  const m = /\/([^/]+)-worktrees\/[^/]+\/?$/.exec(worktree)
  return m ? m[1] : worktree.replace(/\/+$/, '').split('/').pop() || null
}

export function summarize(s: TaskStatus): TaskSummary | null {
  if (!s.task) return null
  const review = s.task.kind === 'review'
  const view = review ? reviewView(s) : null
  return {
    name: s.task.name,
    kind: review ? 'review' : 'build',
    pr: prRef(s.pr),
    // A PR's title keeps its words without the backticks GitHub draws as code.
    title: (review && s.pr?.title && noTicks(s.pr.title)) || cardTitle(s.task.title),
    branch: s.task.branch,
    worktree: s.task.worktree,
    phase: view ? view.stage : (s.phase ?? 'planning'),
    next: s.next ?? null,
    // A note that does not hold the card (no stack to test in) is not something the card needs from you.
    // A done card waits on no one (design.md section 23).
    // So does what its record waits on (open or conflicting decisions), as the page's Next panel says (QA fresh P3).
    needsYou: isDone({ pr: prRef(s.pr), repos: s.repos ? toCardRepos(s.repos) : undefined, done: toDone(s.done) }) ? 0
      : boardStops(s).filter((n) => n.blocks !== false).length + (review ? 0 : recordNeeds(cardRecord(s).summary)),
    running: runs(s).length > 0,
    // A blocked test Flow is setting up by itself: Flow's work, not the person's, until the attempt ends.
    settingUp: settingUp(s).length,
    progress: view ? reviewProgress(view) : progressOf(s.stages),
    ticket: ticketRef(s.ticket),
    created: s.task.created ?? null,
    repo: repoName(s.task.worktree),
    done: toDone(s.done),
    ...(s.repos ? { repos: toCardRepos(s.repos) } : {}),
    working: toWorking(s.working)
  }
}

// ------------------------------------------------------------------------------------------------ primary action

export type Primary =
  | { kind: 'action'; label: string; action: 'approve' | 'run' | 'finish' | 'test' | 'stop' | 'merge-check' | 'pr' | 'update-base'; tone?: 'quiet' }
  /** "Fix it" in one step: the fixes decided are made, checked, and the run resumes (POST …/fix). */
  | { kind: 'fix'; label: string }
  /** Set up how the repo runs (no stack yet): Claude does it in the browser pane, beside the card. */
  | { kind: 'setup'; label: string }
  /** `message` goes in the chat's box; with `send` it is sent at once. */
  | { kind: 'tab'; label: string; tab: TabId; message?: string; send?: boolean }
  | { kind: 'link'; label: string; url: string }
  | { kind: 'wait'; label: string }

export type TabId = 'behaviour' | 'conversation' | 'plan' | 'evidence' | 'built' | 'preview' | 'activity' | 'pr' | 'decisions' | 'findings' | 'code'

/**
 * flow's stops, without the ones already answered: flow keeps a high finding in `high_findings` after you decide to
 * fix it, until the fix is made, and `fixes_pending` already asks for that. A stop left with no keys goes.
 */
export function settleStops(s: TaskStatus): TaskStatus {
  if (!s.needs_you?.length) return s
  const pending = new Set((s.findings?.open ?? []).filter((f) => f.pending_fix).map((f) => f.key))
  if (!pending.size) return s
  const needs = s.needs_you.flatMap((n) => {
    if (n.code !== 'high_findings' || !n.keys?.length) return [n]
    const keys = n.keys.filter((k) => !pending.has(k))
    return keys.length ? [{ ...n, keys, detail: keys.join(', ') }] : []
  })
  return { ...s, needs_you: needs }
}

/** A phase of the slim strip: its state, and its steps for the tooltip. */
export interface PhaseStep {
  id: 'plan' | 'build' | 'test' | 'finish' | 'pr'
  label: string
  status: StageGroup['status']
  steps: StageGroup[]
}

const PHASES: [PhaseStep['id'], string, string[]][] = [
  ['plan', 'Plan', ['plan', 'plan-review', 'approve']],
  ['build', 'Build', ['implement', 'gate', 'reviews', 'autofix']],
  ['test', 'Test', ['test', 'discuss']],
  ['finish', 'Finish', ['finish']],
  ['pr', 'PR', ['pr']]
]
const STEP_WORDS: Record<string, string> = { gate: 'Simplicity check', 'plan-review': 'Plan review', implement: 'Writing the code', autofix: 'Fixes', discuss: 'Your turn to try it', test: 'Testing' }

/** Five phases for the strip, and the step the card is on in words ("Build · Reviews 6 of 9"). */
export function phaseStrip(stages: StageInfo[] = [], running = false): { phases: PhaseStep[]; detail: string } {
  let groups = stageGroups(stages, running)
  // A step left pending behind one that has started was passed over (an optional discussion before Finish).
  const started = (g: StageGroup) => g.status !== 'pending'
  const lastPhase = Math.max(-1, ...PHASES.map(([, , ids], i) => (groups.some((g) => ids.includes(g.id) && started(g)) ? i : -1)))
  groups = groups.map((g) => {
    const i = PHASES.findIndex(([, , ids]) => ids.includes(g.id))
    return g.status === 'pending' && i < lastPhase ? { ...g, status: 'skipped' as const } : g
  })
  const phases = PHASES.map(([id, label, ids]): PhaseStep => {
    const steps = groups.filter((g) => ids.includes(g.id))
    const st = steps.map((g) => g.status)
    const status: StageGroup['status'] = !steps.length ? 'pending'
      : st.includes('running') ? 'running' : st.includes('attention') ? 'attention' : st.includes('stale') ? 'stale'
      : st.every((x) => x === 'done' || x === 'skipped') ? 'done' : st.some((x) => x === 'done' || x === 'skipped') ? 'running' : 'pending'
    return { id, label, status, steps: steps.map((g) => ({ ...g, label: STEP_WORDS[g.id] ?? g.label })) }
  }).filter((p) => p.steps.length)
  const current = phases.find((p) => p.status === 'running' || p.status === 'attention' || p.status === 'stale')
    ?? (phases.some((p) => p.status === 'done') ? phases.find((p) => p.status === 'pending') : undefined)
  const step = current?.steps.find((g) => g.status !== 'done' && g.status !== 'skipped')
  const words = step && step.label !== current!.label ? `${step.label}${step.id === 'reviews' && reviewsDone(stages) ? ` ${reviewsDone(stages)}` : ''}` : ''
  return { phases, detail: current ? [current.label, words].filter(Boolean).join(' · ') : '' }
}

/** The strip's phase a flow stage belongs to (Activity groups by it). */
export function phaseOfStage(stage: string): { id: PhaseStep['id']; label: string } | null {
  const group = REVIEW.test(stage) ? 'reviews' : stage
  const p = PHASES.find(([, , ids]) => ids.includes(group))
  return p ? { id: p[0], label: p[1] } : null
}

/**
 * The stage an engine step happened in, for Activity's groups: the names the board and the page's steps use (design.md
 * section 24), Planning · Building · Discussion · In review on a change, Reviewing · Your turn on a review. A check that
 * runs inside a later stage (a test pass from Prove it, a merge check) stays in that stage. Null: it stays where it is.
 */
export function activityStage(stage: string, kind: 'build' | 'review', current: string | null): string | null {
  const checks = REVIEW.test(stage) || ['gate', 'autofix', 'test'].includes(stage)
  if (kind === 'review') {
    if (stage === 'test') return current ?? 'Reviewing'
    if (checks) return 'Reviewing'
    return ['triage', 'comments', 'post', 'discuss'].includes(stage) ? 'Your turn' : null
  }
  if (['plan', 'plan-review', 'approve'].includes(stage)) return 'Planning'
  if (stage === 'implement') return 'Building'
  if (checks) return current === 'Discussion' || current === 'In review' ? current : 'Building'
  if (stage === 'discuss' || stage === 'finish') return 'Discussion'
  return stage === 'pr' ? 'In review' : null
}

function reviewsDone(stages: StageInfo[]): string {
  const ran = stages.filter((s) => REVIEW.test(s.name) && !s.skipped)
  return ran.length ? `${ran.filter((s) => s.status === 'done').length} of ${ran.length}` : ''
}

/**
 * The top bar's one primary action for a card, from what flow says about it: the action itself, never a
 * tab switch. None (`wait` with no label) when the next step is a decision on the page or flow is working; then
 * `secondaryAction` may offer Stop.
 */
export function primaryAction(s: TaskStatus): Primary {
  const phase = s.phase ?? 'planning'
  // A stop that does not block (flow cannot test this app yet) is shown, but is never the next step.
  const stop = s.needs_you?.find((n) => n.blocks !== false)
  const running = runs(s).length > 0
  const none: Primary = { kind: 'wait', label: '' }
  if (phase === 'finished') return none
  if (running && phase !== 'discussing') {
    const what = runs(s)[0]?.command
    // Long work the person started shows in its own button, with how far along it is (shared/progress.ts).
    return what === 'finish' || what === 'pr' ? { kind: 'wait', label: 'Finish' } : what === 'test' ? { kind: 'wait', label: 'Run tests' } : none
  }
  if (stop) return none
  switch (phase) {
    case 'planning': {
      const plan = s.plan
      // No plan written yet: nothing to approve or send.
      if (!plan?.exists || !plan.valid) return none
      // The approved plan reopened: nothing to approve until it changes; then it is the new plan (design.md section 25).
      if (s.replan?.open && s.next?.action === 'plan') return none
      if (plan.review?.verdict === 'approve' || (plan.ready && !plan.plan_review_enabled))
        return { kind: 'action', label: s.replan?.open ? 'Done changing' : 'Approve plan', action: 'approve' }
      // Every question answered: `flow approve` runs the plan review first, and approves when it passes.
      const unanswered = plan.unanswered ?? (plan.open_decisions ?? []).filter((d) => !d.answer).map((d) => d.id)
      if (plan.ready || !unanswered.length) return { kind: 'action', label: 'Send plan for review', action: 'approve' }
      return none
    }
    case 'approved':
      return { kind: 'action', label: 'Start building', action: 'run' }
    case 'building':
      return { kind: 'action', label: 'Resume', action: 'run' }
    case 'ready_to_test':
    case 'discussing':
      return { kind: 'action', label: 'Finish', action: 'finish' }
    case 'finishing':
      // With autopilot off, flow stops here for you to commit and run `flow pr`, which it has no action for yet.
      if (s.next?.action === 'pr') return none
      return { kind: 'action', label: 'Finish', action: 'finish' }
    default:
      return none
  }
}

/** Stop, beside the primary while flow builds (an outline button that asks first). */
export function secondaryAction(s: TaskStatus): { label: string; action: 'stop'; title: string; body: string } | null {
  const what = runs(s)[0]?.command
  if (!what || s.phase === 'discussing' || what === 'finish' || what === 'pr') return null
  if (what === 'merge-check') return { label: 'Stop', action: 'stop', title: 'Stop the merge check?', body: 'Check the merge runs it again.' }
  if (what === 'update-base') return { label: 'Stop', action: 'stop', title: 'Stop the update?', body: 'The branch goes back to where it was.' }
  // Sending the plan for review, before the plan is approved (the run it goes on to holds the same lock: Stop building).
  if (what === 'approve' && s.phase === 'planning') return { label: 'Stop', action: 'stop', title: 'Stop the plan review?', body: 'The plan stays as it is. Send it for review again when you’re ready.' }
  return { label: 'Stop', action: 'stop', title: 'Stop building?', body: 'Work done so far stays in the worktree.' }
}

/** Why Flow has not run this review's code, while it waits for Run their code (lib/flowtrust.py); null when it may run
 * it, and on an engine that does not say. */
export function codeNotRun(s: Pick<TaskStatus, 'run_code'> | null | undefined): string | null {
  const r = s?.run_code
  return r && r.allowed === false ? r.why || "Flow hasn't run this PR's code." : null
}

/** Flow had no way to run the app, so what has no proof was not tested: the no_stack stop, or that stop set aside. */
export function untestedNoStack(s: Pick<TaskStatus, 'needs_you' | 'dismissed_stops'>): boolean {
  return (s.needs_you ?? []).some((n) => n.code === 'no_stack') || (s.dismissed_stops ?? []).includes('no_stack')
}

// ------------------------------------------------------------------------------------------------ activity

export interface ActivityItem {
  seq: number
  at: string
  tone: 'info' | 'good' | 'attention' | 'bad'
  text: string
  stage?: string
  /** It asked for a decision: the row links to Decisions, their one home. */
  decides?: boolean
  /** A `ready` row's code, where a later step makes it untrue (plan_ready, once the plan is approved). */
  ready?: string
  /** A round of reviews as one row; these are its reviews, shown when it is opened (P2-7). */
  children?: ActivityItem[]
  /** How long it took, in seconds: a stage from its start to its end, a command's steps from first to last. */
  took?: number
  /** More about it, shown only when the row is opened: which tool a step ran on (design.md section 33). */
  detail?: string
  /** Where the thing it is about lives on the card; the row links there. */
  link?: ActivityLink
  /** A stage's start: shown only while the stage runs. */
  started?: boolean
  /** Work Flow does by itself that changes nothing to read here: folded into one quiet line per stage group. */
  background?: 'writeup' | 'noop'
  /** That quiet line; `children` are the rows it folds. */
  folded?: boolean
  /** What it came from (`stage:implement`, `notice:replan_kept`), so a command's row can merge into its results. */
  origin?: string
}

/** The places Activity's rows link to: the plan, Decisions, the tests in Evidence, the write-up (Behaviour), and the
 * findings (Decisions on a change, Findings on a review). */
export type ActivityLink = 'plan' | 'decisions' | 'tests' | 'writeup' | 'findings'

/**
 * Each run of review rows as one row, "Reviews · 11 done, 7 fixed, 1 for you" ("Reviews · round 2 · …" for the next),
 * that opens to the reviews. Oldest first, as `activity` gives them; `rounds` is the review-fix loop's
 * history, a round each.
 */
export function groupReviews(items: ActivityItem[], rounds: RunView['loop']['history'] = []): ActivityItem[] {
  const out: ActivityItem[] = []
  let round = 0
  for (let i = 0; i < items.length; ) {
    if (!REVIEW.test(items[i].stage ?? '')) {
      out.push(items[i++])
      continue
    }
    const run: ActivityItem[] = []
    while (i < items.length && REVIEW.test(items[i].stage ?? '')) run.push(items[i++])
    round++
    const count = (t: ActivityItem['tone']) => run.filter((x) => x.tone === t).length
    // What the review-fix loop made of that round's findings (status run.loop.history): fixed, and left for you.
    const loop = rounds.find((r) => r.round === round)
    // A round that something came after has ended: a review it never heard the end of is not "running" (QA fresh P7).
    const over = i < items.length
    const running = over ? 0 : count('info')
    const parts = [count('good') && `${count('good')} done`, running && `${running} running`, count('bad') && `${count('bad')} stopped`,
      loop?.applied && `${loop.applied} fixed`, loop?.deferred && `${loop.deferred} for you`].filter(Boolean)
    const last = run[run.length - 1]
    out.push({ seq: last.seq, at: last.at, tone: count('bad') ? 'bad' : running ? 'info' : 'good', stage: last.stage, children: run, link: 'findings',
      text: ['Reviews', round > 1 ? `round ${round}` : '', parts.join(', ')].filter(Boolean).join(' · ') })
  }
  return out
}

/** Stops that are a decision: a card stopped on one opens on Decisions, Activity links there. */
export const DECISION_STOPS = new Set(['open_decisions', 'high_findings', 'decision_conflict', 'plan_revise', 'fixes_pending'])

/** The plan review in one line for Activity (P1-8): how many points, and whether the plan changed for them, as what
 * happened rather than the step's name (QA fresh P7). */
export function planReviewLine(plan: TaskStatus['plan']): string | null {
  const points = plan?.review?.findings ?? []
  if (!plan?.review) return null
  if (!points.length) return 'Flow reviewed the plan and found nothing to change'
  const changed = points.some((f) => ['changed', 'revised', 'accepted'].includes(plan.responses?.filter((r) => r.id === f.id).pop()?.outcome ?? ''))
  const things = points.length === 1 ? 'one thing' : `${points.length} things`
  return changed ? `Flow reviewed the plan and changed ${things}` : `Flow reviewed the plan, raised ${things}, and kept it as it was`
}

const STAGE_NAMES: Record<string, string> = {
  plan: 'Plan',
  'plan-review': 'Plan review',
  approve: 'Approval',
  triage: 'Findings',
  implement: 'Build',
  gate: 'Simplicity check',
  autofix: 'Review fixes',
  test: 'End-to-end test',
  discuss: 'Discussion',
  finish: 'Final checks',
  pr: 'Pull request',
  'stack-init': 'Setting up how it runs',
  walk: 'Walk-through',
  ui: 'Screen review',
  address: 'Review comments',
  'address-findings': 'Findings'
}

// A step's end as what happened, never "<name> done" (QA L4: "Approval done"; QA fresh P7: "Simplicity check done").
// What the person did themselves starts with "You". A discussion's end is worded from what came of it (activity).
const DONE_WORDS: Record<string, string> = {
  plan: 'Plan written',
  'plan-review': 'Plan reviewed',
  approve: 'You approved the plan',
  implement: 'Built',
  gate: 'Checked it is as simple as it can be',
  test: 'Tried it end to end',
  autofix: 'Review fixes made',
  finish: 'Final checks passed',
  pr: 'Pull request opened',
  triage: 'You went through the findings',
  'stack-init': 'Set up how the app runs',
  walk: 'You walked through the change',
  ui: 'You went through the screens',
  address: 'You went through the review comments',
  'address-findings': 'You went through the findings'
}

/** Where a stage's row links to. */
const STAGE_LINKS: Record<string, ActivityLink> = {
  plan: 'plan', 'plan-review': 'decisions', approve: 'plan', test: 'tests', autofix: 'findings', triage: 'findings',
  'address-findings': 'findings'
}

/** What a review stage looks at, in words: "security" for review-security, "rate limits" for a lane of the person's
 * own (review-lane-rate-limits, design.md section 34). */
function reviewWords(name: string): string {
  const rest = name.slice('review-'.length)
  // A lane of one's own is its words as they are ("Auth codex" is not Auth's second look).
  return (rest.startsWith('lane-') ? rest.slice('lane-'.length) : rest.replace(/-codex$/, '')).replace(/-/g, ' ')
}

export function stageName(name: string): string {
  if (STAGE_NAMES[name]) return STAGE_NAMES[name]
  // A merge check's findings name their merge (review-merge@<sha>); to the person it is the merge check.
  if (name.startsWith('review-merge')) return 'Merge check'
  if (REVIEW.test(name)) {
    // Claude's and Codex's halves of a review are one review to the person.
    const rest = reviewWords(name)
    return rest.charAt(0).toUpperCase() + rest.slice(1) + ' review'
  }
  return name
}

/**
 * What a walkthrough written at `written` came before, for its stale banner ("Written before …"): the commits made
 * since, when status counts them (`walkthrough.commits_since`, per repository on a card across several), else a real
 * test pass that finished after it with no code change since (flow status counts that as stale too), else the changes.
 */
export function staleSince(s: Pick<TaskStatus, 'stages'> & { walkthrough?: unknown }, written: string | null | undefined): string {
  const wt = (s.walkthrough && typeof s.walkthrough === 'object' ? s.walkthrough : {}) as {
    commits_since?: unknown
    repos_commits_since?: unknown
  }
  const n = typeof wt.commits_since === 'number' ? wt.commits_since : 0
  if (n > 0) {
    const per = wt.repos_commits_since && typeof wt.repos_commits_since === 'object' ? (wt.repos_commits_since as Record<string, unknown>) : {}
    const moved = Object.entries(per).filter(([, c]) => typeof c === 'number' && c > 0)
    const where = moved.length === 1 ? ` in ${moved[0][0]}` : ''
    return (n === 1 ? 'the newest commit' : `the ${n} newest commits`) + where
  }
  const at = (x?: string | null) => (x ? Date.parse(x.includes('T') ? x : x.replace(' ', 'T')) : NaN)
  const w = at(written)
  if (!Number.isFinite(w)) return 'the latest changes'
  const after = (s.stages ?? []).filter((st) => !st.skipped && st.finished && at(st.finished) > w)
  const code = after.some((st) => /^(implement|autofix|fix|discuss|followup)/.test(st.name))
  return !code && after.some((st) => /^test/.test(st.name)) ? 'the latest test pass' : 'the latest changes'
}

/** What a running stage is doing, for "Now: …": "checking security" for a review, else the stage's name in lower case
 * ("writing the code"). */
export function nowDoing(name: string): string {
  if (REVIEW.test(name)) return `checking ${reviewWords(name)}`
  const words = stageName(name)
  return words === name ? name.replace(/[-_]/g, ' ') : words.charAt(0).toLowerCase() + words.slice(1)
}

/** A command that stopped, in words: "Finish stopped: …". */
const COMMAND_WORDS: Record<string, string> = {
  plan: 'Planning', approve: 'Approving the plan', run: 'The build', next: 'The build', test: 'The test', discuss: 'The discussion',
  finish: 'Finish', pr: 'Opening the PR', 'merge-check': 'The merge check', 'update-base': 'The update from the base branch', review: 'The review', triage: 'Going through findings', comments: 'Drafting comments', followup: 'The follow-up',
  doc: 'Updating Behaviour and How it’s built', 'stack-init': 'Setting up how it runs', walk: 'The walk-through', ui: 'Going through the screens', address: 'Going through review comments', replies: 'Drafting replies'
}

// The rows a long command's results come as, by their origin: once it ends, its own row merges into them, as they
// already say how it went ("Tested 1 case again: 1 passed", not "Testing · 2 steps" beside it).
const COMMAND_RESULTS: Record<string, RegExp> = {
  plan: /^(stage:(plan|plan-review|approve)$|notice:replan_|ready:plan_ready|needs_you:(open_decisions|plan_revise))/,
  approve: /^(stage:(plan-review|approve)$|notice:replan_)/,
  run: /^(stage:(implement|gate|autofix|test|review-)|ready:ready_to_test|needs_you:)/,
  test: /^(stage:test$|needs_you:test_needs_you)/,
  finish: /^(stage:(finish|pr|test|gate|autofix|review-)|ready:ready_to_commit|needs_you:)/,
  review: /^(stage:(review-|gate|test$)|ready:review_done)/,
  'update-base': /^(stage:review-merge|notice:(base_update_|merge_check_)|needs_you:(base_update_waiting|merge_check))/,
  'stack-init': /^stage:stack-init$/,
  'draft-comments': /^ready:comments_drafted/
}

// What a command that ended with no result rows of its own did.
const DID: Record<string, string> = {
  plan: 'Worked on the plan', approve: 'Reviewed the plan', run: 'Worked on the build', test: 'Ran the tests', finish: 'Ran the final checks',
  review: 'Reviewed the pull request', 'stack-init': 'Worked out how the app runs', 'update-base': 'Brought in the base branch',
  'draft-comments': 'Drafted a comment for each finding raised', followup: 'Checked the new commits'
}

/** The checks a discussion's edits go through before what came of them is known. */
const CHECKS = /^(gate|autofix|review-)/

/** A notice as a row: what the person did starts with "You", a test case is named by its title. Null: nothing to say. */
function noticeRow(e: FlowEvent): Pick<ActivityItem, 'tone' | 'text' | 'link' | 'background'> | null {
  const message = e.message ?? ''
  switch (e.code) {
    case 'replan_opened': return { tone: 'info', text: 'You reopened the plan to change it', link: 'plan' }
    // Opened and kept as it was: nothing changed, so it folds with the other quiet rows.
    case 'replan_kept': return { tone: 'info', text: 'You kept the plan as it was', link: 'plan', background: 'noop' }
    case 'replan_approved': return { tone: 'good', text: 'You approved the new plan', link: 'plan' }
    case 'draft_edited': return { tone: 'info', text: 'You edited a comment draft' }
    case 'pr_addition':
      return { tone: 'info', text: e.where === 'description' ? 'You added a line to the pull request’s description' : 'You added a comment for the pull request' }
    case 'base_update_undone':
      return { tone: 'info', text: `You undid the update from ${/^Undid the update from (.+?)\. /.exec(message)?.[1] ?? 'the base branch'}; the branch is back as it was` }
    case 'merge_check_clean': return { tone: 'good', text: 'Checked the merge from the base branch: nothing broken or left stale' }
    case 'merge_check_failed': return { tone: 'bad', text: `The merge check stopped${message ? `: ${lowerFirst(plainMessage(message))}` : ''}` }
    case 'base_update_failed': return { tone: 'bad', text: plainMessage(message) }
  }
  // The person's word on a test case (flow test --step): the case by its title, which Evidence lists.
  const said = /^You said \S+ \((.+)\) can't be proven right now\.?$/.exec(message)
  if (said) return { tone: 'info', text: `You said “${said[1]}” can't be proven right now`, link: 'tests' }
  const did = /^You did the step \S+ \((.+)\) was waiting on: it (worked|didn't work)\.?$/.exec(message)
  if (did) return { tone: did[2] === 'worked' ? 'good' : 'bad', text: `You did the step “${did[1]}” was waiting on: it ${did[2]}`, link: 'tests' }
  // Flow setting a blocked test up by itself (bin/flow step_go, `flow test --remember`): the case by its title, or
  // "the test", never its id.
  const named = message
    .replace(/^(Flow (?:set up|couldn't set up) what) \S+ \((.+?)\) needed/, '$1 “$2” needed')
    .replace(/^(Flow set up what) \S+ (needed, but)/, '$1 the test $2')
    .replace(/^(Kept what Flow set up for) \S+ (in the)/, '$1 the test $2')
  const text = plainMessage(named)
  return text ? { tone: 'info', text } : null
}

const lowerFirst = (s: string) => s.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())

/**
 * Events as a history a person can follow: one row per thing that happened, said as how it went; stops and readiness
 * highlighted, noise dropped. A long command shows how far along it is while it runs, then merges into the rows that
 * say how it went; work that changed nothing to read here is marked `background` (activityGroups folds it).
 */
export function activity(events: FlowEvent[]): ActivityItem[] {
  const out: ActivityItem[] = []
  const drop = (it: ActivityItem) => {
    const i = out.indexOf(it)
    if (i >= 0) out.splice(i, 1)
  }
  // The review rows since the last other stage: a review group's two halves are one row (P2-7). It starts when the
  // first half starts and is done when the last half is.
  let reviews = new Map<string, ActivityItem>()
  // When each stage last started, for its length, and its "started" row: a stage that ends shows once, as its end.
  const began = new Map<string, number>()
  const starts = new Map<string, ActivityItem>()
  // Each running command's row, and where it started: its results are the rows after that.
  const commands = new Map<string, { item: ActivityItem; from: number; command: string }>()
  // Discussions that ended, until what came of their edits is known.
  const discussions = new Set<ActivityItem>()
  for (const e of events) {
    const base = { seq: e.seq, at: e.at }
    if (e.type === 'progress') {
      const w = toWorking(e)
      if (!w) continue
      const key = `${w.command}\u0000${w.commandStarted}`
      const seen = commands.get(key)
      if (seen) drop(seen.item)
      commands.delete(key)
      // A command that failed says so in its exit row.
      if (w.state === 'failed' || w.state === 'stopped') continue
      const from = seen?.from ?? e.seq
      if (w.state !== 'done') {
        // While it runs, one row says where it is (the newest row: see the end).
        const count = w.count ? ` (${w.count.done} of ${w.count.of} ${w.count.unit})` : ''
        const item: ActivityItem = { seq: e.seq, at: w.commandStarted ?? e.at, tone: 'info',
          text: `${commandWords(w.command)} · ${w.of > 1 ? `${w.step} of ${w.of}: ` : ''}${stepLabel(w.label).replace(/^./, (c) => c.toLowerCase())}${count}` }
        out.push(item)
        commands.set(key, { item, from, command: w.command })
        continue
      }
      const took = (Date.parse(e.at) - Date.parse(w.commandStarted ?? '')) / 1000
      const results = out.filter((r) => r.seq > from && COMMAND_RESULTS[w.command]?.test(r.origin ?? ''))
      if (results.length) {
        // One result says how the whole command went, so it takes the command's time (a test pass with its app start).
        if (results.length === 1 && Number.isFinite(took)) results[0].took = Math.max(took, results[0].took ?? 0)
        continue
      }
      // The walkthrough is what Behaviour and How it's built show; a run under a second that left no result did nothing.
      const writeup = w.command === 'doc'
      const noop = !writeup && Number.isFinite(took) && took < 1
      out.push({ ...base, tone: 'good', origin: `command:${w.command}`,
        text: writeup ? 'Updated Behaviour and How it’s built' : noop ? `${commandWords(w.command)}: nothing to do` : DID[w.command] ?? commandWords(w.command),
        ...(Number.isFinite(took) ? { took } : {}),
        ...(writeup ? { background: 'writeup' as const, link: 'writeup' as const } : noop ? { background: 'noop' as const } : {}) })
      continue
    }
    if (e.type === 'stage') {
      const stage = e.stage ?? ''
      const name = stageName(stage)
      if (e.status === 'running') began.set(stage, Date.parse(e.at))
      const took = e.status !== 'running' && began.has(stage) ? (Date.parse(e.at) - began.get(stage)!) / 1000 : NaN
      const row = { ...base, stage, origin: `stage:${stage}`, ...(Number.isFinite(took) ? { took } : {}) }
      const link = STAGE_LINKS[stage] ? { link: STAGE_LINKS[stage] } : {}
      const item: ActivityItem | null =
        e.status === 'running' ? { ...base, stage, origin: row.origin, tone: 'info', text: `${name} started`, started: true }
        : e.status === 'done' ? { ...row, ...link, tone: 'good',
          // A test pass says what it ran (tests.ts); a discussion's end waits for what came of it.
          text: stage === 'test' && e.tested ? testedLine(e.tested) : stage === 'discuss' ? 'The chat changed no code' : DONE_WORDS[stage] ?? `${name} done` }
        : e.status === 'failed' || e.status === 'blocked' ? { ...row, ...link, tone: 'bad', text: `${name} ${e.status}` }
        : null
      if (!item) continue
      if (item.started) starts.set(stage, item)
      else if (starts.has(stage)) {
        drop(starts.get(stage)!)
        starts.delete(stage)
      }
      if (stage === 'discuss' && e.status === 'done') discussions.add(item)
      // Once the plan is approved, "The plan is ready to approve" is no longer true: it goes (QA fresh P7).
      if (stage === 'approve' && e.status === 'done')
        for (let k = out.length - 1; k >= 0; k--) if (out[k].ready === 'plan_ready') out.splice(k, 1)
      if (!REVIEW.test(stage)) reviews = new Map()
      else {
        const seen = reviews.get(item.text)
        if (seen && e.status !== 'done') continue
        if (seen) drop(seen)
        reviews.set(item.text, item)
      }
      out.push(item)
    } else if (e.type === 'needs_you') {
      out.push({ ...base, tone: 'attention', text: needsYouText(e), decides: DECISION_STOPS.has(String(e.code ?? '')), origin: `needs_you:${e.code ?? ''}` })
    } else if (e.type === 'ready') {
      const code = String(e.code ?? '')
      out.push({ ...base, tone: 'good', text: readyText(e), origin: `ready:${code}`, ...(code === 'plan_ready' ? { ready: 'plan_ready', link: 'plan' as const } : {}),
        ...(code === 'review_done' ? { link: 'findings' as const } : {}) })
    } else if (e.type === 'notice') {
      // The check of a discussion's edits says what came of the discussion, on its row.
      if (e.code === 'fix_check_clean' || e.code === 'fix_check_findings') {
        const clean = e.code === 'fix_check_clean'
        const result = clean ? 'nothing to fix' : `${plural(Number(e.count) || 0, 'thing')} to read`
        const said: Partial<ActivityItem> = { tone: clean ? 'good' : 'info', ...(clean ? {} : { link: 'findings' as const }) }
        const ended = [...discussions].pop()
        if (ended) {
          discussions.delete(ended)
          Object.assign(ended, said, { text: `Checked what the chat changed: ${result}` })
        } else out.push({ ...base, tone: 'good', ...said, text: `Checked the fixes: ${result}`, origin: `notice:${e.code}` })
        continue
      }
      const row = noticeRow(e)
      const detail = typeof e.detail === 'string' && e.detail ? e.detail : undefined
      if (row) out.push({ ...base, ...row, origin: `notice:${e.code ?? ''}`, ...(detail ? { detail } : {}) })
    } else if (e.type === 'command') {
      // A command starting says nothing a stage does not; one that fails is shown.
      if (e.code && e.code !== 0)
        out.push({ ...base, tone: 'bad', text: `${COMMAND_WORDS[e.command ?? ''] ?? 'A step'} stopped${e.error ? `: ${lowerFirst(plainMessage(e.error))}` : ''}` })
    }
  }
  // A discussion whose edits are still being checked says so; one nothing was checked after changed no code.
  for (const d of discussions)
    if (out.some((r) => r.seq > d.seq) && out.every((r) => r.seq <= d.seq || CHECKS.test(r.stage ?? '')))
      Object.assign(d, { tone: 'info', text: 'Checking what the chat changed' })
  // A running command's row says where it is: its stages' "started" rows say it again (a round of reviews still shows).
  // It takes its newest stage instead, and is the newest row, so it leads the stage the work is in.
  for (const { item, from, command } of commands.values()) {
    const own = out.filter((x) => x.seq > from && x.stage && !REVIEW.test(x.stage) && COMMAND_RESULTS[command]?.test(x.origin ?? ''))
    if (own.length) item.stage = own[own.length - 1].stage
    for (const r of own.filter((x) => x.started)) drop(r)
    drop(item)
    out.push(item)
  }
  return out
}

export interface ActivityGroup {
  label: string
  at: string
  items: ActivityItem[]
}

/**
 * Activity's rows in stage groups (activityStage), newest group first and newest first within one; a row without a
 * stage joins the stage it happened in. Each round of reviews is one row (groupReviews), and each group's background
 * work one quiet line (foldBackground).
 */
export function activityGroups(all: ActivityItem[], kind: 'build' | 'review', rounds?: RunView['loop']['history']): ActivityGroup[] {
  const items = groupReviews(all, rounds)
  const groups: ActivityGroup[] = []
  let label = kind === 'review' ? 'Reviewing' : 'Planning'
  for (const it of items) {
    label = (it.stage && activityStage(it.stage, kind, label)) || label
    const g = groups[groups.length - 1]
    if (g && g.label === label) g.items.push(it)
    else groups.push({ label, at: it.at, items: [it] })
  }
  for (const g of groups) g.items = foldBackground(g.items).reverse()
  return groups.reverse()
}

/** A group's background rows (oldest first) as one quiet line where the newest of them was, "Flow kept Behaviour up to
 * date 3 times", that opens to them. Failures and stops are never background. */
export function foldBackground(items: ActivityItem[]): ActivityItem[] {
  const quiet = items.filter((i) => i.background)
  if (!quiet.length) return items
  const newest = quiet[quiet.length - 1]
  const writeups = quiet.filter((i) => i.background === 'writeup').length
  const noops = quiet.length - writeups
  const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`)
  const text = [writeups && `Flow kept Behaviour up to date ${times(writeups)}`, noops && `${plural(noops, 'step')} changed nothing`].filter(Boolean).join('; ')
  const line: ActivityItem = { seq: newest.seq, at: newest.at, tone: 'info', text, children: quiet, folded: true }
  return items.flatMap((i) => (i === newest ? [line] : i.background ? [] : [i]))
}

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`

/**
 * flow's messages are written for a terminal: they name commands (`flow discuss`) and file paths. The app keeps
 * what they say and drops how to do it in a shell.
 */
export function plainMessage(text: string): string {
  const terminal = (part: string) => /`|(^|\s)\/[\w.-]+\/|\bsee \w+\/|\bflow (discuss|finish|doc|walk|plan|run|approve)\b/.test(part)
  return text
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !terminal(sentence.replace(/\([^)]*\)/g, '')))
    .map((sentence) =>
      sentence.replace(/\s*\(([^)]*)\)/g, (_m, inner: string) => {
        const kept = inner.split(/;\s*/).filter((p) => p && !terminal(p))
        return kept.length ? ` (${kept.join('; ')})` : ''
      })
    )
    .join(' ')
    .replace(/\bplan\.md\b/g, 'the plan')
    .replace(/^./, (c) => c.toUpperCase())
    .trim()
}

/** The counts flow puts in a ready message's first parentheses, without the terminal-only parts. */
function readyCounts(message: string): string {
  const inner = /\(([^)]*)\)/.exec(message)?.[1] ?? ''
  return inner
    .split(/;\s*/)
    .filter((p) => p && !/`|\/|\bsee\b|review-fix loop ran/.test(p))
    // "7 auto-fixed over 1 round" is the engine's phrase: to the person, Flow fixed them (QA L4).
    .map((p) => p.replace(/^(\d+) auto-fixed over \d+ rounds?$/, '$1 fixed by Flow'))
    .join(', ')
}

const READY: Record<string, string> = {
  plan_ready: 'The plan is ready to approve',
  ready_to_test: 'Built and tested',
  ready_to_commit: 'Ready to commit',
  review_done: 'The review is done',
  pr_opened: 'The pull request is open',
  fix_check_clean: 'The fixes check out'
}

/** A `ready` event in words: from its code (and any counts flow sends), else its message made plain. */
export function readyText(e: FlowEvent): string {
  const code = typeof e.code === 'string' ? e.code : ''
  const summary = typeof e.summary === 'string' ? e.summary : readyCounts(e.message ?? '')
  if (READY[code]) return summary ? `${READY[code]}: ${summary}` : READY[code]
  return plainMessage(e.message ?? '') || 'Ready for you'
}

/** A `needs_you` event in words. */
export function needsYouText(e: FlowEvent): string {
  const keys = Array.isArray(e.keys) ? e.keys : []
  const decisions = Array.isArray(e.decisions) ? e.decisions : []
  switch (e.code) {
    case 'open_decisions':
      return decisions.length ? `Needs you: ${plural(decisions.length, 'open question')} in the plan` : 'Needs you: open questions in the plan'
    case 'high_findings':
      return keys.length ? `Needs you: ${plural(keys.length, 'serious finding')} to decide` : 'Needs you: serious findings to decide'
    // The plan review's model is not news to the person (design.md section 33): what it asked is.
    case 'plan_revise':
      return 'Needs you: the plan review asked for changes to the plan'
    default: {
      const text = plainMessage(e.message ?? '')
      return `Needs you${text ? `: ${text}` : ''}`
    }
  }
}

// ------------------------------------------------------------------------------------------------ decisions

export interface DecisionGroup {
  subject: string
  current: Decision
  history: Decision[] // superseded, oldest first
}

export const SOURCE_LABEL: Record<string, string> = {
  plan: 'Plan',
  plan_review: 'Plan review',
  deviation: 'Deviations from the plan',
  review_fix_loop: 'Review fixes',
  discuss: 'Discussion',
  triage: 'Findings',
  followup: 'Follow-up'
}

/** One entry per subject with its current answer and the answers it replaced; newest wins, as flow marks them. */
export function groupDecisions(decisions: Decision[] = []): DecisionGroup[] {
  const by = new Map<string, Decision[]>()
  for (const d of decisions) {
    const list = by.get(d.subject) ?? []
    list.push(d)
    by.set(d.subject, list)
  }
  const groups: DecisionGroup[] = []
  for (const [subject, list] of by) {
    const current = list.find((d) => d.status === 'current') ?? list[list.length - 1]
    groups.push({ subject, current, history: list.filter((d) => d !== current) })
  }
  return groups
}

// ------------------------------------------------------------------------------------------------ conversation

/**
 * The IDs a card's chat links to their panels: its findings (by key, without the @version), the plan's open
 * decisions and review findings (Decisions), and its test scenarios (Evidence).
 */
export function cardRefs(s: TaskStatus): Record<string, TabId> {
  const refs: Record<string, TabId> = {}
  for (const d of s.plan?.open_decisions ?? []) if (d.id) refs[d.id] = 'decisions'
  for (const f of s.plan?.review?.findings ?? []) if (f.id) refs[f.id] = 'decisions'
  for (const t of s.plan?.scenarios ?? []) if (t.id) refs[t.id] = 'evidence'
  for (const t of s.test?.scenarios ?? []) if (t.id) refs[t.id] = 'evidence'
  for (const f of s.findings?.open ?? []) if (f.key) refs[f.key.split('@')[0]] = 'decisions'
  for (const d of s.decisions ?? []) if (/^[A-Z]+-\d+@/.test(d.subject)) refs[d.subject.split('@')[0]] ??= 'decisions'
  return refs
}

/** Which engine session a change's one chat sends to (design.md section 25), and where Comment on this screen goes:
 * the plan's while the plan is open (not approved yet, or reopened to change it), the discussion once it is approved.
 * An approved plan is only changed on purpose: the plan's conversation refuses it until the plan is reopened. */
export function chatSession(s: Pick<TaskStatus, 'phase' | 'needs_you' | 'plan' | 'replan'>): 'plan' | 'discuss' {
  if (s.replan?.open) return 'plan'
  if ((s.needs_you ?? []).some((n) => n.action === 'discuss')) return 'discuss'
  // Past Planning the plan is approved, unless the engine says otherwise (a stop while it plans).
  return (s.phase ?? 'planning') === 'planning' || s.plan?.approved === false ? 'plan' : 'discuss'
}
