import type { CardRepo, CardRepoRequest } from './multi'
import type { TicketRef } from './tickets'
import type { Working } from './progress'
import type { SignInEnd } from './signins'
import type { AddedCases, KeptResult, ScenarioCheck, ScenarioMock, TestedCounts, TestRun } from './tests'
// The shapes flow's engine produces. These mirror `flow status --json`, events.jsonl, and `flow doctor --json`
// exactly as captured in app/fixtures/ (regenerate them with `npm run fixtures`); never add a field here that the
// engine does not write.

export type Phase =
  | 'planning'
  | 'approved'
  | 'building'
  | 'needs_you'
  | 'ready_to_test'
  | 'discussing'
  | 'finishing'
  | 'finished'
  // review tasks (design.md section 6)
  | 'reviewing'
  | 'triage'
  | 'ready_to_read'
  | 'comments'
  | 'waiting_on_author'
  | 'round'

export interface StageInfo {
  name: string
  status: string // pending | running | done | failed | blocked | incomplete | stale | revise
  error?: string
  skipped?: string
  findings?: number
  verdict?: string
  url?: string
  started?: string
  finished?: string
}

export interface NeedsYou {
  code: string
  title: string
  detail?: string | null
  action: string // plan | discuss | test | finish
  keys?: string[]
  findings?: string[]
  scenarios?: string[]
  /** false: a note the card shows (no stack to test in) that does not hold the card or the run. */
  blocks?: boolean
  action_label?: string
  /** decision_conflict: each decision that conflicts with an earlier one, and why (docs/shapes-record.md). */
  items?: { key: string; label: string; with?: string; why?: string }[]
  decisions?: string[]
  /** merges_unchecked: the merges from the base branch no merge check has passed over (Check the merge). */
  merges?: string[]
  /** review_failed: each review that did not finish, with why (bin/flow failed_reviews, lib/flowfailure.py). */
  reviews?: FailedReview[]
}

/** A review that did not finish: which, the first useful line of why, and a plain explanation when the cause is one
 * Flow knows (Claude refusing to run as root, a sign-in that ended, a usage limit, a timeout). */
export interface FailedReview {
  /** Its stage: "review-security", "gate", "review-lane-rate-limits". */
  lane: string
  /** As people read it: "security review", "simplicity check". */
  name: string
  line?: string | null
  /** root | signin | limit | model | overloaded | timeout, or null. */
  cause?: string | null
  says?: string | null
  /** Its run's log, in the card's logs folder. */
  log?: string | null
}

export interface OpenDecision {
  id: string
  question: string
  recommended: string | null
  /** The answers worth choosing between, the recommended one among them; empty on a plan written without them. */
  options?: string[]
  answer: string | null
}

export interface PlanReviewFinding {
  id: string
  severity: string
  status: string // open | resolved | withdrawn
  title?: string
  problem?: string
  consequence?: string
  suggestion?: string
}

export interface PlanView {
  exists: boolean
  valid: boolean
  error?: string
  title?: string
  open_decisions?: OpenDecision[]
  ready?: boolean
  unanswered?: string[]
  scenarios?: { id: string; name?: string }[]
  review?: {
    verdict: string | null
    last_verdict?: string | null
    round?: number | null
    current?: boolean
    findings: PlanReviewFinding[]
  } | null
  /** The plan's answers to the plan review's findings; `round` is the review round answered (shared/planreview.ts). */
  responses?: { id: string; outcome: string; text: string; round?: number | null }[]
  approved?: boolean
  plan_review_enabled?: boolean
}

export interface LedgerEntry {
  key: string
  round: number
  decision: string
  reason: string
  id?: string
  title?: string
  severity?: string
  review?: string
}

export interface RunView {
  deviations: { summary?: string; reason?: string }[]
  blocked: string | null
  gate: { verdict?: string; retries?: number | null; accepted?: boolean; auto_accepted?: boolean | null } | null
  loop: {
    rounds: number
    max: number
    history: { round: number; scope: string; raised: number; screened: number; applied: number; deferred: number;
      out_of_scope?: number; rejected: number }[]
    ledger: LedgerEntry[]
  }
  alarm: unknown
}

