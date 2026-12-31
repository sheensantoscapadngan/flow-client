// Pure logic shared by the main process and the renderer: how a task's engine state becomes one
// primary button, a stage strip, a decisions list, and a rendered conversation. No I/O here, so
// it is unit tested directly (tests/unit).
import { ticketRef } from './tickets'
import { cardTitle, noTicks } from './display'
import type {
  Decision,
  Phase,
  StageInfo,
  TaskStatus,
  TaskSummary
} from './types'
import { toCardRepos } from './multi'
import { isDone, toDone } from './done'
import { firstSeen } from './early'
import { prRef, reviewProgress, reviewView } from './review'
import { runs, runsInTurn } from './running'
import { asRework, toWorking } from './progress'
import { cardRecord, recordNeeds } from './record'
import { boardStops, settingUp } from './unblock'
import { actStage } from './stages'
import { turnWait } from './turn'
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
  // Its work waits for one of its machine's turns (shared/turn.ts): the tile says its place, never Running.
  const waits = turnWait(s)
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
    // A run on a change already in Discussion is a re-check, never "Building" (shared/progress.ts asRework).
    working: review ? toWorking(s.working) : asRework(toWorking(s.working), s.reached?.stage),
    // The furthest stage it reached: its column never moves back on its own (shared/stages.ts shownStage).
    ...(s.reached && !review ? { reached: s.reached } : {}),
    ...(firstSeen(s) ? { firstTests: firstSeen(s) } : {}),
    ...(waits ? { line: { n: waits.n, of: waits.of } } : {})
  }
}

// ------------------------------------------------------------------------------------------------ primary action

export type Primary =
  | { kind: 'action'; label: string; action: 'approve' | 'run' | 'finish' | 'test' | 'stop' | 'merge-check' | 'pr' | 'pr-now' | 'update-base' | 'revise-plan'
    /** After the build: Make the code match, Undo my edit, Make it here anyway (design.md section 25). */
    | 'change-match' | 'change-undo' | 'change-here'; tone?: 'quiet' }
  /** "Fix it" in one step: the fixes decided are made, checked, and the run resumes (POST …/fix). */
  | { kind: 'fix'; label: string }
  /** Set up how the repo runs (no stack yet): Claude does it in the browser pane, beside the card. */
  | { kind: 'setup'; label: string }
  /** `message` goes in the chat's box; with `send` it is sent at once. */
  | { kind: 'tab'; label: string; tab: TabId; message?: string; send?: boolean }
  | { kind: 'link'; label: string; url: string }
  | { kind: 'wait'; label: string }

/** A change's tabs. `plan`, `findings`, `evidence` and `pr` are tabs that went (TAB_NOW in views/Card.tsx says where
 * each is now), kept for a link that still names one. */
export type TabId = 'behaviour' | 'conversation' | 'plan' | 'evidence' | 'built' | 'preview' | 'pr' | 'decisions' | 'findings' | 'code'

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
  // While serious findings are still to decide, the fixes chosen wait for them: that stop offers them now (stages.ts),
  // so `fixes_pending` is not one more thing needing the person.
  const deciding = needs.some((n) => n.code === 'high_findings')
  return { ...s, needs_you: deciding ? needs.filter((n) => n.code !== 'fixes_pending') : needs }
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

/** The strip's phase a flow stage belongs to. */
export function phaseOfStage(stage: string): { id: PhaseStep['id']; label: string } | null {
  const group = REVIEW.test(stage) ? 'reviews' : stage
  const p = PHASES.find(([, , ids]) => ids.includes(group))
  return p ? { id: p[0], label: p[1] } : null
}

function reviewsDone(stages: StageInfo[]): string {
  const ran = stages.filter((s) => REVIEW.test(s.name) && !s.skipped)
  return ran.length ? `${ran.filter((s) => s.status === 'done').length} of ${ran.length}` : ''
}


/** Whether nothing stands between the plan and its build: the plan review passed it, or stands only on findings the
 * person kept, each with a reason (shared/planreview.ts), or this machine has no plan review. */
export function planReviewed(s: TaskStatus): boolean {
  const plan = s.plan
  return !!plan && (plan.review?.verdict === 'approve' || (plan.review?.verdict === 'revise' && !!plan.review.answered) || (!!plan.ready && !plan.plan_review_enabled))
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
      // No plan written yet: nothing to build. A built change's plan is never approved again (actStage).
      if (!plan?.exists || !plan.valid || actStage(s) !== 'planning') return none
      // The approved plan reopened: nothing to do until it changes; then it is the new plan (design.md section 25).
      if (s.replan?.open && s.next?.action === 'plan') return none
      if (planReviewed(s))
        return { kind: 'action', label: s.replan?.open ? 'Done changing' : 'Build', action: 'approve' }
      // Every question answered: `flow approve` runs the plan review first, and goes on to the build when it passes.
      const unanswered = plan.unanswered ?? (plan.open_decisions ?? []).filter((d) => !d.answer).map((d) => d.id)
      if (plan.ready || !unanswered.length) return { kind: 'action', label: 'Build', action: 'approve' }
      return none
    }
    case 'approved':
      return { kind: 'action', label: 'Build', action: 'run' }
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
  // The one at work: one that waits its turn has its own Cancel (shared/running.ts).
  const what = runsInTurn(s)[0]?.command
  if (!what || s.phase === 'discussing' || what === 'finish' || what === 'pr') return null
  if (what === 'merge-check') return { label: 'Stop', action: 'stop', title: 'Stop the merge check?', body: 'Check the merge runs it again.' }
  if (what === 'test') return { label: 'Stop', action: 'stop', title: 'Stop testing?', body: 'Try again runs the tests again.' }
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

// ------------------------------------------------------------------------------------------------ stages in words

/** Stops that are a decision: a card stopped on one opens on Decisions. */
export const DECISION_STOPS = new Set(['open_decisions', 'high_findings', 'decision_conflict', 'plan_revise', 'fixes_pending'])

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
 * decisions and review findings (Decisions), and its test scenarios (`tests`: Behaviour's "All N tests Flow ran", at
 * that test).
 */
export function cardRefs(s: TaskStatus): Record<string, TabId | 'tests'> {
  const refs: Record<string, TabId | 'tests'> = {}
  for (const d of s.plan?.open_decisions ?? []) if (d.id) refs[d.id] = 'decisions'
  for (const f of s.plan?.review?.findings ?? []) if (f.id) refs[f.id] = 'decisions'
  for (const t of s.plan?.scenarios ?? []) if (t.id) refs[t.id] = 'tests'
  for (const t of s.test?.scenarios ?? []) if (t.id) refs[t.id] = 'tests'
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
