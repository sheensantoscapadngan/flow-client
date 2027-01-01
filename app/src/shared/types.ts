import type { CardRepo, CardRepoRequest } from './multi'
import type { ToolId } from './models'
import type { TicketRef } from './tickets'
import type { Working } from './progress'
import type { SignInEnd } from './signins'
import type { OpenView } from './open'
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
  status: string // pending | running | done | failed | blocked | incomplete | stale | revise | stopped (saved as running, its process gone)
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
  /** plan_changed: whether the hand edit, made after the build, changes the plan's criteria or decisions (Make the
   * code match, `action` change-match); a wording edit is accepted with no stop; null: a plan approved by an older
   * Flow, so unknown (Approve the change, as before). */
  scope_changed?: boolean | null
  /** plan_changed: Flow kept the approved plan, so Undo my edit can put it back. */
  undo?: boolean
  /** change_of_direction: the decision made after the build that changes what the change is for, and its words. */
  decision?: string
  chosen?: string | null
  /** app_not_started: why it didn't start, in a few plain words, when Flow can tell from the service's log
   * ("backend can't find @acme/widgets, even after a rebuild"); `detail` keeps the log's own line. */
  cause?: string | null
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
  /** Its tool refused the model its role is set to (bin/flow refused_model): `says` is then the plain reason naming
   * the tool, the model and the role, and this is what the role would switch to, as on a card's own stop. */
  model?: import('./models').RefusedModel | null
}

export interface OpenDecision {
  id: string
  question: string
  recommended: string | null
  /** The answers worth choosing between, the recommended one among them; empty on a plan written without them. */
  options?: string[]
  answer: string | null
  /** Answered already on this card another way (bin/flow questions_answered): where its `answer` comes from. */
  answered_by?: QuestionAnswer | null
  /** Open, but alike something the person answered on this card: offered in one click ("Use this answer"). */
  earlier?: QuestionAnswer | null
  /** Answered by the person on the card (an option on Decisions, their own words, its thread): the record's decision
   * that is its answer, from the click (bin/flow questions_answered, shared/planquestions.ts). */
  recorded?: string | null
  /** That answer is not in plan.md yet: the plan's conversation writes it in. */
  taking_in?: boolean
  /** While taking in: what plan.md says instead, if anything. */
  plan_says?: string | null
  /** When the answer starts to matter and to whom (the plan-task skill); absent on a plan written before. */
  when?: string | null
  /** What each answer means, in the options' order (the plan-task skill); absent on a plan written before. */
  outcomes?: DecisionOutcome[]
}

/** What one answer to an open decision means for the people it touches: "Only a link" → "Large exports arrive …". */
export interface DecisionOutcome {
  option: string
  then: string
}

/** An answer on the card that answers a plan question (lib/flowcarry.py question_answer). */
export interface QuestionAnswer {
  id: string | null
  kind: string | null
  question: string | null
  answer: string | null
  at?: string | null
}

export interface PlanReviewFinding {
  id: string
  severity: string
  status: string // open | resolved | withdrawn
  title?: string
  problem?: string
  consequence?: string
  suggestion?: string
  /** How it is known (shared/verified.ts): `confirmed` (its claim about the code checked), `plan` (about the plan's own
   * text: nothing to check), or `unchecked` (the check failed, or left it `unsure`: shown with the quiet mark). */
  verified?: 'confirmed' | 'observed' | 'unchecked' | 'plan'
  /** `about: plan`: the review said it is about the plan's own text. */
  about?: string
  confirmation_verdict?: string | null
  confirmation_evidence?: string | null
  /** false: the check left it unsure, so it asks nothing (bin/flow plan_finding_checked). */
  counts?: boolean
}

/** The person's answer to one plan review finding: change the plan (`text`: how, may be empty) or keep it (`text`: why). */
export interface PlanFindingAnswer {
  answer: 'change' | 'keep'
  text: string
  at?: string
  /** Flow's own answer, to a finding that changes nothing about what the software does (bin/flow flow_settles): the
   * person's to change until the plan is revised. Absent: the person's. */
  by?: 'flow'
}