export interface Finding {
  key: string
  id: string
  review?: string
  severity: string
  title: string
  problem?: string
  consequence?: string
  /** What this part of the product does, in one plain sentence: what a reader with no context needs before
   * failure_scenario makes sense (confirm-findings, "Words a person reads"). Absent on older findings. */
  context?: string
  /** What goes wrong, for whom and when: what a finding leads with (design.md section 17). */
  failure_scenario?: string
  /** Who it hits and how often, in plain words; absent on older findings, which show `trigger` instead. */
  who?: string
  /** The steps to reach it, as the review wrote them. */
  trigger?: string
  fix?: string
  fix_size?: string
  file?: string
  line?: number
  stale?: boolean
  round?: number
  deferred_reason?: string
  confirmation_verdict?: string
  confirmation_evidence?: string
  confirmation_reach?: string
  confirmation_reach_why?: string
  confirmation_impact?: string
  confirmation_impact_why?: string
  kind?: string
  /** The question it threatens (behaves, looks, feels, rules); absent when it is about the code alone. */
  question?: string
  // build findings: a thread exists; a fix was decided and waits for a discussion turn to make it
  thread?: boolean
  pending_fix?: boolean
  /** How the person wants the pending fix made, in their words (Fix it's line). */
  fix_note?: string
  /** The way to fix it the finding's thread settled, in one line (its "Say how:" line, bin/flow cmd_thread). */
  agreed_fix?: string
  /** How the fix will be made: the person's Say how line or what the thread settled, the newer (bin/flow
   * open_finding_view). */
  fix_how?: { text: string; from: 'you' | 'thread' }
  /** A decision saved while Flow was busy, applied when its work ends (bin/flow decide): its choice. */
  queued?: 'fix' | 'drop' | 'note' | 'defer'
  // review findings
  unsure?: boolean
  link?: string | null // the PR's code at file:line
  also_found_by?: string[]
  /** The repeats merged under this finding (bin/flow fold_findings): each one's review and where it was found. */
  merged?: { id: string; key: string; review?: string | null; title?: string | null; file?: string | null; line?: number | null }[]
  /** On a review, the failing end-to-end scenarios that show this finding's problem (bin/flow attach_scenarios): its
   * proof, never findings of their own. */
  scenarios?: FindingScenario[]
  /** A failing scenario that is a finding of its own (no finding it shows): its id. */
  scenario?: string
  /** It restates a finding of an earlier round (that one's key), whose decision stands: not shown as new. */
  same_as?: string
  /** With `same_as`: the decision that stands for it, with the person's note on it or the reason it was dropped
   * (bin/flow carried_from). A drop shows in Dropped with its reason. */
  carried?: CarriedDecision
  /** On a follow-up round's finding: the person's own note on their decision (`flow decide --said`). */
  said?: string
  // filled in by reviewView() from confirmation_reach / _impact (the app's names)
  likelihood?: 'everyday' | 'realistic' | 'contrived' | null
  likelihood_why?: string
  impact?: 'serious' | 'moderate' | 'minor' | string | null
  impact_why?: string
  evidence?: string
}

/** A failing scenario under the finding it shows, in its own words. `key` is the finding it was before. */
export interface FindingScenario {
  id: string
  key: string
  name: string
  did: string
  expected: string
  actual: string
  note: string
}

/** What an API or command-line test sent and what came back (lib/flowscenarios.py exchanges): the proof shown where
 * there is no screen to take a picture of. Credentials are hidden by the engine. */
export interface Exchange {
  kind: 'http' | 'cli'
  /** The request as sent (method, path, headers, body), or the command run. */
  request: string
  /** The response (status line, headers, body), or what the command printed. */
  response: string
  /** The HTTP status, or the command's exit code. */
  status?: number
}

