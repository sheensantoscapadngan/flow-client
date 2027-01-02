// A DataSource over app/fixtures/: real `flow status --json` snapshots and events from a stand-in build and a
// stand-in review, played as a small board of demo cards. Buttons move a card along the captured phases the way flow
// would, so the whole slice can be driven (and tested) without the engine's service. Review snapshots are shaped per
// design.md section 6 until R1 lands (see fixtures/review/README.md).
import type { MeaningAsk, ReadSeen } from '../shared/readmarks'
import { fromGithub, githubAnswers, githubBranches } from './fixtures-github'
import { DemoBusy } from './fixtures-busy'
import { legacyIntent } from './intents'
import type { IntentAnswer, IntentBody } from '../shared/intent'
import { standInStatus } from './behaviour'
import { readFileSync, existsSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, normalize } from 'node:path'
import { summarize } from '../shared/logic'
import { servedTaskFile } from '../shared/taskfiles'
import type {
  ActionName,
  ActionOptions,
  BatchDecision,
  BrowserInfo,
  CardRequest,
  Decision,
  DecisionChoice,
  DiscussPoint,
  Finding,
  FlowEvent,
  OwnFinding,
  ReviewRequest,
  SelfSetup,
  StreamLine,
  TaskStatus,
  TaskSummary,
  TriageChoice,
  TriageDecision,
  WaitingPr
} from '../shared/types'
import { toConnections, toTicket, type Ticket, type TicketRef } from '../shared/tickets'
import { githubName, toBranches, toRepoSearch } from '../shared/repos'
import { DemoMachines } from './fixtures-machines'
import { demoName, keepHere } from './terminals'
import { DemoInbox } from './fixtures-inbox'
import { DemoAddress } from './fixtures-address'
import { allSettled, decideStatus, demoDecide, demoFindingsCards, threadFinding } from './fixtures-decide'
import { carriedOver } from './fixtures-carried'
import { withDemoOpen } from './fixtures-open'
import { ANSWER_TURN_MS, questionsLeft, takeBack, takeIn, threadChoice, twoQuestions, withPlanAnswers } from './fixtures-answers'
import { demoPlanningCards, planningStatus } from './fixtures-planning'
import { DemoReadMarks } from './fixtures-read'
import { toAddress, type AddressDecision, type FixOptions } from '../shared/address'
import { toSavedLogins, type SavedLogin } from '../shared/test-logins'
import { DemoMocks } from './fixtures-mocks'
import { DemoRepair } from './fixtures-repair'
import { DemoLanes } from './fixtures-lanes'
import { DemoModels } from './fixtures-models'
import type { LanesPatch } from '../shared/lanes'
import type { ModelsPatch, ToolId } from '../shared/models'
import { DemoProgress } from './fixtures-progress'
import { forwardDemo, withReached } from './fixtures-forward'
import { ChatDemo, DemoPending } from './fixtures-chat'
import { BOOKKEEPING_MS, liveDemo, liveOpening, summarisingDemo, summarisingTurn } from './fixtures-live'
import { DemoBase } from './fixtures-base'
import type { TryAsk } from '../shared/tryit'
import type { Attachment } from '../shared/chat'
import { PICTURES_MAX } from '../shared/attachments'
import type { DataSource, LiveProgress, SessionKind, TurnOptions, Upload } from './datasource'
import { cardRecord, historyOf, intoRepo, recentOf, toRepoRecord, type DecisionRequest, type EvidenceRequest } from '../shared/record'
import { toDraft, type DraftAsk } from '../shared/draft'
import { fixtureDraft } from './fixtures-draft'
import { DemoTests } from './fixtures-tests'
import { DemoTrust } from './fixtures-trust'
import { owesDemo } from './fixtures-owes'
import { DemoFailed } from './fixtures-failed'
import { longPanelDemo } from './fixtures-long'
import { DemoPlanReview } from './fixtures-planreview'
import { DemoStopped } from './fixtures-stopped'
import { CHANGE_CARD, changeCardOn, DemoChange, madeAfterBuild } from './fixtures-change'
import { DemoChangeThis } from './fixtures-changethis'
import { MANY_CARD, manyCardOn, manyCommands, manyFile, manyPage } from './fixtures-many'
import { CHANGE_QUESTION, isBuilt } from '../shared/change'
import { DemoPrNow, PR_NOW_CARD, prNowCardOn } from './fixtures-prnow'
import { DemoSteps } from './fixtures-step'
import { goAhead } from '../shared/unblock'
import type { StepMark, StepUnblock } from '../shared/step'
import type { CaseOp } from '../shared/tests'
import { prRef } from '../shared/review'
import type { CommentDraft } from '../shared/behaviour'
import { applyFlowStep, applyProgress, type StackSetup } from '../shared/stacksetup'
import { MultiDemo } from './fixtures-multi'
import { demoDiff } from './fixtures-diff'
import { DemoDone } from './fixtures-done'
import { withDemoChecks } from './fixtures-checks'
import { DemoRounds } from './fixtures-rounds'
import { DemoLater } from './fixtures-later'
import { keptCards, keptOver } from './fixtures-kept'
import { withReaderWords } from './fixtures-words'
import type { RoundReply } from '../shared/rounds'
import type { CommentsPosted } from '../shared/review'
import { toDeleteCheck, toMerge, type MergeMethod } from '../shared/done'
import { toChat } from '../shared/chat'
import { cardDocs, chatTurns, searchCards } from '../shared/search'
import { conversationName } from '../shared/record'
import { DemoShow } from './fixtures-showit'
import { acceptedDemo, DemoRetest, keptDemo, retestDemo, staleDemo } from './fixtures-retest'
import { REMOVE_CARD, removeChange, removeStage, removeStatus } from './fixtures-remove'
import { reviewingDemo } from './fixtures-reviewing'
import { DemoReplay } from './fixtures-replay'
import { DemoCommandReplay } from './fixtures-replay-cli'
import { DemoDue } from './fixtures-due'
import { DemoLine } from './fixtures-line'
import type { RetestAnswer, RetestQueue } from '../shared/retest'
import { chatDemo, DemoChats, demoChatBranches, demoChatRepo, demoPull, FIX_MESSAGE, flowRound, oldDiscussion, StartRefused, streamText, type DemoStart } from './fixtures-chats'
import type { ChatStart } from '../shared/chatchanges'
import { sentence } from '../shared/errors'
import { chatAsk, gaveSomething, type ChatAsk } from './fixtures-chatsteps'
import { browserTurn, HOLD } from './fixtures-chat-browser'
import type { ChatRepo, ChatRepoRequest } from '../shared/chats'
import { thisMachine } from '../shared/platform'
import { DemoFeed, demoFeedOn } from './fixtures-feed'
import { reasonLine } from '../shared/reasons'

const SNAPSHOTS = ['1-planning-open-decision', '2-plan-ready', '3-approved', '4-building', '5-needs-you',
  '6-ready-to-test', '7-finished'] as const
const AT = Object.fromEntries(SNAPSHOTS.map((s, i) => [s, i])) as Record<(typeof SNAPSHOTS)[number], number>

const REVIEW_SNAPSHOTS = ['1-reviewing', '2-ready-to-read', '3-triage', '4-to-draft', '5-comments', '6-waiting',
  '7-author-pushed', '8-followup'] as const
const RAT = Object.fromEntries(REVIEW_SNAPSHOTS.map((s, i) => [s, i])) as Record<(typeof REVIEW_SNAPSHOTS)[number], number>

interface Card {
  kind: 'build' | 'review'
  name: string
  title: string
  at: number
  transcript: Record<string, StreamLine[]>
  decided: { subject: string; choice: DecisionChoice; reason: string }[]
  /** The fixes Fix it's stream has made, and decisions saved while the demo is busy (fixtures-decide.ts). */
  made?: Set<string>
  queue?: { subject: string; choice: 'fix' | 'drop' | 'note' | 'defer'; reason: string }[]
  // reviews
  number?: number
  author?: string
  triaged?: Map<string, TriageDecision> // the person's triage decisions, over the snapshot's
  undone?: Set<string> // snapshot decisions taken back (Undo: `flow decide KEY undecided`)
  own?: DiscussPoint[] // findings the person raised themselves (Add a finding, a highlight, the pane)
  edits?: Map<number, string> // edited drafts
  /** Posted drafts Flow replaced private details in before posting: how many, by draft (demoPrivate). */
  privates?: Map<number, number>
  stale?: Set<number> // drafts whose decision changed after they were written (changeDecision)
  talked?: Set<number> // of those, the ones stale because their finding's thread went on (talkAbout)
  staleSeq?: number // counts what made drafts stale, for their stale_key
  held?: number[] // drafts held back when the review was posted
  busy?: string | null // a command running for the card
  reached?: string // the furthest stage a build card reached (fixtures-forward.ts)
  created?: string // a card made in the app: now, not the recording's time
  proved?: Set<string> // scenarios rerun with Prove it (test --only): fresh again
  ticket?: TicketRef & Partial<Ticket> // the ticket a card was started from
  recorded?: { decisions: Record<string, unknown>[]; evidence: Record<string, unknown>[]; taken?: Record<string, unknown>[] } // what the person recorded
  planHas?: Record<string, string> // what the plan says to its questions once its conversation wrote an answer in
  kept?: Map<string, { at: string; key: string | null }> // choices kept as they are (Keep it, Fine as is), by decision id
  setup?: StackSetup // setting up how the repo runs (stack-init), as stack-setup.json holds it
  stack?: boolean // the stack profile is written
  setupDone?: boolean // the setup ended ready (stack-init's done)
  dismissed?: Set<string> // stops set aside (flow dismiss)
  merge?: 'unchecked' | 'checked' // a merge from the base branch (FLOW_APP_DEMO_MERGE), before and after Check the merge
  riskFixes?: string[] // the walkthrough's risks answered Fix it first: fixes to make (bin/flow sync_risk_fixes)
}

/** The cards FLOW_APP_DEMO_MERGE names (comma-separated): each has a merge from the base branch no check has seen. */
/**
 * A demo card's page with the tests that now wait on the person, as the engine builds it (lib/flowpage.py): the demo's
 * pages are written once, but a step (FLOW_APP_DEMO_STEP, FLOW_APP_DEMO_TRIED) is laid over the card's tests at run
 * time. Each such test leaves what was seen working for what was not seen, first: waiting on your step (`needs-you`)
 * or couldn't run (`untestable`), with Your step in its pane.
 */
function pageWaiting(s: TaskStatus): TaskStatus {
  type Row = { key: string; title?: string; items?: string[] }
  type Unseen = { key: string; title: string; why: string; scenario: string | null; items: string[]; refs: unknown[]; parts: unknown[]; action: string | null; stand_in?: string; obs?: string[] }
  type P = { counts: Record<string, number>; working: Row[]; unseen: { count: number; items: Unseen[] }; observations?: Record<string, unknown> }
  const rec = (s as { record?: { page?: P } }).record
  const page = rec?.page
  const scenarios = s.test?.scenarios ?? []
  const why = (r: string | undefined) => (r === 'needs-you' ? 'waits_on_you' : r === 'untestable' ? 'couldnt_run' : null)
  const waiting = scenarios.filter((x) => why(x.result) && !page?.unseen?.items.some((u) => u.key === `scenario:${x.id}`))
  if (!page?.working || !page.unseen || !waiting.length) return s
  const keys = new Set(waiting.map((x) => `scenario:${x.id}`))
  // What held of a test that passed only with a stand-in, as its checks say it.
  const held = waiting.filter((x) => x.stand_in).flatMap((x) => (x.checks ?? []).map((c, i) => ({ id: `${x.id}/s${i + 1}`, scenario: x.id, c }))
    .filter(({ c }) => c.result === 'pass')).map(({ id, scenario, c }) => ({ id, scenario, source: 'test', kind: 'change', result: 'works', what: c.what, caption: c.what }))
  const added: Unseen[] = waiting.map((x) => ({ key: `scenario:${x.id}`, title: x.name ?? String(x.id), why: why(x.result)!, scenario: String(x.id),
    items: page.working.find((r) => r.key === `scenario:${x.id}`)?.items ?? [], refs: [], parts: [], action: x.result === 'needs-you' ? 'step' : 'retest', ...(x.stand_in ? { stand_in: x.stand_in, obs: held.filter((o) => o.scenario === x.id).map((o) => o.id) } : {}) }))
  added.sort((a, b) => (a.why === b.why ? 0 : a.why === 'waits_on_you' ? -1 : 1))
  const working = page.working.filter((r) => !keys.has(r.key))
  const items = [...added, ...page.unseen.items]
  return { ...s, record: { ...rec, page: { ...page, working, unseen: { ...page.unseen, count: items.length, items },
    ...(held.length ? { observations: { ...page.observations, ...Object.fromEntries(held.map((o) => [o.id, o])) } } : {}),
    counts: { ...page.counts, working: working.length, unseen: items.length } } } } as TaskStatus
}

function mergeCards(): Set<string> {
  return new Set((process.env.FLOW_APP_DEMO_MERGE ?? '').split(',').map((s) => s.trim()).filter(Boolean))
}

/** The demo merge, and what its check finds: one stale finding, as `flow merge-check` reports it (a merge: key that
 * names no merge), one its confirmation did not get to: it shows as not checked against the code. */
const DEMO_MERGE = '3f2a9c1d7e05b8a4c6d2e1f09a8b7c6d5e4f3a2b'
const DEMO_MERGE_FINDING: Finding = {
  key: 'merge:MRG@5b1e07', id: 'MRG-1', review: 'review-merge', severity: 'medium', verified: 'unchecked',
  title: 'The CSV export lists the columns main renamed under their old names',
  context: 'The members page can export its list as a CSV file, with one column for each field.',
  failure_scenario: 'The base branch renamed the date a member joined. The export still writes the old column name, so a spreadsheet that reads the new name finds that column empty.',
  who: 'Every team that downloads the members export after this merges',
  fix: 'Name the export’s columns from the current field list, as the base branch does now. The header comes from `memberFields`.', file: 'src/members/export.ts', line: 18, kind: 'bug'
}

/** The cards FLOW_APP_DEMO_STOPS (comma-separated) gives a test step only the person can do. */
function demoStopCards(): Set<string> {
  return new Set((process.env.FLOW_APP_DEMO_STOPS ?? '').split(',').map((s) => s.trim()).filter(Boolean))
}

/** The cards FLOW_APP_DEMO_APP starts without a stack profile ("no_setup"), as DemoSlots reads it. */
function noSetupCards(): Set<string> {
  try {
    const plan = JSON.parse(process.env.FLOW_APP_DEMO_APP || '{}') as Record<string, string>
    return new Set(Object.keys(plan).filter((k) => plan[k] === 'no_setup'))
  } catch {
    return new Set()
  }
}

const DEMO: [string, string, number][] = [
  ['invoices-empty-state', 'Show an empty state on the invoices page', AT['1-planning-open-decision']],
  ['webhook-retries', 'Add retries to webhook delivery', AT['2-plan-ready']],
  ['login-rate-limit', 'Rate limit the login endpoint', AT['4-building']],
  ['average-empty-lists', 'Make average handle empty lists', AT['5-needs-you']],
  ['members-csv', 'Export members as CSV', AT['6-ready-to-test']],
  ['report-timezones', 'Show reports in the viewer’s timezone', AT['7-finished']]
]

// Review demo cards: one per column, each its own PR. The main one (PR #7) is the stand-in review mid-triage.
const REVIEW_DEMO: [string, string, number, string, number][] = [
  ['review-fix-average', 'Fix average', 7, 'teammate', RAT['3-triage']],
  ['review-search-filters', 'Add filters to search', 12, 'devon', RAT['1-reviewing']],
  ['review-onboarding-copy', 'Rewrite the onboarding emails', 18, 'teammate', RAT['2-ready-to-read']],
  ['review-billing-retries', 'Retry failed card payments', 15, 'priya', RAT['5-comments']],
  ['review-csv-import', 'Import members from CSV', 9, 'devon', RAT['6-waiting']],
  ['review-dark-mode', 'Dark mode for the dashboard', 21, 'priya', RAT['7-author-pushed']]
]

const WAITING: WaitingPr[] = [
  { url: 'https://github.com/acme/app/pull/31', number: 31, title: 'Cache the pricing table', author: 'devon', repo: 'acme/app', updatedAt: '2026-12-11T09:12:00Z' },
  { url: 'https://github.com/acme/app/pull/33', number: 33, title: 'Retry failed exports', author: 'priya', repo: 'acme/app', updatedAt: '2026-12-10T16:40:00Z' }
]

// The engine's connections and tickets as it reports them (design.md section 11), for the demo and the tests: one
// source, connected with a pasted key, and the tickets it knows by ID and by link.
const SOURCES = [{ source: 'linear', title: 'Linear', key_help: 'https://linear.app/settings/account/security', web_host: 'linear.app' }]
// As lib/flowtickets.py details() gives them: fetch()'s fields (names as strings) and the card fields.
const TICKET_ENG_142 = {
  source: 'linear', id: 'b7c1', key: 'ENG-142', title: 'Archive old projects from the sidebar',
  body: 'Projects nobody touches clutter the sidebar. Add an Archive action; archived projects leave the sidebar but stay searchable.',
  url: 'https://linear.app/acme/issue/ENG-142/archive-old-projects-from-the-sidebar', branch: 'eng-142-archive-old-projects',
  state: 'Todo', team: 'Engineering', assignee: null as string | null, labels: ['Feature', 'Web'] as string[],
  state_type: 'unstarted', state_color: '#e2e2e2', assignee_avatar: null as string | null, priority: 2, priority_label: 'High' as string | null,
  label_colors: { Feature: '#bb87fc', Web: '#4ea7fc' } as Record<string, string>, updated: '2026-12-11T09:00:00Z'
}
const TICKET_ENG_150: typeof TICKET_ENG_142 = {
  source: 'linear', id: 'c2d4', key: 'ENG-150', title: 'Show who archived a project',
  body: 'The archive list should say who archived each project and when.',
  url: 'https://linear.app/acme/issue/ENG-150/show-who-archived-a-project', branch: 'eng-150-show-who-archived',
  state: 'In Progress', team: 'Engineering', assignee: 'Demo Person', labels: [],
  state_type: 'started', state_color: '#f2c94c', assignee_avatar: null, priority: 3, priority_label: 'Medium',
  label_colors: {}, updated: '2026-12-12T07:30:00Z'
}
const TICKETS: Record<string, typeof TICKET_ENG_142> = {
  'ENG-142': TICKET_ENG_142, [TICKET_ENG_142.url]: TICKET_ENG_142, 'ENG-150': TICKET_ENG_150, [TICKET_ENG_150.url]: TICKET_ENG_150
}
/** Open tickets assigned to the demo person, newest first. */
const MINE = [TICKET_ENG_150, { ...TICKET_ENG_142, assignee: 'Demo Person' }]

// GitHub as `gh` sees it for New card (design.md section 14): the person's and their organisations' repositories, one
// organisation that hides its repositories until single sign-on is authorized, and branches per repository.
const GITHUB_REPOS = [
  { full_name: 'acme/app', default_branch: 'main', private: true },
  { full_name: 'acme/web', default_branch: 'trunk', private: true },
  { full_name: 'acme/api', default_branch: 'main', private: true },
  { full_name: 'acme/design-system', default_branch: 'main', private: false },
  { full_name: 'acme/billing', default_branch: 'main', private: true },
  { full_name: 'acme/mobile', default_branch: 'main', private: true },
  { full_name: 'acme/infra', default_branch: 'main', private: true },
  { full_name: 'acme/docs', default_branch: 'main', private: false },
  { full_name: 'acme/analytics', default_branch: 'main', private: true },
  { full_name: 'acme/auth', default_branch: 'main', private: true },
  { full_name: 'demo-person/dotfiles', default_branch: 'main', private: false }
]
const SSO = [{ org: 'globex', url: 'https://github.com/orgs/globex/sso' }]
const BRANCHES: Record<string, string[]> = {
  'acme/web': ['trunk', 'next', 'release/4.2'],
  default: ['main', 'develop', 'release/2.0', 'fix/flaky-export']
}

/** A demo page as the engine builds it once the code moved past its test pass (lib/flowpage.py): each observation a
 * test made (`only`: just those rows' tests), and each row that rests on one, not seen since its code changed, with
 * the commit it was last seen on. */