/** `flow revise-plan` for a round's answers: running, done, failed (`error`) or stopped part-way; `review_error`: the
 * plan was revised but the plan review after it did not finish. */
export interface PlanRevise {
  round?: number | null
  status: 'running' | 'done' | 'failed' | 'stopped'
  error?: string
  review_error?: string
}

/** What answering a plan review finding answered (POST /api/tasks/<id>/plan-review/answers): how many are answered,
 * which serious ones still need one, and whether the revise pass started (`revise`) once none do. */
export interface PlanAnswerResult {
  id: string
  answer: 'change' | 'keep' | null
  text: string
  round?: number | null
  answered: number
  needed: string[]
  due: boolean
  revise?: { started: boolean; error?: string }
}

/** A plan review finding the change had already settled (bin/flow plan_review_syncs): never asked. `source` says where
 * (discussion: discuss-notes.md's point `ref`; deviation: deviations.md's DEV-n; record: a decision on the record;
 * built: a file of the built code), `quote` what was settled, `applied` whether Flow brought the plan in line with it
 * yet (`error` when that pass failed). */
export interface PlanSynced {
  id: string
  title?: string
  severity?: string
  source: 'discussion' | 'deviation' | 'record' | 'built' | string
  ref: string
  quote?: string
  by?: 'review' | 'cited' | 'criteria'
  applied: boolean
  error?: string | null
}

/** An earlier round's answer to a plan review finding the engine knows again (bin/flow plan_review_answers `earlier`,
 * lib/flowcarry.py): `id` the finding it was given to then, `answer` what it was, `text` the person's words, `tier`
 * earlier (reworded) or carried (the same finding, its answer a Change the review still raises), `why` changed when
 * the plan text it rested on changed. */
export interface PlanEarlierAnswer {
  id: string
  round: number
  answer: 'change' | 'keep'
  outcome?: string
  text: string
  title?: string
  tier?: 'carried' | 'earlier'
  why?: 'changed' | 'reworded' | null
  unchanged?: boolean | null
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
    /** The person's answers to its open findings this round, from the Plan review rows (bin/flow plan_review_answers);
     * absent from an older engine. */
    answers?: Record<string, PlanFindingAnswer>
    /** Every answer the revise waits on is Flow's own: nothing here waits on the person. */
    flow_due?: boolean
    /** Open findings the plan keeps from an earlier round's Keep the plan, with its reason (they count as answered). */
    kept?: string[]
    /** The serious open findings with no answer yet. */
    needed?: string[]
    /** Every serious one answered and the plan not revised for them yet: `flow revise-plan` has work to do. */
    due?: boolean
    /** The pass that revises the plan with this round's answers. */
    revise?: PlanRevise | null
    /** The review of the current plan stands only on findings the person kept: the plan can be approved. */
    answered?: boolean
    /** The way to change the plan a finding's thread settled ("How to change the plan:"), by finding id. */
    agreed?: Record<string, string>
    /** Open findings the change had already settled, with their source: listed, never asked, never blocking. */
    synced?: PlanSynced[]
    /** The review is about the plan as it stands for approving (a change built on the approved plan whose plan changed
     * since included); absent from an older engine. */
    live?: boolean
    /** A finding the round raised twice, under the one it repeats (by id): never a row of its own. */
    folded?: Record<string, string>
    /** A finding that asks what an open plan question asks, under that question (by id): the question's answer settles
     * it, so it is never a row of its own. */
    asks?: Record<string, string>
    /** An earlier round's answer to the same finding that does not carry by itself (reworded, or the plan text it rested
     * on changed since: `unchanged` false), by finding id: the row offers it, kept in one click. */
    earlier?: Record<string, PlanEarlierAnswer>
    /** The rounds whose answers are asked again because the plan text they rested on changed since. */
    changed?: number[]
    /** A finding kept before (an earlier round's Keep the plan carried over, under its id or reworded): its reason. */
    kept_text?: Record<string, string>
  } | null
  /** The plan's answers to the plan review's findings; `round` is the review round answered (shared/planreview.ts). */
  responses?: { id: string; outcome: string; text: string; round?: number | null; by?: 'flow' }[]
  approved?: boolean
  /** The build the person asked for with Build, kept while the plan review's findings wait on them: the plan it
   * stands for, or null. Flow goes on to it once nothing waits on them (design.md section 56). */
  build_asked?: string | null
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
  /** The key of the finding this one repeats, reworded in a later round under a new key (bin/flow ledger_same,
   * lib/flowcarry.py fold): counted once with it. */
  same?: string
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