export interface Scenario {
  id: string
  name?: string
  via?: string
  did?: string
  expected?: string
  actual?: string
  /** What it saw in plain words, beside `actual`'s detail. */
  seen?: string
  /** Why it failed in plain words, when the test pass could tell. */
  why?: string
  result?: string // pass | fail | needs-you | untestable
  note?: string
  file?: string
  line?: number
  screenshots: string[]
  video: string | null
  /** What an API or command-line test sent and what came back, where a UI test has screenshots. */
  exchanges?: Exchange[]
  /** false once the code it ran against changed (test.scenario_diffs); each scenario goes stale on its own. */
  fresh?: boolean
  /** A pass that reran only what the changes since could affect kept this result: why the changes don't reach it, and
   * the commit it ran on (bin/flow test_view). Still not fresh: it ran on older code. */
  kept?: KeptResult
  /** Each step a person or client waited on, with how long the app took (null: not measured). */
  steps?: { name: string; ms: number | null }[] | null
  states_seen?: string[]
  /** What it checked, each with its own result; the person's added checks among them. */
  checks?: ScenarioCheck[]
  mocks?: ScenarioMock[]
  question?: string | null
  proves?: string[]
  /** The decisions (or one of their expectations, "plan:Q1/E2") whose outcome it shows. */
  decisions?: string[]
  /** "you": a case the person added (H1, ...). */
  added_by?: string
  /** When it last ran. */
  ran_at?: string | null
  /** A step waiting on the person (`needs-you`): the page they start at, a path in the app. */
  start?: string | null
  /** "you": the person did the step it was waiting on and said how it went (`flow test --mark`). */
  by?: string
  /** A step waiting on the person: true when what was missing is something Flow can build itself (a client, a
   * stand-in, a script, seed data, a container), false when only the person can do it; absent from older passes. */
  buildable?: boolean
  /** Flow setting this waiting test up by itself after its pass (shared/unblock.ts, lib/flowunblock.py auto_view). */
  self_setup?: SelfSetup
}

/** Flow setting a blocked test up by itself, as status gives it (`test.scenarios[].self_setup`). */
export interface SelfSetup {
  /** queued, planning, setting-up, testing, waiting (its plan waits for the person's go ahead), done, failed, stopped. */
  state: 'queued' | 'planning' | 'setting-up' | 'testing' | 'waiting' | 'done' | 'failed' | 'stopped'
  /** What Flow set up (or is setting up), in a line. */
  summary: string | null
  /** Why it waits for the person, failed or stopped, in a line. */
  why: string | null
  /** Flow went ahead with its plan by itself. */
  went_ahead: boolean
  at: string | null
}

export interface DiscussPoint {
  id?: string
  decision?: string
  status?: string
  finding?: string
  /** The follow-up round a new finding was raised from (`flow followup --raise`). */
  round?: number
  file?: string
  line?: number
  note?: string
  summary?: string
  /** Where it came from on a review: `own` (Add a finding), `app_screen` (the browser pane), `walkthrough` (a
   * highlight or a walkthrough item), or none (the conversation). */
  source?: string
  /** The walkthrough item or passage it is about (`raise:2`, {quote, part}). */
  about?: string | { quote?: string | null; part?: string | null } | null
  page?: string
  screenshot?: { id: string; name: string } | null
}

export interface Decision {
  subject: string
  source: string // plan | plan_review | deviation | review_fix_loop | discuss
  question: string
  answer: string
  reason: string
  ref: { file: string; anchor?: string } | null
  at?: string | null
  status: 'current' | 'superseded'
  pending?: boolean // a fix decided, not made yet
}