function seenOn(page: Record<string, unknown>, commit: string, only?: string[]): Record<string, unknown> {
  const tests = only?.map((key) => `${key.split(':')[1]}/`)
  const observations = Object.fromEntries(Object.entries((page.observations ?? {}) as Record<string, Record<string, unknown>>)
    .map(([id, o]) => [id, o.source === 'test' && (!tests || tests.some((t) => id.startsWith(t))) ? { ...o, fresh: false, commit } : o]))
  const stale = (rows: unknown) => ((rows ?? []) as Record<string, unknown>[]).map((r) =>
    ((r.obs ?? []) as string[]).some((id) => observations[id]?.fresh === false) ? { ...r, fresh: false, commit } : r)
  return { ...page, observations, working: stale(page.working), broken: stale(page.broken) }
}

/** The rows of "Search your orders" whose tests went through its page (src/orders/OrdersPage.jsx), and the one whose
 * code (the results heading) a later commit takes out of the PR. */
const STORY_PAGE_ROWS = ['scenario:T1', 'scenario:T2', 'scenario:T4']
const STORY_GONE_ROW = 'scenario:T3'

/**
 * "Search your orders" along one change's story (FLOW_APP_DEMO_STORY), as the engine builds its page at each step
 * (lib/flowpage.py): `changed`, after a commit to the page's files and a retest that reran only the API's tests, so the
 * page's rows were last seen on the commit before; `gone`, after the page's tests ran again and a commit took one
 * behaviour's code out of the PR. The rows are the same at every step: only what is under them changes.
 */
function storyPage(page: Record<string, unknown>, step: string): Record<string, unknown> {
  if (step === 'changed') return seenOn(page, 'a1b2c3d4e5f6', STORY_PAGE_ROWS)
  if (step !== 'gone') return page
  const rows = (page.working ?? []) as Record<string, unknown>[]
  const left = rows.find((r) => r.key === STORY_GONE_ROW)
  if (!left) return page
  const gone = { key: left.key, title: left.title, why: 'The code it went through is no longer part of this change.', obs: left.obs, frames: left.frames }
  return { ...page, working: rows.filter((r) => r !== left), gone: { count: 1, items: [gone] } }
}

/** The description of a demo PR that has its own (the evidence page's review, FLOW_APP_DEMO_SHOP). */
const OWN_PR_BODY: Record<number, string> = {
  24: 'Search your orders by a word. Results come ten at a time, newest first, with Older and Newer to page through them.\n\n- The search keeps its word when you come back\n- `shop orders search` takes `--page`'
}