/** One place a folded finding was also found (bin/flow also_entry): the current reviews, a review of older code, the
 * branch's own `flow review`, the fix rounds' deferred list, a merge check, or a failing test. */
/** Something the walkthrough raises that is the same problem as the row it is folded under (lib/flowattention.py
 * fold_problems, bin/flow fold_choices): the row says it, and one answer settles both. */
export interface Restated {
  /** Its key: `risk:RK1`, `raise:RP1`, `fault:J1`. */
  id: string
  kind: 'risk' | 'raise' | 'fault'
  title: string
}

export interface FindingAlso {
  found_in: 'current' | 'stale' | 'own_review' | 'deferred' | 'merge' | 'test'
  review?: string
  key?: string
  title?: string
  /** A failing test's scenario id and name. */
  scenario?: string
  name?: string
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
  /** A confirmed finding of a review of older code whose own code (the lines it is about) changed since, worked out
   * by the engine per finding (bin/flow finding_changed). It stays listed and decidable; the list says it once. */
  changed?: boolean
  round?: number
  deferred_reason?: string
  confirmation_verdict?: string
  confirmation_evidence?: string
  /** How it is known, set by the engine (shared/verified.ts): confirmed against the code, observed in a test run, or
   * unchecked (shown with the quiet "Not checked against the code" mark, never holding anything up). */
  verified?: 'confirmed' | 'observed' | 'unchecked'
  /** A failing test Flow explained: its title, cause and fix are the model's reading of it, not checked. */
  explained?: boolean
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
  /** A build finding decided (`findings.decided`, bin/flow decided_views): what was chosen other than with a fix, and
   * the reason given; or a fix made (`made`), with the person's line on how. */
  decided?: { choice: 'drop' | 'note' | 'defer' | 'fix'; reason?: string | null; made?: boolean }
  /** Where its decision (a fix waiting, or `decided`) was made when not on its row: in its own conversation
   * (bin/flow finding_decided), which the row says. */
  decided_in?: 'thread'
  /** How the person wants the pending fix made, in their words (Fix it's line). */
  fix_note?: string
  /** The way to fix it the finding's thread settled, in one line (its "How to fix it:" line, bin/flow cmd_thread). */
  agreed_fix?: string
  /** How the fix will be made: the person's line on how (Fix it's) or what the thread settled, the newer (bin/flow
   * open_finding_view). */
  fix_how?: { text: string; from: 'you' | 'thread' }
  /** The review's own title, when the confirmation gave the finding a plain one (`title`). */
  review_title?: string
  /** Decided under the key an earlier check gave it, the code there changed since (bin/flow with_earlier): Keep that
   * decision records it again. */
  earlier?: EarlierDecision
  // review findings
  unsure?: boolean
  link?: string | null // the PR's code at file:line
  also_found_by?: string[]
  /** The repeats merged under this finding (bin/flow fold_findings): each one's review and where it was found. */
  merged?: { id: string; key: string; review?: string | null; title?: string | null; file?: string | null; line?: number | null; link?: string | null }[]
  /** On a review, the failing end-to-end scenarios that show this finding's problem (bin/flow attach_scenarios): its
   * proof, never findings of their own. */
  scenarios?: FindingScenario[]
  /** A failing scenario that is a finding of its own (no finding it shows): its id. */
  scenario?: string
  /** It restates a finding of an earlier round (that one's key), whose decision stands: not shown as new. */
  same_as?: string
  /** Where else the same problem was found, folded under this one (bin/flow fold_sources, design.md "Answered
   * once"): its row says "Also found by …" once, and a decision on it settles them all. */
  also?: FindingAlso[]
  /** The walkthrough's risks, points worth raising and faults that restate it (bin/flow fold_choices): decided with it,
   * never asked on their own. */
  choices?: Restated[]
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

/** A decision made on a finding under the key an earlier check gave it (bin/flow with_earlier). */
export interface EarlierDecision {
  /** The key it was decided under. */
  key: string
  point?: string
  choice: 'fix' | 'drop' | 'note' | 'defer'
  /** What was recorded with it: the person's words, or Flow's line for it. */
  note?: string
  /** What Keep that decision records: the person's own words, if they gave any. */
  reason?: string
  decided?: string
  /** The code the decision saw is still there, as it was. */
  unchanged: boolean
  /** Its tier (lib/flowcarry.py, design.md "Answered once"): `carried` stands, settled silently; `earlier` is asked
   * again with this decision to keep. Absent from an older engine, where `unchanged` said it. */
  tier?: 'carried' | 'earlier'
  /** Why a tier `earlier` one is asked again: the code it rested on `changed`, or it is `reworded` past a silent
   * carry. */
  why?: 'changed' | 'reworded'
  /** What it read then: the title decided on. */
  read?: string
  /** A fix decided then was made. */
  made?: boolean
  /** A fix decided then is not made yet. */
  pending?: boolean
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
  /** How long a request Flow made took to answer, in milliseconds (`flow http`, its saved file's `ms`). */
  ms?: number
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
  /** false once what its result rests on changed (bin/flow test_rests: the files its path went through, since it ran;
   * with no record of them, the app's code; docs and tests do not count). Worked out from the code alone, whatever a
   * pass judged. Each scenario goes stale on its own. */
  fresh?: boolean
  /** It ran on other code than now, which does not reach it (still fresh): counted in the list's one line. */
  older?: boolean
  /** A pass that reran only what the changes since could affect kept this result: why the changes don't reach it, and
   * the commit it ran on (bin/flow test_view). Fresh: the changes do not reach it. */
  kept?: KeptResult
  /** The change no longer does what this test showed (lib/flowproof.py gone: its code left the diff, or a pass said so
   * with a reason): off the story, its result kept. */
  gone?: { why?: string | null }
  /** A failure the person accepted (a discuss point on its failing-test finding): the decision, "drop" or "note". */
  accepted?: string
  /** A replay of it couldn't do a step, and the person has not acted yet (design.md section 41, "A replay that broke";
   * read by shared/replay.ts toReplayBroke). */
  replay_broke?: unknown
  /** What an earlier run left that this result has none of, the newest first: its recording, its pictures, and when it
   * ran (lib/flowearlier.py shown; read by shared/earlier-run.ts toEarlier). Never proof of this result. */
  earlier?: { at: string; video?: string; screenshots?: string[] }[]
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
  /** What stood in for the real thing in a test that passed with it while its real check waits ("Acme Cloud"). */
  stand_in?: string
  /** What its real check asks of the person (lib/flowscenarios.py asks). */
  asks?: StepAsks
}

/** What a waiting test's real check needs, as the pass said it and the engine cleaned it: each part only when asked. */
export interface StepAsks {
  /** The service, as people know it. */
  service?: string
  /** The one command that signs the person in to it on this computer. */
  sign_in?: string
  /** What the secret it needs is ("A test API key"); its value goes only where given keys go. */
  secret?: string
  /** The names only the person knows (a project, a bucket), each with what they gave last time. */
  details: { id: string; label: string; value?: string }[]
}

/** One blocker and the scenarios it holds up, as status gives it (`test.steps`, lib/flowcarry.py step_groups). */
export interface StepGroupView {
  /** What folds them: `login:acme`, `inbox`; null for a reason only the same words fold. */
  key: string | null
  kind: string
  service: string | null
  scenarios: string[]
}

/** Flow setting a blocked test up by itself, as status gives it (`test.scenarios[].self_setup`). */
export interface SelfSetup {
  /** queued, planning, setting-up, set-up (set up, not tested again: that is the person's Test again), waiting (its
   * plan waits for the person's go ahead), failed, stopped; testing and done from an older Flow, which tested it
   * again by itself. */
  state: 'queued' | 'planning' | 'setting-up' | 'set-up' | 'testing' | 'waiting' | 'done' | 'failed' | 'stopped'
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
  /** The pictures the person attached to a finding of their own (what they saw), in the task's attachments
   * (fileUrl(task, `attachments/${id}`)). Every agent that reads the finding gets them; none is ever posted. */
  pictures?: { id: string; name: string }[]
  /** A change in what it does decided after the build (design.md section 25): the record's decision it makes. */
  change_of?: string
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
  /** The first tests, run beside the reviews where the repository asks for it (bin/flow early_view; read with
   * shared/early.ts firstTests). Absent without any, and from an older flow. */
  early?: { status?: string; why?: string | null; started?: string | null; finished?: string | null; changed?: boolean; tests?: unknown } | null
  /** Each thread the card has (a finding's, a walkthrough item's, a decision's or evidence's): its turns, by key. */
  threads?: Record<string, number>
  /** Each passage thread (`ask:<hash>`, a passage highlighted on the card) and its first message, which quotes it. */
  passages?: Record<string, string>
  /** The changes proposed on what the card shows, by the conversation they were worked out in, oldest first
   * (shared/changethis.ts); absent from an older flow. */
  changes?: Record<string, import('./changethis').ItemChange[]>
  /** The card's extra chats, open and closed (shared/chats.ts toCardChats reads them); absent from an older flow. */
  chats?: unknown
  /** The engine's next step; `state` and `stopped` feed the Next panel (shared/stages.ts EngineNext). */
  next?: { action: string; why: string; state?: string; stopped?: { command: string; why: 'interrupted' | 'failed' | 'signin_expired'; tool?: ToolId | null; error: string | null; action: string | null; model?: import('./models').RefusedModel | null
    /** A sign-in stop said once (bin/flow stopped_view): the card it stopped first, on every other card it stopped. */
    first?: { name: string; title: string } | null
    /** On that first card: how many more cards the same ended sign-in stopped. */
    others?: number } | null
    /** The last attempt that did not finish (bin/flow last_view; read with shared/attempt.ts toLast). */
    last?: unknown }
  running?: { lock: string; command: string; pid: number }[]
  /** What runs on the card now, one entry each, from its owner's registry (design.md section 43; shared/intent.ts):
   * what it is, what it holds or waits for, who started it, where, and how to stop it. Absent from an older engine. */
  entries?: import('./intent').RegistryEntry[]
  /** The person's requests on the card still saved, starting or running, and the ones lately not needed or failed. */
  intents?: import('./intent').CardIntent[]
  /** The ids of the requests this status shows the result of (the card's owner lists the ones applied before the
   * status was built): a click's overlay goes once its id is here (shared/intent.ts shownRequests). */
  applied?: string[]
  /** The engine is building a newer status: this one may be from before what was done since. */
  stale?: boolean
  /** The owner's revision of the card's live state: a push or read older than the one shown is ignored. */
  rev?: number
  /** Its build was approved while its machine had no turn free (design.md section 55): `asked`, when; the card's
   * owner saves the build, which starts by itself at its turn (shared/turn.ts). */
  line?: { asked?: number | null } | null
  events?: number | false
  phase?: Phase
  needs_you?: NeedsYou[]
  /** Stops set aside on this card (`flow dismiss`, Not needed for this review) that still hold: no_stack here still
   * means nothing was tested in a browser. Absent from an engine older than the dismiss route. */
  dismissed_stops?: string[]
  plan?: PlanView | null
  run?: RunView
  /** What needs the person on the card now, as one list (bin/flow open_items, design.md "One list of what needs you"):
   * every tab count, the Reviews label and the Next panel read it (shared/open.ts). Absent from an older engine. */
  open?: OpenView
  /** The app's own mark (shared/steady.ts), never the engine's: the parts shown as they were because this answer
   * could not build them, carried for at most a minute. */
  carried?: import('./steady').Carried[]
  findings?: { open: Finding[]; blocking?: string[]; error?: string | null; folded?: unknown[]; stale?: unknown[] | boolean
    /** A build card: the findings the person decided other than with a fix (Drop, Note, Later), each with `decided`:
     * its row stays, folded, saying what was decided; and the fixes made (`decided.made`), which the record lists and
     * a failing test that showed one still shows (bin/flow decided_views). Absent from an older engine. */
    decided?: Finding[]
    /** A review card: the findings a newer, confirmed review of the newer code no longer finds, each saying so in
     * `resolved` (bin/flow resolved_findings). */
    resolved?: (Finding & { resolved: string })[]
    /** A review card: how many candidates wait for their check against the code. They are counted, never sent. */
    unchecked?: number
    /** Every finding that needs the person is decided and a fix waits: the fixes start (one pass for all of them). */
    fixes_due?: boolean
    /** The build's reviews or fix rounds still run: what shows is early, needs nobody yet, and `blocking` is empty
     * (bin/flow findings_early). */
    early?: boolean
    /** Found again under a new key and settled by what was decided before, the code there unchanged (bin/flow
     * carried_view): listed apart, needing nothing. */
    carried?: (Pick<Finding, 'key' | 'id' | 'severity' | 'title' | 'review' | 'review_title' | 'file' | 'line'> & { earlier: EarlierDecision })[] }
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
    /** Your step, one ask per blocker: the scenarios waiting on the person folded by what blocks them (the same login,
     * the same inbox; lib/flowcarry.py step_groups). Absent from an engine before it: one box per scenario. */
    steps?: StepGroupView[]
    /** While a pass runs: which scenarios, and their results so far. */
    running?: TestRun | null
    /** Behaviours Show it working was asked for while something held the card: they go as one run once it is free
     * (lib/flowapi.py queue_next). */
    show_queue?: string[] | null
    /** Test again asked while something held the card: every scenario (`all`), or these; they start by themselves once
     * it is free (lib/flowapi.py retest, queue_next; read with shared/retest.ts). */
    retest_queue?: { all: boolean; scenarios: string[] } | null
    /** The tests not seen running since code they rest on changed (each one's `fresh` false), the ones the change no
     * longer does left out: what a run of the tests not seen on this code reruns. */
    changed_since?: string[]
    /** When every scenario last ran, and whether the code is still what that pass ran on (bin/flow test_view). */
    full?: { at: string | null; fresh: boolean } | null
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
  /** What the card owes for the code as it is: the reviews that are not current, the end-to-end pass and why, and what
   * a pass can be narrowed to (bin/flow card_owes; read with shared/owes.ts). Absent from an engine before it. */
  owes?: import('./owes').Owes | null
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
  /** The furthest stage the change has reached, which the stage strip and the board show (design.md section 24): it
   * never goes back, the plan reopened included (that is `replan`). Absent from an older engine. */
  reached?: Reached | null
  /** What the person chose in the chat to put on the pull request, waiting for Flow to open the PR or push to it. */
  pr_additions?: PrAddition[]
  /** Open the PR now: what it passes over while offered, what still runs once it opened the PR. */
  pr_now?: PrNow | null
}

export interface Reached {
  stage: string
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
  tools?: Partial<Record<ToolId, { installed?: boolean; signed_in?: boolean }>>
  /** agents.chosen: the roles each of those tools runs once set up (lib/flowrunners.py roles_by_tool); an older Flow
   * leaves it out. */
  roles?: Partial<Record<ToolId, string[]>>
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
  /** `stopped`: why its last command stopped, while none of its commands runs (shared/stages.ts EngineNext). */
  next?: { action: string; why: string; state?: string; stopped?: { command: string; why: string } | null } | null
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
  /** The furthest stage the change reached (TaskStatus `reached`): its column, which never moves back on its own. */
  reached?: Reached | null
  /** Its first tests, once they are in and until the test pass at the end says more (shared/early.ts): told once. */
  firstTests?: import('./early').FirstSeen | null
  /** Its status could not be read this time, so this is its last tile (shared/steady.ts tileUnread): 'carried' for
   * under a minute, shown as it was; 'unread' after that, saying so, nothing shown running. */
  stale?: 'carried' | 'unread'
  /** Its machine did not answer: the card as that machine last listed it (main/homes.ts). */
  offline?: boolean
  /** Its work waits for one of its machine's turns (design.md section 55): its place in line (1: next) and how many
   * changes the machine works on at a time, each null when not known yet. Its tile says so in place of Running. */
  line?: { n: number | null; of: number | null } | null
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
  | 'update-base' | 'update-base-push' | 'update-base-undo' | 'update-base-accept'
  /** Run their code: allow Flow to run a PR whose author it does not trust, then test it (`flow review --run-code`). */
  | 'run-code'
  /** Changing an approved plan: open it to change, or keep the one approved before. */
  | 'reopen-plan' | 'keep-plan'
  /** After the build (design.md section 25): a hand edit of the plan made into a decision and a fix, or put back; a
   * change of direction made here anyway, or left for a new card (`flow change`). */
  | 'change-match' | 'change-undo' | 'change-here' | 'change-new-card'
  /** The plan revised with the person's answers to the plan review's findings, then reviewed again. */
  | 'revise-plan'
  /** Open the PR now (design.md section 24): commit, push and open it while Flow's checks still run (`flow pr --now`). */
  | 'pr-now'

/**
 * Open the PR now on a build card (`pr_now` in its status, API level 19; an older engine sends none and the app offers
 * nothing). `left`: what is not done yet, in short phrases, while it is offered (the card is built, has no PR, and
 * something still runs or waits on the person); `running`: what Flow still runs ("reviews", "tests"); `waiting`: what
 * the opening waits for (a round of fixes changing the code); `opened`: when it opened the PR; `from`: the stage it was
 * opened from (the stages after it, before In review, were passed over: skipped on the stepper).
 */
export interface PrNow {
  left: string[]
  running: string[]
  waiting?: string | null
  opened?: string | null
  url?: string | null
  from?: string | null
}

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
  /** change-new-card, change-here: only this change of direction (a decision's id), never every one held. */
  decision?: string
  /** finish, pr, pr-now: go on with what is built although the plan has changes not approved (`--anyway`). */
  anyway?: boolean
  /** The engine's own flags for the action, as the owner passes them (Start over: `--force`, `--again`). */
  args?: string[]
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
  /** How many private details Flow replaced in the title and description before it opened the pull request
   * (shared/private.ts); absent when none, and from an engine before the check. */
  private?: number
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
  /** Decided in the finding's own conversation (bin/flow finding_decided), not on its row. */
  decided_in?: 'thread'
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
  /** The pictures the person attached to the findings it raises: Flow's context for drafting it, never posted. */
  pictures?: { id: string; name: string }[]
  /** Not posted yet (bin/flow draft_anchor): the commit it goes up anchored to, the one its finding was found on;
   * whether the PR's head moved past it since (the author pushed: it still goes up there, outdated where its lines
   * changed); and, when that commit is no longer the PR's (a force-push), why it can't go up and what to do. */
  commit?: string
  behind?: boolean
  gone?: string
  /** On a posted one: how many private details Flow replaced in it before posting (shared/private.ts). Its `body`
   * is then the text as it went up. */
  private?: number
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
  /** Uploaded attachments' ids: pictures of what the person saw, attached in the box. */
  pictures?: string[]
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
  /** How many private details Flow replaced in it before posting. */
  private?: number
}

export interface ReviewComments {
  drafts: Draft[]
  posted: PostedComment[]
  posted_keys: string[]
  to_draft: string[] // finding ids raised in triage with no draft yet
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
  replied?: { round: number; text: string; url: string | null; resolved: boolean; private?: number }[]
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
  /** Decided in its own conversation (bin/flow finding_decided), not on its row. */
  decided_in?: 'thread'
  /** The discussion point that holds the decision, and the comment's draft. */
  point?: string | null
}

export interface Followup {
  rounds: FollowupRound[]
  points: FollowupPoint[]
  author_pushed: boolean
  /** Since the commit you last reviewed: `round` 0 is your review (the first, or the whole one run again since a
   * round); `commits` null when GitHub has not said. */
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