export interface TaskStatus {
  task: {
    name: string
    folder: string
    kind: string
    title: string
    ticket?: string
    request?: string
    branch: string
    worktree: string
    created?: string
  } | null
  branch?: string
  worktree?: string
  /** The ticket the card was started from: `{source, key, title, url, state}` (read with ticketRef). */
  ticket?: unknown
  stages?: StageInfo[]
  /** Each thread the card has (a finding's, a walkthrough item's, a decision's or evidence's): its turns, by key. */
  threads?: Record<string, number>
  /** Each passage thread (`ask:<hash>`, a passage highlighted on the card) and its first message, which quotes it. */
  passages?: Record<string, string>
  /** The card's extra chats, open and closed (shared/chats.ts toCardChats reads them); absent from an older flow. */
  chats?: unknown
  /** The engine's next step; `state` and `stopped` feed the Next panel (shared/stages.ts EngineNext). */
  next?: { action: string; why: string; state?: string; stopped?: { command: string; why: 'interrupted' | 'failed' | 'signin_expired'; tool?: 'claude' | 'codex' | null; error: string | null; action: string | null } | null }
  running?: { lock: string; command: string; pid: number }[]
  events?: number | false
  phase?: Phase
  needs_you?: NeedsYou[]
  /** Stops set aside on this card (`flow dismiss`, Not needed for this review) that still hold: no_stack here still
   * means nothing was tested in a browser. Absent from an engine older than the dismiss route. */
  dismissed_stops?: string[]
  plan?: PlanView | null
  run?: RunView
  findings?: { open: Finding[]; blocking?: string[]; error?: string | null; folded?: unknown[]; stale?: unknown[] | boolean
    /** Findings with a decision saved while Flow was busy, waiting for its work to end. */
    queued?: string[]
    /** Every finding that needs the person is decided and a fix waits: the fixes start (one pass for all of them). */
    fixes_due?: boolean }
  test?: {
    status: string
    skipped: string | null
    failed: string[]
    report: string | null
    scenarios: Scenario[]
    skipped_code?: string | null
    /** The cases the person added in plain words, drafts and kept ones (lib/flowscenarios.py). */
    added?: AddedCases
    /** The last pass ran only the project's own tests (no app to run). */
    suite_only?: boolean
    /** While a pass runs: which scenarios, and their results so far. */
    running?: TestRun | null
    /** Behaviours Show it working was asked for while something held the card: they go as one run once it is free
     * (lib/flowapi.py queue_next). */
    show_queue?: string[] | null
    /** Test again asked while something held the card: every scenario (`all`), or these; they start by themselves once
     * it is free (lib/flowapi.py retest, queue_next; read with shared/retest.ts). */
    retest_queue?: { all: boolean; scenarios: string[] } | null
    /** When every scenario last ran, and whether the code is still what that pass ran on (bin/flow test_view). */
    full?: { at: string | null; fresh: boolean } | null
    /** What Flow tests by itself once the code has settled (lib/flowautoprove.py; read with autoProveOf). */
    auto?: unknown
  }
  discuss?: { points: DiscussPoint[] }
  decisions?: Decision[]
  pr?: PrInfo | null
  // review tasks (design.md section 8, as built)
  triage?: Triage
  comments?: ReviewComments
  followup?: Followup
  pages?: { name: string; href: string }[]
  // the slot the change runs in, for Preview
  slot?: Slot | null
  /** On a review: whether Flow runs the PR's code (lib/flowtrust.py). Only when its author is the repository's owner,
   * a member or a collaborator (`by: member`), or once the person allowed it (`by: you`); otherwise `why` says so and
   * Run their code (the run-code action) allows it. Absent from an engine older than that rule. */
  run_code?: RunCode | null
  /** On the card that set its repository up, when the setup left the person something to do (STACK.md). */
  stack_setup?: { left: string[]; summary: string | null } | null
  /** The card's cleanup once it is done (lib/flowdone.py view; read with toDone, shared/done.ts). */
  done?: unknown
  /** The card's repositories, its own first, each with its PR (design.md section 20; read with toCardRepos). */
  repos?: unknown
  /** Each repository against its base branch, and the update from it running or waiting (design.md section 36; read
   * with toBase, shared/base.ts). */
  base?: unknown
  /** What a running command is doing now, as the engine keeps it (read with toWorking, shared/progress.ts). */
  working?: unknown
  /** A review's comments being drafted (`flow comments --draft-only`), on their own: drafting runs beside a test pass,
   * whose progress `working` then shows (read with toWorking; absent from an older engine). */
  drafting?: unknown
  /** The approved plan, open to change (`flow plan --reopen`, design.md section 25): the change is back in Planning and
   * nothing builds until the new plan is approved or the old one kept. Absent, or null, otherwise. `changed`: plan.md
   * differs from the approved plan (absent from an older engine). */
  replan?: { open: boolean; at: string | null; why: string | null; changed?: boolean } | null
  /** What the person chose in the chat to put on the pull request, waiting for Flow to open the PR or push to it. */
  pr_additions?: PrAddition[]
}