/** A PR's details as lib/flowgithub.py pr_details() gives them, for the demo cards (design.md section 15). */
function demoPrDetails(number: number, author: string, review: boolean) {
  const url = `https://github.com/acme/app/pull/${number}`
  const avatar = (login: string) => `https://avatars.githubusercontent.com/${login}?s=80`
  const who = (login: string) => ({ login, name: null, avatar: avatar(login), bot: false })
  return {
    author: who(author),
    body: OWN_PR_BODY[number] ?? (review
      ? 'Round half up in `average`, and a title helper for the report header.\n\n- `average([])` returns 0\n- `title(name)` escapes the name\n\nCloses ENG-131.'
      : 'Lets people archive projects they no longer use. Archived projects leave the sidebar and stay searchable.\n\n## Testing\nArchived a project, searched for it, restored it.'),
    labels: [{ name: review ? 'bug' : 'feature', color: review ? 'd73a4a' : '0e8a16', description: null }, { name: 'web', color: '1d76db', description: null }],
    additions: review ? 48 : 212, deletions: review ? 9 : 31, changed_files: review ? 3 : 11,
    mergeable: 'mergeable', conflicts: false,
    review_decision: review ? 'review_required' : 'approved',
    reviews: review
      ? [{ ...who('demo-person'), state: 'requested', team: false }, { ...who('sam'), state: 'commented', team: false }]
      : [{ ...who('priya'), state: 'approved', team: false }, { ...who('sam'), state: 'commented', team: false }],
    // Failing on two reviews only, so the board shows what a failing check looks like without every PR looking broken.
    checks: review && (number === 7 || number === 12)
      ? { state: 'failing', total: 4, passing: 2, failing: 1, running: 1, skipped: 0, items: [
          { name: 'unit', workflow: 'CI', state: 'failing', conclusion: 'failure', url: `${url}/checks`, duration: 74 },
          { name: 'e2e', workflow: 'CI', state: 'running', conclusion: null, url: `${url}/checks`, duration: null },
          { name: 'lint', workflow: 'CI', state: 'passing', conclusion: 'success', url: `${url}/checks`, duration: 21 },
          { name: 'typecheck', workflow: 'CI', state: 'passing', conclusion: 'success', url: `${url}/checks`, duration: 38 }] }
      : { state: 'passing', total: 3, passing: 3, failing: 0, running: 0, skipped: 0, items: [
          { name: 'unit', workflow: 'CI', state: 'passing', conclusion: 'success', url: `${url}/checks`, duration: 68 },
          { name: 'e2e', workflow: 'CI', state: 'passing', conclusion: 'success', url: `${url}/checks`, duration: 245 },
          { name: 'lint', workflow: 'CI', state: 'passing', conclusion: 'success', url: `${url}/checks`, duration: 19 }] },
    comments: { count: 3, latest: [{ ...who('sam'), body: review ? 'Does `title` need to handle an empty name?' : 'Nice. Can archived projects be restored from search?', truncated: false, created: '2026-12-12T07:40:00Z', url: `${url}#issuecomment-1` }] },
    links: { conversation: url, files: `${url}/files`, checks: `${url}/checks`, commits: `${url}/commits` },
    updated: '2026-12-12T07:40:00Z'
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A decision's save that fails, on a build or a review (an e2e test sets `globalThis.__flowDemoDecideFails`): its row
 * opens again, saying why, with what was typed. */
function decideFails() {
  if ((globalThis as { __flowDemoDecideFails?: boolean }).__flowDemoDecideFails) throw new Error('Flow could not reach the change to save it.')
}

declare global {
  /* eslint-disable no-var */
  /** The comments posted one at a time on demo data, each post the drafts it sent (their ids). */
  var __flowCommentPosts: string[][][] | undefined
  /** Set by an e2e spec: a post (a comment or a reply) waits until it is resolved, so the spinner can be seen. */
  var __flowPostGate: Promise<void> | undefined
  /** Set by an e2e spec: the next post is refused with these words, as GitHub refusing it would be. */
  var __flowPostFail: string | undefined
  /** The comments as the stand-in of GitHub got them: each post's bodies, after the check for private details. */
  var __flowCommentBodies: string[][] | undefined
  /** Set by an e2e spec: the next check for private details cannot run, so that post sends nothing. */
  var __flowPrivateFail: boolean | undefined
  /** Set by an e2e spec: a review drafts a comment for every finding commented on (extraDrafts), not only the
   * recording's three. */
  var __flowDraftEach: boolean | undefined
  /* eslint-enable no-var */
}

/** A post on demo data, as GitHub answers it: held while a spec holds it, refused once when a spec asks. */
async function demoPostWait() {
  if (globalThis.__flowPostGate) await globalThis.__flowPostGate
  const fail = globalThis.__flowPostFail
  if (fail) {
    globalThis.__flowPostFail = undefined
    throw new Error(fail)
  }
}

/** The check for private details on demo data (design.md section 54), as the engine's before a post: an email
 * address outside the example domains becomes user@example.com. Returns the text as it goes up and how many details
 * were replaced; refuses, as the engine does, when a spec makes the check fail. */
function demoPrivate(text: string): { text: string; n: number } {
  if (globalThis.__flowPrivateFail) {
    globalThis.__flowPrivateFail = undefined
    throw new Error(reasonLine('failed.private_check'))
  }
  const found = new Set<string>()
  const out = text.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, (m) => {
    if (/@(?:[\w-]+\.)*example\.(?:com|org|net)$/i.test(m)) return m
    found.add(m)
    return 'user@example.com'
  })
  return { text: out, n: found.size }
}

// What Preview shows for a demo card's slot: a stand-in for the app the change runs in.
const DEMO_APP = `<!doctype html><meta charset="utf-8"><title>Members</title>
<style>body{font:15px -apple-system,sans-serif;margin:0;background:#f7f7f5;color:#222}header{background:#20242c;color:#fff;
padding:14px 24px;font-weight:600}main{padding:24px}table{border-collapse:collapse;width:100%;background:#fff}
td,th{border-bottom:1px solid #eee;padding:10px;text-align:left}button{font:inherit;padding:8px 14px;border-radius:8px;
border:1px solid #ccc;background:#fff;cursor:pointer;margin-bottom:14px}</style>
<header>Acme · Members</header><main><button onclick="this.textContent='members.csv downloaded'">Export as CSV</button>
<table><tr><th>Name</th><th>Email</th><th>Joined</th></tr><tr><td>Ada Byron</td><td>ada@example.com</td><td>2026-03-02</td></tr>
<tr><td>Grace Hopper</td><td>grace@example.com</td><td>2026-05-19</td></tr><tr><td>Alan Kay</td><td>alan@example.com</td>
<td>2026-08-07</td></tr></table></main>`

export class FixtureSource implements DataSource {
  readonly kind = 'fixtures' as const
  private cards = new Map<string, Card>()
  // A machine whose turns are all taken (FLOW_APP_DEMO_LINE, fixtures-line.ts): a build asked for there waits its turn.
  private lineDemo = new DemoLine()
  // The owner's due work (fixtures-due.ts): drafting, the post together and the fixes, started by themselves.
  private dueDemo = new DemoDue({
    cards: () => [...this.cards.values()].map((c) => ({ name: c.name, kind: c.kind === 'review' ? 'review' as const : 'build' as const })),
    status: (name) => this.status(this.card(name)),
    draft: (name) => this.action(name, 'draft'),
    fix: (name) => this.fix(name, null, () => {}),
    post: (name, drafts) => this.postComments(name, drafts)
  })
  private snapshots: TaskStatus[]
  private reviewSnapshots: TaskStatus[]
  private allEvents: FlowEvent[]
  private reviewEvents: FlowEvent[]
  private turnLines: StreamLine[]
  private demoServer: Server | null = null
  private connected = new Set<string>()
  private demoUrl = process.env.FLOW_APP_SLOT_URL || ''
  private files = new Map<string, Upload & { kind: Attachment['kind'] }>()
  private stops = new Set<string>()
  /** Terminal sessions a demo message waits behind (fixtures-live.ts), by card and entry, until Take it over. */
  private held = new Set<string>()
  /** Set by a test: the next setup's build fails with this output (the stack-setup spec's failure). */
  setupFails: string | null = null
  /** Cards across repositories (FLOW_APP_DEMO_MULTI=1). */
  private multi = new MultiDemo()
  /** A review's second round: priya's replies and commits, your replies (fixtures-rounds.ts). */
  private rounds = new DemoRounds()
  // A finding after the first review is up (FLOW_APP_DEMO_LATER, fixtures-later.ts).
  private later = new DemoLater()
  /** Cards' ends: merge, mark done, the cleanup (FLOW_APP_DEMO_DONE). */
  private demoDone?: DemoDone
  private get ending(): DemoDone {
    return (this.demoDone ??= new DemoDone(this.speed))
  }
  /** What the stand-in agent was sent for each turn with attachments, as Claude's stream-json user message. */
  readonly sent: { session: string; message: unknown }[] = []

  /** Replaying a test in Flow's browser (design.md section 41, fixtures-replay.ts). */
  private replayDemo: DemoReplay
  /** The replays of tests that ran commands, in a real terminal (fixtures-replay-cli.ts). */
  private commandReplays = new DemoCommandReplay((card, src) => {
    const path = this.taskPath(card, src)
    return path ? readFileSync(path, 'utf8') : null
  }, (card) => (card === MANY_CARD.name ? manyCommands() : null))
  /** Push (FLOW_APP_DEMO_FEED, fixtures-feed.ts): absent otherwise, as on an older Flow, so every view polls. */
  readonly feed?: DataSource['feed']

  constructor(private dir: string, private speed = 1) {
    this.replayDemo = new DemoReplay(speed, dir)
    if (demoFeedOn()) {
      const demo = new DemoFeed()
      this.feed = (cards, board, onLine, signal) => demo.feed(cards, board, onLine, signal)
    }
    // The findings in today's words (fixtures-words.ts): what a confirmation writes for a reviewer with no context.
    this.snapshots = SNAPSHOTS.map((s) => withReaderWords(JSON.parse(readFileSync(join(dir, 'status', `${s}.json`), 'utf8'))))
    this.reviewSnapshots = REVIEW_SNAPSHOTS.map((s) => withReaderWords(JSON.parse(readFileSync(join(dir, 'review', 'status', `${s}.json`), 'utf8'))))
    this.allEvents = this.jsonl('task/events.jsonl') as FlowEvent[]
    this.reviewEvents = this.jsonl('review/task/events.jsonl') as FlowEvent[]
    this.turnLines = this.jsonl('turn.jsonl') as StreamLine[]
    for (const [name, title, at] of DEMO) this.cards.set(name, { kind: 'build', name, title, at, transcript: {}, decided: [], ...(mergeCards().has(name) ? { merge: 'unchecked' as const } : {}) })
    // The finished change is from before 0.4.3: what was said in its Main chat, and a round of Flow's own fixes.
    this.card('report-timezones').transcript.discuss = oldDiscussion()
    for (const [name, title, number, author, at] of REVIEW_DEMO) this.cards.set(name, this.reviewCard(name, title, number, author, at))
    // The proof run as a finished card, FLOW_APP_DEMO_PROOF=1: its real record (fixtures/record/proof.json)
    // and its own plan, test pass and walkthrough (fixtures/behaviour/proof/: status.json, walkthrough.json).
    // A review shaped like the sandbox's "Search your notes" (FLOW_APP_DEMO_SEARCH=1): its behaviours only checked in
    // the code, a failing test on one, the project's own tests apart (fixtures/record/review-search-notes.json).
    if (process.env.FLOW_APP_DEMO_SEARCH === '1')
      this.cards.set('review-search-notes', this.reviewCard('review-search-notes', 'Search your notes', 1, 'teammate', RAT['3-triage']))
    // The review the evidence page was designed on (0.5.0, FLOW_APP_DEMO_SHOP=1): "Search your orders" in acme's shop,
    // built by the engine from tests/fixtures/page/shop-orders (scripts/make-demo-pages.py): two renumbered test passes,
    // a problem seen failing twice with a review finding at its place, a code-only finding, a slow step.
    if (process.env.FLOW_APP_DEMO_SHOP === '1')
      this.cards.set('review-shop-orders', this.reviewCard('review-shop-orders', 'Search your orders', 24, 'teammate', RAT['3-triage']))
    // A change to the shop's command line, tested with real terminal recordings and a before on the base branch
    // (FLOW_APP_DEMO_CLI=1): fixtures/behaviour/shop-cli-export/, recorded by `flow rec` (scripts/make-demo-casts.py).
    if (process.env.FLOW_APP_DEMO_CLI === '1')
      this.cards.set('shop-cli-export', { kind: 'build', name: 'shop-cli-export', title: 'Export orders as JSON from the command line', at: AT['6-ready-to-test'], transcript: {}, decided: [] })
    // The same shop's export, seen running in dozens of places, most of them terminal recordings (FLOW_APP_DEMO_MANY=1,
    // fixtures-many.ts): how the Behaviour page feels with many items.
    if (manyCardOn())
      this.cards.set(MANY_CARD.name, { kind: 'build', name: MANY_CARD.name, title: MANY_CARD.title, at: AT['6-ready-to-test'], transcript: {}, decided: [] })
    // A built "Export orders as CSV" for the shop acme, to change what it does after the build (FLOW_APP_DEMO_CHANGE=1,
    // fixtures-change.ts).
    if (changeCardOn())
      this.cards.set(CHANGE_CARD.name, { kind: 'build', name: CHANGE_CARD.name, title: CHANGE_CARD.title, at: AT['6-ready-to-test'], transcript: {}, decided: [] })
    // A built "Export orders as CSV" for acme, its reviews still running, to open its PR now (FLOW_APP_DEMO_PR_NOW=1,
    // fixtures-prnow.ts).
    // "Let admins remove a member", the change the README follows, at the stage asked for (FLOW_APP_DEMO_REMOVE,
    // fixtures-remove.ts).
    const removing = removeStage()
    if (removing)
      this.cards.set(REMOVE_CARD.name, { kind: 'build', name: REMOVE_CARD.name, title: REMOVE_CARD.title, transcript: {}, decided: [],
        at: AT[removing === 'deciding' ? '1-planning-open-decision' : removing === 'planned' ? '2-plan-ready' : '6-ready-to-test'] })
    if (prNowCardOn())
      this.cards.set(PR_NOW_CARD.name, { kind: 'build', name: PR_NOW_CARD.name, title: PR_NOW_CARD.title, at: AT['6-ready-to-test'], transcript: {}, decided: [] })
    if (process.env.FLOW_APP_DEMO_PROOF === '1')
      this.cards.set('proof', { kind: 'build', name: 'proof', title: 'Say “Organization name is required” at sign-up', at: AT['7-finished'], transcript: {}, decided: [] })
  }

  private reviewCard(name: string, title: string, number: number, author: string, at: number): Card {
    return { kind: 'review', name, title, number, author, at, transcript: {}, decided: [], triaged: new Map(), edits: new Map(), held: [], busy: null }
  }

  private jsonl(file: string): unknown[] {
    return readFileSync(join(this.dir, file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  }

  private card(name: string): Card {
    this.dueDemo.watch()
    const c = this.cards.get(name)
    if (!c) throw new Error(`no task ${name}`)
    return c
  }

  private overlays = new Map<string, (Partial<TaskStatus> & Record<string, unknown>) | null>()
  /** The cases the person added to each card's tests, and the runs (fixtures-tests.ts). */
  private tests = new DemoTests()
  /** Show it working (`flow test --show`, fixtures-showit.ts). */
  private show = new DemoShow()
  /** Two things running on every card at once (FLOW_APP_DEMO_BUSY, fixtures-busy.ts). */
  private busyDemo = new DemoBusy()
  /** The chats whose edits wait for their check (fixtures-chatsteps.ts). */
  private chatEdited = new Set<string>()
  /** Test again asked while the card was busy (fixtures-retest.ts). */
  private retests = new DemoRetest()
  /** The steps a test pass left for the person (FLOW_APP_DEMO_STEP, fixtures-step.ts). */
  private steps = new DemoSteps()
  /** Reviews whose author Flow does not trust, until Run their code (FLOW_APP_DEMO_UNTRUSTED, fixtures-trust.ts). */
  private trust = new DemoTrust()
  /** Reviews whose security and usability reviews did not finish, until Try again (FLOW_APP_DEMO_REVIEW_FAILED). */
  private failedReviews = new DemoFailed()
  /** A review the person stops, then starts again (src/main/fixtures-stopped.ts): none unless FLOW_APP_DEMO_REVIEW_RUNNING. */
  private stoppedDemo = new DemoStopped()
  /** Plans the plan review asked to change, each finding answered on its row (FLOW_APP_DEMO_PLAN_REVIEW, fixtures-planreview.ts). */
  private planReview = new DemoPlanReview()
  /** Changes in what a built card does, each a decision made as a fix (fixtures-change.ts). */
  private changeDemo = new DemoChange()
  private changeThis = new DemoChangeThis()
  private prNowDemoOf?: DemoPrNow
  private get prNowDemo(): DemoPrNow {
    return (this.prNowDemoOf ??= new DemoPrNow(this.speed))
  }

  /** A demo card's own status fields (fixtures/behaviour/<card>/status.json), read once; null when it has none. */
  private ownStatus(c: Card) {
    if (!this.overlays.has(c.name)) {
      const path = join(this.dir, 'behaviour', c.name, 'status.json')
      this.overlays.set(c.name, existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null)
    }
    return this.overlays.get(c.name) ?? null
  }

  /** A review's findings and their triage at its step: the card's own when it has them (a demo review with its own
   * test pass), else the shared snapshot's. */
  private reviewFindings(c: Card): Pick<TaskStatus, 'findings' | 'triage'> {
    const own = this.ownStatus(c)
    const snap = this.reviewSnapshots[c.at]
    return { findings: (own?.findings as TaskStatus['findings']) ?? snap.findings, triage: (own?.triage as TaskStatus['triage']) ?? snap.triage }
  }

  /** A demo card's own status fields (fixtures/behaviour/<card>/status.json): its plan, test pass and decisions. */
  private overlay(c: Card, s: TaskStatus): TaskStatus {
    this.ownStatus(c)
    // Update in the Behaviour view: the stand-in rewrite (src/main/behaviour.ts) while it runs and once it is done.
    const over = this.overlays.get(c.name)
    if (!over) return standInStatus(c.name, s)
    const out = { ...s, ...over } as TaskStatus
    // A card's own findings to decide: what the person decided here stands over them, as over the snapshot's.
    if (over.triage && c.triaged?.size) {
      const mine = [...c.triaged.values()]
      out.triage = { ...over.triage, decisions: [...(over.triage.decisions ?? []).filter((d: { key: string }) => !c.triaged!.has(d.key)), ...mine],
        undecided: (over.triage.undecided ?? []).filter((k: string) => !c.triaged!.has(k)), started: true }
    }
    if (over.plan && s.plan) out.plan = { ...s.plan, ...over.plan }
    // A card's own run (its changes from the plan) over the snapshot's: the gate and the fix loop stay the snapshot's.
    if (over.run && s.run) out.run = { ...s.run, ...over.run }
    // Before the build there is no test pass to lay over.
    if (over.test && (s.test?.status ?? 'pending') === 'pending') out.test = s.test
    return standInStatus(c.name, out)
  }

  /** A built change back in Planning, its findings kept (FLOW_APP_DEMO_PLANNING, fixtures-planning.ts). */
  private planning(c: Card, s: TaskStatus): TaskStatus {
    return demoPlanningCards().has(c.name) ? planningStatus(c, s) : s
  }

  /** A card's status, with its end laid over (FLOW_APP_DEMO_DONE), and an app that didn't start
   * (FLOW_APP_DEMO_NOT_STARTED, fixtures-repair.ts). */
  private status(c: Card): TaskStatus {
    // A Post of review comments' replies waiting for the fix it describes (fixtures-address.ts), as the owner lists it.
    const s = this.dueDemo.over(c.name, this.addressDemo.over(c.name, this.busyDemo.over(c.name, this.statusEnded(c))))
    // Its build saved and waiting its turn (fixtures-line.ts), while its plan is approved and nothing was built.
    return c.kind === 'build' && c.at === AT['3-approved'] ? this.lineDemo.over(c.name, s) : s
  }

  private statusEnded(c: Card): TaskStatus {
    // A panel with much to say (FLOW_APP_DEMO_LONG_PANEL, fixtures-long.ts): a long stop, or lines beyond its own.
    return this.ending.over(c.name, c.kind === 'build' ? longPanelDemo(c.name, this.reachedOf(c, this.repairDemo.over(c.name, forwardDemo(c.name, this.statusOf(c))))) : this.statusOf(c))
  }

  /** The furthest stage a build card reached, as the engine keeps it: never lowered (fixtures-forward.ts). */
  private reachedOf(c: Card, s: TaskStatus): TaskStatus {
    const at = c.at >= AT['7-finished'] ? 'in_review' : c.at >= AT['6-ready-to-test'] ? 'discussion' : c.at >= AT['3-approved'] ? 'building' : 'planning'
    const { status, reached } = withReached(s, at, s.reached?.stage ?? c.reached)
    c.reached = reached
    return status
  }

  private statusOf(c: Card): TaskStatus {
    const s = c.kind === 'review' ? this.stoppedDemo.over(c.name, this.failedReviews.over(c.name, this.trust.over(c.name, c.author ?? 'priya', this.withRecord(c, this.overlay(c, this.reviewStatus(c))))))
      : this.withRecord(c, this.changeDemo.over(c.name, this.planReview.over(c.name, this.planning(c, removeStatus(c.name, this.overlay(c, reviewingDemo(c.name, this.buildStatus(c))))))))
    // Each thread's turns, as `flow status` counts them from threads/*.json.
    const threads = Object.fromEntries(Object.entries(c.transcript).filter(([k]) => k.startsWith('thread:'))
      .map(([k, lines]) => [k.slice('thread:'.length), lines.filter((l) => l.type === 'flow' && (l as { event?: string }).event === 'turn_start').length] as const)
      .filter(([, n]) => n > 0))
    // Each passage thread's first message, which quotes the passage (flow keeps it in threads/ask_*.json).
    const passages = Object.fromEntries(Object.entries(c.transcript).filter(([k]) => /^thread:ask:/.test(k)).flatMap(([k, lines]) => {
      const first = lines.find((l) => l.type === 'flow' && (l as { event?: string }).event === 'turn_start') as { text?: string } | undefined
      return first?.text ? [[k.slice('thread:'.length), first.text] as const] : []
    }))
    // A test out of date from the start, until Test again runs it (FLOW_APP_DEMO_STALE_TESTS, fixtures-retest.ts).
    const proving = c.kind === 'build' ? staleDemo(c.name, s, c.proved) : s
    // A test that failed on its last run and passes when it runs again (FLOW_APP_DEMO_RETEST, fixtures-retest.ts).
    // And a result kept from an earlier commit by a pass that reran only what the changes could affect (FLOW_APP_DEMO_KEPT).
    // And a failure the person accepted (FLOW_APP_DEMO_ACCEPTED).
    const flaky = c.kind === 'build' ? acceptedDemo(c.name, keptDemo(c.name, retestDemo(c.name, proving, c.proved), c.proved)) : proving
    // The steps a test pass left for the person (fixtures-step.ts), and Flow setting one up by itself after its pass.
    const stepped = this.steps.over(c.name, withDemoChecks(c.name, this.changeThis.over(c.name, { ...flaky, threads, passages })), (id) => this.tests.ran(c.name, id),
      (id) => void this.autoSetup(c, id))
    // What waited for the card goes once it is free (lib/flowapi.py queue_next): Show it working, then Test again.
    const out = this.retests.over(c.name, this.show.over(c.name, this.multi.status(c.name, this.tests.status(c.name, c.kind, stepped))),
      () => !this.busy(c), (ids) => void this.action(c.name, 'test', ids ? { only: ids } : {}).catch(() => {}))
    // A running command's progress (FLOW_APP_DEMO_PROGRESS, src/main/fixtures-progress.ts).
    const working = this.demoProgress.working(c.name)
    // Drafting the comments has its own line (`drafting`), as the engine keeps it: beside a test pass, the card's
    // `working` stays the test pass's.
    const drafts = working?.command === 'draft-comments'
    // A replay that broke, called out until the person acts (fixtures-replay.ts).
    // What the card owes for the code as it is (FLOW_APP_DEMO_OWES, fixtures-owes.ts).
    const called = this.replayDemo.over(c.name, owesDemo(c.name, out))
    const shown = working ? { ...called, ...(drafts ? { drafting: working } : {}), ...(drafts && this.tests.running(c.name) ? {} : { working }) } : called
    return pageWaiting(this.prNowDemo.status(c.name, this.chatsDemo.status(c.name, this.baseDemo.status(c.name, this.chatDemo.status(c.name, shown)))))
  }

  private records = new Map<string, Record<string, unknown> | null>()
  private pages = new Map<string, unknown>()

  /**
   * A demo card's evidence page (`record.page`) as the real engine builds it (lib/flowpage.py) from the card's own
   * fixture data: fixtures/record/pages/<card>.json, written on purpose by scripts/make-demo-pages.py, never at
   * runtime. "Search your orders" reads the engine's own fixture page (fixtures/record/shop-orders-page.json, written by
   * tests/page_test.py --write-app-fixture). FLOW_APP_DEMO_NO_PAGE=<card>,<card> leaves those cards' pages out, as when the
   * engine could not build it; FLOW_APP_DEMO_NO_PAGE=newer gives every card a page from a newer Flow.
   * FLOW_APP_DEMO_SEEN_ON=<commit> gives "Search your orders" the page the engine builds after a test pass that could
   * not run on a new commit: every test's result is the last pass's, out of date, with the commit it was seen on.
   * FLOW_APP_DEMO_STORY=changed|gone gives it the page at a step of one change's story (storyPage).
   */
  private demoPage(name: string): unknown {
    const none = process.env.FLOW_APP_DEMO_NO_PAGE?.split(',') ?? []
    if (none.includes('newer')) return { v: 99 }
    if (none.includes(name) || (name === REMOVE_CARD.name && removeStage() !== 'built')) return null
    if (!this.pages.has(name) && name === MANY_CARD.name) this.pages.set(name, manyPage())
    if (!this.pages.has(name)) {
      const path = name === 'review-shop-orders' ? join(this.dir, 'record', 'shop-orders-page.json') : join(this.dir, 'record', 'pages', `${name}.json`)
      const page = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
      const commit = process.env.FLOW_APP_DEMO_SEEN_ON
      const story = process.env.FLOW_APP_DEMO_STORY
      const shop = page && name === 'review-shop-orders'
      this.pages.set(name, shop && commit ? seenOn(page, commit) : shop && story ? storyPage(page, story) : page)
    }
    return this.pages.get(name) ?? null
  }

  /** A demo card's record as the engine writes it (fixtures/record/<card>.json), with what the person recorded. */
  private withRecord(c: Card, s: TaskStatus): TaskStatus {
    if (!this.records.has(c.name)) {
      const path = join(this.dir, 'record', `${c.name}.json`)
      this.records.set(c.name, existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null)
    }
    const rec = this.rounds.has(c.name) ? this.rounds.record(c.at === RAT['8-followup']) : this.records.get(c.name)
    const page = this.demoPage(c.name)
    if (!rec && !page && !c.recorded && !c.proved?.size && !c.kept?.size) return s
    // Recorded on a card with no record file: lay it over what the app derives, as the engine would hold it.
    // The file's counts no longer hold once something is recorded: left out, the app counts for itself.
    const { summary, ...base } = (rec ?? cardRecord(s)) as unknown as Record<string, unknown[]>
    const mine = c.recorded ?? { decisions: [], evidence: [] }
    // A scenario rerun with Prove it is fresh again, as test --only leaves it; the others keep their state.
    const proved = (e: unknown) => {
      const o = e as Record<string, unknown>
      return o.kind === 'test' && c.proved?.has(String(o.scenario)) ? { ...o, fresh: true, result: 'holds', at: new Date().toISOString() } : o
    }
    const changed = c.recorded || c.proved?.size
    // A choice kept as it is: accepted on the decision, and out of Worth a second look into the record, as the engine
    // builds `attention` again.
    const kept = c.kept ?? new Map<string, { at: string; key: string | null }>()
    const accept = (d: unknown) => {
      const o = d as Record<string, unknown>
      return kept.has(String(o.id)) ? { ...o, accepted: kept.get(String(o.id)) } : o
    }
    const att = (base as Record<string, unknown>).attention as { look?: { id: string }[]; rest?: { ids?: string[] } } | undefined
    const attention = att && kept.size ? { ...att, look: (att.look ?? []).filter((x) => !kept.has(x.id)),
      rest: { ...att.rest, ids: [...(att.rest?.ids ?? []), ...(att.look ?? []).filter((x) => kept.has(x.id)).map((x) => x.id)] } } : att
    return { ...s, record: { ...base, ...(changed ? {} : { summary }), ...(page ? { page } : { page: undefined }), ...(attention ? { attention } : {}),
      decisions: [...(base.decisions ?? []).map(accept), ...mine.decisions],
      evidence: [...(base.evidence ?? []).map(proved), ...mine.evidence] } } as TaskStatus
  }

  private buildStatus(c: Card): TaskStatus {
    const s: TaskStatus = structuredClone(this.snapshots[c.at])
    if (s.task) Object.assign(s.task, { name: c.name, title: c.title, branch: c.name, request: c.title }, c.created ? { created: c.created } : {})
    s.ticket = c.ticket ?? null
    if (s.pr?.url) Object.assign(s.pr, demoPrDetails(s.pr.number ?? 42, 'demo-person', false))
    if (s.pr?.url && this.addressDemo.has(c.name)) s.pr.reviews = this.addressDemo.reviews(s.pr.reviews as { login: string }[])
    if (this.addressDemo.has(c.name)) Object.assign(s, this.addressDemo.repos(s))
    // The stand-in's slot URL answers nothing here; demo cards show the stand-in app once there is a change to try.
    s.slot = c.at >= AT['5-needs-you'] && c.at < AT['7-finished'] ? this.demoSlot() : null
    if (c.busy) {
      s.running = [{ lock: 'run', command: c.busy, pid: 1 }]
      s.next = { action: 'wait', why: `${c.busy} is running` }
    }
    // With demo progress, the plan-ready card's plan is not reviewed yet: Build runs approve's steps.
    if (this.demoProgress.unreviewed(c.name) && s.plan) s.plan = { ...s.plan, review: null }
    // A repository with no stack: the test pass was skipped, and the card says so once, with the way through.
    if (noSetupCards().has(c.name) && !c.stack && c.at >= AT['6-ready-to-test'] && c.at < AT['7-finished']) {
      s.slot = null
      if (c.dismissed?.has('no_stack')) s.dismissed_stops = ['no_stack']
      else s.needs_you = [...(s.needs_you ?? []), { code: 'no_stack', title: "Flow can't run this yet, so nothing was tested in a browser",
        detail: `This repository has no stack: how to start its app in a slot on ${thisMachine}.`, action: 'stack_init',
        action_label: 'Set up how it runs', blocks: false }]
    }
    // A merge from the base branch: a stop with Check the merge until it is checked, then what the check found.
    if (c.merge === 'unchecked' && !c.busy)
      s.needs_you = [...(s.needs_you ?? []), { code: 'merges_unchecked', title: 'The merge from the base branch is not checked',
        detail: 'Claude looks for what it broke or left stale, without reviewing the whole change again.', action: 'merge-check',
        action_label: 'Check the merge', blocks: false, merges: [DEMO_MERGE] }]
    // A test step only the person can do (FLOW_APP_DEMO_STOPS names the cards), as a stop that holds the card.
    if (demoStopCards().has(c.name) && c.at >= AT['6-ready-to-test'] && c.at < AT['7-finished']) {
      s.needs_you = [...(s.needs_you ?? []), { code: 'test_needs_you', title: 'A test needs a step only you can do',
        detail: 'Sign in with the emailed code, then the test goes on.', action: 'test', scenarios: ['T1'] }]
      if (!c.busy) s.phase = 'needs_you'
    }
    if (c.merge === 'checked' && s.findings) s.findings = { ...s.findings, open: [...(s.findings.open ?? []), DEMO_MERGE_FINDING] }
    // The card that set its app up says what the setup left for the person (the profile's left_for_you).
    if (c.setupDone) s.stack_setup = { left: ['Sign-in with Google needs real keys in the env file'], summary: c.setup?.summary ?? null }
    // The card's open list, as the engine sends it (fixtures-open.ts), for the cards FLOW_APP_DEMO_OPEN names.
    // The plan's questions with the person's answers (fixtures-answers.ts).
    return withDemoOpen(c.name, withPlanAnswers(c, fixedHere(c, c.at === AT['5-needs-you'] ? decideStatus(c, carriedOver(c.name, s), demoFindingsCards().has(c.name)) : s)))
  }

  /** A review card: its snapshot, renamed to its own PR, with the person's decisions, edits and holds laid over. */
  private reviewStatus(c: Card): TaskStatus {
    // Each demo card is its own PR: the stand-in's links to PR #7 become links to this card's.
    const s: TaskStatus = JSON.parse(JSON.stringify(this.reviewSnapshots[c.at]).replace(/\/pull\/7(?=\D)/g, `/pull/${c.number}`))
    if (s.task) Object.assign(s.task, { name: c.name, title: c.title, ticket: `PR #${c.number}` })
    if (s.pr) Object.assign(s.pr, demoPrDetails(c.number ?? 7, c.author ?? 'priya', true), { number: c.number, title: c.title })
    s.slot = c.at >= RAT['2-ready-to-read'] && c.at <= RAT['5-comments'] ? this.demoSlot() : null
    if (c.busy) {
      s.running = [{ lock: 'run', command: c.busy, pid: 1 }]
      s.next = { action: 'wait', why: `${c.busy} is running` }
    }
    if (s.triage && c.undone?.size) {
      s.triage.decisions = s.triage.decisions.filter((d) => !c.undone!.has(d.key))
      s.triage.undecided = [...new Set([...s.triage.undecided, ...c.undone].filter((k) => !c.triaged?.has(k)))]
      s.decisions = (s.decisions ?? []).filter((d) => !(d.source === 'triage' && c.undone!.has(d.subject)))
    }
    if (c.own?.length) s.discuss = { points: [...(s.discuss?.points ?? []), ...c.own] }
    // The stand-in keeps a note on a decision, as this Flow does.
    if (s.triage) s.triage.notes = true
    if (s.triage && c.triaged?.size) {
      const mine = [...c.triaged.values()]
      s.triage.decisions = [...s.triage.decisions.filter((d) => !c.triaged!.has(d.key)), ...mine]
      s.triage.undecided = s.triage.undecided.filter((k) => !c.triaged!.has(k))
      s.triage.started = true
      const found = new Map((s.findings?.open ?? []).map((f) => [f.key, f]))
      const own: Decision[] = mine.map((d) => ({
        // As bin/flow names it: the finding's key, so a decision made here replaces the captured one for that finding.
        subject: d.key || `triage:${d.id}`,
        source: 'triage',
        question: d.note || found.get(d.key)?.title || d.id,
        answer: d.decision,
        reason: d.reason ?? '',
        ref: { file: 'triage-notes.md', anchor: d.id },
        at: new Date().toISOString(),
        status: 'current',
        // Where it was decided, as lib/flowrecord.py reads it from the finding's thread: what the person last said there.
        ...threadFrom(c.transcript[`thread:${d.key}`], d.key)
      }))
      const ids = new Set(own.map((d) => d.subject))
      s.decisions = [...(s.decisions ?? []).filter((d) => !ids.has(d.subject)), ...own]
    }
    if (globalThis.__flowDraftEach && s.comments && (c.at === RAT['5-comments'] || c.at === RAT['6-waiting'])) extraDrafts(c, s)
    for (const d of s.comments?.drafts ?? []) {
      const body = c.edits?.get(d.n)
      if (body !== undefined) d.body = body
      if (c.privates?.get(d.n)) d.private = c.privates.get(d.n)
      if (c.stale?.has(d.n)) {
        d.stale = true
        d.stale_reason = c.talked?.has(d.n) ? 'conversation' : 'decision'
        d.stale_key = `${d.n}-${c.staleSeq ?? 0}`
      }
      if (c.held?.includes(d.n)) d.posted = false
    }
    if (c.held?.length) {
      const heldIds = new Set((s.comments?.drafts ?? []).filter((d) => c.held!.includes(d.n)).flatMap((d) => d.ids))
      if (s.comments) s.comments.posted = s.comments.posted.filter((p) => !p.ids.some((id) => heldIds.has(id)))
      if (s.followup) s.followup.points = s.followup.points.filter((p) => !heldIds.has(p.id))
      // Some drafts posted one at a time, the others still to post: as bin/flow review_phase, it is still your turn.
      if (s.phase === 'waiting_on_author') s.phase = 'comments'
    }
    if (this.rounds.has(c.name) && c.at >= RAT['7-author-pushed']) return this.rounds.over(s, c.at === RAT['8-followup'], c.number ?? 7)
    if (this.later.has(c.name) && c.at === RAT['6-waiting']) return this.later.over(c.name, s)
    // Confirmed findings kept through a stopped review or a push (FLOW_APP_DEMO_KEPT, fixtures-kept.ts).
    const kept = c.at === RAT['3-triage'] ? keptCards().get(c.name) : undefined
    return kept ? keptOver(kept, s) : s
  }

  private reviewKeys(c: Card): string[] {
    return (this.reviewFindings(c).triage?.groups ?? []).flatMap((g) => g.keys)
  }

  /** Records triage decisions, as `flow decide` does; once every finding has one, triage is done and the raised
   * findings wait for their drafts. */
  private triage(c: Card, items: { key: string; decision: TriageChoice | 'undecided'; note?: string; said?: string }[]) {
    // A note alone (Add a note) changes only the note on the decision already made, at any step (bin/flow note_only).
    const earlier = (key: string) => c.triaged!.get(key) ?? (c.undone?.has(key) ? undefined : this.reviewFindings(c).triage?.decisions.find((d) => d.key === key))
    if (items.length && items.every((i) => i.said !== undefined && i.note === undefined && earlier(i.key)?.decision === i.decision)) {
      for (const it of items) {
        const { said: _was, ...d } = earlier(it.key)!
        const said = it.said!.trim()
        c.triaged!.set(it.key, said ? { ...d, said } : d)
      }
      return
    }
    // Undo right after the last decision: the drafts have not started in the stand-in, so the review is back in triage.
    if (c.at === RAT['4-to-draft'] && items.some((i) => i.decision === 'undecided')) c.at = RAT['3-triage']
    if (c.at !== RAT['2-ready-to-read'] && c.at !== RAT['3-triage']) throw new Error('This review is past its findings.')
    const found = new Map((this.reviewFindings(c).findings?.open ?? []).map((f) => [f.key, f]))
    for (const it of items) {
      const f = found.get(it.key)
      if (!f) throw new Error(`no finding ${it.key}`)
      if (it.decision === 'undecided') {
        c.triaged!.delete(it.key)
        ;(c.undone ??= new Set()).add(it.key)
        continue
      }
      c.undone?.delete(it.key)
      // New words for the comment keep the note on the same decision; a note given with the decision is kept.
      const was = earlier(it.key)
      const said = it.said !== undefined ? it.said.trim() : was?.decision === it.decision ? was.said ?? '' : ''
      c.triaged!.set(it.key, { id: f.id, key: it.key, decision: it.decision, note: it.note ?? '', reason: it.note ?? '', file: f.file ?? null, line: f.line ?? null, ...(said ? { said } : {}) })
    }
    const snap = this.reviewFindings(c).triage
    const decided = new Set([...(snap?.decisions ?? []).map((d) => d.key).filter((k) => !c.undone?.has(k)), ...c.triaged!.keys()])
    if (this.reviewKeys(c).every((k) => decided.has(k))) c.at = RAT['4-to-draft']
    else if (c.at === RAT['2-ready-to-read']) c.at = RAT['3-triage']
  }

  private demoSlot() {
    return { url: this.demoUrl || 'about:blank', running: true, number: 1, stack: 'demo' }
  }

  /** Serves the stand-in app on a free local port, once, unless FLOW_APP_SLOT_URL names one. */
  private async ensureDemoApp() {
    if (this.demoUrl || this.demoServer) return
    const server = createServer((_q, r) => r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(DEMO_APP))
    this.demoServer = server
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    server.unref()
    this.demoUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  }

  async browser(): Promise<BrowserInfo> {
    // Demo data has no agent of its own; a test or a curious person can point the pane at any Chrome.
    const endpoint = process.env.FLOW_APP_BROWSER_ENDPOINT || null
    return { running: Boolean(endpoint), endpoint }
  }

  async machine() {
    // FLOW_APP_DEMO_DOCTOR=1: this Mac's checks fail until Repair with Claude fixes them (src/main/fixtures-repair.ts).
    const doctor = this.repairDemo.doctor()
    return { source: 'fixtures' as const, flowVersion: 'fixtures', ...(doctor ? { doctor } : {}),
      note: 'Demo data: real flow snapshots captured with stand-in agents. Nothing here runs.' }
  }

  private demoRepair?: DemoRepair
  private get repairDemo(): DemoRepair {
    return (this.demoRepair ??= new DemoRepair(this.speed, (m, ids) => this.machinesDemo.setFailing(m, ids)))
  }

  async repairUndo(name: string) {
    return this.repairDemo.undo(name)
  }

  /** This Mac's AI tool as the demo's setup leaves it (fixtures-setup.ts). */
  haveTool(tool: ToolId, state: { installed?: boolean; signed_in?: boolean }) {
    ;(this.demoModels ??= new DemoModels(this.dir)).have(tool, state)
  }

  private demoModels: DemoModels | null = null
  async models(machine: string | null) {
    return (this.demoModels ??= new DemoModels(this.dir)).get(machine)
  }

  async setModels(machine: string | null, patch: ModelsPatch) {
    return (this.demoModels ??= new DemoModels(this.dir)).set(machine, patch)
  }

  async checkModel(machine: string | null, runner: ToolId, model: string) {
    return (this.demoModels ??= new DemoModels(this.dir)).check(machine, runner, model)
  }

  // How the demo tests (Settings, Testing): Flow sets up a blocked test by itself, the same on every demo machine.
  private demoTesting = { auto_setup: true }
  async testing(_machine: string | null) {
    return { ...this.demoTesting }
  }

  async setTesting(_machine: string | null, patch: { auto_setup?: boolean }) {
    this.demoTesting = { ...this.demoTesting, ...patch }
    return { ...this.demoTesting }
  }

  async storage(machine: string | null) {
    return this.machinesDemo.storage(machine)
  }

  async setStorage(machine: string | null, patch: { trim: boolean }) {
    return this.machinesDemo.storage(machine, patch.trim)
  }

  /** A machine's line (design.md section 55): its number of changes at a time, kept for the session once changed. */
  async line(machine: string | null) {
    return this.machinesDemo.line(machine)
  }

  async setLine(machine: string | null, limit: number) {
    return this.machinesDemo.line(machine, limit)
  }

  private demoLanes: DemoLanes | null = null
  async lanes(_machine: string | null, repos: string[]) {
    return (this.demoLanes ??= new DemoLanes(this.dir)).view(repos)
  }

  async setLanes(_machine: string | null, patch: LanesPatch, repos: string[]) {
    return (this.demoLanes ??= new DemoLanes(this.dir)).set(patch, repos)
  }

  async tasks(): Promise<TaskSummary[]> {
    const list = [...this.cards.values()].map((c) => summarize(this.status(c))!).filter(Boolean)
    // With demo machines (FLOW_APP_DEMO_MACHINES), each card says where it runs, as the merged boards do.
    return list.map((t) => {
      const machine = this.machinesDemo.label(t.name)
      return machine === undefined ? t : { ...t, machine }
    })
  }

  /** Other machines (src/main/fixtures-machines.ts): only this Mac unless FLOW_APP_DEMO_MACHINES is set. */
  private demoMachines?: DemoMachines
  /** Long commands' progress (src/main/fixtures-progress.ts): none unless FLOW_APP_DEMO_PROGRESS is set. */
  private demoProgress = new DemoProgress()
  /** The card's mocks (src/main/fixtures-mocks.ts): none unless FLOW_APP_DEMO_MOCKS=1. */
  private demoMocks = new DemoMocks()
  /** The change's chat: the plan reopened, what waits for the PR, Try it's terminal (src/main/fixtures-chat.ts). */
  private chatDemoOf?: ChatDemo
  /** Bringing a card up to date with main (FLOW_APP_DEMO_BASE, fixtures-base.ts). */
  private baseDemoOf?: DemoBase
  private get baseDemo(): DemoBase {
    return (this.baseDemoOf ??= new DemoBase(this.speed))
  }
  private get chatDemo(): ChatDemo {
    return (this.chatDemoOf ??= new ChatDemo(this.speed))
  }
  /** More than one chat on a card, and the chats about a repository (design.md section 37, fixtures-chats.ts). */
  private chatsDemoOf?: DemoChats
  private get chatsDemo(): DemoChats {
    return (this.chatsDemoOf ??= new DemoChats(this.speed))
  }
  async prAdd(name: string, a: { where: 'comment' | 'description'; body: string }) {
    return this.chatDemo.prAdd(name, a)
  }
  async prDrop(name: string, id: string) {
    this.chatDemo.prDrop(name, id)
  }
  tryRun(name: string, ask: TryAsk, onLine: (l: StreamLine) => void) {
    return this.chatDemo.tryRun(name, ask, onLine)
  }
  async tryStop(name: string, log = false) {
    return this.chatDemo.tryStop(name, log)
  }
  async appMocks(_name: string) {
    return this.demoMocks.report('app')
  }
  private get machinesDemo(): DemoMachines {
    return (this.demoMachines ??= DemoMachines.fromEnv(this.speed, (req, onLine) => this.createCard({ ...req, machine: undefined }, onLine), () => this.tasks()))
  }

  machines() {
    return this.machinesDemo
  }

  async task(name: string) {
    await this.ensureDemoApp()
    const c = this.card(name)
    // As the card's owner starts the work due before the status it builds goes out (fixtures-due.ts): the card never
    // reads as due with nothing started.
    this.dueDemo.check(c.name, c.kind === 'review' ? 'review' : 'build')
    return this.status(c)
  }

  /** The card's progress alone, as the engine's light route answers (none with FLOW_APP_DEMO_NO_PROGRESS_ROUTE, as an
   * older engine). */
  async progress(name: string): Promise<LiveProgress | null> {
    // How often each card asked (for the tests: every second while it runs, and never while nothing does).
    const g = globalThis as { flowProgressAsked?: Record<string, number> }
    g.flowProgressAsked = { ...g.flowProgressAsked, [name]: (g.flowProgressAsked?.[name] ?? 0) + 1 }
    if (process.env.FLOW_APP_DEMO_NO_PROGRESS_ROUTE) return null
    const s = await this.task(name)
    return { working: s.working ?? null, drafting: s.drafting ?? null }
  }

  async events(name: string, after: number) {
    const c = this.card(name)
    const count = Number(this.status(c).events || 0)
    return [...(c.kind === 'review' ? this.reviewEvents : this.allEvents).slice(0, count), ...this.tests.events(name)].filter((e) => e.seq > after)
  }

  async transcript(name: string, session: string) {
    if (session === 'repair') return [...this.repairDemo.transcript(name)]
    if (session === 'repo') return [...this.chatsDemo.repo(name).lines]
    const c = this.card(name)
    if (session.startsWith('chat:') && !c.transcript[session]) {
      const seeded = this.chatsDemo.seed(name, session.slice('chat:'.length))
      if (seeded) c.transcript[session] = seeded
    }
    return c.transcript[session] ?? []
  }

  async upload(name: string, file: Upload): Promise<Attachment> {
    const kind = file.type.startsWith('image/') ? 'image' : 'file'
    const id = `${Date.now()}-${this.files.size}-${file.name.replace(/[^\w.-]+/g, '_')}`
    this.files.set(id, { ...file, kind })
    // A terminal's paste is kept on disk, as the engine keeps it in the card's attachments folder, and its answer says
    // where (API level 29); a card on a machine whose Flow is older (inference-2, until it is updated) gives none.
    if (!file.anyKind || this.machinesDemo.apiOf(name) < 29) return { id, name: file.name, kind, size: file.bytes.length }
    const path = keepHere(join(tmpdir(), 'flow-demo-attachments', demoName(name || 'new-card')), file)
    return { id: path.split('/').pop()!, name: file.name, kind, size: file.bytes.length, path }
  }

  /** Uploads as a turn's start names them. */
  private sentFiles(ids: string[]): Attachment[] {
    return ids.flatMap((id) => {
      const f = this.files.get(id)
      return f ? [{ id, name: f.name, kind: f.kind, size: f.bytes.length }] : []
    })
  }

  async stopTurn(name: string, session: string) {
    if (session === 'repair') return this.repairDemo.stop(name)
    this.stops.add(`${name}\u0000${session}`)
  }

  async turn(name: string, session: SessionKind | `thread:${string}`, message: string, attachments: string[], onLine: (l: StreamLine) => void,
    opts?: TurnOptions) {
    if (session === 'repair') return this.repairDemo.turn(name, message, onLine)
    const stopKey = `${name}\u0000${session}`
    if (session === 'repo') {
      this.stops.delete(stopKey)
      return this.chatsDemo.repoTurn(name, message, this.sentFiles(attachments), onLine, () => this.stops.delete(stopKey))
    }
    const c = this.card(name)
    const refused = this.chatDemo.refuses(name, session, this.status(c))
    if (refused) throw new Error(refused)
    // A card's extra chat (fixtures-chats.ts): questions while the plan is open; after approval it may edit, one
    // editing turn on the card at a time, the main discussion's included.
    const st = this.status(c)
    const planning = st.phase === 'planning' || Boolean(st.replan?.open)
    // As the engine: a turn that would edit while another chat edits waits for it (the code is one at a time).
    while (session === 'discuss' && c.kind === 'build' && this.chatsDemo.holds(name, session)) await sleep(100)
    let finished: (() => void) | null = null
    if (session.startsWith('chat:')) {
      finished = this.chatsDemo.begin(name, session, message, c.kind === 'build' && !planning)
      c.transcript[session] ??= this.chatsDemo.seed(name, session.slice('chat:'.length)) ?? []
    } else this.chatsDemo.talked(name, c.kind, session)
    // A card's chat asked to do something in the app drives Flow's browser (fixtures-chat-browser.ts).
    const drives = session === 'discuss' || session.startsWith('chat:')
      ? browserTurn(this.dir, message, opts?.at, (c.transcript[session] ?? []).length) : null
    // On a busy demo card the reply is on the card's registry while it runs, as the owner lists it (fixtures-busy.ts).
    const listed = this.busyDemo.turn(name, session)
    try {
      await this.turnOn(c, session, message, attachments, onLine, drives ?? (finished ? this.chatsDemo.reply(c.kind, planning, message) : null))
    } finally {
      listed()
      finished?.()
    }
  }

  private async turnOn(c: Card, session: SessionKind | `thread:${string}`, message: string, attachments: string[], onLine: (l: StreamLine) => void,
    reply: StreamLine[] | null) {
    const name = c.name
    this.chatDemo.turned(name, session, message)
    const opening = this.chatDemo.opening(name, session, message, this.status(c))
    const lines = (c.transcript[session] ??= [])
    const stopKey = `${name}\u0000${session}`
    this.stops.delete(stopKey)
    const push = (l: StreamLine) => {
      lines.push(l)
      onLine(l)
    }
    const end = () => push({ type: 'flow', event: 'turn_end', code: 0, at: new Date().toISOString() })
    const stopped = () => {
      push({ type: 'flow', event: 'turn_end', code: 143, at: new Date().toISOString() })
      push({ type: 'flow', event: 'exit', code: 143, stopped: true, at: new Date().toISOString() })
    }
    // Live sessions' notes (fixtures-live.ts): the wait behind a terminal (before the turn starts, as the engine's
    // wait for the conversation is), the summary, the answer whole before the bookkeeping.
    const live = session === 'discuss' || session.startsWith('chat:') ? liveDemo(message) : null
    if (live) {
      const entry = `terminal-${lines.length}`
      const held = `${name}\u0000${entry}`
      if (live === 'terminal') this.held.add(held)
      for (const l of liveOpening(live, entry)) push(l)
      while (this.held.has(held) && !this.stops.has(stopKey)) await sleep(50)
      if (this.stops.delete(stopKey)) {
        this.held.delete(held)
        return stopped()
      }
    }
    const files = attachments.flatMap((id) => (this.files.has(id) ? [{ id, ...this.files.get(id)! }] : []))
    push({ type: 'flow', event: 'turn_start', at: new Date().toISOString(), text: message, attachments: this.sentFiles(attachments) })
    if (files.length)
      // Images go to Claude as image blocks, other files by path (design.md section 12).
      this.sent.push({ session, message: { type: 'user', message: { role: 'user', content: [
        ...files.filter((f) => f.kind === 'image').map((f) => ({ type: 'image', source: { type: 'base64', media_type: f.type, data: Buffer.from(f.bytes).toString('base64') } })),
        { type: 'text', text: [message, ...files.filter((f) => f.kind === 'file').map((f) => `Attached: attachments/${f.id}`)].join('\n') }
      ] } } })
    if (live) {
      for (const l of this.turnLines) {
        if (l.type === 'stream_event') await sleep(8 / this.speed)
        push(l)
      }
      if (live === 'answered') {
        push({ type: 'flow', event: 'answered', at: new Date().toISOString() })
        await sleep(BOOKKEEPING_MS)
      }
      return end()
    }
    // A long command the person can stop, for "Run the whole suite".
    if (/^run the whole suite/i.test(message)) {
      const id = `msg_long_${lines.length}`
      push({ type: 'stream_event', event: { type: 'message_start', message: { id } } })
      push({ type: 'assistant', message: { id, content: [{ type: 'text', text: 'Running the whole suite now.' }] } })
      push({ type: 'assistant', message: { id, content: [{ type: 'tool_use', id: `toolu_${id}`, name: 'Bash', input: { command: 'npm test', description: 'Run the test suite' } }] } })
      for (let waited = 0; waited < 4000 && !this.stops.has(stopKey); waited += 50) await sleep(50)
      if (this.stops.delete(stopKey)) return stopped()
      push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${id}`, content: 'Tests: 42 passed' }] } })
      push({ type: 'assistant', message: { id: `${id}_b`, content: [{ type: 'text', text: 'All 42 tests pass.' }] } })
      push({ type: 'result', subtype: 'success', duration_ms: 4100 })
      return end()
    }
    const play = async (turn: StreamLine[], pause: number) => {
      for (const l of turn) {
        if (this.stops.delete(stopKey)) {
          stopped()
          return false
        }
        if (l.type === HOLD) {
          for (let waited = 0; waited < Number(l.ms ?? 0) && !this.stops.has(stopKey); waited += 50) await sleep(50)
          continue
        }
        if (l.type === 'stream_event') await sleep(pause / this.speed)
        push(l)
      }
      return true
    }
    // A reply during which the AI tool summarises the earlier messages by itself (fixtures-live.ts): Stop works all
    // along, as in any reply.
    const summarising = session === 'discuss' || session.startsWith('chat:') ? summarisingDemo(message) : null
    if (summarising) {
      const turn = summarisingTurn(summarising, lines.length)
      if ((await play(turn.lines, 8)) && !turn.ended) end()
      return
    }
    if (session.startsWith('thread:step:')) return this.setupTurn(c, session.slice('thread:step:'.length), message, lines.length, push, play, end)
    if (session.startsWith('thread:')) {
      const key = session.slice('thread:'.length)
      if (!(await play(this.threadReply(c, key, message), 12))) return
      // A change worked out here is shown under the reply (fixtures-changethis.ts).
      const first = String(lines.find((l) => l.type === 'flow' && l.event === 'turn_start')?.text ?? lines.find((l) => l.type === 'user_message')?.text ?? message)
      const change = c.kind === 'build' && key.startsWith('ask:') ? this.changeThis.propose(c.name, key, message, first, lines) : null
      if (change) push({ type: 'flow', event: 'change_proposed', change, at: new Date().toISOString() } as unknown as StreamLine)
      end()
      // The person chose in a plan question's own thread: recorded through the agent's call, said under the reply.
      const settled = threadChoice(this.status(c), c.name, key, message, lines.filter((l) => l.type === 'flow' && l.event === 'turn_start').length)
      if (settled) {
        const { entity, ...d } = settled
        const r = await this.recordDecision(d)
        push({ type: 'flow', event: 'recorded', decision: String((r.decision as { id?: unknown }).id ?? ''), chosen: d.chosen, why: d.why, question: d.question,
          entity, to_plan: !this.status(c).plan?.approved, at: new Date().toISOString() })
      }
      // The person decided a finding in its own thread: recorded as its row's button would be, said under the reply.
      const decided = c.kind === 'build' ? threadFinding(this.status(c), key, message) : null
      if (decided) {
        const out = await this.decide(c.name, key, decided.choice, decided.reason, 'thread')
        push({ type: 'flow', event: 'recorded', chosen: decided.chosen, why: decided.reason, entity: key, review: false,
          finding: { key, decision: decided.choice, note: decided.reason, decided_in: 'thread' }, fixes_due: Boolean(out?.fixes_due), at: new Date().toISOString() })
      }
      return
    }
    // What it asks for that is Flow's own to do: a step's button, a decision, a change, or an edit kept for later.
    const ask = c.kind === 'build' && (session === 'plan' || session === 'discuss' || session.startsWith('chat:'))
      ? chatAsk(message, await this.task(name), session, this.chatEdited.has(stopKey), this.busyDemo.holdsCode(name)) : null
    if (ask) return this.askTurn(c, session, ask, push, play, end)
    if (session.startsWith('chat:') && /^fix\b/i.test(message)) this.chatEdited.add(stopKey)
    if (reply) {
      if (await play(reply, 12)) end()
      return
    }
    if (session === 'stack-init') return this.stackTurn(c, message, push, end, stopKey)
    if (opening) {
      if (await play(opening, 8)) end()
      return
    }
    // A turn that edits files, for "Fix …": the edits show as diffs.
    const turn = /^fix\b/i.test(message) ? (this.jsonl('chat/edit-turn.jsonl') as StreamLine[]).filter((l) => l.type !== 'flow') : this.turnLines
    // The plan's turn for an answer takes a while with FLOW_APP_DEMO_PLAN_QUESTIONS: one given meanwhile waits.
    const slow = session === 'plan' && twoQuestions() && /^Q\d+:/.test(message)
    if (!(await play(slow ? [{ type: HOLD, ms: ANSWER_TURN_MS } as unknown as StreamLine, ...turn] : turn, 8))) return
    if (session === 'plan') takeIn(c, message)
    if (session === 'plan') this.changeThis.planned(c.name, message)
    if (session === 'plan' && c.at === AT['1-planning-open-decision'] && !questionsLeft(c)) {
      push({ type: 'flow', event: 'plan_updated' })
      c.at = AT['2-plan-ready']
    }
    end()
  }

  /** A chat's turn that asks for something of Flow's own (fixtures-chatsteps.ts): the reply, then what its tools gave. */
  private async askTurn(c: Card, session: string, ask: ChatAsk, push: (l: StreamLine) => void, play: (turn: StreamLine[], pause: number) => Promise<boolean>, end: () => void) {
    if (!(await play(streamText(ask.say, 'src/members/export.ts'), 12))) return
    end()
    const flowSays = (event: string, more: Record<string, unknown>) => push({ type: 'flow', event, ...more, at: new Date().toISOString() } as unknown as StreamLine)
    if (ask.decide) {
      const { key, decision, note } = ask.decide
      const out = await this.decide(c.name, key, decision, note)
      flowSays('recorded', { chosen: decision === 'fix' ? 'Fix it' : 'Drop it', why: note, entity: key, review: false, finding: { key, decision, note }, fixes_due: Boolean(out?.fixes_due) })
    }
    if (ask.change) flowSays('change_proposed', { change: this.changeThis.propose(c.name, session, `Change this: ${ask.change}`, '', []) })
    if (ask.offer) flowSays('step_offered', ask.offer)
    if (ask.edit) {
      this.busyDemo.keepEdit(c.name, session.replace(/^chat:/, ''), ask.edit)
      flowSays('edits_kept', { edits: [ask.edit], state: 'saved' })
    }
  }

  /**
   * A turn of a blocked test's own chat (Let Flow set it up, fixtures-step.ts): Flow's plan; or, on the go ahead, what
   * it set up, then that one test again (as `flow test --only`), each step a note in the chat.
   */
  private async setupTurn(c: Card, id: string, message: string, before: number, push: (l: StreamLine) => void,
    play: (turn: StreamLine[], pause: number) => Promise<boolean>, end: () => void) {
    const key = `step:${id}`
    const s = await this.task(c.name)
    const setup = this.steps.setup(c.name, s, id)
    // The go ahead counts once Flow has said its plan (the turn before this one), as the engine's does.
    const go = before > 1 && goAhead(message)
    const say = (text: string, n: string): StreamLine[] => [{ type: 'stream_event', event: { type: 'message_start', message: { id: n } } },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(0, 24) } } },
      { type: 'assistant', message: { id: n, content: [{ type: 'text', text }] } }, { type: 'result', subtype: 'success', duration_ms: 1500 }]
    const note = (state: string, text: string, more: Record<string, unknown> = {}) =>
      push({ type: 'flow', event: 'step_setup', state, scenario: id, message: text, at: new Date().toISOString(), ...more })
    const result = (step: Record<string, unknown>) => push({ type: 'flow', event: 'result', thread: key, step: { scenario: id, ...step }, at: new Date().toISOString() })
    if (!go) {
      if (!(await play(say(setup.plan, `msg_setup_${id}_${before}`), 12))) return
      end()
      return result({ phase: 'planned', waiting: true, plan: { feasible: setup.feasible, summary: setup.summary, missing: null, steps: [], needs: [] }, remember: null })
    }
    // As the engine: it waits, said once, while another job drives the app, then sets it up (nothing is refused).
    if (this.busyOn(c)) {
      note('setting-up', 'Saved: sets it up when the test pass ends.')
      await this.whenFree(c)
    }
    note('setting-up', 'Setting it up for this change only…')
    await sleep(400 / this.speed)
    if (!(await play(say(setup.did, `msg_setup_${id}_${before}`), 12))) return
    end()
    await this.whenFree(c)
    this.startTest(c, [id])
    note('testing', `Set up: ${setup.summary}. Testing it again…`)
    for (let waited = 0; waited < 30_000 && (this.tests.running(c.name) || !this.tests.ran(c.name, id)); waited += 100) await sleep(100)
    const sc = (await this.task(c.name)).test?.scenarios?.find((x) => x.id === id)
    const said = sc?.result === 'pass' ? 'it passed' : sc?.result === 'fail' ? 'it failed; Evidence has what it saw' : 'see Evidence'
    note('tested', `Tested it again: ${said}.`, sc?.result ? { result: sc.result } : {})
    result({ phase: 'tested', result: sc?.result ?? null, summary: setup.summary, remember: null })
  }

  /**
   * Flow setting a blocked test up by itself after its pass (FLOW_APP_DEMO_AUTOSETUP, as bin/flow step_auto): its plan
   * in the test's chat as Flow's own turn, then, since the plan needs nothing from the person, the setup with no go
   * ahead, status's `self_setup` following along. It stops once set up: Flow never tests it again by itself, so the step
   * stays the person's, with Test again. The chat's Stop ends it.
   */
  private async autoSetup(c: Card, id: string) {
    const session = `thread:step:${id}` as const
    const stopKey = `${c.name}\u0000${session}`
    const lines = (c.transcript[session] ??= [])
    const key = `step:${id}`
    const setup = this.steps.setup(c.name, await this.task(c.name), id)
    const at = () => new Date().toISOString()
    const push = (l: StreamLine) => lines.push({ ...l, at: at() })
    const self = (state: SelfSetup['state'], more: Partial<SelfSetup> = {}) =>
      this.steps.setSelf(c.name, id, { state, summary: setup.summary, why: null, went_ahead: state !== 'planning', at: at(), ...more })
    const note = (state: string, message: string, more: Record<string, unknown> = {}) =>
      push({ type: 'flow', event: 'step_setup', state, scenario: id, message, auto: true, ...more })
    const say = (text: string, n: string) => push({ type: 'assistant', message: { id: n, content: [{ type: 'text', text }] } })
    // Waits `ms`, false when the person stopped it meanwhile. Not sped up: a setup takes a while, and the card's status
    // (what Your step shows of it) is read only every few seconds.
    const hold = async (ms: number) => {
      for (let waited = 0; waited < ms; waited += 100) {
        if (this.stops.delete(stopKey)) return false
        await sleep(100)
      }
      return !this.stops.delete(stopKey)
    }
    const stopped = () => {
      push({ type: 'flow', event: 'turn_end', code: 130, stopped: true })
      note('stopped', 'Stopped. Flow won’t try to set this test up by itself again until its next test pass; Let Flow set it up, or check it yourself.')
      push({ type: 'flow', event: 'result', thread: key, step: { phase: 'stopped', scenario: id, auto: true } })
      self('stopped', { why: 'you stopped it', went_ahead: false })
    }
    self('planning', { summary: null })
    note('planning', 'Flow couldn’t finish this test in its pass, so it is working out how to set it up by itself…')
    push({ type: 'flow', event: 'turn_start', text: '' })
    if (!(await hold(3000))) return stopped()
    say(setup.plan.replace('Talk it through, or say go ahead and Flow sets it up and runs the test again.', 'It needs nothing from you, so Flow sets it up by itself now.'), `msg_auto_${id}_plan`)
    push({ type: 'flow', event: 'turn_end', code: 0 })
    note('going-ahead', `Flow’s plan needs nothing from you, so it is going ahead by itself: ${setup.summary}.`, { summary: setup.summary })
    self('setting-up')
    push({ type: 'flow', event: 'turn_start', text: '' })
    note('setting-up', 'Setting it up by itself, for this change only…')
    if (!(await hold(25_000))) return stopped()
    say(setup.did.replace(/\s*Testing it again now\./, ''), `msg_auto_${id}_did`)
    push({ type: 'flow', event: 'turn_end', code: 0 })
    note('set-up', `Set up: ${setup.summary.replace(/[.\s]+$/, '')}. Test again to check it.`, { summary: setup.summary })
    push({ type: 'flow', event: 'result', thread: key, step: { phase: 'set-up', scenario: id, summary: setup.summary, auto: true } })
    self('set-up')
  }

  /** As POST /api/tasks/<id>/scenarios/<id>/remember: the demo's setups propose nothing to keep. */
  async rememberSetup(_name: string, id: string): Promise<boolean> {
    throw new Error(`Flow proposed no change to the stack profile for ${id}`)
  }

  /** A record thread's reply (Ask about this on a decision or evidence): what the entity rests on, from the record. */
  private recordReply(c: Card, id: string): string {
    const rec = ((this.status(c) as { record?: unknown }).record ?? {}) as { decisions?: Record<string, unknown>[]; evidence?: Record<string, unknown>[] }
    const d = rec.decisions?.find((x) => x.id === id)
    if (d) return `This chose **${String(d.chosen ?? 'nothing yet')}**${d.why ? ` because ${String(d.why).replace(/\.$/, '')}` : ''}. ` +
      `The other options were ${((d.options as string[] | undefined) ?? []).filter((o) => o !== d.chosen).join(', ') || 'not written down'}. (Demo data: the stand-in answers from the record.)`
    const e = rec.evidence?.find((x) => x.id === id)
    if (e) return `It shows: ${String(e.observed || e.name || e.title || 'what the check saw')}. It covers ${((e.proves as string[] | undefined) ?? []).length || 'no'} behaviors, and it is ${e.fresh === false ? 'out of date' : 'current'} for this code. (Demo data: the stand-in answers from the record.)`
    // A plan question of the demo's (fixtures-answers.ts), asked about before or after it is answered.
    const q = this.status(c).plan?.open_decisions?.find((x) => `plan:${x.id}` === id)
    if (q) return `${q.answer ? `You chose **${q.answer}**.` : 'This is still open.'} The options are ${(q.options ?? []).join(' or ') || 'not written down'}; the plan recommends ${q.recommended ?? 'none of them'}. (Demo data: the stand-in answers from the plan.)`
    return 'I could not find that in this change’s record.'
  }

  /** A finding thread's reply, streamed the way Claude streams: what the finding rests on, from the review. Asked what
   * to do about it, it suggests an answer on a line of its own, as the thread prompt asks (bin/flow choose_rule). */
  private threadReply(c: Card, key: string, message: string): StreamLine[] {
    // A review's finding, or one on the card's own change.
    const f = [...(this.reviewSnapshots[c.at]?.findings?.open ?? []), ...(c.kind === 'build' ? this.status(c).findings?.open ?? [] : [])]
      .find((x) => x.key === key)
    const text = f
      ? `Looking at \`${f.file}${f.line ? `:${f.line}` : ''}\`: ${f.problem ?? f.title}\n\n` +
        (f.likelihood_why ? `**How likely:** ${f.likelihood_why}.\n\n` : '') +
        (f.impact_why ? `**If it happens:** ${f.impact_why}.\n\n` : '') +
        (f.fix ? `If you raise it, a concrete ask helps: ${f.fix}` : '') +
        (/\b(should|which|what do)\b/i.test(message) ? '\n\nChoose: Drop · The page checks for an empty list before it calls this, so it never happens.' : '')
      : key.startsWith(`${c.name}/`) ? this.recordReply(c, key.slice(c.name.length + 1))
      : key.startsWith('ask:') ? removeChange(c.name, message)?.reply ?? 'That passage says what the change does at that point; the code behind it is where the plan said it would be. (Demo data: the stand-in answers every highlighted passage the same way.)'
      : /^(raise:\d+|disputed:[\w-]+:\d+|[a-z]+:[A-Z]{1,3}\d+)$/.test(key)
        ? `On the walkthrough this is “${key}”, with the code it names in view. (Demo data: the stand-in answers every walkthrough item the same way.)`
        : 'I could not find that finding in this review.'
    const id = `msg_thread_${key}_${(c.transcript[`thread:${key}`]?.length ?? 0)}`
    const words = text.split(/(?<= )/)
    const lines: StreamLine[] = [{ type: 'stream_event', event: { type: 'message_start', message: { id } } }]
    for (let i = 0; i < words.length; i += 4)
      lines.push({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: words.slice(i, i + 4).join('') } } })
    lines.push({ type: 'assistant', message: { id, content: [{ type: 'text', text }] } })
    lines.push({ type: 'result', subtype: 'success', duration_ms: 1800 })
    return lines
  }

  /**
   * A stack-init turn as the stand-in agent plays it: the first reads the repository, reports its steps with
   * `flow stack progress` and asks where the env file and baseline data are; the next writes the profile and proves it.
   */
  private async stackTurn(c: Card, message: string, push: (l: StreamLine) => void, end: () => void, stopKey: string) {
    const first = !c.setup
    let n = (c.transcript['stack-init']?.length ?? 0) * 10
    const say = (text: string) => {
      const id = `msg_stack_${n++}`
      push({ type: 'stream_event', event: { type: 'message_start', message: { id } } })
      push({ type: 'assistant', message: { id, content: [{ type: 'text', text }] } })
    }
    const progress = async (text: string, flag: '--done' | '--failed' | '--ask' | '--ready' | null = null) => {
      const id = `toolu_stack_${n++}`
      const command = `flow stack progress "${text}"${flag ? ` ${flag}` : ''}`
      push({ type: 'assistant', message: { id: `msg_stack_${n++}`, content: [{ type: 'tool_use', id, name: 'Bash', input: { command, description: 'Report progress' } }] } })
      c.setup = applyProgress(c.setup ?? { state: 'working', steps: [], question: null, summary: null }, text, flag)
      push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } })
      await sleep(500 / this.speed)
      return !this.stops.has(stopKey)
    }
    const stopped = () => {
      this.stops.delete(stopKey)
      push({ type: 'flow', event: 'turn_end', code: 143, at: new Date().toISOString() })
      push({ type: 'flow', event: 'exit', code: 143, stopped: true, at: new Date().toISOString() })
    }
    const result = () => push({ type: 'flow', event: 'result', stack: Boolean(c.stack), setup: structuredClone(c.setup) })
    if (first) {
      say("I'll read the repository and work out how its app runs.")
      for (const step of ['Reading the repository', 'Finding the services and data stores', 'Writing down how it starts', 'Starting it once to check'])
        if (!(await progress(step))) return stopped()
      if (!(await progress('Starting it once to check', '--done'))) return stopped()
      await progress('Where the env file lives, and where the baseline data comes from', '--ask')
      say('The app runs: an API, a web front end and Postgres, with Stripe mocked. Two things only you know:\n\n' +
        '1. **Where the env file lives.** It needs `DATABASE_URL` and `STRIPE_KEY`; a path on this Mac is enough.\n' +
        '2. **Where the baseline data comes from.** A dump or snapshot to restore, or start empty and seed only what the app needs.')
    } else {
      if (!(await progress(/empty/i.test(message) ? 'Starting the database empty' : 'Using your answers'))) return stopped()
      // A build: flow words the agent's step with its estimate while it runs, a stack_setup line in the stream.
      if (!(await progress('Building the app image'))) return stopped()
      if (this.setupFails) {
        // The build fails: the command and what it said, then the step marked failed and Claude's one line why.
        const id = `toolu_stack_${n++}`
        push({ type: 'assistant', message: { id: `msg_stack_${n++}`, content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'docker compose build api', description: 'Build the app image' } }] } })
        push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: this.setupFails }] } })
        this.setupFails = null
        await progress('Building the app image', '--failed')
        say("The app image didn't build: its Dockerfile needs a package registry this Mac can't reach.")
        push({ type: 'result', subtype: 'success', duration_ms: 2400 })
        result()
        return end()
      }
      push({ type: 'flow', event: 'stack_setup', state: 'running', step: 'Building the app image, about 2 min', by: 'flow',
        replaces: 'Building the app image', since: new Date().toISOString(), at: new Date().toISOString() })
      c.setup = applyFlowStep(c.setup!, { step: 'Building the app image, about 2 min', replaces: 'Building the app image', since: new Date().toISOString() })
      await sleep(16000 / this.speed)
      if (this.stops.has(stopKey)) return stopped()
      if (!(await progress('Starting it once more with your answers'))) return stopped()
      c.stack = true
      await progress('It starts with its API, web front end and Postgres; Stripe is mocked', '--ready')
      say('Done. The app starts on this Mac: API, web and Postgres, with Stripe mocked.')
    }
    push({ type: 'result', subtype: 'success', duration_ms: 2400 })
    result()
    end()
  }

  async done(name: string, session: SessionKind, onLine: (l: StreamLine) => void) {
    if (session === 'repair') return this.repairDemo.done(name, onLine)
    const c = this.card(name)
    if (session === 'stack-init') {
      const ready = Boolean(c.stack)
      c.setupDone = ready
      onLine({ type: 'flow', event: 'done', outcome: ready ? 'ready' : 'no_stack', stack: ready, setup: structuredClone(c.setup ?? null),
        message: ready ? null : 'The repository has no stack profile yet; keep going in the conversation.' })
      return
    }
    if (session.startsWith('chat:')) {
      // Done discussing on a chat that edited (bin/flow chat_done): the check of every edit since the last one.
      onLine({ type: 'flow', event: 'check_started' })
      await sleep(400 / this.speed)
      onLine({ type: 'flow', event: 'done', outcome: 'checked', code: 0 })
      this.chatEdited.delete(`${name}\u0000${session}`)
      return
    }
    if (session === 'plan') {
      onLine({ type: 'flow', event: 'review_started' })
      await sleep(400 / this.speed)
      onLine({ type: 'flow', event: 'review_done' })
      if (c.at < AT['2-plan-ready']) c.at = AT['2-plan-ready']
    }
  }

  /** A request on a busy demo card (fixtures-busy.ts), or a replay while Flow's browser is busy (fixtures-replay.ts):
   * saved while it is held; null for one done by its call (main/intents.ts legacyIntent), as an engine without an
   * owner does it. A test run asked for on a busy card once its test pass is over is started by that same call, and
   * followed to its end, as the card's owner follows it. */
  async intent(name: string, body: IntentBody): Promise<IntentAnswer | null> {
    const c = this.card(name)
    const held = this.lineDemo.intent(name, body) ?? this.dueDemo.intent(name, body) ?? this.prNowDemo.intent(name, body) ?? this.replayDemo.intent(name, body) ?? this.addressDemo.intent(name, body) ?? this.busyDemo.intent(name, body)
    if (held || !this.busyDemo.follows(body.kind)) return held
    const answer = await legacyIntent(this, name, body)
    if (answer.state === 'started') this.busyDemo.follow(name, body, () => this.busy(c))
    return answer
  }

  async cancelIntent(name: string, id: string): Promise<IntentAnswer> {
    // One whose test run has started (fixtures-busy.ts follow): the run is stopped.
    const run = this.busyDemo.runOf(name, id)
    if (run) {
      await this.stopEntry(name, run)
      return { id, state: 'cancelled' }
    }
    return this.lineDemo.cancel(name, id) ?? this.dueDemo.cancel(name, id) ?? this.prNowDemo.cancel(name, id) ?? this.replayDemo.cancel(name, id) ?? this.addressDemo.cancel(name, id) ?? this.busyDemo.cancel(name, id)
  }

  /** Stop on one thing running; or Take it over: the terminal session the demo's message waits behind ends, and the
   * message goes on. */
  async stopEntry(name: string, entry: string) {
    // A test run the person asked for on a busy card (fixtures-busy.ts follow).
    if (this.busyDemo.endRun(name, entry)) {
      this.tests.stop(name)
      this.show.stop(name)
      return { stopping: [entry] }
    }
    if (!this.held.delete(`${name}\u0000${entry}`) && !this.prNowDemo.stop(name, entry) && !this.busyDemo.stop(name, entry)) await this.action(name, 'stop')
    return { stopping: [entry] }
  }

  async action(name: string, action: ActionName, opts?: ActionOptions) {
    const c = this.card(name)
    if (action === 'stop') this.busyDemo.stop(name, null)
    // FLOW_APP_DEMO_SLOW_START=<action>: the engine takes it and never starts it (a click whose run never shows).
    if (process.env.FLOW_APP_DEMO_SLOW_START === action) return
    if (action === 'test' && opts?.show?.length) {
      // Show it working: while another run holds the card, the behaviours wait in its queue, as the engine's do.
      if (c.busy || this.tests.running(c.name) || this.show.running(c.name)) return this.show.queue(c.name, opts.show)
      return this.show.start(c.name, opts.show, this.status(c))
    }
    // Stop ends what runs and what waits to be shown working or tested again.
    if (action === 'stop') {
      this.show.clear(c.name)
      this.show.stop(c.name)
      this.retests.clear(c.name)
    }
    if (c.kind === 'review') return this.reviewAction(c, action, opts)
    if (this.chatDemo.action(name, action, this.status(c), opts?.anyway)) return
    if (this.changeDemo.action(name, action, opts?.decision)) return
    if (this.baseDemo.action(name, action, this.status(c))) return
    if (this.prNowDemo.action(name, action, opts?.anyway)) return
    // Revise the plan with the answers to the plan review's findings, then Build (fixtures-planreview.ts).
    if (action === 'revise-plan') {
      if (!this.planReview.revise(name)) throw new Error('there are no answers to the plan review to revise the plan with')
      return
    }
    if (action === 'approve') this.planReview.done(name)
    // On a machine whose turns are all taken (fixtures-line.ts) the plan is approved and its build waits its turn.
    if ((action === 'approve' || action === 'run') && this.lineDemo.takes(name) && c.at <= AT['3-approved']) {
      c.at = AT['3-approved']
      return this.lineDemo.join(name)
    }
    if (action === 'approve' && this.demoProgress.unreviewed(c.name)) {
      // With demo progress, sending the plan for review takes approve's two steps (running, so the card shows them),
      // then it builds. A second one while it runs is not needed: it is already going.
      if (c.busy === 'approve') return
      if (this.busyOn(c)) return void this.whenFree(c).then(() => this.action(name, action, opts))
      c.busy = 'approve'
      this.demoProgress.start(c.name, 'approve', () => {
        c.busy = null
        c.at = AT['4-building']
      })
    } else if (action === 'approve' || action === 'run') {
      if (c.at > AT['3-approved'] && action === 'approve') return
      c.at = AT['4-building']
      // The run moves on by itself, as flow run does, and stops for the deferred high finding.
      setTimeout(() => {
        if (c.at === AT['4-building']) c.at = AT['5-needs-you']
      }, 2500 / this.speed)
    } else if (action === 'merge-check') {
      // flow merge-check: waits its turn while something holds the code; refused with nothing left to check.
      if (c.busy === 'merge-check') return
      if (this.busyOn(c)) return void this.whenFree(c).then(() => this.action(name, action, opts))
      if (c.merge !== 'unchecked') throw new Error('Every merge from the base branch is checked.')
      c.busy = 'merge-check'
      // Not scaled by the speed: the card's poll has to see the check running.
      setTimeout(() => {
        c.busy = null
        c.merge = 'checked'
      }, 3000)
    } else if (action === 'stop' && c.busy === 'merge-check') {
      c.busy = null
    } else if (action === 'stop' && c.at === AT['4-building']) {
      c.at = AT['3-approved']
    } else if (action === 'finish' && c.at >= AT['6-ready-to-test'] && this.demoProgress.on) {
      // With demo progress, Finish takes its three steps (running, so the card shows them) before it is finished.
      c.busy = 'finish'
      this.demoProgress.start(c.name, 'finish', () => {
        c.busy = null
        c.at = AT['7-finished']
      })
    } else if (action === 'finish' && c.at >= AT['6-ready-to-test']) {
      c.at = AT['7-finished']
    } else if (action === 'test') {
      // Run all, run one or the failed ones, and Prove it (test --only): the engine refuses ids it does not know, as
      // here, before it takes a slot. Each scenario's progress and result come from the demo's tests.
      const known = new Set([...this.scenarioIds(c), ...this.tests.ids(c.name)])
      const only = opts?.only?.length ? opts.only : null
      const unknown = (only ?? []).filter((id) => !known.has(id))
      if (unknown.length) throw new Error(`No test scenario ${unknown.join(', ')} in this card.`)
      // As the engine: saved while the app is in use, and started once it is free.
      if (this.busyOn(c)) return void this.whenFree(c).then(() => this.action(name, action, opts))
      // Try again on a card whose app didn't start (FLOW_APP_DEMO_NOT_STARTED, fixtures-repair.ts): it starts now.
      this.repairDemo.retried(c.name)
      c.busy = 'test'
      // As long as the run (not scaled by the speed: the card's 1.5 s poll has to see each scenario run).
      void this.tests.run(c.name, only, (this.status(c).test?.scenarios ?? []).map((t) => t.id)).then((ran) => {
        c.busy = null
        if (ran) c.proved = new Set([...(c.proved ?? []), ...(only ?? known)])
      })
    }
  }

  /** The card's test scenarios: its test pass's, and the ones its record's evidence names. */
  private scenarioIds(c: Card): string[] {
    const s = this.overlay(c, this.buildStatus(c))
    const rec = this.records.get(c.name) as { evidence?: { scenario?: string }[] } | null | undefined
    return [...(s.test?.scenarios ?? []).map((t) => t.id), ...(s.plan?.scenarios ?? []).map((t) => t.id), ...(rec?.evidence ?? []).flatMap((e) => (e.scenario ? [e.scenario] : []))]
  }

  private reviewAction(c: Card, action: ActionName, opts?: ActionOptions) {
    // The person's own Stop of a running review, and the review started again after it (fixtures-stopped.ts).
    if (action === 'stop' && this.stoppedDemo.stop(c.name)) return
    if (action === 'review' && this.stoppedDemo.again(c.name, Boolean(opts?.args?.includes('--force')), 6000 / this.speed)) return
    if (this.later.has(c.name) && c.at === RAT['6-waiting'] && (action === 'draft' || action === 'post') && !c.busy) {
      // The later comment (fixtures-later.ts): drafted after a moment, then posted as a new review.
      if (action === 'post') {
        if (!this.later.post(c.name)) throw new Error('No new comments to post.')
        return
      }
      c.busy = 'comments'
      this.demoProgress.start(c.name, 'draft-comments', () => {
        c.busy = null
        this.later.draft(c.name)
      }, 1500)
    } else if (action === 'draft' && !c.busy && (c.at === RAT['4-to-draft'] || (c.at === RAT['5-comments'] && c.stale?.size))) {
      // As `flow comments --draft-only`: a moment of drafting, then the drafts. A redraft writes only the drafts
      // whose decision changed; the others keep the person's edits.
      c.busy = 'comments'
      this.demoProgress.start(c.name, 'draft-comments', () => {
        c.busy = null
        for (const n of c.stale ?? []) c.edits?.delete(n)
        c.stale?.clear()
        c.talked?.clear()
        c.at = RAT['5-comments']
      }, 2500)
    } else if (action === 'post' && c.at === RAT['5-comments']) {
      c.held = [...(opts?.hold ?? [])]
      c.at = RAT['6-waiting']
    } else if (action === 'post' && c.at === RAT['8-followup'] && this.rounds.has(c.name)) {
      // Round 2's new comment, posted after the replies (fixtures-rounds.ts).
      if (!this.rounds.postComments()) throw new Error('No new comments to post.')
    } else if (action === 'followup' && c.at === RAT['7-author-pushed'] && !c.busy) {
      c.busy = 'followup'
      setTimeout(() => {
        c.busy = null
        c.at = RAT['8-followup']
      }, 1500 / this.speed)
    } else if (action === 'review' && !c.busy && this.failedReviews.waiting(c.name)) {
      // Try again on reviews that did not finish (fixtures-failed.ts): they run a moment, then finish.
      c.busy = 'review'
      setTimeout(() => {
        c.busy = null
        this.failedReviews.retried(c.name)
      }, 1500 / this.speed)
    } else if (action === 'stop') {
      c.busy = null
    } else if (action === 'run-code' && this.trust.allow(c.name)) {
      // flow review --run-code: allowed for this PR at once, whatever runs; then the test pass runs on its code (a
      // review under way runs it itself when it gets there).
      if (!c.busy) this.tests.run(c.name, null, (this.status(c).test?.scenarios ?? []).map((t) => t.id))
    } else if (action === 'test' && this.trust.waiting(c.name)) {
      throw new Error(`${c.author} isn't a member of this repository, so Flow hasn't run their code. Run their code to allow it for this PR.`)
    } else if (action === 'test' && !c.busy && !this.tests.running(c.name) && !this.show.running(c.name)) {
      // The PR's slot runs the tests as a build card's does; nothing goes to GitHub.
      this.tests.run(c.name, opts?.only?.length ? opts.only : null, (this.status(c).test?.scenarios ?? []).map((t) => t.id))
    } else {
      throw new Error(`Can't ${action} this review now.`)
    }
  }

  /** As POST /api/tasks/<id>/title: whitespace collapsed, 1 to 120 characters. */
  async rename(name: string, title: string) {
    const t = title.replace(/\s+/g, ' ').trim()
    if (!t || t.length > 120) throw new Error('A title is 1 to 120 characters.')
    this.card(name).title = t
  }

  /** As POST /api/tasks/<id>/stops/<code>/dismiss: only no_stack is set aside, anything else is refused. */
  async dismissStop(name: string, code: string) {
    if (code !== 'no_stack') throw new Error(`${code} is not a stop you can set aside (only no_stack)`)
    ;(this.card(name).dismissed ??= new Set()).add(code)
    return true
  }

  private reads = new DemoReadMarks()

  async readMarks(name: string) {
    this.card(name)
    return this.reads.marksWithMeaning(name)
  }

  async markRead(name: string, key: string, hash: string | null, seen?: ReadSeen | null) {
    this.card(name)
    return this.reads.mark(name, key, hash, seen)
  }

  /** As POST /api/decisions/keep: the choice is kept as it is, and leaves Worth a second look (lib/flowrecord.py
   * keep_choice), after a moment as the engine's write takes. */
  async keepChoice(name: string, id: string, key: string | null) {
    const c = this.card(name)
    await sleep(300 / this.speed)
    c.kept ??= new Map()
    c.kept.set(id, { at: new Date().toISOString(), key })
  }

  async readMeaning(name: string, pairs: MeaningAsk[]) {
    this.card(name)
    return this.reads.meaning(name, pairs)
  }

  async decideBatch(name: string, items: BatchDecision[]) {
    const c = this.card(name)
    decideFails()
    const rest = items.filter((i) => !this.laterDecide(c, i.key, i.decision, i.note, i.said))
    if (rest.length) this.triage(c, rest)
  }

  /** A decision on a finding that came after the first review went up: a follow-up round's own (fixtures-rounds.ts),
   * or a failing case added after posting (fixtures-later.ts). False for any other finding. */
  private laterDecide(c: Card, key: string, decision: string, note?: string, said?: string): boolean {
    if (this.rounds.has(c.name) && this.rounds.owns(key)) {
      if (c.at !== RAT['8-followup']) throw new Error(`no finding with key ${key} in this review's rounds`)
      this.rounds.decide(key, decision, note, said)
      return true
    }
    return this.later.has(c.name) && c.at === RAT['6-waiting'] && this.later.decide(c.name, key, decision, note, said)
  }

  /** As `flow comment-draft` with {own: true}: the person's words kept as a comment to draft, as a discussion point. */
  async ownFinding(name: string, f: OwnFinding): Promise<CommentDraft> {
    const c = this.card(name)
    if (c.kind !== 'review') throw new Error("Findings of your own are for reviews of someone else's PR.")
    const words = f.text.replace(/\s+/g, ' ').trim()
    const id = this.nextPoint(c)
    const point: DiscussPoint = { id, decision: 'comment', status: 'recorded', note: words, summary: words.split(/(?<=[.!?])\s/)[0].slice(0, 120),
      source: 'own', ...(f.file ? { file: f.file, line: f.line ?? 1 } : {}), ...(f.path ? { page: f.path } : {}),
      ...(f.screenshot ? { screenshot: { id: f.screenshot, name: f.screenshot.split('-').pop() ?? f.screenshot } } : {}),
      ...(f.pictures?.length ? { pictures: this.pictures(f.pictures) } : {}) }
    ;(c.own ??= []).push(point)
    const anchor: CommentDraft['anchor'] = f.file ? { file: f.file, line: f.line ?? 1, exact: true, how: 'reference' } : { file: null, line: null, exact: false, how: 'none' }
    return { point: { ...point, id }, draft: null, anchor, item: { key: null, kind: 'own', part: null, id: null, title: point.summary ?? words } }
  }

  /** As lib/flowattach.py `pictures`: the uploaded pictures with these ids, refused in the engine's words. */
  private pictures(ids: string[]): { id: string; name: string }[] {
    if (ids.length > PICTURES_MAX) throw new Error(`cannot keep the pictures: a finding takes up to ${PICTURES_MAX} pictures; this has ${ids.length}`)
    return ids.map((id) => {
      const f = this.files.get(id)
      if (!f) throw new Error(`cannot keep the pictures: no attachment ${id} in this task`)
      if (f.kind !== 'image') throw new Error(`cannot keep the pictures: ${f.name} is not a picture; attach a png, jpeg, gif or webp`)
      return { id, name: f.name }
    })
  }

  /** As `flow comment-draft --drop-picture`: off the finding and deleted, unless its comment is posted. */
  async dropFindingPicture(name: string, point: string, picture: string) {
    const c = this.card(name)
    const p = c.own?.find((x) => x.id === point)
    if (!p?.pictures?.some((x) => x.id === picture)) throw new Error(`no picture ${picture} on ${point}`)
    if ((await this.task(name)).comments?.posted.some((x) => x.ids.includes(point))) throw new Error('its comment is already posted; the picture stays with it')
    p.pictures = p.pictures.filter((x) => x.id !== picture)
    if (!p.pictures.length) delete p.pictures
    this.files.delete(picture)
  }

  /** A comment draft's point, from the stand-in (src/main/behaviour.ts): kept in the review's notes as flow does. */
  async keepPoint(name: string, p: Omit<DiscussPoint, 'id'>): Promise<string> {
    const c = this.card(name)
    const id = this.nextPoint(c)
    ;(c.own ??= []).push({ ...p, id } as DiscussPoint)
    return id
  }

  private nextPoint(c: Card): string {
    return `D${(c.own?.length ?? 0) + 1}`
  }

  /** As `flow decide` changing the decision draft `n` was written for, after drafting (tests and the demo). */
  async changeDecision(name: string, n: number) {
    const c = this.card(name)
    if (c.at !== RAT['5-comments']) throw new Error('No drafts to change a decision under.')
    ;(c.stale ??= new Set()).add(n)
    c.talked?.delete(n)
    c.staleSeq = (c.staleSeq ?? 0) + 1
  }

  /** As a new turn in the thread of draft `n`'s finding, after drafting (tests and the demo): Flow drafts it again with
   * what was said, unless the person edited it, which stays as they wrote it. */
  async talkAbout(name: string, n: number) {
    const c = this.card(name)
    if (c.at !== RAT['5-comments']) throw new Error('No drafts to talk about.')
    if (c.edits?.has(n)) return
    if (!c.stale?.has(n)) (c.talked ??= new Set()).add(n)
    ;(c.stale ??= new Set()).add(n)
    c.staleSeq = (c.staleSeq ?? 0) + 1
  }

  async editDraft(name: string, n: number, body: string) {
    const c = this.card(name)
    const drafts = this.reviewSnapshots[c.at].comments?.drafts
    if (c.kind !== 'review' || !drafts?.some((d) => d.n === n && (!d.posted || c.held?.includes(n)))) throw new Error(`no draft ${n} to edit`)
    c.edits!.set(n, body)
  }

  async refreshPr() {}

  /** A card's end (src/main/fixtures-done.ts): as FLOW_APP_DEMO_DONE says, else as the PR's details say. */
  async mergeCheck(name: string) {
    return toMerge(this.ending.check(name, this.status(this.card(name))))
  }

  async merge(name: string, method: MergeMethod | null, onLine: (l: StreamLine) => void) {
    await this.ending.merge(name, this.status(this.card(name)), method, onLine)
  }

  async markDone(name: string, force: boolean, onLine: (l: StreamLine) => void) {
    this.card(name)
    await this.ending.markDone(name, force, onLine)
  }

  async reopen(name: string) {
    this.ending.reopen(name)
  }

  async doneBrowser(name: string, stack: string, slot: number) {
    this.ending.browserCleared(name, stack, slot)
  }

  /** Deleting a card (`flow delete`), as lib/flowdone.py delete_check answers: a change being built or tested with no
   * PR open yet has 2 commits not pushed; a review, and a change still planning, lose nothing. */
  async deleteCheck(name: string) {
    const c = this.card(name)
    const s = this.status(c)
    const wt = s.task?.worktree ?? s.worktree ?? `~/src/acme-app-worktrees/${name}`
    const open = s.pr?.url && (s.pr.state ?? 'open') === 'open' ? [s.pr.url] : []
    const pending = c.kind === 'build' && !open.length && c.at >= AT['4-building'] ? '2 commits not pushed' : null
    return toDeleteCheck({ task: name, kind: c.kind, pending, prs: open, kept: [], also: [],
      repos: [{ name: 'app', worktree: wt, branch: s.task?.branch ?? s.branch ?? name, made: true, here: true }],
      running: [...new Set((s.running ?? []).map((r) => r.command))] })
  }

  async deleteCard(name: string, force: boolean, onLine: (l: StreamLine) => void) {
    const check = await this.deleteCheck(name)
    if (check.pending && !force) {
      onLine({ type: 'flow', event: 'unpushed', pending: check.pending })
      throw new Error(`its worktree has ${check.pending}; delete it anyway to lose that work`)
    }
    const steps = ['Removing the stack', 'Removing the worktree', 'Removing the card']
    for (const [i, label] of steps.entries()) {
      onLine({ type: 'flow', event: 'progress', command: 'delete', step: i + 1, of: steps.length, label, steps, state: 'running' })
      await sleep(400 / this.speed)
    }
    this.cards.delete(name)
    this.inboxDemo.forget(name)
    onLine({ type: 'flow', event: 'deleted', deleted: { deleted: name, also: [], removed: [], kept: [], browser: [], records: [], freed: 0 } })
  }

  async reviewsWaiting(_repos: string[]) {
    const reviewed = new Set([...this.cards.values()].map((c) => c.number))
    // Found in the fixture checkout of acme/app, as flow finds them in the checkouts it is given.
    return WAITING.filter((w) => !reviewed.has(w.number)).map((w) => ({ ...w, repoPath: w.repo === 'acme/app' ? '/fixture/repo' : undefined }))
  }

  /** The Review board's inbox (src/main/fixtures-inbox.ts): empty unless FLOW_APP_DEMO_INBOX is set. */
  private demoInbox?: DemoInbox
  private demoAddress?: DemoAddress
  get inboxDemo(): DemoInbox {
    return (this.demoInbox ??= Object.assign(DemoInbox.fromEnv(this.speed, async (url, title, author) => {
      const name = await this.createReview({ repo: '/fixture/repo', pr: url })
      Object.assign(this.card(name), { title, author })
      return name
    }), { updatingNow: (machine: string) => this.machinesDemo.isUpdating(machine) }))
  }
  async inbox(opts: { fresh?: boolean; after?: number; wait?: number }) {
    const i = await this.inboxDemo.inbox(opts)
    // Your own PR with review comments (FLOW_APP_DEMO_REVIEWERS), as the inbox's `mine` carries it.
    return { ...i, mine: this.addressDemo.mine().map((m) => ({ url: m.url, waiting: m.waiting, changesRequested: m.changes_requested })) }
  }

  /** Review comments (src/main/fixtures-address.ts): review comments on one finished card's PR. */
  get addressDemo(): DemoAddress {
    return (this.demoAddress ??= new DemoAddress(this.speed))
  }
  async address(name: string) {
    return this.addressDemo.has(name) ? this.addressDemo.view() : toAddress({ pr: null, threads: [] })
  }
  addressDecide(name: string, key: string, body: AddressDecision) {
    if (!this.addressDemo.has(name)) throw new Error('This card has no review comments.')
    return this.addressDemo.decide(key, body)
  }
  addressRedraft(name: string, key: string, hint: string) {
    if (!this.addressDemo.has(name)) throw new Error('This card has no review comments.')
    return this.addressDemo.redraft(key, hint)
  }
  addressPushBack(name: string, key: string, reason: string) {
    if (!this.addressDemo.has(name)) throw new Error('This card has no review comments.')
    return this.addressDemo.pushBack(key, reason)
  }
  // Saved for the repository: every demo card shares them, as cards of one repository do.
  private savedLogins: SavedLogin[] = []
  async logins(_name: string) {
    return { repo: 'demo', logins: this.savedLogins }
  }
  async saveLogins(_name: string, logins: SavedLogin[]) {
    const kept = toSavedLogins({ repo: 'demo', logins })
    this.savedLogins = kept.logins
    return kept
  }
  addressUndo(name: string, key: string) {
    if (!this.addressDemo.has(name)) throw new Error('This card has no review comments.')
    return this.addressDemo.undo(key)
  }
  addressPost(name: string, replies: { key: string; text: string }[], push: boolean) {
    if (!this.addressDemo.has(name)) throw new Error('This card has no review comments.')
    return this.addressDemo.post(replies, push)
  }
  inboxPreview(key: string) {
    return this.inboxDemo.preview(key)
  }
  inboxGlance(key: string, _head?: string | null, start?: boolean) {
    return this.inboxDemo.glance(key, start)
  }
  inboxHide(key: string) {
    return this.inboxDemo.hide(key)
  }
  inboxCancel(key: string) {
    return this.inboxDemo.cancelStart(key)
  }
  async inboxStart(key: string, machine?: string, related?: string[], wait = false, waiting?: (machine: string | null) => void) {
    // New review's PR need not be in the demo inbox: it starts as New review does on this Mac.
    if (this.inboxDemo.has(key) && !related?.length) {
      const r = await this.inboxDemo.startReview(key, machine)
      let waits: string | null = null
      while (wait && !r.card && this.inboxDemo.starting(key)) {
        const now = this.inboxDemo.waitsFor(key)
        if (now !== waits) waiting?.((waits = now))
        await sleep(100)
      }
      return wait && !r.card ? { card: this.inboxDemo.cardOf(key) } : r
    }
    const [repo, number] = key.split('#')
    return { card: await this.createReview({ repo: '/fixture/repo', pr: `https://github.com/${repo}/pull/${number}`, related }) }
  }

  async clone(repo: string, onLine: (l: StreamLine) => void) {
    const name = repo.replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '')
    for (const percent of [0, 35, 70, 100]) {
      onLine({ type: 'flow', event: 'clone', repo: name, phase: percent < 100 ? 'receiving objects' : 'done', percent })
      await sleep(150 / this.speed)
    }
    const path = `~/src/${name.split('/')[1]}`
    onLine({ type: 'flow', event: 'exit', code: 0, path })
    return path
  }

  async createReview(req: ReviewRequest) {
    const m = /^(?:https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/)?#?(\d+)\/?$/.exec(req.pr.trim())
    if (!m) throw new Error('That is not a GitHub PR link.')
    const number = Number(m[1])
    const known = [...this.cards.values()].find((c) => c.number === number)
    if (known) return known.name
    const w = WAITING.find((x) => x.number === number)
    const name = `review-pr-${number}`
    const c = this.reviewCard(name, w?.title ?? `PR #${number}`, number, w?.author ?? 'teammate', RAT['1-reviewing'])
    this.cards.set(name, c)
    this.multi.atStart(name, req.related)
    // The review runs in the background and lands in triage, as flow review does.
    setTimeout(() => {
      if (c.at === RAT['1-reviewing']) c.at = RAT['2-ready-to-read']
    }, 3000 / this.speed)
    return name
  }

  async fix(name: string, key: string | null, onLine: (l: StreamLine) => void, opts: FixOptions = {}) {
    const c = this.card(name)
    // Fix it on a finding, with the person's line on how to fix it when they gave one (fixedHere shows it after).
    if (key) c.decided.push({ subject: key, choice: 'fix', reason: opts.note?.trim() ?? '' })
    // Review comments' fixes (design.md section 21): made and checked, and no run after; the e2e spec reads what was asked.
    if (opts.message) (globalThis.__flowFixes ??= []).push({ name, message: opts.message, noNext: Boolean(opts.noNext) })
    const steps = opts.noNext ? ['discuss', 'check'] : ['discuss', 'check', 'next']
    const labels: Record<string, string> = { discuss: 'Make the fixes', check: 'Check the edits', next: 'Go on with the run' }
    // The progress lines /fix streams (lib/flowprogress.py's shape).
    const progress = (n: number, state: string) => onLine({ type: 'flow', event: 'progress', command: 'fix', phase: steps[n - 1], step: n,
      of: steps.length, label: labels[steps[n - 1]], steps: steps.map((x) => labels[x]), count: null, started: new Date().toISOString().slice(0, 19),
      estimate_s: 600, later_s: 300 * (steps.length - n), took: [], state })
    // A change in what it does decided after the build takes the demo a moment longer to make (fixtures-change.ts).
    const changing = this.changeDemo.pending(name)
    for (const [i, step] of steps.entries()) {
      progress(i + 1, 'running')
      onLine({ type: 'flow', event: 'step', step })
      await sleep(changing && step === 'discuss' ? 4000 : 300 / this.speed)
    }
    if (changing) this.changeDemo.make(name)
    // The fix turn and its check go to the change's discussion, as the engine's do: What Flow did shows them.
    ;(c.transcript.discuss ??= []).push(...flowRound(opts.message ?? FIX_MESSAGE, 'I made the fixes you decided, each with a test; nothing else changed.', new Date().toISOString()))
    progress(steps.length, 'done')
    // Every fix decided is made; the run goes on once nothing serious is left to decide (Make the fixes now may come
    // before that).
    c.made = new Set([...(c.made ?? []), ...c.decided.filter((d) => d.choice === 'fix').map((d) => d.subject)])
    if (c.at === AT['5-needs-you'] && allSettled(c, structuredClone(this.snapshots[c.at]), demoFindingsCards().has(c.name))) c.at = AT['6-ready-to-test']
    onLine({ type: 'flow', event: 'exit', code: 0, step: opts.noNext ? 'check' : 'next' })
  }

  /** A plan review finding's answer on a demo plan the review asked to change (fixtures-planreview.ts). */
  async planAnswer(name: string, id: string, answer: 'change' | 'keep' | 'undo', text: string) {
    this.card(name)
    return this.planReview.answer(name, id, answer, text)
  }

  async decide(name: string, subject: string, choice: DecisionChoice, reason: string, from?: 'thread') {
    const c = this.card(name)
    // Held while an e2e test sets `globalThis.__flowDemoDecideHold`, so it can see what a click shows before the engine
    // answers.
    while ((globalThis as { __flowDemoDecideHold?: boolean }).__flowDemoDecideHold) await sleep(50)
    decideFails()
    if (c.kind === 'review') {
      if (this.laterDecide(c, subject, choice, reason)) return
      return this.triage(c, [{ key: subject, decision: choice as TriageChoice, note: reason }])
    }
    // Recorded only, busy or not; the run goes on once nothing serious is left to decide and no fix waits, and the
    // answer says when the fixes are due (fixtures-decide.ts).
    const extra = demoFindingsCards().has(c.name)
    const raw = c.at === AT['5-needs-you'] ? structuredClone(this.snapshots[c.at]) : null
    const out = demoDecide(c, raw, subject, choice, reason, extra, from)
    if (raw && allSettled(c, raw, extra)) c.at = AT['6-ready-to-test']
    return out
  }

  async connections() {
    return toConnections(SOURCES.map((x) => ({ ...x, connected: this.connected.has(x.source), account: this.connected.has(x.source) ? { name: 'Demo Person' } : null })))
  }

  async connectSource(source: string, key: string) {
    if (!SOURCES.some((x) => x.source === source)) throw new Error(`No source called ${source}.`)
    // The stand-in takes any key that looks like one; a short one is turned down, the way a real source would.
    if (key.trim().length < 12) throw new Error('That key was not accepted. Copy it again from the key page and paste it here.')
    this.connected.add(source)
  }

  async disconnectSource(source: string) {
    this.connected.delete(source)
  }

  async ticket(ref: string) {
    const t = TICKETS[ref.trim()]
    if (!t) return { kind: 'none' as const }
    if (!this.connected.has(t.source)) return { kind: 'not-connected' as const, source: t.source, title: SOURCES.find((x) => x.source === t.source)!.title }
    return { kind: 'ticket' as const, ticket: toTicket(t)! }
  }

  async repos(q: string, known: string[], after?: number) {
    // The checkouts here: the app's own repos; the fixture repo is acme/app's checkout.
    const local = known.map((path) => ({ path, github: path === '/fixture/repo' ? 'acme/app' : null, default_branch: 'main' }))
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    const remote = GITHUB_REPOS.filter((r) => words.every((w) => r.full_name.includes(w)))
      .map((r) => ({ ...r, clone_to: `~/src/${r.full_name.split('/')[1]}` }))
    // A pasted link or owner/name: a repository GitHub has, here or not, or a public one anyone can clone.
    const named = githubName(q)
    const resolved = named
      ? named.includes('missing') ? null
        : (GITHUB_REPOS.find((r) => r.full_name === named) ?? { full_name: named, default_branch: 'main', private: false })
      : null
    return fromGithub(`repos:${q}`, after, () => toRepoSearch({
      recent: local.slice(0, 1), local, remote: named ? [] : remote, sso_required: SSO,
      resolved: resolved && { ...resolved, clone_to: `~/src/${resolved.full_name.split('/')[1]}` },
      resolve_error: named && !resolved ? { reason: 'not_found', message: `GitHub has no repository ${named} that ${thisMachine} can see` } : null
    }), () => toRepoSearch({ recent: local.slice(0, 1), local, remote: [] }))
  }

  async branches(repo: string, after?: number) {
    // Never listed here: the default branch, as the listing of repositories gave it.
    const row = GITHUB_REPOS.find((r) => r.full_name === repo)
    return fromGithub(`branches:${repo}`, after, () => {
      const list = githubBranches(repo, BRANCHES[repo] ?? BRANCHES.default)
      return toBranches({ default: list[0], branches: list })
    }, () => toBranches({ default: row?.default_branch, branches: [] }))
  }

  async myTickets() {
    const connections = await this.connections()
    const tickets = MINE.filter((t) => this.connected.has(t.source)).map((t) => toTicket(t)!)
    return { tickets, connections, error: null }
  }

  /** `made`: told once the card exists, before its first planning turn (a chat links its card from there). */
  async createCard(req: CardRequest, onLine: (l: StreamLine) => void, made?: (task: string) => Promise<void> | void): Promise<string> {
    if (req.machine) return this.machinesDemo.create(req, onLine)
    // Not on this Mac yet: flow clones it first, with progress.
    if (req.github) {
      for (const [percent, text] of [[0, 'Cloning into ~/src'], [35, 'Receiving objects'], [70, 'Resolving deltas'], [100, 'Done']] as const) {
        onLine({ type: 'flow', event: 'clone', repo: req.github, percent, text })
        await sleep(400 / this.speed)
      }
    }
    await this.multi.clones(req, onLine, this.speed)
    // A ticket from a connected source names the branch and titles the card; otherwise the ref is the description.
    const found = req.ticket ? await this.ticket(req.ticket) : null
    const ticket = found?.kind === 'ticket' ? found.ticket : null
    const text = (req.description ?? req.ticket ?? '').trim()
    const notes = ticket && req.description?.trim() ? `\n\n${req.description.trim()}` : ''
    const base = (req.branch || ticket?.branch || text).toLowerCase().replace(/[^a-z0-9/]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'card'
    let name = base
    for (let i = 2; this.cards.has(name); i++) name = `${base}-${i}`
    onLine({ type: 'flow', event: 'card_created', branch: name, repo: req.repo ?? req.github, base: req.base ?? 'main', ...this.multi.created(name, req) })
    this.cards.set(name, { kind: 'build', name, title: ticket?.title ?? text, at: AT['1-planning-open-decision'], transcript: {}, decided: [], created: new Date().toISOString(),
      ticket: ticket ? { ...ticket, assignee: ticket.assignee, labels: ticket.labels, priority: ticket.priority, description: ticket.description } : undefined })
    await made?.(name)
    await this.turn(name, 'plan', ticket ? `${ticket.key}: ${ticket.title}${notes}` : text, req.attachments ?? [], onLine)
    onLine({ type: 'flow', event: 'card_ready', task: name })
    return name
  }

  // ---- chats (design.md section 37, fixtures-chats.ts)

  async chats(name: string) {
    return this.chatsDemo.shown(name, this.card(name).kind)
  }
  async chatNew(name: string, title?: string) {
    this.card(name)
    return this.chatsDemo.create(name, title)
  }
  async chatSet(name: string, id: string, op: 'rename' | 'close' | 'reopen', title?: string) {
    return this.chatsDemo.set(name, this.card(name).kind, id, op, title)
  }
  async repoChats() {
    return this.chatsDemo.repoList()
  }
  async repoChatNew(repos: ChatRepoRequest[], machine?: string | null) {
    return this.chatsDemo.repoNew(repos.map(demoChatRepo), machine)
  }
  async repoChatAddRepos(id: string, repos: ChatRepoRequest[]) {
    return this.chatsDemo.repoAdd(id, repos.map(demoChatRepo))
  }
  async repoChatBranches(repo: string, after?: number) {
    await sleep(150 / this.speed)
    const list = demoChatBranches(repo)
    return list && fromGithub(`chat:${repo}`, after, () => list, () => ({ ...list, branches: list.branches.filter((b) => b.local) }))
  }
  async repoChatSetBranch(id: string, repo: ChatRepoRequest) {
    return this.chatsDemo.repoSetBranch(id, 'repo' in repo ? repo.repo : repo.github, repo.branch ?? null, repo.pr)
  }
  async repoChatPull(pr: string) {
    await sleep(1200 / this.speed)
    await githubAnswers()
    return demoPull(pr)
  }
  async repoChatNewer(id: string) {
    return this.chatsDemo.repoNewer(id)
  }
  repoChatUpload(_id: string, file: Upload) {
    return this.upload('', file)
  }
  repoChatBrief(id: string) {
    return this.chatsDemo.top(id)
  }
  async repoChatDismiss(id: string, change?: string) {
    return this.chatsDemo.dismiss(id, change)
  }
  async repoChatSet(id: string, op: 'rename' | 'close' | 'reopen' | 'delete', title?: string) {
    return this.chatsDemo.repoSet(id, op, title)
  }
  /**
   * Build this: each picked change's card made as New change makes it, from the repositories the change covers and
   * the words the sheet held, in one request (bin/flow's POST /api/chats/<id>/build). Every change is marked starting
   * before anything is made; branches are made one after another and planning then runs side by side; a card is on
   * its chat as soon as it exists (change_card), before planning answers. A spec holds parts of it back or breaks
   * them through fixtures-chats.ts chatDemo().
   */
  async repoChatBuild(id: string, start: ChatStart, onLine: (l: StreamLine) => void) {
    const demo = chatDemo()
    if (demo.unreached) throw new Error(demo.unreached)
    let taken: DemoStart[]
    try {
      taken = this.chatsDemo.starting(id, start)
    } catch (err) {
      throw err instanceof StartRefused ? new Error(sentence(err.message)) : err
    }
    const chat = this.chatsDemo.repo(id)
    const held = async (what: 'holdCards' | 'holdPlan') => {
      while (chatDemo()[what]) await sleep(50)
    }
    const say = (change: string, l: StreamLine, snapshot = false) =>
      onLine({ ...l, chat: id, change, ...(snapshot && this.chatsDemo.snapshot(id) ? { snapshot: this.chatsDemo.snapshot(id) } : {}) })
    for (const t of taken) if (!t.refused) say(t.change, { type: 'flow', event: 'change_starting' })
    const made: string[] = []
    const failed: { change: string; error: string; reason: string | null }[] = []
    // One branch at a time, in the order asked (a free branch name is chosen before the branch exists).
    let turn = Promise.resolve()
    const runs = taken.map((t) => {
      const before = turn
      let next!: () => void
      turn = new Promise<void>((r) => (next = r))
      return (async () => {
        await before
        let name = ''
        try {
          if (t.refused) throw Object.assign(new Error(t.refused.error), { reason: t.refused.reason, card: t.refused.card })
          await held('holdCards')
          const gone = t.repos.find((r) => r.github && r.github === demo.goneRepo)
          if (gone) throw Object.assign(new Error(`${gone.github} is no longer on this machine.`), { reason: 'bad_repo' })
          const lost = t.repos.find((r) => t.bases[r.github ?? r.repo ?? ''] && t.bases[r.github ?? r.repo ?? ''] === demo.goneBase)
          if (lost) throw Object.assign(new Error(`${lost.github ?? lost.name} has no branch ${demo.goneBase} to start from.`), { reason: 'no_base' })
          const one = (r: ChatRepo) => ({ ...(r.repo ? { repo: r.repo } : { github: r.github ?? r.name }), ...(t.bases[r.github ?? r.repo ?? ''] ? { base: t.bases[r.github ?? r.repo ?? ''] } : {}) })
          const where: CardRequest = t.repos.length > 1 ? { repos: t.repos.map(one) } : one(t.repos[0])
          const branch = t.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'from-chat'
          await this.createCard({ ...where, branch, description: t.notes.trim() || t.title }, (l) => say(t.change, l), async (task) => {
            name = task
            made.push(task)
            this.card(task).title = t.title
            // A chat on one of the demo's machines makes its card there (the demo's board labels it).
            const machine = chat.machine ?? null
            if (machine) this.machinesDemo.where.set(task, machine)
            this.chatsDemo.started(id, t.change, task, t.title)
            say(t.change, { type: 'flow', event: 'change_card', task, title: t.title }, true)
            next()
            await held('holdPlan')
            if (chatDemo().planFails) throw new Error('planning stopped')
          })
        } catch (err) {
          const e = err as Error & { reason?: string; card?: { task: string; title: string } | null }
          // Its card exists: planning failing changes nothing for the chat, which keeps its link.
          if (name) return say(t.change, { type: 'flow', event: 'card_ready', task: name })
          if (!t.refused) this.chatsDemo.failedStart(id, t.change, e.message, e.reason ?? null)
          failed.push({ change: t.change, error: e.message, reason: e.reason ?? null })
          say(t.change, { type: 'flow', event: 'change_failed', error: e.message, reason: e.reason ?? null, ...(e.card ? { card: e.card } : {}) }, true)
        } finally {
          next()
        }
      })()
    })
    await Promise.all(runs)
    const snap = this.chatsDemo.snapshot(id)
    onLine({ type: 'flow', event: 'exit', code: failed.length ? 1 : 0, ...(failed.length ? { failed: failed.map((f) => f.change), error: failed[0].error, reason: failed[0].reason } : {}),
      ...(snap ? { snapshot: snap } : {}) })
    if (!made.length) throw new Error(failed[0]?.error ?? 'Flow did not make it.')
    return made[0]
  }

  /** "Add a related PR" on a review card (FLOW_APP_DEMO_MULTI=1 shows the result on the card). */
  async relatedPr(name: string, pr: string, onLine: (l: StreamLine) => void) {
    if (this.card(name).kind !== 'review') throw new Error('Related PRs are for review cards.')
    await this.multi.related(name, pr, onLine, this.speed)
  }

  /** A finished card's media from the record's store: here fixtures/record/media/<card>/. */
  async recordMedia(_repo: string, card: string, path: string) {
    const root = join(this.dir, 'record', 'media', card)
    const target = normalize(join(root, path))
    if (!target.startsWith(root + '/') || !existsSync(target)) return new Response('Not found', { status: 404 })
    const type = target.endsWith('.png') ? 'image/png' : target.endsWith('.webm') ? 'video/webm'
      : target.endsWith('.cast') ? 'text/plain; charset=utf-8' : 'application/octet-stream'
    return new Response(readFileSync(target), { headers: { 'Content-Type': type } })
  }

  /** Where a demo card keeps `path`, or null when it has no such file: its own Behaviour files
   * (fixtures/behaviour/<card>/, scripts/make-behaviour-fixtures.py) come first, then the files every card of its
   * kind shares. */
  private taskPath(name: string, path: string): string | null {
    const own = join(this.dir, 'behaviour', name)
    const mine = normalize(join(own, path))
    const root = mine.startsWith(own + '/') && existsSync(mine) ? own : join(this.dir, this.cards.get(name)?.kind === 'review' ? 'review/task' : 'task')
    const target = normalize(join(root, path))
    return target.startsWith(root + '/') && existsSync(target) ? target : null
  }

  /** As the engine's files route: only what a card's pages read (shared/taskfiles.ts), so nothing works here that a
   * real Flow refuses. */
  async file(name: string, path: string) {
    if (!servedTaskFile(path)) return new Response('Not found', { status: 404 })
    // Uploaded attachments live in memory, at the path the engine keeps them under.
    const upload = path.startsWith('attachments/') ? this.files.get(path.slice('attachments/'.length)) : undefined
    if (upload) return new Response(upload.bytes as Uint8Array<ArrayBuffer>, { headers: { 'Content-Type': upload.type || 'application/octet-stream' } })
    const made = name === MANY_CARD.name ? manyFile(path) : null
    if (made) return made
    const target = this.taskPath(name, path)
    if (!target) return new Response('Not found', { status: 404 })
    const type = target.endsWith('.png') ? 'image/png' : target.endsWith('.webm') ? 'video/webm'
      : target.endsWith('.mp4') ? 'video/mp4' : target.endsWith('.md') || target.endsWith('.cast') || target.endsWith('.log') ? 'text/plain; charset=utf-8'
      : target.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream'
    return new Response(readFileSync(target), { headers: { 'Content-Type': type } })
  }

  /** As GET /api/tasks/<card>/walkthrough: the demo card's walkthrough.json, null when it has none. */
  async walkthrough(name: string): Promise<unknown> {
    const target = this.taskPath(name, 'walkthrough.json')
    return target ? JSON.parse(this.multi.walkthrough(name, readFileSync(target, 'utf8'))) : null
  }

  /** Uploads are in memory here. */
  async chatPicture(_name: string, id: string) {
    const f = this.files.get(id)
    return f ? new Response(f.bytes as Uint8Array<ArrayBuffer>, { headers: { 'Content-Type': f.type } }) : new Response('Not found', { status: 404 })
  }

  /** A file in a demo chat's own folder: fixtures/chat-files/<card>/<chat>/ or fixtures/chat-files/<repo chat id>/. */
  async chatFile(name: string, chat: string, path: string) {
    const root = join(this.dir, 'chat-files', chat === 'repo' ? name : join(name, chat))
    const target = normalize(join(root, path))
    if (!target.startsWith(root + '/') || !existsSync(target)) return new Response('Not found', { status: 404 })
    return new Response(readFileSync(target))
  }

  /** The repo's record: the store of finished cards (fixtures/record/repo.json) and every demo card's own. */
  async record(_repo: string | null, _q: string) {
    let repo = toRepoRecord(JSON.parse(readFileSync(join(this.dir, 'record', 'repo.json'), 'utf8')))
    for (const c of this.cards.values()) {
      const s = this.status(c)
      const pr = prRef(s.pr)
      // The demo cards are all acme/app's, which the record keeps as `app`.
      repo = intoRepo(repo, cardRecord(s), { task: c.name, title: c.title, pr: pr ? { number: pr.number, url: pr.url } : null, finished: s.phase === 'finished', repo: 'app' })
    }
    return repo
  }

  /** As GET /api/search (lib/flowsearch.py): the words inside every demo card, its rows and its chats, by the app's
   * own reading of a card (shared/search.ts cardDocs). FLOW_APP_DEMO_NO_SEARCH: an engine without the route. */
  async searchCards(q: string) {
    if (process.env.FLOW_APP_DEMO_NO_SEARCH) return null
    const cards = await Promise.all([...this.cards.values()].map(async (c) => {
      const s = this.status(c)
      const kind = c.kind === 'review' ? 'review' as const : 'build' as const
      const own = await this.chatsDemo.list(c.name)
      const chats = [
        ...(kind === 'review' ? [{ id: 'review', title: 'Review chat', session: 'discuss', persons: false }]
          : [{ id: 'plan', title: 'Plan', session: 'plan', persons: false }, { id: 'earlier', title: 'Earlier discussion', session: 'discuss', persons: true }]),
        ...own.map((x) => ({ id: x.id, title: x.title, session: `chat:${x.id}`, persons: false }))
      ]
      const read = await Promise.all(chats.map(async (x) => ({ id: x.id, title: x.title, closed: false,
        turns: chatTurns(await this.transcript(c.name, x.session), x.persons) })))
      return { card: c.name, title: summarize(s)?.title || c.title, kind, docs: cardDocs({ kind, s, record: cardRecord(s), chats: read }),
        chats: Object.fromEntries(read.map((x) => [x.id, x.title])) }
    }))
    return searchCards(cards, q)
  }

  /** As GET /api/record/recent: what changed lately in the demo record, shaped as the engine shapes it. */
  async recordRecent(repo: string | null) {
    return recentOf(await this.record(repo, ''))
  }

  /** As GET /api/record/behaviour: the behaviour's line across the demo record's cards. */
  async recordBehaviour(repo: string | null, uid: string) {
    const found = historyOf(await this.record(repo, ''), uid)
    if (!found) throw new Error('That behavior is not in the record.')
    return found
  }

  /** As POST /api/decisions: stored after a conflict check that takes a moment, and returned as stored. */
  async recordDecision(d: DecisionRequest) {
    const c = this.card(d.task)
    c.recorded ??= { decisions: [], evidence: [] }
    // A conflict settled without a new decision (Keep both, This one wins): kept, as the engine keeps it
    // (lib/flowrecord.py settle_conflict); the conflict no longer stands on either side.
    if (d.settle_conflict) {
      const s = d.settle_conflict
      const kept = { pair: [s.decision, s.with].sort(), how: s.how, winner: s.how === 'wins' ? s.winner ?? s.decision : null, at: new Date().toISOString() }
      for (const e of c.recorded.decisions) {
        if (e.id !== s.decision && e.id !== s.with) continue
        const other = e.id === s.decision ? s.with : s.decision
        Object.assign(e, { conflicts: ((e.conflicts as string[] | undefined) ?? []).filter((x) => x !== other),
          kept_conflicts: [...((e.kept_conflicts as unknown[] | undefined) ?? []), { with: other, how: kept.how, winner: kept.winner, at: kept.at }] })
      }
      return { recorded: true, decision: kept }
    }
    if (d.thread_change) {
      const s = await this.task(c.name)
      const { thread_change, ...given } = d
      const decision = await this.changeThis.answer(c.name, thread_change, { built: isBuilt(s), approved: s.phase !== 'planning' && s.plan?.approved !== false && !s.replan?.open }, async (made) =>
        (await this.recordDecision({ ...given, question: CHANGE_QUESTION, chosen: made.summary, why: '', options: [], settles: null, who: 'user', after_build: 'asked',
          about: thread_change.about ?? [], from: { conversation: `thread-${made.key}`, turn: null, quote: null } } as DecisionRequest)).decision as Record<string, unknown>)
      return { recorded: true, decision }
    }
    if (d.take_back) return { recorded: true, decision: takeBack(c as typeof c & { recorded: NonNullable<Card['recorded']> }, d.take_back) }
    const { task: _task, ...rest } = d
    await new Promise((r) => setTimeout(r, 800))
    const at = new Date().toISOString()
    // The one it replaces is superseded, as the engine's newest-wins marks it (lib/flowrecord.py build_decisions): the
    // one it names, else the current one on its subject (a fault or a risk answered again).
    const earlier = c.recorded.decisions.find((e) => (d.supersedes ? e.id === d.supersedes : d.subject != null && e.subject === d.subject && !e.superseded_by))
    const n = c.recorded.decisions.length + (c.recorded.taken?.length ?? 0) + 1
    const decision = { ...rest, id: `rec:${n}`, uid: `${c.name}/rec:${n}`, subject: d.subject ?? null, source: 'recorded',
      status: 'current', at, supersedes: earlier?.id ?? d.supersedes ?? null, superseded_by: null, conflicts: [], conflict_details: [], check: { at, verdict: 'clear' }, pending: false }
    if (earlier) Object.assign(earlier, { superseded_by: decision.id, status: 'superseded' })
    c.recorded.decisions.push(decision)
    // A risk answered Fix it first, or a fault Raise it, is a fix to make, and answered otherwise is not (bin/flow
    // sync_risk_fixes, FIX_ANSWERS).
    if (c.kind === 'build' && /^(Risk|Fault): /.test(d.question)) {
      const risk = d.subject ?? d.question
      const fix = d.chosen === (d.question.startsWith('Fault: ') ? 'Raise it' : 'Fix it first')
      c.riskFixes = [...(c.riskFixes ?? []).filter((r) => r !== risk), ...(fix ? [risk] : [])]
      if (fix) return { recorded: true, decision: { ...decision, fix: 'pending' } }
    }
    // Made after the build, from any path: a fix to make, none when the code already does it, or held as a change of
    // direction (fixtures-change.ts).
    if (c.kind === 'build') {
      const s = await this.task(c.name)
      if (madeAfterBuild(d, isBuilt(s)))
        return { recorded: true, decision: this.changeDemo.record(c.name, d, decision, (s.discuss?.points ?? []).filter((p) => !p.change_of).length) }
    }
    return { recorded: true, decision }
  }

  /** As POST /api/tasks/<id>/scenarios/draft, keep and remove: the demo's stand-in (fixtures-tests.ts). */
  async cases(name: string, op: CaseOp) {
    return this.tests.cases(name, op, await this.task(name))
  }

  /** As POST /api/tasks/<id>/scenarios/<id>/mark: It worked or It didn't on a step (fixtures-step.ts). */
  async markStep(name: string, id: string, mark: StepMark) {
    this.steps.mark(name, await this.task(name), id, mark)
    return true
  }

  /** As POST /api/tasks/<id>/scenarios/<id>/unblock: what blocked a step removed, and Flow runs it again. */
  async unblockStep(name: string, id: string, unblock: StepUnblock) {
    this.steps.unblock(name, await this.task(name), id, unblock, (only) => this.startTest(this.card(name), only))
    return true
  }

  /** Whether a run holds the card: its command, a test pass, or Show it working. */
  private busy(c: Card): boolean {
    return Boolean(c.busy) || this.tests.running(c.name) || this.show.running(c.name)
  }

  /** As POST /api/tasks/<id>/retest: these tests (null: every one) again now, or once the card is free. */
  async retest(name: string, scenarios: string[] | null): Promise<RetestAnswer> {
    const c = this.card(name)
    return this.retests.ask(name, scenarios, this.busy(c), this.tests.covers(name), (ids) => this.action(name, 'test', ids ? { only: ids } : {}))
  }

  /** As POST /api/tasks/<id>/retest/cancel. */
  async retestCancel(name: string, scenarios: string[] | null): Promise<RetestQueue> {
    return this.retests.cancel(name, scenarios)
  }

  /** As GET /api/tasks/<id>/replay and its POSTs: the demo's replay (fixtures-replay.ts). */
  async replay(name: string) {
    const tests = this.testsOf(name)
    return this.commandReplays.covers(name, tests) ? this.commandReplays.view(name, tests) : this.replayDemo.view(name, tests)
  }

  async replayTerminal(name: string, scenario: string) {
    return this.commandReplays.start(name, scenario, this.testsOf(name))
  }

  private testsOf = (name: string) => this.statusOf(this.card(name)).test?.scenarios ?? []

  async replayStart(name: string, scenario: string) {
    return this.replayDemo.start(name, scenario)
  }

  async replayStop(name: string, takeOver: boolean) {
    return this.commandReplays.covers(name, this.testsOf(name)) ? this.commandReplays.stop(name, takeOver) : this.replayDemo.stop(name, takeOver)
  }

  async replayStandIn(name: string, page: string) {
    return this.replayDemo.standIn(name, page) ?? this.commandReplays.standIn(name, page)
  }

  /** A test run of just these scenarios, started by Flow itself (it waits its turn, as any test run does). */
  private startTest(c: Card, only: string[]) {
    void this.action(c.name, 'test', { only }).catch(() => {})
  }

  /** Something holds the card's app or code: a command, or a test run. */
  private busyOn(c: Card): boolean {
    return Boolean(c.busy) || this.tests.running(c.name)
  }

  /** Resolves once nothing holds the card, as the owner starts saved work when what it waits for is free. */
  private async whenFree(c: Card) {
    while (this.busyOn(c)) await sleep(100)
  }

  /** As POST /api/tasks/<id>/record/draft: the demo's stand-in for the draft pass (fixtures-draft.ts), in a moment. */
  private pendingDemo = new DemoPending()
  async draftRecord(name: string, ask: DraftAsk) {
    const waiting = this.pendingDemo.answer(name, ask)
    if (waiting) return toDraft(waiting)
    const c = this.card(name)
    const s = await this.task(name)
    const rec = ((s as { record?: unknown }).record ?? {}) as { behaviours?: { id: string; statement?: string }[]; decisions?: { id: string; question?: string; chosen?: string; status?: string }[] }
    const known = {
      behaviours: (rec.behaviours ?? []).map((b) => ({ id: b.id, statement: b.statement ?? '' })),
      decisions: (rec.decisions ?? []).filter((d) => (d.status ?? 'current') === 'current' && d.chosen).map((d) => ({ id: d.id, question: d.question ?? '', chosen: d.chosen! }))
    }
    await new Promise((r) => setTimeout(r, 600 / this.speed))
    // What the turn's own tools gave is never proposed a second time (lib/flowdraft.py handled).
    if (!ask.said && !ask.hint && !ask.item && gaveSomething(c.transcript[ask.session] ?? [])) return toDraft({ proposals: [], from_turn: 0 })
    const draft = fixtureDraft(c.kind, c.transcript[ask.session] ?? [], known, ask)
    return toDraft(ask.item ? draft : this.pendingDemo.keep(name, ask.session, draft, ask.hint ? ask.proposal?.id : undefined))
  }

  async addEvidence(e: EvidenceRequest) {
    const c = this.card(e.task)
    c.recorded ??= { decisions: [], evidence: [] }
    const { task: _task, screenshot, ...rest } = e
    // An attachment id becomes the path the engine keeps it under; anything else is already a task-folder path.
    const path = screenshot && this.files.has(screenshot) ? `attachments/${screenshot}` : screenshot
    // Numbered after the card's own observations, as the engine does.
    const base = (this.records.get(c.name) as { evidence?: { id?: string }[] } | null | undefined)?.evidence ?? []
    const n = [...base, ...c.recorded.evidence].filter((x) => String(x.id).startsWith('obs:')).length + 1
    c.recorded.evidence.push({ ...rest, id: `obs:${n}`, uid: `${c.name}/obs:${n}`, kind: 'observation', who: 'user',
      media: { screenshots: path ? [path] : [], video: null }, at: new Date().toISOString(), fresh: true })
    return { recorded: true }
  }

  async diff(name: string, since?: string | null) {
    return demoDiff(name, this.cards.get(name)?.kind, since)
  }

  /** As `flow followup --post-replies` (fixtures-rounds.ts): nothing leaves the machine. */
  async postReplies(name: string, replies: RoundReply[]) {
    const c = this.card(name)
    if (!this.rounds.has(name) || c.at !== RAT['8-followup']) throw new Error('This review has no round to reply on.')
    await demoPostWait()
    return this.rounds.postReplies(replies)
  }

  /** As `flow comments --only-draft` (POST .../comments/post): these drafts go up at once, as they are, as one review;
   * the others stay to post. Recorded on `globalThis.__flowCommentPosts`, the stand-in of GitHub. */
  async postComments(name: string, chosen: string[][]): Promise<CommentsPosted> {
    const c = this.card(name)
    if (c.kind !== 'review') throw new Error('comments are posted on a review of someone else’s PR')
    await demoPostWait()
    const drafts = this.status(c).comments?.drafts ?? []
    const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x))
    const picked = chosen.map((ids) => {
      const d = drafts.find((x) => same(x.ids, ids))
      if (!d) throw new Error('that comment is not among the drafts any more; look at it again')
      if (d.posted) throw new Error('that comment is already on the pull request')
      if (d.stale) throw new Error('Flow is drafting that comment again; post it once the new draft is in')
      return d
    })
    // Before anything goes up, one check for the whole post: what it replaces is what is posted and what the card keeps.
    const safe = picked.map((d) => demoPrivate(d.body))
    const url = `https://github.com/acme/app/pull/${c.number ?? 7}#pullrequestreview-${(globalThis.__flowCommentPosts?.length ?? 0) + 1}`
    if (this.later.has(c.name) && c.at === RAT['6-waiting']) {
      if (!this.later.post(c.name)) throw new Error('that comment is already on the pull request')
    } else if (this.rounds.has(c.name) && c.at === RAT['8-followup']) {
      if (!this.rounds.postComments()) throw new Error('that comment is already on the pull request')
    } else if (c.at === RAT['5-comments'] || (c.at === RAT['6-waiting'] && c.held?.length)) {
      // The posted drafts are the "6-waiting" snapshot's; the ones still to post are laid over it as not posted yet.
      const going = new Set(picked.map((d) => d.n))
      c.held = drafts.filter((d) => !d.posted && !going.has(d.n)).map((d) => d.n)
      c.at = RAT['6-waiting']
    } else throw new Error('there is nothing to post on this review now')
    picked.forEach((d, i) => {
      if (!safe[i].n) return
      ;(c.edits ??= new Map()).set(d.n, safe[i].text)
      ;(c.privates ??= new Map()).set(d.n, safe[i].n)
    })
    ;(globalThis.__flowCommentPosts ??= []).push(picked.map((d) => d.ids))
    ;(globalThis.__flowCommentBodies ??= []).push(safe.map((x) => x.text))
    return { posted: picked.map((d) => ({ ids: d.ids, url })) }
  }

  /** As `flow followup --raise`: the round's finding becomes a comment to post, and Claude drafts it. */
  async raiseFinding(name: string, id: string) {
    this.card(name)
    if (!this.rounds.has(name)) throw new Error(`round 1 found nothing with id ${id}`)
    this.rounds.raise(id)
  }
}