/** A comment, or a line for the description, kept for the pull request (`flow pr --add`); nothing is posted yet. */
export interface PrAddition {
  id: string
  where: 'comment' | 'description'
  body: string
  at: string | null
}

export interface FlowEvent {
  seq: number
  at: string
  type: string // stage | needs_you | ready | notice | command
  stage?: string
  status?: string
  was?: string | null
  code?: string | number
  message?: string
  command?: string
  pid?: number
  error?: string
  keys?: string[]
  decisions?: string[]
  /** A test pass's end: what it ran, by result. */
  tested?: TestedCounts
  [key: string]: unknown
}

export interface DoctorItem {
  level: 'ok' | 'warn' | 'fail'
  area: string
  message: string
  fix: string | null
  // flow doctor's items as data (S1): a stable id, whether setup must get it green, and the fix this Mac can run.
  id?: string
  required?: boolean
  action?: DoctorAction | null
  /** docker.running: the container runtime in use (Docker Desktop, OrbStack, ...). */
  runtime?: string | null
  /** install.link: the program a terminal runs as `flow` (resolved), null when it finds none. */
  terminal?: string | null
  /** install.skills.*: how many of the skills not linked here are links into another copy of Flow. */
  elsewhere?: number
  /** stacks.<name>: what the app's setup left for the person (the profile's left_for_you). */
  notes?: string[]  /** signin.claude, signin.codex: the sign-in ends soon or has ended (lib/flowsignin.py). */
  signin?: SignInEnd | null
  /** agents.chosen: the AI tools this machine uses, and each one's state there (setup's first question). */
  used?: string[]
  tools?: Partial<Record<'claude' | 'codex' | 'gemini', { installed?: boolean; signed_in?: boolean }>>
}

export interface DoctorAction {
  kind: 'install' | 'signin' | 'command' | 'form' | 'open'
  step?: string
  argv?: string[]
  fields?: string[]
}

import type { DoneView } from './done'

export interface TaskSummary {
  name: string
  next?: { action: string; why: string; state?: string } | null
  kind: 'build' | 'review'
  pr: PrRef | null
  title: string
  branch: string
  worktree: string
  phase: Phase
  needsYou: number
  running: boolean
  /** How many blocked tests Flow is setting up by itself now (a step stop with only those does not count in
   * needsYou); the tile shows it working. */
  settingUp?: number
  progress: number // 0..1 through the stages
  /** The ticket the card was started from, if any. */
  ticket?: TicketRef | null
  created?: string | null
  /** The repository's folder name. */
  repo?: string | null
  /** Every repository of a card that spans several, each with its PR (design.md section 20). */
  repos?: CardRepo[]
  /** Where the card runs when the boards merge several machines (design.md section 13): null for this Mac, else the
   * machine's name; absent when only this Mac is known. */
  machine?: string | null
  /** Once the card is done: its cleanup, running or what it removed (design.md section 23). */
  done?: DoneView | null
  /** What a running command is doing now: how far along, and roughly how long is left (shared/progress.ts). */
  working?: Working | null
}

export interface MachineInfo {
  // 'none': Flow cannot run yet (or did not answer); the app shows Set up this Mac, never demo cards.
  source: 'fixtures' | 'service' | 'none'
  /** The engine the app runs: the copy it came with, or a checkout from FLOW_APP_ENGINE. Null only in a dev build. */
  engine?: { origin: 'bundled' | 'dev'; commit: string | null; root: string; dirty?: boolean } | null
  flowVersion: string | null
  /** The app's own version (package.json), shown on This Mac with the engine's commit in its tooltip. */
  appVersion?: string
  doctor: DoctorItem[]
  note?: string
}