/**
 * With `__flowDraftEach`, a draft for each finding the person commented on that the snapshot has none for (Comment on
 * all clear defects comments on some the recording dropped), as `flow comments --draft-only` writes one per decision; posted once the
 * review is up unless it is still to post. Its link to the code is as an older Flow wrote it, the commit left out
 * (`blob//`), which the app fills in from the PR's head.
 */
function extraDrafts(c: Card, s: TaskStatus) {
  const comments = s.comments!
  const have = new Set(comments.drafts.flatMap((d) => d.ids))
  const found = new Map((s.findings?.open ?? []).map((f) => [f.key, f]))
  const up = c.at === RAT['6-waiting']
  for (const d of c.triaged?.values() ?? []) {
    if (d.decision !== 'comment' || have.has(d.id)) continue
    const f = found.get(d.key)
    const file = f?.file ?? null
    const line = f?.line ?? null
    const where = file ? ` It is at [${file}${line ? ` line ${line}` : ''}](https://github.com/acme/app/blob//${file}${line ? `#L${line}` : ''}).` : ''
    const body = `${d.note || f?.title || d.id}.${where}`.replace(/\.\./g, '.')
    const n = Math.max(0, ...comments.drafts.map((x) => x.n)) + 1
    const url = up ? `https://github.com/acme/app/pull/${c.number ?? 7}#pullrequestreview-1` : null
    comments.drafts.push({ n, ids: [d.id], file, line, body, posted: up, url, link: null })
    if (up) comments.posted.push({ ids: [d.id], file, line, body, url, at: '2026-12-12T15:00:00' })
    have.add(d.id)
  }
  // A finding of the person's own, drafted from their words; its pictures go with the draft, as the engine's status
  // gives them.
  for (const p of c.own ?? []) {
    if (!p.id || p.source !== 'own' || have.has(p.id)) continue
    const n = Math.max(0, ...comments.drafts.map((x) => x.n)) + 1
    const url = up ? `https://github.com/acme/app/pull/${c.number ?? 7}#pullrequestreview-1` : null
    const body = p.note ?? p.summary ?? ''
    comments.drafts.push({ n, ids: [p.id], file: p.file ?? null, line: p.line ?? null, body, posted: up, url, link: null,
      ...(p.pictures?.length ? { pictures: p.pictures } : {}) })
    if (up) comments.posted.push({ ids: [p.id], file: p.file ?? null, line: p.line ?? null, body, url, at: '2026-12-12T15:00:00' })
    have.add(p.id)
  }
}