// One line of a conversation transcript: Claude's own stream-json events, flow's wrapper events, and the user's
// messages as the app sent them.
export type StreamLine = Record<string, unknown> & { type: string }

export type ActionName = 'approve' | 'run' | 'test' | 'finish' | 'pr' | 'stop' | 'draft' | 'post' | 'followup' | 'review' | 'merge-check'
  /** Bringing in the base branch (design.md section 36), and the person's Push or Undo of what Flow resolved. */
  | 'update-base' | 'update-base-push' | 'update-base-undo'
  /** Run their code: allow Flow to run a PR whose author it does not trust, then test it (`flow review --run-code`). */
  | 'run-code'
  /** Changing an approved plan: open it to change, or keep the one approved before. */
  | 'reopen-plan' | 'keep-plan'

export interface RunCode {
  allowed: boolean
  by: 'member' | 'you' | 'no_pr' | 'build' | null
  /** The authors Flow does not trust. */
  authors: string[]
  why: string | null
}

export interface ActionOptions {
  hold?: number[] // drafts not to post
  /** test: rerun just these scenarios (T3, X1); the others' results stand. */
  only?: string[]
  /** test: show these behaviours working in the app (R6, J1), with a test Flow writes for each one that has none. */
  show?: string[]
}

/** A new card: a description in the person's words, or a ticket ref (an ID or a link) a connected source reads. */
/** POST /api/cards (design.md section 14): a checkout here (`repo`) or a GitHub repository flow clones first. */
export interface CardRequest {
  repo?: string
  github?: string
  base?: string
  branch?: string
  ticket?: string
  /** What the person wrote: the first planning message. */
  description?: string
  /** Files uploaded for that message, before there is a card. */
  attachments?: string[]
  /** A card across several repositories (design.md section 20): each with its base, the card's own first. Replaces
   * repo, github and base. */
  repos?: CardRepoRequest[]
  /** Where it runs (design.md section 13): "auto" lets flow choose, "local" is this Mac, else a machine's host. */
  machine?: string
}

export type DecisionChoice = 'fix' | 'drop' | 'note' | 'defer' | TriageChoice | 'undecided'

export interface BatchDecision {
  key: string
  decision: TriageChoice | 'undecided'
  note?: string
  /** The person's own note on the decision (how the comment should read, why it was dropped); "" clears it. Given
   * without `note`, only the note on the decision already made changes. Only for an engine whose status says
   * `triage.notes`. */
  said?: string
}

export interface Slot {
  url: string
  running: boolean
  number: number | string
  stack?: string // not reported by the engine yet
}

// ------------------------------------------------------------------------------------------------ the PR

export type PrState = 'open' | 'draft' | 'merged' | 'closed'

/** The task's PR as status carries it (design.md section 7); older engines give only url and title. */
export interface PrInfo {
  url: string | null
  title: string | null
  number?: number | null
  state?: PrState | null
  source?: 'flow' | 'github' | null
  checked?: number | null // when the service last asked GitHub
  head_sha?: string | null
  author?: string | null
  owner?: string | null
  repo?: string | null
  base?: string | null
  head?: string | null
  /** flow's PR details (lib/flowgithub.py pr_details()), when it has them; read with toPrDetails(). */
  checks?: unknown
  review_decision?: string | null
  conflicts?: boolean
  [detail: string]: unknown
}

/** A PR the app can show and open: always a URL and a number; its CI, review decision and conflicts when known. */
export interface PrRef {
  url: string
  number: number
  title: string | null
  state: PrState | null
  ci?: 'passing' | 'failing' | 'running' | null
  review?: 'approved' | 'changes_requested' | 'review_required' | null
  conflicts?: boolean
}

// ------------------------------------------------------------------------------------------------ reviews

export type TriageChoice = 'comment' | 'drop' | 'ask'

export interface TriageDecision {
  id: string
  key: string
  decision: TriageChoice
  note?: string
  reason?: string
  /** The person's own note on it, in a line: how the comment should read, or why they dropped it. */
  said?: string
  verdict?: string
  file?: string | null
  line?: number | null
}

/** The decision that stands for a later finding restating one already decided (bin/flow carried_from). */
export interface CarriedDecision {
  decision: TriageChoice | 'posted'
  /** Where it was decided: "review" (your first review) or "round<n>". */
  source?: string
  /** The person's own note on it. */
  said?: string
  /** Why it was dropped, as recorded (never the app's own "dropped in the app"). */
  reason?: string
}

export type TriageGroupName = 'judgment' | 'defect' | 'cleanup' | 'unsure'

export interface Triage {
  groups: { name: TriageGroupName; keys: string[]; by_likelihood?: { likelihood: string; keys: string[] }[] }[]
  decisions: TriageDecision[]
  started: boolean
  complete: boolean
  undecided: string[]
  /** The round what is decided now goes up in (bin/flow open_round): 1 until your first comments are up. */
  round?: number
  /** The engine keeps the person's own note on a decision (`said`); absent from an older one, which has no Add a note. */
  notes?: boolean
}

export interface Draft {
  n: number
  ids: string[]
  file: string | null
  line: number | null
  body: string
  posted: boolean
  /** Written for a decision that changed or went since, or before the person said more in its finding's thread (and
   * not edited since) (flow status): the app drafts it again, and only it. */
  stale?: boolean
  /** With `stale`: what moved, its decision or its finding's conversation. */
  stale_reason?: 'decision' | 'conversation'
  /** With `stale`: names what it is stale against, so it is drafted again once per change (draftsDueKey). */
  stale_key?: string
  url?: string | null // the posted comment on GitHub
  link?: string | null // the PR's code at file:line
  /** A comment made on a screen of the PR's running app: the page's path, and its screenshot in the task's attachments
   * (fileUrl(task, `attachments/${id}`)). GitHub's API takes no images, so it is added to the posted comment by hand. */
  page?: string | null
  screenshot?: { id: string; name: string } | null
}

/** The browser pane's "Comment on this screen" as a comment draft (POST /api/tasks/<id>/comment-drafts): the
 * screenshot's attachment id (POST /api/tasks/<id>/attachments) and the page's path. */
export interface ScreenComment {
  screenshot: string
  path: string
}

/** A finding the reviewer raises themselves (Add a finding, a highlight, the pane's Raise a finding): their words, and
 * where it is when they know (POST /api/tasks/<id>/comment-drafts {own: true, …}). Flow drafts its comment with the
 * others. */
export interface OwnFinding {
  text: string
  file?: string | null
  line?: number | null
  /** An uploaded attachment's id, and the page's path, from the pane. */
  screenshot?: string | null
  path?: string | null
}

export interface PostedComment {
  ids: string[]
  file: string | null
  line: number | null
  body: string
  url: string | null
  at?: string | null
  link?: string | null
  /** The round it went up in: 1 is your first review. */
  round?: number
}

export interface ReviewComments {
  drafts: Draft[]
  posted: PostedComment[]
  posted_keys: string[]
  to_draft: string[] // finding ids raised in triage with no draft yet
  pr_moved: boolean
}

export type PointStatus = 'open' | 'addressed' | 'partly' | 'pushed-back' | 'reopened'

/** A comment on a review thread, as GitHub has it. */
export interface ThreadReply {
  author: string | null
  body: string
  url?: string | null
  created?: string | null
}

export interface CommitRef {
  sha: string
  subject: string
}

/** One follow-up round's verdict on a comment you posted (bin/flow cmd_followup). */
export interface PointRound {
  round: number
  status: string
  what_changed?: string
  reason?: string
  /** What the author said on the thread that round. */
  replies?: ThreadReply[]
  /** The round's commits that touched the comment's file. */
  commits?: CommitRef[]
  /** The reply Claude drafted for you to post on the thread after that round. */
  reply?: string
}