/**
 * Fix it on a build card's finding, over the snapshot it moved to: the finding fixed, as the discussion that made it
 * records it (bin/flow `decide`, then the turn sets the point `applied`). The point's note is the person's line on how
 * to fix it when they gave one (Fix it's line), else what `flow decide` writes; the newest decision on a finding wins.
 */
function fixedHere(c: Card, s: TaskStatus): TaskStatus {
  const fixes = [...new Map(c.decided.map((d) => [d.subject, d])).values()].filter((d) => d.choice === 'fix' && c.made?.has(d.subject))
  if (!fixes.length) return s
  const keys = new Set(fixes.map((d) => d.subject))
  // The finding's title, as the fix loop's decision on it words it.
  const titles = new Map((s.decisions ?? []).filter((d) => d.source === 'review_fix_loop').map((d) => [d.subject, d.question]))
  const points: DiscussPoint[] = (s.discuss?.points ?? []).filter((p) => !keys.has(p.finding ?? ''))
  // The snapshot's own discussion point on it (a drop) stands for the person's decision, so it goes.
  const decisions: Decision[] = (s.decisions ?? []).filter((d) => !(keys.has(d.subject) && d.source === 'discuss'))
    .map((d) => (keys.has(d.subject) && d.status === 'current' ? { ...d, status: 'superseded' as const } : d))
  for (const [i, d] of fixes.entries()) {
    const id = `D${points.length + i + 1}`
    const note = d.reason.trim() || `fix it: ${titles.get(d.subject) ?? 'the finding'}`
    const summary = 'Made in the code and checked.'
    points.push({ id, decision: 'change', status: 'applied', finding: d.subject, note, summary })
    decisions.push({ subject: d.subject, source: 'discuss', question: note, answer: 'change', reason: summary,
      ref: { file: 'discuss-notes.md', anchor: id }, at: new Date().toISOString(), status: 'current' })
  }
  return { ...s, discuss: { ...s.discuss, points }, decisions }
}

/** A triage decision's `from`: the finding's thread and the person's last words in it, when they said any. */
function threadFrom(lines: StreamLine[] | undefined, key: string): { from?: { conversation: string; turn: number; quote: string } } {
  const turns = toChat(lines ?? [])
  for (let i = turns.length - 1; i >= 0; i--) {
    const quote = turns[i].user?.text.trim()
    if (quote) return { from: { conversation: conversationName(`thread:${key}`), turn: i + 1, quote } }
  }
  return {}
}