export interface FollowupPoint {
  id: string
  body: string
  file: string | null
  line: number | null
  /** The follow-up round it was posted after: 0 is your first review. */
  raised?: number
  status: PointStatus
  thread_url?: string | null
  link?: string | null
  history: PointRound[]
  /** What you replied on its thread after a round. */
  replied?: { round: number; text: string; url: string | null; resolved: boolean }[]
  /** Its thread as GitHub has it now; `new`: the author's comments no round has read yet. */
  thread?: { id?: string | null; resolved: boolean; outdated: boolean; comments: ThreadReply[]; new: number } | null
}

export interface FollowupRound {
  n: number
  at: string | null
  from?: string | null
  to?: string | null
  needs: number
  commits?: CommitRef[]
  findings?: number | null
}

/** What the latest round's own review found that no comment of yours covers. */
/** A follow-up round's own finding, whole (what goes wrong, who it hits, the fix), as the Findings tab shows it in its
 * round. `round` is the follow-up round that found it (1 is your second round); `key` is `round<n>:<finding key>`. */
export interface RoundFinding extends Omit<Partial<Finding>, 'key' | 'id' | 'title' | 'file' | 'line' | 'round'> {
  id: string
  key: string
  title: string
  file: string | null
  line: number | null
  severity?: string
  fix?: string
  round: number
  /** Kept as a comment to post. */
  raised: boolean
  /** The person's decision on it; absent from an engine older than deciding it on Findings (API level 15). */
  decision?: 'comment' | 'drop' | 'ask' | null
  /** The discussion point that holds the decision, and the comment's draft. */
  point?: string | null
}

export interface Followup {
  rounds: FollowupRound[]
  points: FollowupPoint[]
  author_pushed: boolean
  /** Since the commit you last reviewed: `round` 0 is your first review; `commits` null when GitHub has not said. */
  since?: { from: string | null; round: number; commits: CommitRef[] | null } | null
  findings?: RoundFinding[]
  /** What keeps it your turn after your review is up: the latest round's replies not posted, and the findings new to
   * decide (keys). Absent from an older engine. */
  replies_due?: boolean
  undecided?: string[]
  /** Flow checking the author's new commits by itself (lib/flowautoreview.py; read with autoReviewSoon). */
  auto?: unknown
}

export interface WaitingPr {
  url: string
  number: number
  title: string
  author?: string
  repo?: string // owner/name
  repoPath?: string // the local checkout it was found in
  updatedAt?: string
  draft?: boolean
}

export interface ReviewRequest {
  repo: string
  pr: string
  /** Other repositories' PRs the review covers too (design.md section 20): checked out and linked before it reads. */
  related?: string[]
}

/** The agent's browser as flow reports it (GET /api/browser): its debugging endpoint while it runs. */
export interface BrowserInfo {
  running: boolean
  endpoint: string | null
  /** The machine that browser runs on (a card elsewhere; design.md section 13); absent for this Mac. The live view
   * reaches its endpoint through that machine's forward. */
  machine?: string | null
}

// ------------------------------------------------------------------------------------------------ live pane

export interface LiveFrame {
  data: string // base64 JPEG
  width: number // the page's CSS pixel size the frame shows
  height: number
}

export interface LiveStatus {
  state: 'connecting' | 'live' | 'none' | 'closed' | 'error'
  url?: string
  title?: string
  message?: string
  takenOver: boolean
}

/** One input event from the pane, in the frame's own coordinates (0..1 of its width and height). */
export type LiveInput =
  | { kind: 'mouse'; type: 'down' | 'up' | 'move'; x: number; y: number; button?: 'left' | 'middle' | 'right'; clickCount?: number; modifiers?: number }
  | { kind: 'wheel'; x: number; y: number; deltaX: number; deltaY: number; modifiers?: number }
  | { kind: 'key'; type: 'down' | 'up'; key: string; code: string; keyCode?: number; modifiers?: number }
