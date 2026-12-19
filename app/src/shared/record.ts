// The living record (design.md section 19): behaviours, decisions and evidence, linked by stable ids. The engine's
// record track writes them (`record` in /api/tasks/<id>, GET /api/record, POST /api/decisions and /api/evidence);
// this file reads those shapes tolerantly, derives what it can from a task's status where the engine has no record
// yet, and turns them into what the views show: the header summary, the Decisions and Evidence views, the chips in
// Behaviour rows, and the Record page's search and timelines.
import { outcomeOf, rowReason } from './decided'
import { displayText, isInternalName, nameOf, plainText } from './display'
import { toCardRepos, type CardRepo } from './multi'
import { labelled, type Labelled } from './rowlabel'
import type { Decision, DecisionOutcome, Exchange, Finding, OpenDecision, QuestionAnswer, Scenario, TaskStatus } from './types'
import type { KeptResult } from './tests'
import { toReplayBroke, type ReplayBroke } from './replay'

export type Question = 'behaves' | 'looks' | 'feels' | 'rules'
export const QUESTIONS: Question[] = ['behaves', 'looks', 'feels', 'rules']

export type BehaviourStatus = 'intended' | 'built' | 'proven' | 'threatened' | 'dropped'
/**
 * Who decided (lib/flowrecord.py WHO): the person (`user`), a reviewer, Flow on its own (`claude`), or the person
 * picking Flow's recommendation (`claude-recommended`; on an open decision, Flow's recommendation is all there is).
 * `unknown` where the record does not say: never shown as the person's.
 */
export type Who = 'user' | 'reviewer' | 'claude' | 'claude-recommended' | 'unknown'
/** Where a behaviour comes from: the plan (intended), the walkthrough (built), or a finding (threatened). */
export type Origin = 'intended' | 'built' | 'threatened'
export type EvidenceKind = 'scenario' | 'codex' | 'contract' | 'observation' | 'ci'
export type EvidenceResult = 'holds' | 'fails' | 'unsure'

/** The card an entity came from, on the Record page (a repo's record spans cards, finished ones included). */
export interface CardLink {
  task: string
  title: string
  pr: { number: number; url: string } | null
  finished: boolean
  /** A finished card's media in the record's store (task-folder paths); what GET /api/record/media can serve. */
  media?: string[]
  /** The repository the record keeps it under, for that media request. */
  repo?: string
  /** Every repository a card across several touches (design.md section 20); one listed in each one's Record. */
  repos?: CardRepo[]
}

export interface RecBehaviour {
  id: string
  question: Question | null
  statement: string
  before: string | null
  after: string | null
  status: BehaviourStatus
  origin: Origin
  /** The row it is: criterion, scenario, screens, rules, finding … (lib/flowrecord.py's kind). */
  kind: string | null
  decisions: string[]
  evidence: string[]
  /** Other ids the same behaviour goes by: the plan criteria it delivers (a rule R1 delivering A6), or delivers it. */
  refs: string[]
  /** The test scenarios meant to show it: what "Prove it" runs. */
  scenarios: string[]
  at: string | null
  card: CardLink | null
  /** The earlier cards' behaviours this one carries on, changes or replaces (lib/flowrecord.py's linking). */
  lineage?: LineageLink[]
  /** The later cards' behaviours that carry this one on, change or replace it. */
  later?: LineageLink[]
  /** The criteria this item shows (a screen, state, wait, copy or existing-user row): a facet of them, not a
   *  behaviour of its own. Empty for a standalone behaviour (docs/shapes-record.md "One behaviour per fact"). */
  shows?: string[]
  /** A criterion's facets, by id; its status and evidence include theirs. */
  facets?: string[]
  /** Its name in a few words, distinct on the card ("Empty name"), where the engine wrote one. */
  short?: string
  /** A Feel row around the change that belongs to no criterion (docs/shapes-record.md `context`): shown once under How
   *  it feels, never under a criterion and never counted. */
  context?: boolean
  /** Why it is not proven, in plain words, and the evidence that says so (the record's `why_not`). */
  whyNot?: { text: string; refs: string[] }
  /** What the walkthrough says the change does to it: new, changed, removed or kept (a rule the change keeps). */
  change?: string
  /** Where the code says it: `path:line` references from the walkthrough (lib/flowrecord.py code_refs). */
  code?: string[]
  /** The screen it is on (S2): a screen's own id, or the screen a Feel row names. */
  screen?: string
  /** The label its sentence is under (the screen, where its words show, the key it is about), which the app shows as a
   *  tag before the sentence (rowlabel.ts). Records from before it say both in the statement, "<label>: <sentence>". */
  where?: string
  /** A case for existing users: who it is about ("Someone who picks their own sync interval"), shown under Affects
   *  beside what they got before and get now. Its `statement` is its title: what changes for them. */
  situation?: string
  /** The screen row it is part of (foldOntoScreens): words, a state or a wait the walkthrough lists for that screen,
   * shown inside the screen's row rather than as a behaviour of its own. */
  onScreen?: string
}

export type Relation = 'continues' | 'changes' | 'replaces'

/** One link between behaviours on different cards: `uid` is the other one, `<card>/<id>`. */
export interface LineageLink {
  uid: string
  relation: Relation
  why: string
  at: string | null
}

export interface From {
  /** The conversation: plan, discuss, `thread:<key>`, triage, or a review round. */
  conversation: string | null
  turn: number | string | null
  quote: string | null
}

export interface RecDecision {
  id: string
  /** What was asked, in words ("How long should a download link last?"). */
  title: string
  /** The question it settles (section 18). */
  question: Question | null
  options: string[]
  /** Null while open. */
  chosen: string | null
  /** Flow's recommendation, for an open decision. */
  recommended: string | null
  /** For an open decision, when its answer starts to matter and to whom, and what each answer means (the plan-task
   * skill); absent where the plan gave none. */
  when?: string | null
  outcomes?: DecisionOutcome[]
  why: string
  who: Who
  at: string | null
  from: From | null
  about: string[]
  supersedes: string | null
  superseded_by: string | null
  /** What it answers, when that is not its own id (lib/flowrecord.py): a walkthrough risk's key, `risk:RK2`. */
  subject?: string | null
  conflicts: string[]
  /** The conflicting decisions themselves, where the engine gave them (another card's, from the repo's record). */
  conflictsWith: RecDecision[]
  /** The conflicts that stood until this decision took the place of one side (lib/flowrecord.py settled_conflicts):
   * `decision` is the one it replaced, `with` the one that went against it. */
  settled?: { decision: string; with: string }[]
  /** The conflicts the person settled without a new decision (lib/flowrecord.py kept_conflicts): both stand
   * (`both`), or one side won (`wins`). Never raised again while both decisions say what they said then. */
  kept?: KeptConflict[]
  /** Where flow found it: plan, plan_review, discuss, triage, thread, deviation, review_fix_loop. */
  source: string | null
  card: CardLink | null
  /** A recorded decision still being checked against earlier ones (POST /api/decisions runs an agent pass). */
  pending?: boolean
  /** That check's outcome, for a recorded decision. */
  check?: { verdict: 'clear' | 'conflict' | 'failed'; error: string | null } | null
  /** Where it was made: normally [source]; ["plan", "walkthrough"] once the walkthrough's restatement is folded in. */
  sources?: string[]
  /** The decisions folded into it (a walkthrough decision restating a plan one), still looked up by their ids. */
  also?: AlsoDecision[]
  /** The existing code a decision about code follows (the walkthrough's precedent), or that it is new. */
  precedent?: string
  /**
   * About how it's built (where code lives, how checks are put together), not what anyone sees; or
   * about the work itself (which change a proof run builds), not the product: no status, under About the work.
   */
  kind?: 'build' | 'process'
  /** What you'd see if it's followed, each with what was seen (lib/flowrecord.py `expect`); [] when nothing would show it. */
  expect?: Expectation[]
  /** Whether it's followed, from evidence seen running (never from reading the code); null for no status. */
  followed?: Followed | null
  /** What the decision is (0.5.1, lib/flowattention.py, app/docs/shapes-decisions.md): a finding's call, a fault phrased
   * as a choice, a risk's answer, a note, one folded into another, or a choice. Absent from an older engine: the app
   * works it out (shared/attention.ts roleOf). */
  role?: Role
  /** The decision it was folded into (`role: same_as`). */
  sameAs?: string
  /** Where in the code it applies (`path:line`): a walkthrough row's code. */
  code?: string[]
  /** On a review, the PR author's choice as the walkthrough inferred it (who stays `claude`). */
  chosenBy?: 'author'
  /** The person kept it as it is (Keep it, Fine as is): it no longer needs a second look while it says the same. */
  accepted?: { at: string | null; key: string | null } | null
  /** The second look's judgement of a choice made without the person (skills/second-look). */
  judged?: { sees: boolean; costly: boolean; contested: boolean; effect: string | null } | null
  /** What the engine keeps an answer to it under (lib/flowrecord.py decision_key): sent back with Keep it. */
  key?: string
}

/** What a decision is, as lib/flowattention.py says (app/docs/shapes-decisions.md). */
export type Role = 'finding' | 'fault' | 'answer' | 'note' | 'same_as' | 'choice'
const ROLES: Role[] = ['finding', 'fault', 'answer', 'note', 'same_as', 'choice']

/** Something you'd see if a decision is followed: "A name of only spaces says ‘Organization name is required’". */
export interface Expectation {
  id: string
  what: string
  /** How it would show: test, screen, timing, mock, output. */
  via: string
  state: Seen
  /** The evidence ids that show it (or not). */
  refs: string[]
}

/** One expectation: seen on the current code, seen not to hold, seen before the code changed, or not seen yet. */
export type Seen = 'seen' | 'not_seen' | 'stale' | 'unseen'

/** A decision's status, worded "Followed", "Not followed", "Out of date", "Not seen yet". */
export type FollowedState = 'followed' | 'not_followed' | 'stale' | 'unseen'

export interface Followed {
  /** Null: nothing you could see shows it (the decision sits under How it's built, with no status). */
  state: FollowedState | null
  /** Plain words: why it stands so. */
  why: string
  refs: string[]
  checkedAt: string | null
  /** What the failing test saw instead, for not followed. */
  instead: string | null
  /** Whether what it expects was stated (by the plan, the person or the writer) or derived from the behaviours it
   * settles; absent from an older engine. */
  basis?: 'stated' | 'derived'
}

/** A decision folded into another, as lib/flowrecord.py keeps it under `also`. */
export interface AlsoDecision {
  id: string
  source: string | null
  question: string
  chosen: string | null
  why: string
}

export interface Media {
  kind: 'image' | 'video' | 'link'
  path: string
}

export interface RecEvidence {
  id: string
  kind: EvidenceKind
  /** What it is, in a line: the scenario's name, the claim checked, the CI check. */
  title: string
  proves: string[]
  result: EvidenceResult
  observed: string
  media: Media[]
  /** What an API or command-line test sent and what came back, shown where a UI test shows its screenshots. */
  exchanges?: Exchange[]
  at: string | null
  /** False once what it rests on changed (its code, the files its part names, its quote): never only because the
   * change as a whole moved on. */
  fresh: boolean
  /** Taken on other code than now, which does not reach it (still fresh): counted in the list's one line (staleLine). */
  older?: boolean
  /** When flow first saw it out of date; null while fresh, or from an engine that does not say. */
  staleAt?: string | null
  /** A test result kept from an earlier commit by a pass that reran only what the changes could affect: why the changes
   * don't reach it, and the commit it ran on. */
  kept?: KeptResult
  /** The test scenario it is (T1), for a scenario. */
  scenario: string | null
  /** A CI check's page. */
  url: string | null
  card: CardLink | null
  /** The repositories whose apps a test scenario exercised, on a card across several (design.md section 20). */
  apps?: string[]
  /** A test the pass ran of the project's own (lint, formatting, types, its test suite), not a scenario of the change;
   * absent from an engine that does not say (shared/evidence.ts isCodeCheck). */
  check?: boolean  /** A test's expected outcome, as the test pass wrote it. */
  expected?: string | null
  /** What a test saw, in plain words, written once when it ran (the test report's `seen`); `observed` keeps the detail. */
  sawPlain?: string | null
  /** Why a failing test failed, in plain words, when the test pass could tell. */
  why?: string | null
  /** A test whose replay couldn't do a step, not yet acted on (design.md section 41): its proof counts as out of date
   * meanwhile (evidenceState), and its rows say so. */
  replayBroke?: ReplayBroke | null
}

export interface RecordSummary {
  decisions: number
  open: number
  behaviours: number
  proven: number
  stale: number
  threatened: number
  conflicts: number
  /** Whether the current decisions are followed, where the record says (summary.decisions_followed). */
  followed?: FollowedCounts | null
}

/** What in a change's record waits on the person, as its Next panel says it: open decisions, decisions that conflict
 * with earlier ones, and decisions what was built does not follow. Its board tile says Needs you for these too (QA
 * fresh P3); the engine counts the same for its board (lib/flowapi.py record_needs). */
export const recordNeeds = (sum: RecordSummary | null | undefined): number =>
  sum ? sum.open + sum.conflicts + (sum.followed?.not_followed ?? 0) : 0

export interface CardRecord {
  behaviours: RecBehaviour[]
  decisions: RecDecision[]
  evidence: RecEvidence[]
  summary: RecordSummary
  /** True when the app made it from the task's status because the engine had no record. */
  derived: boolean
  /** Each walkthrough choice's standing against the earlier answers, as the engine matched it (lib/flowcarry.py
   * choice_standing): read by shared/behaviour.ts matchChoices. Absent from an older engine. */
  choices?: unknown
  /** What needs a look, as the engine put it (`record.attention`, read by shared/attention.ts); absent from an older
   * engine, whose record the app sorts itself. */
  attention?: unknown
}

export interface RepoRecord {
  repo: string | null
  behaviours: RecBehaviour[]
  decisions: RecDecision[]
  evidence: RecEvidence[]
  cards: CardLink[]
}

// ------------------------------------------------------------------------------------------------ reading

type O = Record<string, unknown>
const obj = (v: unknown): O => (v && typeof v === 'object' && !Array.isArray(v) ? (v as O) : {})
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const strOrNull = (v: unknown): string | null => str(v).trim() || null
const strs = (v: unknown): string[] => (typeof v === 'string' && v ? [v] : arr(v).map(str).filter(Boolean))

export function toQuestion(v: unknown): Question | null {
  const s = str(v).toLowerCase().trim()
  if (/^behav/.test(s)) return 'behaves'
  if (/^look/.test(s)) return 'looks'
  if (/^feel/.test(s)) return 'feels'
  if (/^rule/.test(s)) return 'rules'
  return null
}

/** Only the four words themselves: a decision's `question` is otherwise the words asked. */
const tagOf = (v: unknown): Question | null => (QUESTIONS.includes(v as Question) ? (v as Question) : null)

const STATUSES: BehaviourStatus[] = ['intended', 'built', 'proven', 'threatened', 'dropped']
const KINDS: EvidenceKind[] = ['scenario', 'codex', 'contract', 'observation', 'ci']

function toCard(v: unknown, cards: Map<string, CardLink>): CardLink | null {
  if (typeof v === 'string') return cards.get(v) ?? { task: v, title: v, pr: null, finished: false }
  const o = obj(v)
  // GET /api/record's cards name theirs `card`, and say whether it is still in progress (`live`).
  const task = str(o.task ?? o.card ?? o.name)
  if (!task) return null
  const known = cards.get(task)
  const pr = obj(o.pr)
  const url = str(pr.url ?? o.pr_url ?? (typeof o.pr === 'string' ? o.pr : ''))
  const number = Number(pr.number ?? o.pr_number ?? /\/pull\/(\d+)/.exec(url)?.[1])
  return {
    task,
    title: str(o.title ?? o.card_title) || known?.title || task,
    pr: url && number ? { number, url } : known?.pr ?? null,
    finished: typeof o.finished === 'boolean' ? o.finished : typeof o.live === 'boolean' ? !o.live : known?.finished ?? false,
    ...(Array.isArray(o.media) ? { media: strs(o.media) } : known?.media ? { media: known.media } : {}),
    ...(str(o.repo) ? { repo: str(o.repo) } : known?.repo ? { repo: known.repo } : {}),
    ...(arr(o.repos).length > 1 ? { repos: toCardRepos(o.repos) } : known?.repos ? { repos: known.repos } : {})
  }
}

/** Who decides by where a decision came from, when the record does not say (lib/flowrecord.py WHO, but triage and
 * plan_review: the person's own answers on findings, on their review as on their change, and on their plan's review). */
const WHO_BY_SOURCE: Record<string, Who> = {
  plan: 'user', discuss: 'user', triage: 'user', recorded: 'user', thread: 'user',
  plan_review: 'user', followup: 'reviewer',
  deviation: 'claude', review_fix_loop: 'claude', walkthrough: 'claude'
}

/** The record's `who`, else who the source says decides; anything else is `unknown`, never a guess that it was you. */
export function toWho(v: unknown, source: string | null): Who {
  const s = str(v).trim().toLowerCase()
  if (s === 'user' || s === 'you') return 'user'
  // The engine stamps answers to the plan review `reviewer`; the person gave them.
  if (s === 'reviewer') return source === 'plan_review' ? 'user' : 'reviewer'
  if (s === 'claude-recommended') return 'claude-recommended'
  if (s === 'claude' || s === 'flow' || s === 'agent') return 'claude'
  if (s) return 'unknown'
  return WHO_BY_SOURCE[source ?? ''] ?? 'unknown'
}

function toMedia(v: unknown): Media[] {
  // lib/flowrecord.py gives {video, screenshots}; a list of paths or {kind, path} reads too.
  const o = obj(v)
  if (!Array.isArray(v) && ('video' in o || 'screenshots' in o)) return toMedia([...(o.video ? [o.video] : []), ...arr(o.screenshots)])
  return arr(v).map((m): Media | null => {
    if (typeof m === 'string') return { kind: /\.(webm|mp4|mov)$/i.test(m) ? 'video' : /\.(png|jpe?g|gif|webp)$/i.test(m) ? 'image' : 'link', path: m }
    const o = obj(m)
    const path = str(o.path ?? o.url ?? o.src)
    if (!path) return null
    const k = str(o.kind ?? o.type)
    return { kind: k === 'video' || /\.(webm|mp4|mov)$/i.test(path) ? 'video' : k === 'image' || k === 'screenshot' || /\.(png|jpe?g|gif|webp)$/i.test(path) ? 'image' : 'link', path }
  }).filter((m): m is Media => m !== null)
}

function cardsOf(raw: O): Map<string, CardLink> {
  const out = new Map<string, CardLink>()
  for (const c of arr(raw.cards)) {
    const card = toCard(c, out)
    if (card) out.set(card.task, card)
  }
  return out
}

export function toBehaviour(v: unknown, cards = new Map<string, CardLink>()): RecBehaviour | null {
  const o = obj(v)
  const id = str(o.id)
  const said = str(o.statement ?? o.text ?? o.title)
  if (!id || !said) return null
  // A case for existing users recorded before such rows had a title of its own (no `situation`) says only who it is
  // about: its title says what they get now too, and who stays apart for Affects. Stored data is never changed.
  const whoOnly = o.kind === 'existing_users' && !('situation' in o)
  const statement = whoOnly ? existingTitle(said, strOrNull(o.after)) : said
  const situation = whoOnly ? said.trim() : str(o.situation).trim()
  const status = STATUSES.includes(o.status as BehaviourStatus) ? (o.status as BehaviourStatus) : 'intended'
  const origin = ['intended', 'built', 'threatened'].includes(str(o.origin)) ? (o.origin as Origin) : o.source === 'finding' ? 'threatened' : status === 'threatened' && !o.origin ? 'built' : 'intended'
  return {
    id,
    question: toQuestion(o.question),
    statement,
    before: strOrNull(o.before),
    after: strOrNull(o.after),
    status,
    origin,
    kind: strOrNull(o.kind),
    decisions: strs(o.decisions),
    evidence: strs(o.evidence),
    refs: [...new Set([...strs(o.refs ?? o.aliases), ...strs(o.criteria), ...strs(o.delivered_by)])],
    scenarios: strs(o.scenarios),
    at: strOrNull(o.at),
    card: toCard(o.card ?? o.task, cards),
    ...(arr(o.lineage).length ? { lineage: toLinks(o.lineage) } : {}),
    ...(arr(o.later).length ? { later: toLinks(o.later) } : {}),
    ...(strs(o.shows).length ? { shows: strs(o.shows) } : {}),
    ...(strs(o.facets).length ? { facets: strs(o.facets) } : {}),
    ...(str(o.short).trim() ? { short: str(o.short).trim() } : {}),
    ...(o.context === true ? { context: true } : {}),
    ...(str(o.change) ? { change: str(o.change) } : {}),
    ...(strs(o.code).length ? { code: strs(o.code) } : {}),
    ...(str(o.screen).trim() ? { screen: str(o.screen).trim() } : {}),
    ...(str(o.where).trim() ? { where: str(o.where).trim() } : {}),
    ...(situation ? { situation } : {}),
    ...(toWhyNot(o.why_not, o.why_not_refs) ? { whyNot: toWhyNot(o.why_not, o.why_not_refs)! } : {})
  }
}

/**
 * The title of a case for existing users that has none of its own (lib/flowrecord.py existing_title): who meets it
 * and what they get now, "A member who invited people before: sees Invite disabled", so collapsed it says what
 * changes, never only who. A short who shows as the row's tag (rowlabel.ts splitLabel).
 */
export function existingTitle(situation: string, after: string | null | undefined): string {
  const who = situation.split(/\s+/).join(' ').trim().replace(/[\s.:;,]+$/, '')
  const now = (after ?? '').split(/\s+/).join(' ').trim()
  return who && now ? `${who}: ${now}` : who || now
}

/** The record's `why_not` (null for a proven or dropped behaviour) and `why_not_refs`, the evidence it rests on. */
function toWhyNot(v: unknown, refs: unknown): { text: string; refs: string[] } | null {
  const text = olderCode(str(v).trim())
  return text ? { text, refs: strs(refs) } : null
}

const STALE_SENTENCE = /\s*([^.]*?) is out of date: the code changed after it ran\./g

/**
 * An older engine's `why_not` says each piece that ran on older code in a sentence of its own ("The test ‘X’ is out of
 * date: the code changed after it ran."), as many as nine on a row, some the same: said once, as today's engine says
 * it (lib/flowrecord.py older_code), "6 checks ran on older code.".
 */
export function olderCode(text: string): string {
  const stale = [...new Set([...text.matchAll(STALE_SENTENCE)].map((m) => m[1].trim()))]
  if (stale.length < 2) return text
  const rest = text.replace(STALE_SENTENCE, '').trim()
  return `${rest ? `${rest} ` : ''}${stale.length} checks ran on older code.`
}

const RELATIONS: Relation[] = ['continues', 'changes', 'replaces']

function toLinks(v: unknown): LineageLink[] {
  return arr(v).map(obj).filter((l) => str(l.uid)).map((l) => ({
    uid: str(l.uid),
    relation: RELATIONS.includes(l.relation as Relation) ? (l.relation as Relation) : 'continues',
    why: str(l.why),
    at: strOrNull(l.at)
  }))
}

/** An open decision's `when` and `outcomes` as the engine sends them (lib/flowrecord.py decision_context): only what
 * is there, so a decision from before them has neither. */
export function decisionContext(o: Record<string, unknown>): Pick<RecDecision, 'when' | 'outcomes'> {
  const when = typeof o.when === 'string' && o.when.trim() ? o.when.trim() : null
  const outcomes = (Array.isArray(o.outcomes) ? o.outcomes : []).map((x) => (x && typeof x === 'object' ? (x as Record<string, unknown>) : {}))
    .filter((x) => typeof x.option === 'string' && typeof x.then === 'string' && x.then.trim())
    .map((x) => ({ option: x.option as string, then: (x.then as string).trim() }))
  return { ...(when ? { when } : {}), ...(outcomes.length ? { outcomes } : {}) }
}

export function toDecision(v: unknown, cards = new Map<string, CardLink>()): RecDecision | null {
  const o = obj(v)
  const id = str(o.id ?? o.subject)
  if (!id) return null
  // `question` is the words asked (lib/flowrecord.py, with `settles` the question it settles), or the tag itself.
  const q = tagOf(o.question)
  const title = str(o.title ?? o.ask ?? (q ? '' : o.question)) || str(o.chosen ?? o.answer) || id
  const from = obj(o.from)
  const source = strOrNull(o.source)
  const chosen = o.status === 'open' ? null : o.chosen === undefined ? strOrNull(o.answer) : strOrNull(o.chosen)
  // The other side of a conflict: given whole, or as lib/flowrecord.py's conflict_details.
  const others = [...arr(o.conflicts).filter((x) => typeof x === 'object'), ...arr(o.conflict_details).map(obj).map((c) => ({
    id: c.id, title: c.question, chosen: c.chosen, at: c.at, why: c.why, card: c.card ? { task: c.card, title: c.card_title } : null, status: 'current'
  }))]
  return {
    id,
    title,
    question: q ?? toQuestion(o.settles ?? o.question_kind),
    options: strs(o.options),
    chosen,
    recommended: strOrNull(o.recommended ?? o.recommendation),
    ...decisionContext(o),
    why: str(o.why ?? o.reason),
    who: toWho(o.who, source),
    at: strOrNull(o.at),
    from: toFrom(from),
    about: strs(o.about),
    supersedes: strOrNull(o.supersedes),
    superseded_by: strOrNull(o.superseded_by) ?? (o.status === 'superseded' ? 'superseded' : null),
    // Only a subject that is not the decision's own id says something (the engine gives every decision one).
    ...(strOrNull(o.subject) && o.subject !== id ? { subject: str(o.subject) } : {}),
    conflicts: arr(o.conflicts).map((x) => (typeof x === 'string' ? x : str(obj(x).id))).filter(Boolean),
    conflictsWith: others.map((x) => toDecision(x, cards)).filter((x): x is RecDecision => x !== null),
    ...(arr(o.settled).length ? { settled: arr(o.settled).map(obj).filter((x) => str(x.decision) && str(x.with))
      .map((x) => ({ decision: str(x.decision), with: str(x.with) })) } : {}),
    ...(arr(o.kept_conflicts).length ? { kept: arr(o.kept_conflicts).map(obj).filter((x) => str(x.with) && (x.how === 'both' || x.how === 'wins'))
      .map((x) => ({ with: str(x.with), how: x.how as KeptConflict['how'], winner: strOrNull(x.winner), at: strOrNull(x.at) })) } : {}),
    source,
    card: toCard(o.card ?? o.task, cards),
    pending: o.pending === true,
    check: toCheck(o.check),
    ...(strs(o.sources).length > 1 ? { sources: strs(o.sources) } : {}),
    ...(arr(o.also).length ? { also: arr(o.also).map(obj).filter((a) => str(a.id)).map((a) => ({ id: str(a.id), source: strOrNull(a.source),
      question: str(a.question), chosen: strOrNull(a.chosen ?? a.choice), why: str(a.why) })) } : {}),
    ...(str(o.precedent) ? { precedent: str(o.precedent) } : {}),
    ...(o.kind === 'build' || o.kind === 'process' ? { kind: o.kind } : {}),
    ...(Array.isArray(o.expect) ? { expect: arr(o.expect).map(toExpectation).filter((x): x is Expectation => x !== null) } : {}),
    ...(o.followed !== undefined ? { followed: toFollowed(o.followed) } : {}),
    ...(ROLES.includes(o.role as Role) ? { role: o.role as Role } : {}),
    ...(str(o.same_as) ? { sameAs: str(o.same_as) } : {}),
    ...(strs(o.code).length ? { code: strs(o.code) } : {}),
    ...(o.chosen_by === 'author' ? { chosenBy: 'author' as const } : {}),
    ...(o.accepted && typeof o.accepted === 'object' ? { accepted: { at: strOrNull(obj(o.accepted).at), key: strOrNull(obj(o.accepted).key) } } : {}),
    ...(o.judged && typeof o.judged === 'object' ? { judged: toJudged(obj(o.judged)) } : {}),
    ...(str(o.key) ? { key: str(o.key) } : {})
  }
}

function toJudged(o: O): NonNullable<RecDecision['judged']> {
  return { sees: o.sees === true, costly: o.costly === true, contested: o.contested === true, effect: strOrNull(o.effect) }
}

const SEEN: Record<string, Seen> = { followed: 'seen', seen: 'seen', holds: 'seen', not_followed: 'not_seen', not_seen: 'not_seen', fails: 'not_seen', stale: 'stale' }
const FOLLOWED: Record<string, FollowedState> = { followed: 'followed', not_followed: 'not_followed', stale: 'stale', unchecked: 'unseen', unseen: 'unseen' }

function toExpectation(v: unknown, i: number): Expectation | null {
  const o = obj(v)
  const what = str(o.what)
  if (!what) return null
  return { id: str(o.id) || `E${i + 1}`, what, via: str(o.via) || 'test', state: SEEN[str(o.state)] ?? 'unseen', refs: strs(o.refs ?? o.evidence) }
}

function toFollowed(v: unknown): Followed | null {
  if (!v || typeof v !== 'object') return null
  const o = obj(v)
  return { state: FOLLOWED[str(o.state)] ?? null, why: str(o.why), refs: strs(o.refs), checkedAt: strOrNull(o.checked_at), instead: strOrNull(o.instead),
    ...(o.basis === 'stated' || o.basis === 'derived' ? { basis: o.basis } : {}) }
}

/** A decision about how it's built: it settles no question and puts no chip on a behaviour's row. */
export const isBuild = (d: Pick<RecDecision, 'kind'>): boolean => d.kind === 'build'

/** A decision about the work itself, not the product (which change a proof run builds): under About the work. */
export const isProcess = (d: Pick<RecDecision, 'kind'>): boolean => d.kind === 'process'

/** The answers of Raise this? and Comment on this? (shared/behaviour.ts changeChoices). */
const RAISE_ANSWERS = [['Raise it', 'Drop it'], ['Comment on it', 'Drop it']]

/**
 * A decided row's title. A point worth raising is recorded as "Raise: <point>" so the choice finds it again; decided,
 * its answer already says "Raise it", so the row shows the point alone.
 */
export function decidedTitle(d: Pick<RecDecision, 'title' | 'options'>): string {
  const point = /^Raise: (.+)$/s.exec(d.title)?.[1]
  const answers = [...new Set(d.options)].sort().join('\n')
  return point && RAISE_ANSWERS.some((a) => [...a].sort().join('\n') === answers) ? point : d.title
}

function toFrom(v: unknown): From | null {
  const from = obj(v)
  return Object.keys(from).length ? { conversation: strOrNull(from.conversation), turn: (from.turn as number | string | null) ?? null, quote: strOrNull(from.quote) } : null
}

function toCheck(v: unknown): RecDecision['check'] {
  const o = obj(v)
  const verdict = str(o.verdict)
  return verdict === 'clear' || verdict === 'conflict' || verdict === 'failed' ? { verdict, error: strOrNull(o.error) } : null
}

/** A scenario's `exchanges`, tolerantly: entries without a request are dropped, at most four kept (as the engine does). */
export function toExchanges(v: unknown): Exchange[] {
  return arr(v).map(obj).filter((x) => typeof x.request === 'string' && x.request.trim()).slice(0, 4).map((x) => ({
    kind: x.kind === 'cli' ? ('cli' as const) : ('http' as const),
    request: x.request as string,
    response: typeof x.response === 'string' ? x.response : '',
    ...(typeof x.status === 'number' && Number.isInteger(x.status) ? { status: x.status } : {})
  }))
}

export function toEvidence(v: unknown, cards = new Map<string, CardLink>()): RecEvidence | null {
  const o = obj(v)
  const id = str(o.id)
  if (!id) return null
  // Flow's own reading of a file for a row that is its text (`read`, lib/flowshowplan.py) is a reading, as a code check is.
  const kind = KINDS.includes(o.kind as EvidenceKind) ? (o.kind as EvidenceKind) : o.kind === 'read' || /codex|check/.test(str(o.kind)) ? 'codex' : /test|scen/.test(str(o.kind)) ? 'scenario' : /you|person|observ/.test(str(o.kind)) ? 'observation' : 'ci'
  const r = str(o.result).toLowerCase()
  return {
    id,
    kind,
    // Only its id when it has no words of its own: named() calls it by what it shows.
    title: str(o.title ?? o.name ?? o.claim) || str(o.observed) || id,
    proves: strs(o.proves),
    result: r === 'holds' || r === 'pass' || r === 'passed' ? 'holds' : r === 'fails' || r === 'fail' || r === 'failed' ? 'fails' : 'unsure',
    observed: str(o.observed ?? o.actual),
    media: toMedia(o.media),
    ...(toExchanges(o.exchanges).length ? { exchanges: toExchanges(o.exchanges) } : {}),
    at: strOrNull(o.at),
    fresh: o.fresh !== false,
    ...(strOrNull(o.stale_at) ? { staleAt: strOrNull(o.stale_at) } : {}),
    // Kept by a scoped pass: from an older engine, out of date; from one that says what results rest on, current (`older`).
    ...(o.kept && typeof o.kept === 'object' && (o.fresh === false || o.older === true) ? { kept: { why: strOrNull(obj(o.kept).why), commit: strOrNull(obj(o.kept).commit) } } : {}),
    ...(o.older === true && o.fresh !== false ? { older: true } : {}),
    scenario: strOrNull(o.scenario) ??(kind === 'scenario' ? /\bT\d+\b/.exec(id)?.[0] ?? null : null),
    url: strOrNull(o.url),
    card: toCard(o.card ?? o.task, cards),
    ...(strs(o.apps).length ? { apps: strs(o.apps) } : {}),
    ...(typeof o.project_check === 'boolean' ? { check: o.project_check } : {}),
    ...(strOrNull(o.expected) ? { expected: strOrNull(o.expected) } : {}),
    ...(strOrNull(o.saw_plain ?? o.seen) ? { sawPlain: strOrNull(o.saw_plain ?? o.seen) } : {}),
    ...(strOrNull(o.why) ? { why: strOrNull(o.why) } : {}),
    ...(toReplayBroke(o.replay_broke) ? { replayBroke: toReplayBroke(o.replay_broke) } : {})
  }
}

const list = <T,>(v: unknown, f: (x: unknown, c: Map<string, CardLink>) => T | null, cards: Map<string, CardLink>) =>
  arr(v).map((x) => f(x, cards)).filter((x): x is T => x !== null)

/** The engine's `record` of a task, or null when it gave none. */
export function toRecord(raw: unknown): CardRecord | null {
  const o = obj(raw)
  if (!Array.isArray(o.behaviours) && !Array.isArray(o.decisions) && !Array.isArray(o.evidence)) return null
  const cards = cardsOf(o)
  const evidence = list(o.evidence, toEvidence, cards)
  const r = named({ behaviours: foldOntoScreens(list(o.behaviours, toBehaviour, cards)), decisions: list(o.decisions, toDecision, cards), evidence })
  // The engine's counts where it gives them, except the behaviour counts: those are always the one count (behaviourCount).
  const mine = summarize(r)
  const given = obj(o.summary)
  const n = (k: Exclude<keyof RecordSummary, 'followed'>) => (typeof given[k] === 'number' ? (given[k] as number) : mine[k])
  // The behaviour counts are always the one count (behaviourCount), so the header, Evidence and the Behaviour view agree.
  // Followed: counted here from each decision, so the counts and the rows say the same; the engine's for an older record.
  const followed = mine.followed ?? toCounts(given.decisions_followed)
  return { ...r, summary: { decisions: n('decisions'), open: n('open'), behaviours: mine.behaviours, proven: mine.proven, stale: mine.stale, threatened: n('threatened'), conflicts: n('conflicts'), followed }, derived: false,
    ...(o.choices && typeof o.choices === 'object' ? { choices: o.choices } : {}),
    ...(o.attention && typeof o.attention === 'object' ? { attention: o.attention } : {}) }
}

/** GET /api/record's answer. */
export function toRepoRecord(raw: unknown): RepoRecord {
  const o = obj(raw)
  const cards = cardsOf(o)
  // lib/flowrecord.py's search() hits ({kind, id, card, title, pr, entity}): each card's entities, laid in as its own.
  if (Array.isArray(o.hits)) {
    let out: RepoRecord = { repo: strOrNull(o.repo), behaviours: [], decisions: [], evidence: [], cards: [...cards.values()] }
    const by = new Map<string, { card: CardLink; behaviours: unknown[]; decisions: unknown[]; evidence: unknown[] }>()
    for (const h of arr(o.hits).map(obj)) {
      const card = toCard({ task: h.card, title: h.title, pr: h.pr, finished: cards.get(str(h.card))?.finished ?? !h.live }, cards)
      if (!card) continue
      const g = by.get(card.task) ?? { card, behaviours: [], decisions: [], evidence: [] }
      const kind = h.kind === 'behaviour' ? 'behaviours' : h.kind === 'decision' ? 'decisions' : 'evidence'
      g[kind].push(h.entity)
      by.set(card.task, g)
    }
    for (const g of by.values()) {
      const rec = { behaviours: list(g.behaviours, toBehaviour, cards), decisions: list(g.decisions, toDecision, cards), evidence: list(g.evidence, toEvidence, cards) }
      out = intoRepo(out, rec, g.card)
    }
    return named(out)
  }
  return named({
    repo: strOrNull(o.repo),
    behaviours: list(o.behaviours, toBehaviour, cards),
    decisions: list(o.decisions, toDecision, cards),
    evidence: list(o.evidence, toEvidence, cards),
    cards: [...cards.values()]
  })
}

/**
 * Evidence whose name is only an engine id (a test named "T2", "H2" or "test:T2") would read as nothing once ids are
 * hidden: it is named by what it shows instead, "Test of ‘An empty name is refused’".
 */
function named<R extends Entities>(r: R): R {
  const nameless = (e: RecEvidence) => !displayText(e.title).trim() || isInternalName(e.title)
  if (!r.evidence.some(nameless)) return r
  const byId = new Map(r.behaviours.map((b) => [b.id, b]))
  const own = (e: RecEvidence, id: string) => (id.includes('/') || !e.card ? id : `${e.card.task}/${id}`)
  return {
    ...r,
    evidence: r.evidence.map((e) => {
      if (!nameless(e)) return e
      const shown = standaloneIds(r, e.proves.map((id) => (byId.has(id) ? id : own(e, id)))).map((id) => byId.get(id)).find(Boolean)
      // The whole statement: the first words of two behaviours can read the same.
      return { ...e, title: displayText(e.observed).trim() || (shown ? `${KIND_LABEL[e.kind]} of ‘${behaviourTitle(shown)}’` : KIND_LABEL[e.kind]) }
    })
  }
}

// ------------------------------------------------------------------------------------------------ deriving

const SCENARIO_ID = /\bT\d+\b/g

function scenarioResult(r: string | undefined): EvidenceResult {
  return r === 'pass' ? 'holds' : r === 'fail' ? 'fails' : 'unsure'
}

/**
 * What the app can say before the engine writes a record: the plan's criteria (or its scenarios) as behaviours,
 * review findings as threatened ones, the test pass as evidence, and the card's decisions with the plan's open ones.
 */
export function deriveRecord(s: TaskStatus): CardRecord {
  const plan = obj(s.plan)
  const tests = s.test?.status && s.test.status !== 'pending' ? s.test.scenarios ?? [] : []
  const testStage = (s.stages ?? []).find((x) => x.name === 'test')
  const testedAt = testStage?.finished ?? null
  const testFresh = testStage?.status !== 'stale'
  const built = ['ready_to_test', 'discussing', 'finishing', 'finished'].includes(s.phase ?? '')

  const evidence: RecEvidence[] = tests.filter((t) => t.result && t.result !== 'untestable').map((t: Scenario) => ({
    id: `test:${t.id}`,
    kind: 'scenario',
    title: nameOf(t.name, 'A test'),
    proves: [],
    result: scenarioResult(t.result),
    observed: t.actual ?? '',
    ...(t.expected ? { expected: t.expected } : {}),
    ...(t.seen ? { sawPlain: t.seen } : {}),
    ...(t.why ? { why: t.why } : {}),
    ...(toReplayBroke(t.replay_broke) ? { replayBroke: toReplayBroke(t.replay_broke) } : {}),
    media: [...(t.video ? [{ kind: 'video' as const, path: t.video }] : []), ...t.screenshots.map((p) => ({ kind: 'image' as const, path: p }))],
    ...(toExchanges(t.exchanges).length ? { exchanges: toExchanges(t.exchanges) } : {}),
    at: testedAt,
    // Each scenario goes stale on its own (test.scenario_diffs); an older engine marks only the whole test stage.
    fresh: typeof t.fresh === 'boolean' ? t.fresh : testFresh,
    scenario: t.id,
    url: null,
    card: null
  }))
  const byScenario = new Map(evidence.map((e) => [e.scenario!, e]))

  const behaviours: RecBehaviour[] = []
  const add = (b: Omit<RecBehaviour, 'evidence' | 'decisions' | 'refs' | 'card' | 'before' | 'after' | 'at' | 'origin' | 'kind'> & Partial<RecBehaviour>) => {
    const ev = b.scenarios.map((id) => byScenario.get(id)).filter((e): e is RecEvidence => Boolean(e))
    for (const e of ev) e.proves.push(b.id)
    behaviours.push({ before: null, after: null, at: null, refs: [], card: null, decisions: [], origin: built ? 'built' : 'intended', kind: null, ...b, evidence: ev.map((e) => e.id) })
  }
  const statusFrom = (ids: string[]): BehaviourStatus => {
    const rs = ids.map((id) => byScenario.get(id)?.result)
    if (rs.some((r) => r === 'fails')) return 'threatened'
    if (rs.length && rs.every((r) => r === 'holds')) return 'proven'
    return built ? 'built' : 'intended'
  }

  // D2: `criteria` holds them with ids; `acceptance_criteria` stays a list of strings (shapes-behaviour.md).
  const withIds = arr(plan.criteria).filter((c) => typeof c === 'object')
  const criteria = withIds.length ? withIds : arr(plan.acceptance_criteria ?? plan.criteria)
  // Plan and test scenarios name the criteria they prove.
  const provers = new Map<string, string[]>()
  for (const t of [...arr(plan.scenarios), ...tests].map(obj))
    for (const a of strs(t.proves)) provers.set(a, [...new Set([...(provers.get(a) ?? []), str(t.id)])])
  criteria.forEach((c, i) => {
    const o = typeof c === 'string' ? { text: c } : obj(c)
    const text = str(o.text ?? o.criterion)
    if (!text) return
    const id = str(o.id) || `A${i + 1}`
    const named = [...strs(o.scenarios), ...(provers.get(id) ?? [])]
    const ids = named.length ? [...new Set(named)] : [...new Set(text.match(SCENARIO_ID) ?? [])]
    add({ kind: 'criterion', id, question: toQuestion(o.question), statement: text.replace(/\s*\((T\d+(,\s*)?)+\)\.?$/, '.').replace(/\.\.$/, '.'), status: statusFrom(ids), scenarios: ids })
  })
  if (!criteria.length) {
    const seen = new Set<string>()
    for (const t of [...(s.plan?.scenarios ?? []), ...tests]) {
      if (!t.id || seen.has(t.id)) continue
      seen.add(t.id)
      // The repository's own checks (lint, format, type check) are no behaviour: Evidence's code checks line holds them.
      if ((t as { via?: string }).via === 'suite' && !(t as { proves?: string[] }).proves?.length) continue
      // What it expected is the claim, in words; its name is often a slug ("empty").
      const expected = str((t as { expected?: unknown }).expected)
      add({ kind: 'scenario', id: t.id, question: toQuestion((t as { question?: unknown }).question), statement: expected || t.name || t.id, status: statusFrom([t.id]), scenarios: [t.id] })
    }
  }
  // A review's findings: behaviours the change threatens.
  if (s.task?.kind === 'review') {
    for (const f of (s.findings?.open ?? []) as Finding[]) {
      const id = f.key || f.id
      if (!id || behaviours.some((b) => b.id === id)) continue
      const dropped = s.triage?.decisions.some((d) => d.key === f.key && d.decision === 'drop')
      add({ kind: 'finding', origin: 'threatened', id, question: toQuestion((f as { question?: unknown }).question), statement: f.failure_scenario || f.consequence || f.title, status: dropped ? 'dropped' : 'threatened', scenarios: [] })
    }
  }
  for (const e of evidence) if (!e.proves.length) e.proves.push(e.scenario!)

  const decisions = deriveDecisions(s, behaviours)
  for (const d of decisions) for (const id of d.about) behaviours.find((b) => b.id === id)?.decisions.push(d.id)
  const r = { behaviours, decisions, evidence }
  return { ...r, summary: summarize(r), derived: true }
}

const TRIAGE_WORD: Record<string, string> = { comment: 'Comment', ask: 'Ask the author', drop: 'Drop' }

function deriveDecisions(s: TaskStatus, behaviours: RecBehaviour[]): RecDecision[] {
  const out: RecDecision[] = []
  const about = (d: { question?: string; answer?: string | null; subject?: string }) => {
    // A decision names the criteria or scenarios it settles ("A8", "T2") in its words, or a finding by its key.
    const text = `${d.question ?? ''} ${d.answer ?? ''}`
    const ids = behaviours.filter((b) => new RegExp(`\\b${b.id.replace(/[^\w-]/g, '')}\\b`).test(text) || (d.subject && d.subject.includes(b.id))).map((b) => b.id)
    return [...new Set(ids)]
  }
  const base = { options: [] as string[], recommended: null, from: null, conflicts: [] as string[], conflictsWith: [] as RecDecision[], card: null, superseded_by: null, supersedes: null }
  // The plan's open questions, unanswered: open decisions with Flow's recommendation.
  for (const q of s.plan?.open_decisions ?? []) {
    if (q.answer) continue
    out.push({ ...base, id: `plan:${q.id}`, title: q.question, question: toQuestion((q as unknown as O).settles), chosen: null, recommended: q.recommended,
      options: planOptions(strs(q.options), q.recommended), ...decisionContext(q as unknown as O), why: '', who: 'claude-recommended', at: null, about: about(q), source: 'plan' })
  }
  // A review's findings not triaged yet: each is a decision to make (triage is deciding).
  const findings = new Map((s.findings?.open ?? []).map((f) => [f.key, f]))
  for (const key of s.task?.kind === 'review' ? s.triage?.undecided ?? [] : []) {
    const f = findings.get(key)
    out.push({ ...base, id: key, title: f?.title ?? key, question: toQuestion((f as { question?: unknown } | undefined)?.question), chosen: null,
      options: ['Comment', 'Ask the author', 'Drop'], why: '', who: 'user', at: null, about: [key], source: 'triage' })
  }
  // A plan answer that is Flow's recommendation: the person picked it (lib/flowrecord.py, `claude-recommended`).
  const planQ = new Map((s.plan?.open_decisions ?? []).map((q) => [q.id, q]))
  const whoOf = (d: Decision): Who => {
    const q = d.source === 'plan' ? planQ.get(d.subject.split(':').pop() ?? '') : undefined
    return q?.recommended && d.answer === q.recommended ? 'claude-recommended' : toWho(null, d.source)
  }
  // Every answer flow keeps, newest wins per subject; the answers it replaced chain under it.
  const by = new Map<string, Decision[]>()
  for (const d of s.decisions ?? []) by.set(d.subject, [...(by.get(d.subject) ?? []), d])
  for (const [subject, all] of by) {
    const current = all.find((d) => d.status === 'current') ?? all[all.length - 1]
    const older = all.filter((d) => d !== current)
    const ids = [...older.map((_, i) => `${subject}#${i + 1}`), subject]
    const chain = [...older, current]
    chain.forEach((d, i) => {
      const settles = toQuestion((d as unknown as O).settles ?? (d as unknown as O).question_kind)
      out.push({
        ...base,
        id: ids[i],
        // A triage decision's subject is its finding; its question field holds the note.
        title: d.source === 'triage' ? findings.get(d.subject)?.title ?? d.question : d.question,
        question: settles ?? (d.source === 'triage' ? toQuestion((findings.get(d.subject) as { question?: unknown } | undefined)?.question) : null),
        chosen: d.source === 'triage' ? TRIAGE_WORD[d.answer] ?? d.answer : d.answer,
        why: d.source === 'triage' ? [d.reason, d.question].filter((x) => x && x !== d.answer)[0] ?? '' : d.reason && d.reason !== d.answer ? d.reason : '',
        who: whoOf(d),
        at: d.at ?? null,
        // A triage decision made in its finding's thread names the thread and the person's words there.
        from: toFrom((d as unknown as O).from) ?? (d.source === 'discuss' || d.source === 'plan' ? { conversation: d.source, turn: null, quote: null } : null),
        about: about(d),
        supersedes: i > 0 ? ids[i - 1] : null,
        superseded_by: i < chain.length - 1 ? ids[i + 1] : null,
        source: d.source
      })
    })
  }
  return out
}

// ------------------------------------------------------------------------------------------------ the card's record

/** The task's record: the engine's when it wrote one, else what the app derives from the status. */
export function cardRecord(s: TaskStatus): CardRecord {
  return toRecord((s as { record?: unknown }).record) ?? deriveRecord(s)
}

export type EvidenceState = 'proven' | 'stale' | 'fails' | 'unproven'

/** A test that holds whose replay couldn't do a step, and the person has not acted yet (design.md section 41). A
 * failing one says it fails first: the call-out never hides a failure. */
export const replayBroke = (e: Pick<RecEvidence, 'replayBroke' | 'result'>): boolean => Boolean(e.replayBroke) && e.result === 'holds'

/** Evidence that saw it running: a test or what the person saw. A code check, a contract, a reading of a file or a CI
 * check only read the code (or ran something else), so it never makes a behaviour proven. lib/flowrecord.py `SEEN`. */
export const isSeen = (e: Pick<RecEvidence, 'kind'>): boolean => e.kind === 'scenario' || e.kind === 'observation'

/**
 * How well a behaviour is shown. Proven means it was seen running: at least one test or observation, and every one of
 * them holds and is current (0.5.0: a code check, a contract or a reading never proves; a row with only those is not
 * proven, and showit's proofKind calls it "Found in the code"). Any current piece that fails makes it fail, and a current
 * one not confirmed leaves it not proven, code checks included: they can raise a doubt, never settle one. A seen piece
 * the code has since outrun makes it out of date, and so does a test whose replay broke, until the person acts
 * (design.md section 41): it beats fresh and sits with stale (the row says the replay broke, the more specific).
 * lib/flowrecord.py evidence_state is the same rule.
 */
export function evidenceState(items: RecEvidence[]): EvidenceState {
  const fresh = items.filter((e) => e.fresh && !replayBroke(e))
  if (fresh.some((e) => e.result === 'fails')) return 'fails'
  if (!items.length || fresh.some((e) => e.result === 'unsure')) return 'unproven'
  const seen = items.filter(isSeen)
  if (!seen.length) return 'unproven'
  if (seen.some((e) => !e.fresh || replayBroke(e))) return seen.some((e) => e.result === 'holds') ? 'stale' : 'unproven'
  return 'proven'
}

type Entities = Pick<CardRecord, 'behaviours' | 'decisions' | 'evidence'>

export function evidenceFor(r: Pick<CardRecord, 'evidence'>, b: Pick<RecBehaviour, 'id' | 'evidence' | 'refs'>): RecEvidence[] {
  const ids = new Set([b.id, ...b.refs])
  return r.evidence.filter((e) => b.evidence.includes(e.id) || e.proves.some((p) => ids.has(p)))
}

export function decisionsFor(r: Pick<CardRecord, 'decisions'>, b: Pick<RecBehaviour, 'id' | 'decisions' | 'refs'>): RecDecision[] {
  const ids = new Set([b.id, ...b.refs])
  // A decision folded into another (a walkthrough one restating the plan's) is found through the one it is in.
  return r.decisions.filter((d) => !d.superseded_by && (b.decisions.includes(d.id) || d.about.some((a) => ids.has(a)) || (d.also ?? []).some((a) => b.decisions.includes(a.id))))
}

const ALSO_WHERE: Record<string, string> = { walkthrough: 'the walkthrough', plan: 'the plan', discuss: 'discussion', triage: 'the findings' }

/** "Also in the walkthrough": where a decision folded into this one was made too; null when nothing was folded in. */
export function alsoLine(d: Pick<RecDecision, 'also' | 'source'>): string | null {
  const where = [...new Set((d.also ?? []).map((a) => a.source ?? 'walkthrough').filter((x) => x !== d.source))].map((x) => ALSO_WHERE[x] ?? x)
  return where.length ? `Also in ${where.join(' and ')}` : null
}

/** A facet of a criterion (a screen, state, wait, copy or existing-user row that shows it), not a behaviour of its own. */
export const isFacet = (b: Pick<RecBehaviour, 'shows'>) => Boolean(b.shows?.length)

/** The behaviours `ids` stand for: a facet stands for the criteria it shows; each once, in order. */
export function standaloneIds(r: Pick<CardRecord, 'behaviours'>, ids: string[]): string[] {
  const byId = new Map(r.behaviours.map((b) => [b.id, b]))
  return [...new Set(ids.flatMap((id) => {
    const b = byId.get(id)
    return b && isFacet(b) ? b.shows!.filter((x) => byId.has(x)) : [id]
  }))]
}

/** A criterion's facets, as the record lists them. */
export function facetsOf(r: Pick<CardRecord, 'behaviours'>, b: Pick<RecBehaviour, 'id' | 'facets'>): RecBehaviour[] {
  const ids = new Set(b.facets ?? [])
  return r.behaviours.filter((x) => x.id !== b.id && (ids.has(x.id) || (x.shows ?? []).includes(b.id)))
}

const live = (b: RecBehaviour) => b.status !== 'dropped'

const UNCHANGED_WORDS = /^(?:unchanged|same|no change|nothing changes|still the same)\b|\bas before\b/i
const wordsOf = (t: string | null | undefined) => (t ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
/** A before and after that say nothing changes: the same words, or an after of "Unchanged", "Same …", "… as before". */
export const saysUnchanged = (before: string | null | undefined, after: string | null | undefined): boolean =>
  Boolean(after?.trim()) && (wordsOf(before) === wordsOf(after) || UNCHANGED_WORDS.test(after!.trim().replace(/^["“]/, '')))

/**
 * Around the change rather than part of it (things around it, unchanged; 2026-12-14): a row the record marks
 * `context`, and, standing alone with nothing under it, a rule the change keeps or a case for existing users that says
 * it is unchanged (lib/flowrecord.py marks both `context` too; this reads records written before it did).
 */
export const isAround = (b: Pick<RecBehaviour, 'context' | 'kind' | 'change' | 'before' | 'after' | 'shows' | 'facets' | 'origin'>): boolean =>
  Boolean(b.context) || (b.origin === 'built' && !isFacet(b) && !b.facets?.length &&
    ((b.kind === 'rules' && b.change === 'kept') || (b.kind === 'existing_users' && saysUnchanged(b.before, b.after))))

/** What the walkthrough lists for each screen: the words on it, its loading, empty and error states, how long it takes. */
const SCREEN_PARTS = new Set(['copy', 'states', 'waits'])

/**
 * The words, states and waits the walkthrough lists for a screen are parts of that screen's row (2026-12-15). A build
 * card's record files them as facets of the criteria they show (`shows`); a review has no criteria, so each stood alone
 * as a behaviour whose proof was shown under another row, and Evidence and Behaviour listed dozens of rows that only
 * said "Also shown by". One that names its screen (`screen`, a screen row of the record that is a behaviour of its own)
 * is that screen's facet instead: listed inside the screen's row, its proof counted with the screen's (proofFor), so
 * a failing one makes the screen fail. One with no screen, or around the change, stays as it is.
 */
export function foldOntoScreens(bs: RecBehaviour[]): RecBehaviour[] {
  const screens = new Map<string, RecBehaviour>()
  for (const b of bs) {
    if (b.kind !== 'screens' || b.status === 'dropped' || isFacet(b) || b.context || b.origin === 'threatened') continue
    for (const k of [b.id, b.screen]) if (k && !screens.has(k)) screens.set(k, b)
  }
  if (!screens.size) return bs
  return bs.map((b) => {
    if (!SCREEN_PARTS.has(b.kind ?? '') || isFacet(b) || b.facets?.length || b.context || b.origin === 'threatened' || !b.screen) return b
    const s = screens.get(b.screen)
    return s && s.id !== b.id ? { ...b, shows: [s.id], onScreen: s.id } : b
  })
}

/** The parts of a screen's row (foldOntoScreens): its words, states and waits, in the record's order. */
export const partsOf = (r: Pick<CardRecord, 'behaviours'>, b: Pick<RecBehaviour, 'id'>): RecBehaviour[] =>
  r.behaviours.filter((x) => x.onScreen === b.id && live(x))

/** What a behaviour's state rests on: its own proof and its parts' (a screen's words, states and waits), each once. */
export function proofFor(r: Pick<CardRecord, 'behaviours' | 'evidence'>, b: RecBehaviour): RecEvidence[] {
  const own = evidenceFor(r, b)
  const seen = new Set(own.map((e) => e.id))
  return [...own, ...partsOf(r, b).flatMap((p) => evidenceFor(r, p)).filter((e) => !seen.has(e.id) && Boolean(seen.add(e.id)))]
}

/** What counts as a behaviour of the change: every standalone one the record lists, not a facet of a criterion (one
 * per fact), not a finding (it threatens one), not one around the change and not one dropped. */
export const countsAsBehaviour = (b: RecBehaviour) => live(b) && b.origin !== 'threatened' && !isFacet(b) && !isAround(b)

/** The rows around the change (a redirect it inherits, a loading state it keeps, a rule it keeps): no criterion's,
 * never counted. */
export const contextOf = (r: Pick<CardRecord, 'behaviours'>): RecBehaviour[] => r.behaviours.filter((b) => isAround(b) && live(b))

export interface BehaviourCount {
  behaviours: number
  proven: number
  outOfDate: number
  /** Neither proven nor out of date: no evidence yet, not confirmed, or failing. */
  notProven: number
  failing: number
}

export interface BehaviourCounts extends BehaviourCount {
  /** The same count for each question; `other` for behaviours with none. */
  byQuestion: Record<Question | 'other', BehaviourCount>
  /** Each counted behaviour's state, by id. */
  states: Map<string, EvidenceState>
}

/**
 * The one behaviour count: the card header, the Evidence header, the Behaviour view's headings and
 * sub-nav dots, and the Record all read it. "Proven" is evidenceState's: every piece of evidence holds and is current.
 */
export function behaviourCount(r: Pick<CardRecord, 'behaviours' | 'evidence'>): BehaviourCounts {
  const zero = (): BehaviourCount => ({ behaviours: 0, proven: 0, outOfDate: 0, notProven: 0, failing: 0 })
  const all = zero()
  const byQuestion = { behaves: zero(), looks: zero(), feels: zero(), rules: zero(), other: zero() }
  const states = new Map<string, EvidenceState>()
  for (const b of r.behaviours.filter(countsAsBehaviour)) {
    const state = evidenceState(proofFor(r, b))
    states.set(b.id, state)
    for (const c of [all, byQuestion[b.question ?? 'other']]) {
      c.behaviours++
      if (state === 'proven') c.proven++
      else if (state === 'stale') c.outOfDate++
      else c.notProven++
      if (state === 'fails') c.failing++
    }
  }
  return { ...all, byQuestion, states }
}

/**
 * "7 of 10 behaviours proven · 2 out of date · 1 not proven" (failing ones named apart); `word` '' drops the noun.
 * `untested`: Flow had no way to run the app, so what has no proof was not tested rather than not proven: "8 behaviours
 * · not tested by Flow (no way to run it)".
 */
export function countLine(c: BehaviourCount, word = 'behaviours', untested = false): string {
  if (!c.behaviours) return ''
  const gaps = c.notProven - c.failing
  const noun = word ? ` ${c.behaviours === 1 ? word.replace(/s$/, '') : word}` : ''
  if (untested && gaps && !c.proven && !c.outOfDate && !c.failing)
    return `${c.behaviours}${noun}${noun ? ' ·' : ''} not tested by Flow (no way to run it)`
  return [`${c.proven} of ${c.behaviours}${noun} proven`, c.outOfDate && `${c.outOfDate} out of date`,
    c.failing && `${c.failing} failing`, gaps && (untested ? `${gaps} not tested by Flow` : `${gaps} not proven`)].filter(Boolean).join(' · ')
}

export function summarize(r: Entities): RecordSummary {
  const count = behaviourCount(r)
  // Replaced: marked so, or named by a later decision's `supersedes` (one just recorded, before the record is rebuilt).
  const replaced = new Set(r.decisions.map((d) => d.supersedes).filter(Boolean))
  const current = r.decisions.filter((d) => !d.superseded_by && !replaced.has(d.id))
  return {
    decisions: current.filter((d) => d.chosen !== null).length,
    open: current.filter((d) => d.chosen === null).length,
    behaviours: count.behaviours,
    proven: count.proven,
    stale: count.outOfDate,
    threatened: r.behaviours.filter((b) => live(b) && b.status === 'threatened').length,
    // A conflict is settled once a decision here accepts the change (supersedes the other card's decision).
    conflicts: current.filter((d) => d.conflicts.some((c) => !replaced.has(c))).length,
    followed: followedCounts(r)
  }
}

/** The scenarios that would show a behaviour: its own, and those whose behaviour names it as the criterion it proves. */
export function scenariosFor(r: Pick<CardRecord, 'behaviours' | 'evidence'>, b: RecBehaviour): string[] {
  const ids = new Set([b.id, ...b.refs])
  const own = b.kind === 'scenario' || /^T\d+$/.test(b.id) ? [b.id] : []
  const named = r.behaviours.filter((x) => (x.kind === 'scenario' || /^T\d+$/.test(x.id)) && x.refs.some((c) => ids.has(c))).map((x) => x.id)
  const tried = evidenceFor(r, b).map((e) => e.scenario).filter((x): x is string => Boolean(x))
  return [...new Set([...b.scenarios, ...own, ...named, ...tried])]
}

/**
 * Why Prove it could not rerun a behaviour's scenarios, in plain words: the engine's "cannot rerun T3: no free slot …"
 * or "--only takes the ids of scenarios …; not T9" becomes one sentence for a toast.
 */
export function proveError(error: string): string {
  const why = /cannot rerun [^:]+:\s*(.+)/i.exec(error)?.[1]
  if (why && /slot/i.test(why)) return "Couldn't test it again: every app slot is in use. Stop another change's app, then try again."
  if (why) return `Couldn't test it again: ${why.replace(/\.$/, '')}.`
  if (/--only takes the ids|No test scenario/i.test(error)) return "Couldn't test it again: the plan no longer has that test. Ask Flow to add one."
  return `Couldn't test it again: ${error.replace(/\.$/, '')}.`
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export interface SummaryPart {
  text: string
  view: 'decisions' | 'behaviour'
  tone: 'needs' | null
  testid: string
  /** The entity it opens the view at: the first decision not followed. */
  focus?: string | null
}

/** The card header's line: "5 decisions · 1 open · 9 of 10 behaviours proven"; each part opens its view. */
export function summaryParts(sum: RecordSummary): SummaryPart[] {
  const parts: SummaryPart[] = []
  if (sum.decisions) parts.push({ text: plural(sum.decisions, 'decision'), view: 'decisions', tone: null, testid: 'summary-decisions' })
  if (sum.open) parts.push({ text: `${sum.open} open`, view: 'decisions', tone: 'needs', testid: 'summary-open' })
  if (sum.conflicts) parts.push({ text: plural(sum.conflicts, 'conflict'), view: 'decisions', tone: 'needs', testid: 'summary-conflicts' })
  if (sum.followed?.not_followed) parts.push({ text: `${sum.followed.not_followed} not followed`, view: 'decisions', tone: 'needs', testid: 'summary-not-followed', focus: sum.followed.first })
  if (sum.behaviours) parts.push({ text: `${sum.proven} of ${plural(sum.behaviours, 'behaviour')} proven`, view: 'behaviour', tone: null, testid: 'summary-proven' })
  return parts
}

// ------------------------------------------------------------------------------------------------ followed

// Whether a decision is followed comes from what was seen running (design.md section 19): a test, what you saw, CI. A
// code check or a contract only read the code, so it never makes a decision followed; it reads "Not seen yet" with a
// quiet "Only checked in the code".
const SEEN_KINDS: EvidenceKind[] = ['scenario', 'observation', 'ci']
const seenKind = (e: RecEvidence) => SEEN_KINDS.includes(e.kind)

/** An expectation with what shows it: the evidence seen running first, then any code check. */
export interface SeenLine extends Expectation {
  seen: Seen
  shownBy: RecEvidence[]
  codeOnly: boolean
}

export interface FollowedView {
  state: FollowedState
  why: string
  codeOnly: boolean
  /** What the failing test saw instead. */
  instead: string | null
  expect: SeenLine[]
  /** The first expectation seen not to hold. */
  failed: SeenLine | null
  /** What Show it reruns: the test scenarios its evidence came from. */
  tests: string[]
}

export interface FollowedCounts {
  followed: number
  not_followed: number
  stale: number
  unseen: number
  /** The first decision not followed, where the count jumps to. */
  first: string | null
}

const FOLLOWED_WHY: Record<FollowedState, string> = {
  followed: 'Seen on the current code.',
  not_followed: 'A test shows something else.',
  stale: 'The code changed after it was seen.',
  unseen: 'Nothing has shown it running yet.'
}

/** Whether a current decision is followed, and what shows it; null for one with no status (open, replaced, about the
 * work, or nothing you could see shows it). */
export function followedOf(r: Pick<CardRecord, 'evidence'>, d: RecDecision): FollowedView | null {
  const f = d.followed
  if (!f?.state || d.chosen === null || d.superseded_by || isProcess(d)) return null
  const byId = new Map(r.evidence.map((e) => [e.id, e]))
  const evidence = (ids: string[]) => ids.map((id) => byId.get(id)).filter((e): e is RecEvidence => Boolean(e))
  const lines: SeenLine[] = (d.expect ?? []).map((x) => {
    const ev = evidence(x.refs)
    const seenBy = ev.filter(seenKind)
    // Seen needs evidence seen running, on this code: a code check alone is not, and stale evidence is out of date;
    // seen again once its tests ran again on this code and held (Show it).
    const now = seenBy.length > 0 && seenBy.every((e) => e.fresh && e.result === 'holds')
    const seen: Seen = x.state === 'seen' && ev.length && !seenBy.length ? 'unseen'
      : x.state === 'seen' && seenBy.length && seenBy.every((e) => !e.fresh) ? 'stale'
        : x.state === 'stale' && now ? 'seen' : x.state
    return { ...x, seen, shownBy: [...seenBy, ...ev.filter((e) => !seenKind(e))], codeOnly: seen === 'unseen' && ev.length > 0 && !seenBy.length }
  })
  const own = evidence(f.refs)
  const state: FollowedState = lines.length
    ? lines.some((l) => l.seen === 'not_seen') ? 'not_followed'
      : lines.some((l) => l.seen === 'stale') ? 'stale' : lines.every((l) => l.seen === 'seen') ? 'followed' : 'unseen'
    : f.state === 'followed' && own.length && !own.some(seenKind) ? 'unseen' : f.state
  const codeOnly = state === 'unseen' && (lines.length ? lines.filter((l) => l.seen === 'unseen').every((l) => l.codeOnly) : own.length > 0 && !own.some(seenKind))
  const all = [...lines.flatMap((l) => l.shownBy), ...own]
  return {
    state,
    why: displayText(state === f.state && f.why ? f.why : codeOnly ? 'Only checked in the code, not seen running.' : FOLLOWED_WHY[state]),
    codeOnly,
    instead: state === 'not_followed' ? f.instead : null,
    expect: lines,
    failed: lines.find((l) => l.seen === 'not_seen') ?? null,
    tests: [...new Set(all.map((e) => e.scenario).filter((x): x is string => Boolean(x)))]
  }
}

/** A decision nothing you could see would show: it sits under How it's built, with no status. */
export const unobservable = (d: Pick<RecDecision, 'followed' | 'expect' | 'kind'>): boolean =>
  !isProcess(d) && d.followed !== undefined && d.followed !== null && d.followed.state === null

/** How many current decisions are followed, not followed, out of date and not seen yet; null when none has a status. */
export function followedCounts(r: Pick<CardRecord, 'decisions' | 'evidence'>): FollowedCounts | null {
  const c: FollowedCounts = { followed: 0, not_followed: 0, stale: 0, unseen: 0, first: null }
  let any = false
  for (const d of r.decisions) {
    const f = followedOf(r, d)
    if (!f) continue
    any = true
    c[f.state] += 1
    if (f.state === 'not_followed' && !c.first) c.first = d.id
  }
  return any ? c : null
}

function toCounts(v: unknown): FollowedCounts | null {
  const o = obj(v)
  const k = (x: unknown) => (typeof x === 'number' ? x : 0)
  const c = { followed: k(o.followed), not_followed: k(o.not_followed), stale: k(o.stale), unseen: k(o.unchecked ?? o.unseen), first: null }
  return c.followed + c.not_followed + c.stale + c.unseen ? c : null
}

/**
 * The part of a decision's quote that answers it, where one message answered several plan questions ("Q1: yes, … Q2:
 * inline …"): plan:Q2 quotes only "inline …". Any other quote whole.
 */
export function ownQuote(d: Pick<RecDecision, 'id' | 'from'>): string | null {
  const q = d.from?.quote ?? null
  const id = /^plan:(Q\d+)$/.exec(d.id)?.[1]
  if (!q || !id) return q
  const labels = [...q.matchAll(/(?:^|\s)(Q\d+):\s+/g)]
  const at = labels.findIndex((m) => m[1] === id)
  if (labels.length < 2 || at < 0) return q
  const from = labels[at].index! + labels[at][0].length
  const to = at + 1 < labels.length ? labels[at + 1].index! : q.length
  return q.slice(from, to).trim() || q
}

/**
 * A plan question's answers to choose between (lib/flowrecord.py plan_options): its `options`, each once, with Flow's
 * recommendation first when the plan left it out. A plan written before `options` has only its recommendation.
 */
export function planOptions(options: string[], recommended: string | null): string[] {
  const out = [...new Set(options.map((o) => o.trim()).filter(Boolean))]
  return recommended && !out.includes(recommended) ? [recommended, ...out] : out
}

/** One answer button on an open decision. `short`: it says Use Flow's recommendation rather than its words again. */
export interface AnswerChoice {
  answer: string
  recommended: boolean
  short: boolean
}

/**
 * An open decision's answer buttons. With real alternatives, each is a button and the recommended one is marked. When
 * the only answer is Flow's recommendation, the line above already says it in full: one short button uses it.
 */
export function answerChoices(d: Pick<RecDecision, 'options' | 'recommended'>): AnswerChoice[] {
  const options = d.options.length ? d.options : d.recommended ? [d.recommended] : []
  if (options.length === 1 && options[0] === d.recommended) return [{ answer: options[0], recommended: true, short: true }]
  return options.map((o) => ({ answer: o, recommended: o === d.recommended, short: false }))
}

/**
 * Whether a decision's quote says more than its answer: not when, ignoring case, punctuation and quote marks, it is the
 * answer or a part of it (the person picked the suggested answer, QA 2026-12-13).
 */
export function quoteAdds(quote: string, answer: string | null): boolean {
  const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const q = norm(quote)
  if (!q) return false
  return !answer || !norm(answer).includes(q)
}

// ------------------------------------------------------------------------------------------------ the Decisions view

export interface DecisionEntry {
  d: RecDecision
  /** What it replaced, newest first: "was X, changed because Y". */
  was: RecDecision[]
  /** The decisions it conflicts with, as far as this record knows them; ids it cannot find stay as ids. */
  conflicts: (RecDecision | string)[]
  /** The conflicts it settled by taking the place of one side (RecDecision.settled), each side as far as this record
   * knows it. */
  settles: { replaced: RecDecision | string; with: RecDecision | string }[]
  /** The conflicts the person settled on it without a new decision (RecDecision.kept), each other side as far as this
   * record knows it. */
  kept: { with: RecDecision | string; how: KeptConflict['how']; winner: string | null }[]
}

/** A conflict the person settled without recording anything new: both stand, or one side won (`winner`). */
export interface KeptConflict {
  with: string
  how: 'both' | 'wins'
  winner: string | null
  at: string | null
}

export interface DecisionsModel {
  open: DecisionEntry[]
  current: DecisionEntry[]
}

/** Open first (with options and the recommendation), then current, newest first, each with what it replaced. */
export function decisionsModel(r: Pick<CardRecord, 'decisions'>, also: RecDecision[] = []): DecisionsModel {
  const byId = new Map([...also, ...r.decisions.flatMap((d) => d.conflictsWith), ...r.decisions].map((d) => [d.id, d]))
  const entry = (d: RecDecision): DecisionEntry => {
    const was: RecDecision[] = []
    const seen = new Set([d.id])
    for (let p = d.supersedes ? byId.get(d.supersedes) : undefined; p && !seen.has(p.id); p = p.supersedes ? byId.get(p.supersedes) : undefined) {
      seen.add(p.id)
      was.push(p)
    }
    // A decision superseded by one this record does not hold (no superseded_by link back) still folds under it.
    for (const o of r.decisions) if (o.superseded_by === d.id && !seen.has(o.id)) (seen.add(o.id), was.push(o))
    // A conflict with a decision this record has since replaced (the change accepted, or a newer answer) is settled.
    return { d, was, conflicts: d.conflicts.filter((id) => !replaced.has(id) && !byId.get(id)?.superseded_by).map((id) => byId.get(id) ?? id),
      settles: (d.settled ?? []).map((x) => ({ replaced: byId.get(x.decision) ?? x.decision, with: byId.get(x.with) ?? x.with })),
      kept: (d.kept ?? []).map((x) => ({ with: byId.get(x.with) ?? x.with, how: x.how, winner: x.winner })) }
  }
  // Replaced: marked so, or named by a later decision's `supersedes` (one just recorded, before the record is rebuilt).
  const replaced = new Set(r.decisions.map((d) => d.supersedes).filter(Boolean))
  const current = r.decisions.filter((d) => !d.superseded_by && !replaced.has(d.id))
  const newest = (a: DecisionEntry, b: DecisionEntry) => (b.d.at ?? '').localeCompare(a.d.at ?? '')
  return {
    open: current.filter((d) => d.chosen === null).map(entry),
    current: current.filter((d) => d.chosen !== null).map(entry).sort((a, b) => Number(b.conflicts.length > 0) - Number(a.conflicts.length > 0) || newest(a, b))
  }
}

export const WHO_LABEL: Record<Who, string> = { user: 'You', reviewer: 'Reviewer', claude: 'Flow', 'claude-recommended': 'You, as Flow recommended', unknown: 'Who decided isn’t recorded' }

/** Who made it, as a row says it: the PR author for a choice the walkthrough inferred on a review. */
export const whoLabel = (d: Pick<RecDecision, 'who' | 'chosenBy'>): string => (d.chosenBy === 'author' ? 'The author' : WHO_LABEL[d.who])

const CONVERSATION: Record<string, string> = { plan: 'While planning', discuss: 'In discussion', triage: 'Going through findings', thread: 'In a finding’s thread' }

/**
 * Where a decision was made, in words people use: "While planning", "In discussion". Not the
 * engine's turn number or finding key; the link opens the conversation at the turn.
 */
export function fromLabel(f: From | null): string | null {
  if (!f?.conversation) return null
  // lib/flowrecord.py names transcripts by kind: plan, discuss-<session>, thread-<key>.
  const c = f.conversation
  return CONVERSATION[c] ?? CONVERSATION[c.split(/[-:]/)[0]] ?? 'In a conversation'
}

const MODAL = /^(can|cannot|can't|may|must|will|should)$/i
/** Where a phrase can end: before a word that starts what qualifies it. */
const BREAK = /^(as|with|when|while|for|after|before|unless|until|once|if|because|so|by|from|in|on|at|beside|into|than|without|instead|and|or|but)$/i
const capital = (w: string) => w.charAt(0).toUpperCase() + w.slice(1)

/**
 * A behaviour's short name for a chip, five words at most, the whole statement in the tooltip: its
 * first clause; past a long subject ("An owner or admin can"), what it does; and up to where a phrase ends, so it
 * names the behaviour rather than cutting a sentence ("Export every member", "The page never waits"). Only a
 * statement with nowhere to end in five words is cut, with "…".
 */
export function shortName(statement: string, words = 5): string {
  const clause = displayText(statement).split(/[.;:—–(]\s|[.;:]$|,\s+(?=(?:and|but|so|unless|which|while|or)\b)/i)[0].trim()
  let all = clause.split(/\s+/).filter(Boolean)
  if (all.length <= words) return all.join(' ').replace(/[,]$/, '')
  const modal = all.findIndex((w, i) => i >= 3 && i <= 4 && MODAL.test(w))
  if (modal > 0 && all.length - modal - 1 >= 2) all = [capital(all[modal + 1]), ...all.slice(modal + 2)]
  if (all.length <= words) return all.join(' ')
  for (let k = words; k >= 2; k--) if (BREAK.test(all[k])) return all.slice(0, k).join(' ').replace(/[,]$/, '')
  return `${all.slice(0, words).join(' ').replace(/[,;:]$/, '')}…`
}

const FACET_NOUN: Record<string, [string, string]> = {
  screens: ['screen', 'screens'], states: ['state', 'states'], waits: ['wait', 'waits'], copy: ['message', 'messages'],
  rules: ['rule', 'rules'], journeys: ['flow', 'flows'], existing_users: ['existing user', 'existing users'],
  outputs: ['output', 'outputs'], contracts: ['contract', 'contracts'], routes: ['route', 'routes'],
  schema: ['schema change', 'schema changes'], migrations: ['migration', 'migrations'], backfills: ['backfill', 'backfills'],
  json_keys: ['JSON key', 'JSON keys'], also: ['change underneath', 'changes underneath']
}

/** The facets that lie under the screens: the API, the database, and other changes underneath. */
const API_KINDS = new Set(['routes', 'contracts'])
const DATA_KINDS = new Set(['schema', 'migrations', 'backfills', 'json_keys'])
export const isUnderneath = (f: Pick<RecBehaviour, 'kind'>) => API_KINDS.has(f.kind ?? '') || DATA_KINDS.has(f.kind ?? '') || f.kind === 'also'

/**
 * What a behaviour changes underneath, in one sentence instead of a count by kind (QA fresh P7: "2 routes · 1 schema
 * change · 1 migration · 1 change underneath"): "Changes the API and the database underneath". Null when nothing.
 */
export function underneathLine(facets: Pick<RecBehaviour, 'kind'>[]): string | null {
  const api = facets.some((f) => API_KINDS.has(f.kind ?? ''))
  const data = facets.some((f) => DATA_KINDS.has(f.kind ?? ''))
  if (api || data) return `Changes ${[api && 'the API', data && 'the database'].filter(Boolean).join(' and ')} underneath`
  return facets.some((f) => f.kind === 'also') ? 'Changes something underneath' : null
}

/** What a criterion's facets hold, by kind: "2 screens · 6 states · 4 messages". */
export function facetsLabel(facets: Pick<RecBehaviour, 'kind'>[]): string {
  const n = new Map<string, number>()
  for (const f of facets) {
    const k = f.kind && FACET_NOUN[f.kind] ? f.kind : 'other'
    n.set(k, (n.get(k) ?? 0) + 1)
  }
  // What it looks like first: screens, states, waits and messages, then the rest.
  const order = [...Object.keys(FACET_NOUN), 'other']
  return [...n].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    .map(([k, c]) => `${c} ${(FACET_NOUN[k] ?? ['other item', 'other items'])[c === 1 ? 0 : 1]}`).join(' · ')
}

/** A behaviour's name in a few words: the engine's short name, else the start of its statement. */
export function behaviourName(b: Pick<RecBehaviour, 'statement' | 'kind'> & { short?: string; after?: string | null }): string {
  // A name sits in a chip, which holds no code: a code span keeps its words without its backticks.
  return plainText(b.short ?? '') || shortName(behaviourTitle(b))
}

/**
 * Names for behaviours shown side by side (a decision's chips): each one's name, and where two would read the same,
 * the words where their statements first differ ("…with a valid name", "…with the name empty").
 */
export function chipNames(bs: (Pick<RecBehaviour, 'statement' | 'kind'> & { short?: string })[]): string[] {
  const names = bs.map(behaviourName)
  return names.map((n, i) => {
    const twin = bs.findIndex((o, j) => j !== i && names[j] === n)
    if (twin < 0) return n
    const mine = behaviourTitle(bs[i]).split(/\s+/)
    const theirs = behaviourTitle(bs[twin]).split(/\s+/)
    let k = 0
    while (k < mine.length && mine[k] === theirs[k]) k++
    const from = Math.max(0, k - 1)
    const rest = mine.slice(from, from + 4).join(' ').replace(/[,.;:]$/, '')
    return rest ? `${from > 0 ? '…' : ''}${rest}${from + 4 < mine.length ? '…' : ''}` : n
  })
}

/**
 * "Was 7 days, changed because member lists hold personal data". An answer on a finding says what happened to it
 * ("Before: Left for later"), and no "because": its reason is the row's own, shown above it. A reason that only says
 * the title again is left out too.
 */
export function wasLine(old: RecDecision, now: RecDecision, kind?: 'build' | 'review'): string {
  const before = outcomeOf(old, kind)
  const why = outcomeOf(now, kind) ? '' : rowReason(now)
  const because = why ? `, changed because ${why.replace(/^because\s+/i, '').replace(/\.$/, '')}` : ''
  return displayText(before ? `Before: ${before.label}${because}` : `Was ${old.chosen ?? 'open'}${because}`)
}

/** "Conflicts with ‘invites never expire’ (decided 3 Dec on ‘Org invites’)". */
export function conflictLine(c: RecDecision | string): string {
  if (typeof c === 'string') return 'Conflicts with another decision'
  const when = c.at ? new Date(c.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : null
  const where = [when && `decided ${when}`, c.card && `on ‘${c.card.title}’`].filter(Boolean).join(' ')
  return `Conflicts with ‘${conflictName(c)}’${where ? ` (${where})` : ''}`
}

/** A side of a conflict by what it says: its answer, or a deviation's summary (its answer is only "deviated"). */
const conflictName = (d: RecDecision | string): string =>
  typeof d === 'string' ? 'another decision' : displayText(d.source === 'deviation' || !d.chosen ? d.title : d.chosen)

/** "Settles a conflict: it replaces ‘Fix it first’, which went against ‘Kept empty exports as files’." */
export function settledLine(s: DecisionEntry['settles'][number]): string {
  const was = typeof s.replaced === 'string' ? 'an earlier decision' : `‘${conflictName(s.replaced)}’`
  const other = typeof s.with === 'string' && s.with.includes('/') ? 'a decision on another change' : typeof s.with === 'string' ? 'another decision' : `‘${conflictName(s.with)}’`
  return `Settles a conflict: it replaces ${was}, which went against ${other}.`
}

/** An open question of the plan the person answered on this card another way (bin/flow questions_answered): said
 * once, quietly, with the answer. "Answered already: how long are exports kept? 30 days (you decided it in a chat)." */
export function answeredLine(d: Pick<OpenDecision, 'question' | 'answer' | 'answered_by'>): string {
  const q = displayText(d.question).replace(/\?*\s*$/, '?')
  const where = d.answered_by?.kind === 'risk' || d.answered_by?.kind === 'raise' ? 'you answered it on a risk'
    : d.answered_by?.kind === 'finding' ? 'you decided it on a finding' : d.answered_by?.kind === 'plan_finding' ? 'you answered it on the plan review'
    : 'you decided it on this change'
  const lead = /^[A-Z][a-z]/.test(q) ? q.charAt(0).toLowerCase() + q.slice(1) : q
  return `Answered already: ${lead} ${displayText(d.answer ?? '').replace(/\.\s*$/, '')} (${where}).`
}

/** "You answered this already: 30 days." beside an open question alike it (QuestionAnswer, tier c). */
export const answeredAlreadyLine = (e: QuestionAnswer): string => `You answered this already: ${displayText(e.answer ?? '').replace(/\.?\s*$/, '.')}`

/** "You kept both: this and ‘Links expire after 7 days’ stand." or "You chose this over ‘…’." */
export function keptLine(k: DecisionEntry['kept'][number], self: RecDecision): string {
  const other = typeof k.with === 'string' ? (k.with.includes('/') ? 'a decision on another change' : 'another decision') : `‘${conflictName(k.with)}’`
  if (k.how === 'both') return `You kept both: this and ${other} stand together.`
  return k.winner === self.id ? `You chose this over ${other}.` : `You chose ${other} over this.`
}

/**
 * Settling a conflict without a new decision, as POST /api/decisions takes it (`settle_conflict`): both stand, or
 * `d` wins over `other` (only between two of this card's own decisions). The engine keeps it with what both said, and
 * never raises it again unless one of them changes.
 */
export function settleConflictRequest(task: string, d: RecDecision, other: string, how: KeptConflict['how']): DecisionRequest {
  return {
    task, question: `Conflict: ${d.chosen ?? d.title}`, settles: null, options: [], chosen: how === 'both' ? 'Keep both' : 'This one wins',
    why: '', who: 'user', from: { conversation: '', turn: null, quote: null }, about: [],
    settle_conflict: { decision: d.id, with: other, how, ...(how === 'wins' ? { winner: d.id } : {}) }
  }
}

// ------------------------------------------------------------------------------------------------ the Evidence view

export interface EvidenceGroup {
  b: RecBehaviour
  items: RecEvidence[]
  /** Its own proof's state, and its parts' (proofFor): a failing word on a screen fails the screen. */
  state: EvidenceState
  /** What shows it: the screens, states, waits and copy attached to it. */
  facets: RecBehaviour[]
  /** A screen's words, states and waits (foldOntoScreens), each a line inside its row with its own proof. */
  parts: EvidenceGroup[]
}

const byFreshness = (x: RecEvidence, y: RecEvidence) => Number(y.fresh) - Number(x.fresh) || (y.at ?? '').localeCompare(x.at ?? '')

const STATE_ORDER: Record<EvidenceState, number> = { fails: 0, unproven: 1, stale: 2, proven: 3 }

/** Evidence by behaviour, grouped by question: what proves each one, how fresh, and the gaps first in each group. */
export function evidenceModel(r: Entities): { question: Question | null; groups: EvidenceGroup[] }[] {
  // The behaviours the count counts, so the list and its header agree (findings show in Decisions).
  const groups = r.behaviours.filter(countsAsBehaviour).map((b): EvidenceGroup => {
    const items = evidenceFor(r, b).sort(byFreshness)
    const parts = partsOf(r, b).map((p): EvidenceGroup => {
      const own = evidenceFor(r, p).sort(byFreshness)
      return { b: p, items: own, state: evidenceState(own), facets: [], parts: [] }
    })
    return { b, items, state: evidenceState(proofFor(r, b)), facets: facetsOf(r, b), parts }
  })
  const out: { question: Question | null; groups: EvidenceGroup[] }[] = []
  for (const q of [...QUESTIONS, null]) {
    const gs = groups.filter((g) => g.b.question === q).sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state])
    if (gs.length) out.push({ question: q, groups: gs })
  }
  return out
}

/** Evidence that proves nothing the record lists (a CI run, a note on the whole change). */
export function looseEvidence(r: Entities): RecEvidence[] {
  const ids = new Set(r.behaviours.flatMap((b) => [b.id, ...b.refs, ...b.evidence]))
  return r.evidence.filter((e) => !ids.has(e.id) && !e.proves.some((p) => ids.has(p)))
}

/** Evidence on a row that is not a behaviour of its own: a facet (a route, a table, a rule underneath) or a row no
 * longer counted. No behaviour's list has it, and it is not loose, so the Evidence view shows it under the first
 * behaviour the row belongs to (`owner`), or under the row itself when none does; it is never left out. */
export function facetEvidence(r: Entities): { owner: string | null; facet: RecBehaviour; items: RecEvidence[] }[] {
  const counted = r.behaviours.filter(countsAsBehaviour)
  // A screen's parts show their own proof inside its row.
  const placed = new Set([...counted.flatMap((b) => proofFor(r, b)), ...looseEvidence(r)].map((e) => e.id))
  const out = new Map<string, { owner: string | null; facet: RecBehaviour; items: RecEvidence[] }>()
  for (const e of r.evidence.filter((x) => !placed.has(x.id))) {
    const facet = r.behaviours.find((b) => b.evidence.includes(e.id) || e.proves.some((p) => p === b.id || b.refs.includes(p)))
    if (!facet) continue
    const owner = counted.find((b) => facetsOf(r, b).some((f) => f.id === facet.id))?.id ?? null
    const at = out.get(facet.id) ?? out.set(facet.id, { owner, facet, items: [] }).get(facet.id)!
    at.items.push(e)
  }
  return [...out.values()]
}

export const KIND_LABEL: Record<EvidenceKind, string> = {
  scenario: 'Test',
  codex: 'Checked against the code',
  contract: 'Contract',
  observation: 'You',
  ci: 'CI'
}

/** How a behaviour is proven, in a few words: "video, code check, you". No engine names. */
export function provenBy(items: RecEvidence[]): string {
  const words: string[] = []
  const push = (w: string) => !words.includes(w) && words.push(w)
  for (const e of items.filter((x) => x.fresh && x.result === 'holds')) {
    if (e.kind === 'scenario') push(e.media.some((m) => m.kind === 'video') ? 'video' : 'test')
    else if (e.kind === 'codex') push('code check')
    else if (e.kind === 'observation') push('you')
    else if (e.kind === 'ci') push('CI')
    else push('contract')
  }
  return words.join(', ')
}

// ------------------------------------------------------------------------------------------------ chips in Behaviour rows

/** A row of the Behaviour view as it names itself (BehaviourRef in shared/behaviour.ts). */
export interface RowRef {
  id: string
  kind?: string
  statement?: string
  /** The criterion a facet's row is nested under, in the Behaviour view. */
  under?: string
  /** The row shows its own result (a test's Passed): its chips leave out where it stands. */
  ownResult?: boolean
}

export const slugOf = (text: string): string =>
  text.toLowerCase().replace(/[`*_]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)

const bare = (id: string) => id.slice(id.lastIndexOf(':') + 1)

/** The record's behaviour a row shows: by id (with or without a `plan:` style prefix), an alias, or the same words. */
export function behaviourFor(r: Pick<CardRecord, 'behaviours'>, row: RowRef): RecBehaviour | null {
  const id = row.id
  // Its own id first: a facet (S1) is also named in its criterion's refs (A3 delivered by S1), and is its own row.
  const exact = r.behaviours.find((b) => b.id === id) ?? r.behaviours.find((b) => b.refs.includes(id))
  if (exact) return exact
  const short = bare(id)
  const loose = r.behaviours.find((b) => bare(b.id) === short || b.refs.some((x) => bare(x) === short))
  if (loose && /^[A-Z]+\d+$/.test(short)) return loose
  const words = row.statement ? slugOf(row.statement) : id.includes(':') ? short : ''
  return words ? r.behaviours.find((b) => slugOf(b.statement) === words) ?? null : null
}

export interface RowChips {
  /** The behaviour the row is, when the record holds it. */
  b: RecBehaviour | null
  decisions: RecDecision[]
  evidence: RecEvidence[]
  state: EvidenceState
  /** Short label for the evidence chip. */
  label: string
}

const CHIP_LABEL: Record<EvidenceState, string> = { proven: 'Proven', stale: 'Out of date', fails: 'Fails', unproven: 'Not proven' }

/** The chips for a row: the decisions that shaped it and what proves it. A test scenario's row is its own evidence. */
export function chipsFor(r: CardRecord, row: RowRef): RowChips | null {
  const b = behaviourFor(r, row)
  const scenario = row.kind === 'scenario' || /^T\d+$/.test(bare(row.id)) ? bare(row.id) : null
  if (!b && scenario) {
    const ev = r.evidence.filter((e) => e.scenario === scenario)
    const proved = r.behaviours.filter((x) => ev.some((e) => e.proves.includes(x.id)))
    const decisions = [...new Set(proved.flatMap((x) => decisionsFor(r, x)))].filter((d) => !isBuild(d))
    const state = evidenceState(ev)
    return { b: null, decisions, evidence: ev, state, label: ev.length ? chipLabel(state, ev) : CHIP_LABEL.unproven }
  }
  if (!b) return null
  // A screen's row stands for its words, states and waits too: one of them failing fails it.
  const evidence = proofFor(r, b)
  const state = evidenceState(evidence)
  return { b, decisions: decisionsFor(r, b).filter((d) => !isBuild(d)), evidence, state, label: chipLabel(state, evidence) }
}

/**
 * A facet's chips on its row nested under its criterion: only what is its own, never what the criterion's chips
 * already say. Its own are what names the facet itself, not what it reaches through the criteria it shows: its
 * decisions the criterion does not carry, and its evidence when that reads differently from the criterion's
 * (`evidence` is empty when the evidence chip would repeat). Null when nothing is its own.
 */
export function ownChips(r: CardRecord, row: RowRef, under: string): RowChips | null {
  const b = behaviourFor(r, row)
  const parent = chipsFor(r, { id: under, kind: 'criterion' })
  if (!b || !parent || b.id === parent.b?.id) return null
  const self = { ...b, refs: b.refs.filter((x) => !(b.shows ?? []).includes(x)) }
  const have = new Set(parent.decisions.map((d) => d.id))
  const decisions = decisionsFor(r, self).filter((d) => !have.has(d.id) && !isBuild(d))
  const mine = evidenceFor(r, self)
  const state = evidenceState(mine)
  const label = chipLabel(state, mine)
  const evidence = mine.length && label !== parent.label ? mine : []
  return decisions.length || evidence.length ? { b, decisions, evidence, state, label } : null
}

/**
 * A Behaviour row's chips, the one rule for all of them: a row's own (chipsFor); a facet nested under its criterion
 * (`row.under`), only what is its own there (ownChips); a facet listed anywhere else, none, since its criterion's row
 * carries them. So each fact is chipped once.
 */
export function rowChips(r: CardRecord, row: RowRef): RowChips | null {
  if (row.under) return ownChips(r, row, row.under)
  const chips = chipsFor(r, row)
  return chips?.b && isFacet(chips.b) ? null : chips
}

/** The chip's word for a row out of date because a replay of its test broke (design.md section 41). */
export const REPLAY_BROKE_CHIP = 'Replay broke'

/** One status per row (design.md section 18): what proves it is the opened row's to say, not the chip's. Out of date
 * because a test's replay broke says that instead: it waits on the person, as out of date by itself does not. */
function chipLabel(state: EvidenceState, items: RecEvidence[]): string {
  return state === 'stale' && items.some(replayBroke) ? REPLAY_BROKE_CHIP : CHIP_LABEL[state]
}

// ------------------------------------------------------------------------------------------------ writing

/** POST /api/decisions (lib/flowrecord.py add_decision): a decision recorded from a conversation, keeping its quote. */
export interface DecisionRequest {
  task: string
  /** What was decided about, in words. */
  question: string
  /** The question it settles. */
  settles: Question | null
  options: string[]
  chosen: string
  why: string
  who: Exclude<Who, 'unknown'>
  from: { conversation: string; turn: number | null; quote: string | null }
  about: string[]
  /** The decision this one replaces: how a conflict is settled. */
  supersedes?: string
  /** About the work, not the product (raising a point, accepting a risk): no "what you would see" for it. */
  kind?: 'behaviour' | 'build' | 'process'
  /** What it answers, kept however its words change: a walkthrough risk's key (`risk:RK2`, ChangeChoice.subject). */
  subject?: string
  /** A change in what it does, after the build (Change what it does, shared/change.ts): Flow makes the code follow it
   * as a fix and brings the plan in line (design.md section 25). */
  after_build?: 'asked' | 'plan_edit'
  /** Settles a conflict without a new decision (settleConflictRequest): the other fields only describe it. */
  settle_conflict?: { decision: string; with: string; how: 'both' | 'wins'; winner?: string }
}

/** The engine's name for one of the app's conversations: plan, discuss, or thread-<finding> (letters, digits, ._-). */
export function conversationName(session: string): string {
  const thread = /^thread:(.+)$/.exec(session)?.[1]
  return (thread ? `thread-${thread}` : session).replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 120)
}

export function decisionRequest(input: { task: string; question: string; chosen: string; why: string; options?: string[]; settles?: Question | null; about?: string[]; conversation: string; turn?: number | null; quote?: string | null; supersedes?: string | null; kind?: DecisionRequest['kind']; subject?: string | null }): DecisionRequest | { error: string } {
  const question = input.question.trim()
  const chosen = input.chosen.trim()
  if (!question) return { error: 'Say what was decided about.' }
  if (!chosen) return { error: 'Say what was chosen.' }
  const options = [...new Set([...(input.options ?? []).map((o) => o.trim()).filter(Boolean), chosen])]
  const turn = typeof input.turn === 'number' && input.turn >= 1 ? Math.floor(input.turn) : null
  return {
    task: input.task, question, chosen, why: input.why.trim(), options, settles: input.settles ?? null, who: 'user',
    from: { conversation: conversationName(input.conversation), turn, quote: input.quote?.trim() || null },
    about: [...new Set(input.about ?? [])],
    ...(input.supersedes ? { supersedes: input.supersedes } : {}),
    ...(input.kind ? { kind: input.kind } : {}),
    ...(input.subject ? { subject: input.subject } : {})
  }
}

/** POST /api/evidence (lib/flowrecord.py add_evidence): what a person saw for themselves, with a screenshot attached. */
export interface EvidenceRequest {
  task: string
  proves: string[]
  result: EvidenceResult
  observed: string
  /** The uploaded attachment's id, or a path inside the task folder. */
  screenshot: string | null
}

export function evidenceRequest(input: { task: string; proves: string[]; result: EvidenceResult; observed: string; screenshot?: string | null }): EvidenceRequest | { error: string } {
  const observed = input.observed.trim()
  if (!observed) return { error: 'Say what you saw.' }
  if (!input.proves.length) return { error: 'Pick the behaviour it shows.' }
  return { task: input.task, proves: [...new Set(input.proves)], result: input.result, observed, screenshot: input.screenshot ?? null }
}

/** What the person wrote in the conversation, as the message to send when flow cannot record a decision itself. */
export function decisionMessage(d: DecisionRequest): string {
  const quote = d.from.quote ? `\n\n${d.from.quote.split('\n').map((l) => '> ' + l).join('\n')}` : ''
  return `Record this decision.\nDecided: ${d.question}\nChosen: ${d.chosen}${d.why ? `\nWhy: ${d.why}` : ''}${quote}`
}

// ------------------------------------------------------------------------------------------------ the Record page

export type EntityKind = 'behaviour' | 'decision' | 'evidence'

export interface RecordHit {
  kind: EntityKind
  id: string
  title: string
  /** One line under the title: the decision's choice and why, the evidence's observation, the behaviour's state. */
  line: string
  question: Question | null
  card: CardLink | null
  at: string | null
  /** The behaviours a hit belongs to, for its timeline. */
  behaviours: string[]
  tone: 'needs' | 'failed' | null
  /** Evidence's screenshots and video. */
  media: Media[]
  /** Where a decision was made ("In a finding’s thread"), and what the person said there. */
  from?: { label: string; quote: string | null } | null
  /** A decision's status on its card. */
  followed?: FollowedState | null
}

/**
 * A behaviour's title to show, as a sentence. The record names some kinds of behaviour by their
 * parts (lib/flowrecord.py BUILT), which read like the engine on a real card; each reads as what it promises:
 * - an output by its kind and name ("email Your invite to Acme"): "Email: Your invite to Acme";
 * - a contract by its method and path or command ("POST /api/invites"): "What POST /api/invites accepts and answers";
 * - a wait by its step and time ("show the average: 2.4 s"): "Show the average takes 2.4 s";
 * - a feel state by place and what it shows ("empty on Average page", showing "No members yet"): "Average page: No
 *   members yet"; with nothing said of what it shows, "Average page, empty". Never "the other state": the kind of state
 *   is the engine's word, not the person's (2026-12-14);
 * - a test standing in for a behaviour by its name ("average"): what it expects ("It shows 3"), when the plan says.
 */
/** The kinds of state a person would name themselves; "other" and "partial" are not among them. */
const STATE_WORDS = new Set(['empty', 'error', 'loading', 'success', 'no permission', 'disabled', 'offline'])

/** When a place shows nothing, by the kind of state it is in: "Orders page shows nothing when it is empty". */
const STATE_WHEN: Record<string, string> = {
  empty: 'when it is empty', error: 'when it fails', loading: 'while it loads', success: 'when it succeeds',
  'no permission': 'to someone without permission', disabled: 'while it is turned off', offline: 'while offline'
}

/** Whether a line says only that there is nothing ("No output", "Nothing", "none"): never a sentence of its own. */
export const saysNothing = (t: string | null | undefined): boolean => /^\W*(?:nothing|no output|none|n\/?a|empty|—|-)?\W*$/i.test(t ?? '')

/** What a row's `after` is, by its kind, where it is not the "now" of a change: what a wait or a state shows, the
 * words themselves, a sample of what it sends, what a contract answers. */
const AFTER_LABEL: Record<string, string> = { waits: 'Meanwhile it shows', states: 'It shows', copy: 'Words as shown', outputs: 'Sample', contracts: 'Answers' }

/**
 * The before and now an opened behaviour shows. A side that says only "Nothing" is no side: a row never reads
 * "Before: Nothing" beside a change, nor "Now: nothing …". Only a row with both shows them as a change; one with only
 * an `after` shows it under what it is (`kind`: the record's kind, AFTER_LABEL), else "Now", and not at all when the
 * row's own sentence already says it.
 */
export function shownBeforeNow(title: string, before: string | null, after: string | null, kind?: string | null): { before: string | null; after: string | null; label: string } {
  const words = (t: string) => plainText(t).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const b = before?.trim() && !saysNothing(before) ? before : null
  // What a wait or a state shows, when it is "nothing between runs", is no more than nothing.
  let a = after?.trim() && !saysNothing(after) && !((kind === 'waits' || kind === 'states') && /^nothing\b/i.test(after.trim())) ? after : null
  if (a && !b && words(title).includes(words(a))) a = null
  return { before: b, after: a, label: b ? 'Now' : AFTER_LABEL[kind ?? ''] ?? 'Now' }
}

/** A long time in words: "about 1 hour", "12 minutes", never "3600.0 s". */
export function longTime(secs: number): string {
  if (secs < 60) return `${secs.toFixed(1)} s`
  const unit = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
  if (secs < 3600) return unit(Math.round(secs / 60), 'minute')
  if (secs < 86400) return unit(Math.round(secs / 360) / 10, 'hour')
  return unit(Math.round(secs / 8640) / 10, 'day')
}

export function behaviourTitle(b: Pick<RecBehaviour, 'statement' | 'kind'> & { after?: string | null; where?: string }): string {
  // A row's label (`where`) leads its title, as a record from before the label was its own field says it: where only
  // text fits, the label stays with the sentence; a row shows it as a tag (behaviourParts).
  const sentence = titleSentence(b)
  return b.where?.trim() ? `${plainText(b.where.trim())}: ${sentence}` : sentence
}

/** A behaviour's title as its row shows it: the label as a tag, the sentence after it (rowlabel.ts). */
export function behaviourParts(b: Pick<RecBehaviour, 'statement' | 'kind'> & { after?: string | null; where?: string }): Labelled {
  return labelled(behaviourTitle(b), b.where ? plainText(b.where.trim()) : null)
}

function titleSentence(b: Pick<RecBehaviour, 'statement' | 'kind'> & { after?: string | null }): string {
  const t = b.statement.trim()
  // Not a name like "v1" or "iOS": only a plain lower-case word takes a capital.
  const cap = (x: string) => (/^[a-z]+\b(?![\d-])/.test(x) ? x.charAt(0).toUpperCase() + x.slice(1) : x)
  let m: RegExpExecArray | null
  if (b.kind === 'outputs' && (m = /^([a-z][\w-]*) (.+)$/.exec(t))) return plainText(`${cap(m[1])}: ${m[2]}`)
  if (b.kind === 'contracts' && t.split(/\s+/).length <= 4 && !/[.!?]$/.test(t)) return plainText(`What ${t} accepts and answers`)
  // A Feel row from a test that did not pass, or was staged, ends with how it went: " (failed in testing; …)".
  if (b.kind === 'waits' && (m = /^(.+): ([\d.]+ s|not timed)( \(.+\))?$/.exec(t))) {
    const how = m[3] ?? ''
    // The engine writes an untimed step as 0.0 s.
    if (m[2] === 'not timed' || /^0(\.0)? s$/.test(m[2])) return plainText(`${cap(m[1])} (not timed)${how}`)
    const secs = parseFloat(m[2])
    // An interval no one sits through (records from before the engine left these out) says how long it lasts, in
    // words, never "takes 3600.0 s".
    return plainText(secs >= 60 ? `${cap(m[1])} lasts about ${longTime(secs)}${how}` : `${cap(m[1])} takes ${m[2]}${how}`)
  }
  if (b.kind === 'states' && !/^The states /.test(t) && (m = /^(\S+(?: \S+)?) on (.+)$/.exec(t))) {
    const shows = b.after?.trim()
    const state = m[1].toLowerCase()
    // "No output" is not a sentence: the place shows nothing, and when, where the state says.
    if (shows && saysNothing(shows)) return plainText(`${cap(m[2])} shows nothing${STATE_WHEN[state] ? ` ${STATE_WHEN[state]}` : ''}`)
    if (shows) return plainText(`${cap(m[2])}: ${shows}`)
    return plainText(STATE_WORDS.has(state) ? `${cap(m[2])}, ${state}` : cap(m[2]))
  }
  if (b.kind === 'scenario' && t.split(/\s+/).length < 3 && b.after?.trim()) return plainText(cap(b.after.trim()))
  // An API route by what it is to the person: "New API endpoint POST /api/members/export" (QA fresh P7).
  if (b.kind === 'routes' && (m = /^(New|Changed|Removed) route (.+)$/i.exec(t))) return plainText(`${cap(m[1].toLowerCase())} API endpoint ${m[2]}`)
  return plainText(t)
}

/** A decision's answer under its question: "7 days, because fewer support tickets". */
export function answerLine(d: Pick<RecDecision, 'chosen' | 'why'>): string {
  if (d.chosen === null) return ''
  const why = displayText(d.why).replace(/^because\s+/i, '')
  const chosen = displayText(d.chosen)
  return why ? `${chosen}, because ${/^[A-Z][a-z]/.test(why) ? why.charAt(0).toLowerCase() + why.slice(1) : why}` : chosen
}

/** Who showed it and where that stands, the one sub-line format: "Test · holds", "You · out of date". */
export function evidenceLine(e: Pick<RecEvidence, 'kind' | 'result' | 'fresh'>): string {
  return `${KIND_LABEL[e.kind]} · ${!e.fresh ? 'out of date' : e.result === 'holds' ? 'holds' : e.result === 'fails' ? 'fails' : 'not confirmed'}`
}

/** A finished card's media comes from the record's store; a live card's from its task folder. */
export function mediaSource(card: CardLink | null, path: string): { store: { repo: string; card: string } } | { task: string } | null {
  if (!card) return null
  if (card.finished && card.media?.includes(path)) return { store: { repo: card.repo ?? '', card: card.task } }
  return card.finished ? null : { task: card.task }
}

const STATUS_LINE: Record<BehaviourStatus, string> = { intended: 'Intended', built: 'Built, not proven', proven: 'Proven', threatened: 'Threatened', dropped: 'Dropped' }

/** A hit and the words it is found by: its own, then (weaker) those of the behaviours it is about. */
type Indexed = { h: RecordHit; own: string; near: string; current: boolean }

function hitsOf(r: RepoRecord): Indexed[] {
  const byId = new Map(r.behaviours.map((b) => [b.id, b]))
  const words = (b: RecBehaviour | undefined) => (b ? [b.statement, b.before, b.after].filter(Boolean).join(' ') : '')
  const near = (ids: string[]) => ids.map((id) => words(byId.get(id))).join(' ')
  const out: Indexed[] = []
  const push = (h: RecordHit, own: string, nearText: string, current = true) =>
    out.push({ h, own: `${own} ${h.card?.title ?? ''}`.toLowerCase(), near: nearText.toLowerCase(), current })
  const of = (ids: string[]) => standaloneIds(r, ids)
  for (const b of r.behaviours) {
    // A facet is found as the criterion it shows: its words lead there.
    if (isFacet(b)) continue
    const ev = evidenceFor(r, b)
    const state = evidenceState(ev)
    // "<who> · <state>": who showed it, and where that stands.
    const showing = state === 'proven' ? ev.filter((e) => e.fresh && e.result === 'holds') : state === 'fails' ? ev.filter((e) => e.fresh && e.result === 'fails') : ev
    const who = provenBy(showing.map((e) => ({ ...e, fresh: true, result: 'holds' as const })))
    const line = state === 'unproven' ? STATUS_LINE[b.status] : `${who.charAt(0).toUpperCase()}${who.slice(1)} · ${state === 'proven' ? 'holds' : state === 'stale' ? 'out of date' : 'fails'}`
    push({ kind: 'behaviour', id: b.id, title: behaviourTitle(b), question: b.question, card: b.card, at: b.at ?? ev[0]?.at ?? null, behaviours: [b.id], line,
      tone: state === 'fails' || b.status === 'threatened' ? 'failed' : null, media: [] }, words(b), facetsOf(r, b).map(words).join(' '))
  }
  // A decision replaced by a new answer to the same question is found as that one (its "Was" says what it was), not
  // listed beside it under the same title. One replaced by a different question stays: it is its own earlier thinking.
  const byDecision = new Map(r.decisions.map((d) => [d.id, d]))
  const same = (a: string, b: string) => displayText(byDecision.get(a)!.title).toLowerCase() === displayText(byDecision.get(b)!.title).toLowerCase()
  const replacedBy = new Map<string, string>()
  for (const d of r.decisions) {
    if (d.supersedes && byDecision.has(d.supersedes) && same(d.supersedes, d.id)) replacedBy.set(d.supersedes, d.id)
    else if (d.superseded_by && byDecision.has(d.superseded_by) && same(d.id, d.superseded_by)) replacedBy.set(d.id, d.superseded_by)
  }
  const decisionWords = (d: RecDecision) => [d.title, d.chosen, d.why, d.from?.quote, ...d.options, ...(d.also ?? []).flatMap((a) => [a.question, a.why])].filter(Boolean).join(' ')
  const earlier = new Map<string, string>()
  for (const [old, now] of replacedBy) {
    const d = r.decisions.find((x) => x.id === old)
    if (d) earlier.set(now, `${earlier.get(now) ?? ''} ${decisionWords(d)}`)
  }
  for (const d of r.decisions) {
    if (replacedBy.has(d.id)) continue
    push({ kind: 'decision', id: d.id, title: displayText(d.title), question: d.question ?? byId.get(of(d.about)[0] ?? '')?.question ?? null, card: d.card, at: d.at, behaviours: of(d.about),
      // The question is the title, the answer the line under it.
      line: d.chosen === null ? `Open${d.recommended ? ` · Flow recommends ${displayText(d.recommended)}` : ''}` : `${d.superseded_by ? 'Was ' : ''}${answerLine(d)}`,
      tone: d.chosen === null || d.conflicts.length ? 'needs' : null, media: [],
      from: fromLabel(d.from) ? { label: fromLabel(d.from)!, quote: d.from?.quote ? displayText(ownQuote(d)) : null } : null, followed: followedOf(r, d)?.state ?? null },
    decisionWords(d), `${near(d.about)} ${earlier.get(d.id) ?? ''}`, !d.superseded_by)
  }
  for (const e of r.evidence) {
    push({ kind: 'evidence', id: e.id, title: displayText(e.kind === 'observation' && e.observed ? e.observed : e.title), question: byId.get(of(e.proves)[0] ?? '')?.question ?? null,
      card: e.card, at: e.at, behaviours: of(e.proves), line: evidenceLine(e),
      tone: e.result === 'fails' ? 'failed' : !e.fresh ? 'needs' : null, media: e.media.filter((m) => m.kind !== 'link') }, `${e.title} ${e.observed}`, near(e.proves), e.fresh)
  }
  return out
}

/** Every behaviour, decision and piece of evidence matching all the words of `q`, by question and kind; best first. */
export function searchRecord(r: RepoRecord, q: string, filter: { question?: Question | null; kind?: EntityKind | null } = {}): RecordHit[] {
  const raw = rawWords(q)
  const words = searchWords(q)
  // "Why …?" asks for a decision: decisions lead.
  const why = raw[0] === 'why'
  const scored = hitsOf(r)
    .filter(({ h }) => (!filter.question || h.question === filter.question) && (!filter.kind || h.kind === filter.kind))
    .map((x) => {
      if (!words.every((w) => x.own.includes(w) || x.near.includes(w))) return null
      const score = words.reduce((n, w) => n + (x.own.includes(w) ? 2 : 1), 0) + (why && x.h.kind === 'decision' ? 4 : x.h.kind === 'behaviour' ? 0.5 : 0) + (x.current ? 1 : 0)
      return { h: x.h, score }
    })
    .filter((x): x is { h: RecordHit; score: number } => x !== null)
  return scored.sort((a, b) => b.score - a.score || (b.h.at ?? '').localeCompare(a.h.at ?? '')).map((x) => x.h)
}

// A path's parts are words of their own: "/v1/subscriptions" finds the request.
const rawWords = (q: string) => q.toLowerCase().split(/[\s/]+/).map((w) => w.replace(/[^\p{L}\p{N}-]/gu, ''))

/** The words a search looks for, each a plain stem, as searchRecord matches them: every one must be in the text. */
export const searchWords = (q: string): string[] => rawWords(q).filter((w) => w.length > 1 && !STOP.has(w)).map(stem)

// Words a question carries that say nothing about what it is looking for.
const STOP = new Set(['why', 'do', 'does', 'did', 'the', 'a', 'an', 'is', 'are', 'what', 'how', 'when', 'who', 'after', 'we', 'it', 'of', 'to', 'in', 'on', 'for'])
/** A plain stem, so "expire" finds "expires" and "invites" finds "invite". */
const stem = (w: string) => (w.length > 4 ? w.replace(/(ies|es|s|ed|ing)$/, '') : w)

export interface TimelineItem {
  at: string | null
  kind: 'stated' | 'decided' | 'replaced' | 'proved' | 'failed' | 'stale' | 'open'
  text: string
  /** A second line: a decision's answer under its question. */
  sub?: string
  card: CardLink | null
}

/** One behaviour's history across cards: when it was stated, each decision about it, and each piece of evidence. */
export function timeline(r: RepoRecord, id: string): TimelineItem[] {
  const b = r.behaviours.find((x) => x.id === id)
  // A criterion's history takes in its facets' decisions and evidence.
  const ids = new Set([id, ...(b?.refs ?? []), ...(b ? facetsOf(r, b).map((f) => f.id) : [])])
  const items: TimelineItem[] = []
  if (b) items.push({ at: b.at, kind: 'stated', text: behaviourTitle(b), card: b.card })
  for (const d of r.decisions.filter((x) => x.about.some((a) => ids.has(a)) || b?.decisions.includes(x.id))) {
    items.push({ at: d.at, kind: d.chosen === null ? 'open' : d.superseded_by ? 'replaced' : 'decided',
      text: displayText(d.title), sub: d.chosen === null ? undefined : answerLine(d), card: d.card })
  }
  for (const e of r.evidence.filter((x) => x.proves.some((p) => ids.has(p)) || b?.evidence.includes(x.id))) {
    items.push({ at: e.at, kind: e.result === 'fails' ? 'failed' : !e.fresh ? 'stale' : 'proved', text: displayText(e.observed || e.title), sub: evidenceLine(e), card: e.card })
  }
  return items.sort((a, b2) => (a.at ?? '').localeCompare(b2.at ?? ''))
}

/**
 * A card's record laid into a repo's, each entity tagged with its card and its ids made the card's own (A1 is in
 * every plan). Ids that already name another card (`card/id`) are left as they are.
 */
export function intoRepo(repo: RepoRecord, rec: Entities, card: CardLink): RepoRecord {
  const own = (id: string) => (id.includes('/') ? id : `${card.task}/${id}`)
  const owns = (ids: string[]) => ids.map(own)
  const ownOrNull = (id: string | null) => (id ? own(id) : null)
  const known = new Set(repo.cards.map((c) => c.task))
  return {
    ...repo,
    behaviours: [...repo.behaviours, ...rec.behaviours.map((b) => ({ ...b, id: own(b.id), refs: owns(b.refs), decisions: owns(b.decisions), evidence: owns(b.evidence), card: b.card ?? card,
      ...(b.shows ? { shows: owns(b.shows) } : {}), ...(b.facets ? { facets: owns(b.facets) } : {}) }))],
    decisions: [...repo.decisions, ...rec.decisions.map((d) => ({ ...d, id: own(d.id), about: owns(d.about), conflicts: owns(d.conflicts),
      supersedes: ownOrNull(d.supersedes), superseded_by: ownOrNull(d.superseded_by), card: d.card ?? card,
      ...(d.also ? { also: d.also.map((a) => ({ ...a, id: own(a.id) })) } : {}),
      ...(d.expect ? { expect: d.expect.map((x) => ({ ...x, refs: owns(x.refs) })) } : {}),
      ...(d.followed ? { followed: { ...d.followed, refs: owns(d.followed.refs) } } : {}) }))],
    evidence: [...repo.evidence, ...rec.evidence.map((e) => ({ ...e, id: own(e.id), proves: owns(e.proves), card: e.card ?? card }))],
    cards: known.has(card.task) ? repo.cards : [...repo.cards, card]
  }
}

// ------------------------------------------------------------------------------------------------ across cards

/**
 * "Accept the change": a decision on this card that replaces another card's it conflicts with
 * (`supersedes: "<card>/<id>"`), which settles the conflict. Null when the other decision is this card's own.
 */
export function acceptChange(task: string, d: RecDecision, other: RecDecision, conversation: string): DecisionRequest | null {
  const uid = other.id.includes('/') ? other.id : other.card ? `${other.card.task}/${other.id}` : null
  if (!uid || uid.startsWith(`${task}/`) || !d.chosen) return null
  const req = decisionRequest({ task, question: d.title, chosen: d.chosen, options: d.options, settles: d.question, about: d.about, conversation, supersedes: uid,
    why: d.why || `This change replaces what ‘${other.card?.title ?? 'an earlier change'}’ decided.` })
  return 'error' in req ? null : req
}

/** A decision on a step of a behaviour's history; one a later card replaced says which and why. */
export interface HistoryDecision {
  uid: string
  question: string
  chosen: string | null
  why: string
  at: string | null
  replaced: { card: string; chosen: string | null; why: string } | null
}

export interface HistoryEvidence {
  uid: string
  kind: EvidenceKind
  title: string
  result: EvidenceResult
  fresh: boolean
  media: Media[]
}

/** One card's version of a behaviour, and how it came from the one before. */
export interface HistoryStep {
  uid: string
  card: CardLink
  at: string | null
  question: Question | null
  statement: string
  before: string | null
  after: string | null
  status: BehaviourStatus
  /** How it relates to the step before (null for the first). */
  relation: Relation | null
  why: string
  decisions: HistoryDecision[]
  evidence: HistoryEvidence[]
}

/** GET /api/record/behaviour's answer: the behaviour's line across cards, oldest first. */
export function toHistory(raw: unknown): HistoryStep[] {
  const steps = arr(obj(raw).timeline).map(obj)
  const owner = new Map<string, { card: string; d: O }>()
  for (const t of steps) for (const d of arr(t.decisions).map(obj)) owner.set(str(d.uid), { card: str(t.card_title ?? t.card), d })
  return steps.filter((t) => str(t.uid) && str(t.statement)).map((t) => {
    const pr = obj(t.pr)
    const url = str(pr.url)
    return {
      uid: str(t.uid),
      card: { task: str(t.card), title: str(t.card_title) || str(t.card), pr: url && Number(pr.number) ? { number: Number(pr.number), url } : null, finished: t.live === false },
      at: strOrNull(t.at),
      question: toQuestion(t.question),
      statement: str(t.statement),
      before: strOrNull(t.before),
      after: strOrNull(t.after),
      status: STATUSES.includes(t.status as BehaviourStatus) ? (t.status as BehaviourStatus) : 'intended',
      relation: RELATIONS.includes(t.relation as Relation) ? (t.relation as Relation) : null,
      why: str(t.why),
      decisions: arr(t.decisions).map(obj).filter((d) => str(d.uid)).map((d) => {
        const by = owner.get(str(d.superseded_by))
        return {
          uid: str(d.uid),
          question: str(d.question ?? d.title),
          chosen: d.status === 'open' ? null : strOrNull(d.chosen),
          why: str(d.why),
          at: strOrNull(d.at),
          // Named only when another card replaced it; on its own card it was just changed.
          replaced: d.status === 'superseded' || d.superseded_by
            ? { card: by && by.card !== str(t.card_title ?? t.card) ? by.card : '', chosen: by ? strOrNull(by.d.chosen) : null, why: by ? str(by.d.why) : '' }
            : null
        }
      }),
      evidence: arr(t.evidence).map((e) => toEvidence(e)).filter((e): e is RecEvidence => e !== null).map((e) => ({
        uid: e.id, kind: e.kind, title: e.kind === 'observation' && e.observed ? e.observed : e.title, result: e.result, fresh: e.fresh, media: e.media
      }))
    }
  })
}

/** Between two steps: "Changed by", "Replaced by", "Continued by" the later card. */
export const RELATION_WORD: Record<Relation, string> = { continues: 'Continued by', changes: 'Changed by', replaces: 'Replaced by' }

/** "Was 7 days, replaced on card ‘Export members as CSV’ because member lists are personal data"; on its own card,
 * "Was 7 days, changed because …". */
export function replacedLine(d: HistoryDecision): string {
  if (!d.replaced) return ''
  const why = lowerFirst(displayText(d.replaced.why).replace(/^because\s+/i, '').replace(/\.$/, ''))
  const where = d.replaced.card ? ` on ‘${d.replaced.card}’` : ''
  return displayText(`Before: ${lowerFirst(d.chosen ?? 'open')}. Changed${where}${why ? ` because ${why}` : ''}.`)
}

/** One question's answers in a history step: the question once, then Now and Was, or Before. */
export interface HistoryAnswer {
  question: string
  lines: { label: 'Now' | 'Was' | 'Before' | null; text: string; uid: string; replaced: boolean }[]
}

/**
 * A step's decisions, one question line each: "Now: 24 hours, because …" with "Was: 7 days, as for invoices" under it
 * when a later answer on the step replaced an earlier one; "Before: invites never expire. Changed because …" when a
 * later card (or another question) replaced it; "Not decided yet" while open.
 */
export function historyAnswers(decisions: HistoryDecision[]): HistoryAnswer[] {
  const by = new Map<string, HistoryDecision[]>()
  for (const d of decisions) {
    const k = displayText(d.question).trim().toLowerCase()
    by.set(k, [...(by.get(k) ?? []), d])
  }
  return [...by.values()].map((ds) => {
    const now = ds.filter((d) => !d.replaced)
    const was = ds.filter((d) => d.replaced)
    const lines: HistoryAnswer['lines'] = now.map((d) => ({ label: d.chosen === null ? null : ('Now' as const), text: d.chosen === null ? 'Not decided yet' : answerLine(d), uid: d.uid, replaced: false }))
    for (const d of was)
      lines.push(now.length
        ? { label: 'Was', text: displayText(d.chosen ?? 'open'), uid: d.uid, replaced: true }
        : { label: 'Before', text: replacedLine(d).replace(/^Before: /, ''), uid: d.uid, replaced: true })
    return { question: displayText(ds[0].question), lines }
  })
}

/**
 * GET /api/record/behaviour's answer from a repository's record (lib/flowrecord.py behaviour_history), for a Flow
 * that cannot serve it: the behaviours on `uid`'s line, earlier and later, oldest first. Null when `uid` is unknown.
 */
export function historyOf(r: RepoRecord, uid: string): { behaviour: unknown; timeline: unknown[] } | null {
  const byUid = new Map(r.behaviours.map((b) => [b.id, b]))
  if (!byUid.has(uid)) return null
  const later = new Map<string, LineageLink[]>()
  for (const b of r.behaviours) for (const l of b.lineage ?? []) later.set(l.uid, [...(later.get(l.uid) ?? []), { ...l, uid: b.id }])
  const line = [uid]
  for (const next of [(u: string) => (byUid.get(u)?.lineage ?? []).map((l) => l.uid), (u: string) => (later.get(u) ?? []).map((l) => l.uid)]) {
    const todo = [uid]
    while (todo.length) for (const n of next(todo.pop()!)) if (byUid.has(n) && !line.includes(n)) (line.push(n), todo.push(n))
  }
  const decisions = new Map(r.decisions.map((d) => [d.id, d]))
  const replacedBy = new Map(r.decisions.filter((d) => d.supersedes?.includes('/')).map((d) => [d.supersedes!, d.id]))
  const evidence = new Map(r.evidence.map((e) => [e.id, e]))
  // Undated (a card in progress) last, as the engine sorts them; plain string order, not the locale's.
  const key = (b: RecBehaviour) => `${b.at ?? '~'}\u0000${b.id}`
  const steps = line.map((u) => byUid.get(u)!).sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
  return {
    behaviour: { ...byUid.get(uid), later: later.get(uid) ?? [] },
    timeline: steps.map((b) => {
      const link = (b.lineage ?? []).find((l) => line.includes(l.uid))
      const own = (ids: string[]) => ids.map((id) => (id.includes('/') ? id : `${b.card?.task}/${id}`))
      return {
        uid: b.id, card: b.card?.task, card_title: b.card?.title, pr: b.card?.pr, at: b.at, live: !b.card?.finished,
        question: b.question, statement: behaviourTitle(b), before: b.before, after: b.after, status: b.status,
        relation: link?.relation ?? null, why: link?.why ?? null, earlier: link?.uid ?? null,
        decisions: [...new Set([...own(b.decisions), ...r.decisions.filter((d) => d.about.includes(b.id)).map((d) => d.id)])]
          .map((id) => decisions.get(id)).filter((d): d is RecDecision => Boolean(d)).map((d) => ({
          uid: d.id, question: d.title, chosen: d.chosen, why: d.why, at: d.at,
          status: replacedBy.has(d.id) ? 'superseded' : d.chosen === null ? 'open' : 'current', superseded_by: replacedBy.get(d.id) ?? null
        })),
        evidence: own(b.evidence).map((id) => evidence.get(id)).filter((e): e is RecEvidence => Boolean(e))
      }
    })
  }
}

// ------------------------------------------------------------------------------------------------ what changed lately

/**
 * The Record page with nothing searched (design.md section 19, "a living record of how people are thinking"): what
 * changed in the team's thinking, newest first. Conflicts still to settle, decisions as sentences, behaviours a later
 * card changed or replaced, and evidence the code has since outrun.
 */
export type FeedKind = 'conflict' | 'decision' | 'change' | 'stale'

export interface FeedItem {
  kind: FeedKind
  /** The decision, behaviour or evidence it is about, as the repo's record names it (`<card>/<id>`). */
  id: string
  at: string | null
  /** The sentence: "Chose ‘24 hours’ over ‘7 days’ because member lists hold personal data". */
  text: string
  /** The question a decision answers; how evidence was taken. */
  sub: string | null
  question: Question | null
  card: CardLink | null
  /** The behaviours it settles, changes or showed, by short name. */
  settles: { id: string; name: string; statement: string }[]
  who: Who | null
  /** A conflict's other side: the card whose decision it disagrees with. */
  other?: CardLink | null
  /** A decision's status on its card: followed, not followed, out of date, not seen yet. */
  followed?: FollowedState | null
}

export interface FeedGroup {
  key: string
  label: string
  items: FeedItem[]
}

const quoted = (s: string) => `‘${plainText(s).replace(/[.;]+$/, '')}’`
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s)
const because = (why: string) => {
  const w = displayText(why).trim().replace(/^because\s+/i, '').replace(/\.$/, '')
  return w ? ` because ${lowerFirst(w)}` : ''
}
const andList = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
/** A triage decision's options are the engine's words for what to do with a finding. */
const choiceWord = (d: Pick<RecDecision, 'source'>, s: string) => (d.source === 'triage' ? TRIAGE_WORD[s] ?? s : s)

const FIX_WORD: Record<string, string> = { changed: 'Fixed it', fixed: 'Fixed it', deferred: 'Left it for later', drop: 'Dropped it', dropped: 'Dropped it' }

/** "Chose ‘24 hours’ over ‘7 days’ because …", or "Changed ‘7 days’ to ‘24 hours’ because …" when it replaced one. */
export function decisionSentence(d: Pick<RecDecision, 'chosen' | 'options' | 'why' | 'source'>, was?: Pick<RecDecision, 'chosen'> | null): string {
  if (d.chosen === null) return ''
  // The review-fix loop decides what to do about a finding, round by round: "Fixed it", not "Chose ‘changed’ because round 1".
  if (d.source === 'review_fix_loop') return `${FIX_WORD[d.chosen.toLowerCase()] ?? displayText(d.chosen)}${/^round \d+$/i.test(d.why.trim()) ? '' : because(d.why)}`
  const chosen = quoted(choiceWord(d, d.chosen))
  if (was?.chosen && was.chosen !== d.chosen) return `Changed ${quoted(choiceWord(d, was.chosen))} to ${chosen}${because(d.why)}`
  const others = d.options.filter((o) => o !== d.chosen).map((o) => quoted(choiceWord(d, o)))
  return `Chose ${chosen}${others.length ? ` over ${andList(others)}` : ''}${because(d.why)}`
}

/** "Test ‘A second export is refused’ went out of date: the code changed after it ran". */
/** A piece of evidence by name: "Test ‘…’", "The check against the code", "What you saw, ‘…’". A code check's title
 * is the walkthrough part it read, which means nothing here. */
function evidenceName(e: Pick<RecEvidence, 'kind' | 'title' | 'observed'>): string {
  return e.kind === 'scenario' ? `Test ${quoted(e.title)}`
    : e.kind === 'codex' ? 'The check against the code'
    : e.kind === 'observation' ? `What you saw, ${quoted(e.observed || e.title)}`
    : e.kind === 'ci' ? `CI check ${quoted(e.title)}` : `Contract ${quoted(e.title)}`
}

// What changed after each kind of proof that is not a test, for the one line a stale row carries.
const STALE_AFTER: Partial<Record<EvidenceKind, string>> = { codex: 'it was checked', observation: 'you saw it', ci: 'CI ran', contract: 'its contract was checked' }

/**
 * What Prove it can do for a behaviour: rerun its tests. Out-of-date evidence that is not a test (a code check, CI,
 * what you saw) it cannot redo, so the row says once, plainly, what went out of date: "The code changed after it was
 * checked.". Check again, beside it, redoes a code check.
 */
export function provePlan(r: Pick<CardRecord, 'behaviours' | 'evidence'>, b: RecBehaviour): { tests: string[]; stays: RecEvidence[]; line: string | null } {
  const items = evidenceFor(r, b)
  const stays = items.filter((e) => !e.fresh && e.kind !== 'scenario')
  // Tests worth running again: all of them while one is out of date, failing, unsure or missing; none when all hold now.
  const all = scenariosFor(r, b)
  const ran = items.filter((e) => e.kind === 'scenario')
  const current = all.every((t) => ran.some((e) => e.scenario === t)) && ran.every((e) => e.fresh && e.result === 'holds' && !replayBroke(e))
  const tests = stays.length && current ? [] : all
  if (!stays.length) return { tests, stays, line: null }
  const after = [...new Set(stays.map((e) => STALE_AFTER[e.kind] ?? 'it was proven'))]
  const list = after.length === 1 ? after[0] : `${after.slice(0, -1).join(', ')} and ${after[after.length - 1]}`
  return { tests, stays, line: `The code changed after ${list}.` }
}

export function staleSentence(e: Pick<RecEvidence, 'kind' | 'title' | 'observed'>): string {
  const what = e.kind === 'observation' ? `${evidenceName(e)},` : evidenceName(e)
  return `${what} went out of date: the code changed after ${e.kind === 'observation' ? 'you saw it' : e.kind === 'codex' ? 'it' : 'it ran'}`
}

/** The repositories a card is in, by name: each of a card across several, or the one the record keeps it under. */
export function cardRepoNames(c: CardLink | null): string[] {
  if (!c) return []
  if (c.repos?.length) return c.repos.map((r) => r.name)
  return c.repo ? [c.repo] : []
}

/** What changed in the team's thinking, newest first; the filters are the question and the repository. */
export function recordFeed(r: RepoRecord, filter: { question?: Question | null; repo?: string | null; reposOf?: (c: CardLink | null) => string[] } = {}): FeedItem[] {
  const behaviours = new Map(r.behaviours.map((b) => [b.id, b]))
  const decisions = new Map([...r.decisions.flatMap((d) => d.conflictsWith), ...r.decisions].map((d) => [d.id, d]))
  // A facet is named by the criterion it shows.
  const named = (ids: string[]) => standaloneIds(r, ids).map((id) => behaviours.get(id)).filter((b): b is RecBehaviour => Boolean(b))
    .map((b) => ({ id: b.id, name: behaviourName(b), statement: behaviourTitle(b) }))
  const questionOf = (ids: string[]) => standaloneIds(r, ids).map((id) => behaviours.get(id)?.question).find(Boolean) ?? null
  // Replaced: marked so, or named by a later decision's `supersedes`; a conflict with one is settled (the change accepted).
  const replaced = new Set(r.decisions.map((d) => d.supersedes).filter((x): x is string => Boolean(x)))
  const out: FeedItem[] = []
  const pairs = new Set<string>()
  for (const d of r.decisions) {
    if (d.chosen === null || d.superseded_by || replaced.has(d.id)) continue
    const about = [...d.about, ...r.behaviours.filter((b) => b.decisions.includes(d.id)).map((b) => b.id)]
    const base = { id: d.id, at: d.at, sub: displayText(d.title) || null, question: d.question ?? questionOf(about), card: d.card, settles: named(about), who: d.who }
    const open = d.conflicts.filter((id) => !replaced.has(id) && !decisions.get(id)?.superseded_by)
    // Each conflict once, from the side that names it first.
    const fresh = open.filter((id) => !pairs.has([d.id, id].sort().join('\u0000')))
    for (const id of open) pairs.add([d.id, id].sort().join('\u0000'))
    if (fresh.length) {
      const other = decisions.get(fresh[0])
      out.push({ ...base, kind: 'conflict', other: other?.card ?? null,
        text: other?.chosen ? `${quoted(choiceWord(d, d.chosen))} conflicts with ${quoted(choiceWord(other, other.chosen))}${other.card && other.card.task !== d.card?.task ? ` from ${quoted(other.card.title)}` : ''}` : `${quoted(choiceWord(d, d.chosen))} conflicts with another decision` })
      continue
    }
    if (open.length) continue
    const was = d.supersedes ? decisions.get(d.supersedes) : r.decisions.find((o) => o.superseded_by === d.id)
    out.push({ ...base, kind: 'decision', text: decisionSentence(d, was), followed: followedOf(r, d)?.state ?? null })
  }
  for (const b of r.behaviours) {
    for (const l of b.lineage ?? []) {
      if (l.relation === 'continues') continue
      const old = behaviours.get(l.uid)
      const now = quoted(behaviourTitle(b))
      const head = l.relation === 'replaces'
        ? old ? `Replaced ${quoted(behaviourTitle(old))} with ${now}` : `${now} replaced an earlier behaviour`
        : old ? `Changed ${quoted(behaviourTitle(old))} to ${now}` : `${now} changed an earlier behaviour`
      out.push({ kind: 'change', id: b.id, at: l.at ?? b.at, text: `${head}${because(l.why)}`, sub: old?.card && old.card.task !== b.card?.task ? `Was on ${quoted(old.card.title)}` : null,
        question: b.question, card: b.card, settles: named([b.id]), who: null })
    }
  }
  for (const e of r.evidence) {
    if (e.fresh) continue
    // Dated when it went out of date, where flow says; else when it was taken.
    out.push({ kind: 'stale', id: e.id, at: e.staleAt ?? e.at, text: staleSentence(e), sub: null, question: questionOf(e.proves), card: e.card, settles: named(e.proves), who: null })
  }
  // A card whose repository is not known stays: the engine read the record for the one asked for.
  const reposOf = filter.reposOf ?? cardRepoNames
  const inRepo = (c: CardLink | null) => !filter.repo || !reposOf(c).length || reposOf(c).includes(filter.repo)
  const key = (x: FeedItem) => x.at ?? ''
  return out
    .filter((x) => (!filter.question || x.question === filter.question) && inRepo(x.card))
    .sort((a, b) => Number(b.kind === 'conflict') - Number(a.kind === 'conflict') || (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0))
}

/** GET /api/record/recent (docs/shapes-record.md "What changed lately"), read: its entities as a record, and its order. */
export interface RecentFeed {
  record: RepoRecord
  /** The other sides it names in brief (a decision replaced or conflicted with, an earlier behaviour): what the full
   *  record says of them wins. */
  others: RepoRecord
  items: { kind: FeedKind; uid: string; at: string | null; other: string | null }[]
  /** Older items were left out past the limit. */
  more: boolean
}

const FEED_KINDS: FeedKind[] = ['conflict', 'decision', 'change', 'stale']

/** The route's answer; null when it is not one (the feed then derives from the record, as for an older Flow). */
export function toRecent(raw: unknown): RecentFeed | null {
  const o = obj(raw)
  if (!Array.isArray(o.items)) return null
  const cards = cardsOf(o)
  const cardOf = (task: unknown, title?: unknown) => toCard(title ? { task, title } : task, cards)
  const empty = (): RepoRecord => ({ repo: strOrNull(o.repo), behaviours: [], decisions: [], evidence: [], cards: [...cards.values()] })
  const into = { record: empty(), others: empty() }
  const put = (to: keyof typeof into) => (task: string, rec: Partial<Entities>) => {
    const card = cardOf(task) ?? { task, title: task, pr: null, finished: false }
    into[to] = intoRepo(into[to], { behaviours: rec.behaviours ?? [], decisions: rec.decisions ?? [], evidence: rec.evidence ?? [] }, card)
  }
  const add = put('record')
  const brief = put('others')
  const items: RecentFeed['items'] = []
  for (const x of arr(o.items).map(obj)) {
    const kind = x.kind as FeedKind
    const uid = str(x.uid)
    if (!FEED_KINDS.includes(kind) || !uid) continue
    const task = str(x.card) || uid.split('/')[0]
    const e = obj(x.entity)
    const other = obj(x.other)
    const otherUid = strOrNull(other.uid)
    // The other side: a decision (the one it conflicts with, or replaced) or the earlier behaviour.
    if (otherUid && kind !== 'change') {
      const d = toDecision({ ...other, id: otherUid, title: other.question, card: cardOf(other.card, other.card_title) }, cards)
      if (d) brief(str(other.card) || otherUid.split('/')[0], { decisions: [d] })
    }
    if (kind === 'conflict' || kind === 'decision') {
      const d = toDecision({ ...e, id: e.id ?? uid }, cards)
      // A conflict the entity does not list (the engine reads it from conflict_details): it stands.
      if (d && kind === 'conflict' && otherUid && !d.conflicts.includes(otherUid) && !d.conflicts.some((c) => `${task}/${c}` === otherUid)) d.conflicts.push(otherUid)
      // The decision it replaced, which the route names as `other`.
      if (d && kind === 'decision' && otherUid && !d.supersedes) d.supersedes = otherUid
      if (d) add(task, { decisions: [d] })
    } else if (kind === 'stale') {
      const ev = toEvidence({ ...e, id: e.id ?? uid, fresh: false, stale_at: x.stale_at ?? e.stale_at }, cards)
      if (ev) add(task, { evidence: [ev] })
    } else {
      const b = toBehaviour({ ...e, id: e.id ?? uid }, cards)
      if (b && otherUid) {
        const was = toBehaviour({ ...other, id: otherUid, card: cardOf(other.card, other.card_title) }, cards)
        if (was) brief(str(other.card) || otherUid.split('/')[0], { behaviours: [was] })
        const link: LineageLink = { uid: otherUid, relation: RELATIONS.includes(other.relation as Relation) ? (other.relation as Relation) : 'changes', why: str(other.why), at: strOrNull(x.at) }
        b.lineage = [...(b.lineage ?? []).filter((l) => l.uid !== otherUid), link]
      }
      if (b) add(task, { behaviours: [b] })
    }
    items.push({ kind, uid, at: strOrNull(kind === 'stale' ? x.stale_at ?? x.at : x.at), other: otherUid })
  }
  return { ...into, items, more: o.more === true }
}

/**
 * GET /api/record/recent's answer made from a repository's record, as the engine shapes it: for the demo data, and
 * for an engine without the route (main/service.ts falls back to the app's own reading instead).
 */
export function recentOf(r: RepoRecord): unknown {
  const decisions = new Map([...r.decisions.flatMap((d) => d.conflictsWith), ...r.decisions].map((d) => [d.id, d]))
  const behaviours = new Map(r.behaviours.map((b) => [b.id, b]))
  const briefOf = (id: string, status: string) => {
    const d = decisions.get(id)
    return { uid: id, card: d?.card?.task ?? id.split('/')[0], card_title: d?.card?.title ?? null, question: d?.title ?? null, chosen: d?.chosen ?? null,
      why: d?.why ?? '', who: d?.who ?? null, at: d?.at ?? null, status }
  }
  const items = recordFeed(r).map((x) => {
    const base = { kind: x.kind, uid: x.id, card: x.card?.task ?? x.id.split('/')[0], at: x.at, question: x.question, settles: x.settles.map((s) => s.id) }
    if (x.kind === 'stale') {
      const e = r.evidence.find((y) => y.id === x.id)!
      return { ...base, stale_at: e.staleAt ?? null, entity: { ...e, stale_at: e.staleAt ?? null } }
    }
    if (x.kind === 'change') {
      const b = behaviours.get(x.id)!
      const link = (b.lineage ?? []).find((l) => l.relation !== 'continues')
      const was = link ? behaviours.get(link.uid) : undefined
      return { ...base, settles: [x.id, ...(link ? [link.uid] : [])], entity: { ...b, uid: b.id },
        other: link ? { uid: link.uid, card: was?.card?.task ?? link.uid.split('/')[0], card_title: was?.card?.title ?? null, question: was?.question ?? null,
          statement: was?.statement ?? null, before: was?.before ?? null, after: was?.after ?? null, at: was?.at ?? null, relation: link.relation, why: link.why } : undefined }
    }
    const d = decisions.get(x.id)!
    const other = x.kind === 'conflict' ? d.conflicts.find((id) => decisions.has(id)) : d.supersedes
    return { ...base, entity: { ...d, conflictsWith: undefined }, ...(other ? { other: briefOf(other, x.kind === 'conflict' ? 'current' : 'superseded') } : {}) }
  })
  const named = new Set(items.flatMap((i) => [i.card, ...('other' in i && i.other ? [i.other.card] : [])]))
  return { repo: r.repo, cards: r.cards.filter((c) => named.has(c.task)), items, more: false }
}

/**
 * The feed from GET /api/record/recent: its items in its order, each said as recordFeed says it, with the names of what
 * they settle from `base` (the repository's record) where the route gives only ids.
 */
export function recentFeed(base: RepoRecord | null, recent: RecentFeed, filter: Parameters<typeof recordFeed>[1] = {}): FeedItem[] {
  const merged = mergeRecords([recent.others, ...(base ? [base] : []), recent.record])
  const said = new Map(recordFeed(merged, filter).map((x) => [`${x.kind}:${x.id}`, x]))
  const out: FeedItem[] = []
  for (const i of recent.items) {
    // A conflict is said from whichever side names it first.
    const x = said.get(`${i.kind}:${i.uid}`) ?? (i.kind === 'conflict' && i.other ? said.get(`conflict:${i.other}`) : undefined)
    if (x && !out.includes(x)) out.push(i.at ? { ...x, at: i.at } : x)
  }
  return out
}

const DAY = 86_400_000
const startOfDay = (t: Date) => new Date(t.getFullYear(), t.getMonth(), t.getDate())

/**
 * Conflicts to settle first, then by day for the last week ("Today", "Yesterday", "Thursday"), then by week. What has
 * no date (a card in progress the app read from its status) is left out: it cannot say when it changed.
 */
export function feedGroups(items: FeedItem[], now = new Date()): FeedGroup[] {
  const today = startOfDay(now).getTime()
  const groups: FeedGroup[] = []
  const into = (key: string, label: string, x: FeedItem) => {
    const g = groups.find((y) => y.key === key)
    if (g) g.items.push(x)
    else groups.push({ key, label, items: [x] })
  }
  for (const x of items) {
    if (x.kind === 'conflict') {
      into('settle', 'To settle', x)
      continue
    }
    const at = x.at ? new Date(x.at) : null
    if (!at || Number.isNaN(at.getTime())) continue
    const day = startOfDay(at)
    const days = Math.round((today - day.getTime()) / DAY)
    if (days <= 0) into('today', 'Today', x)
    else if (days === 1) into('yesterday', 'Yesterday', x)
    else if (days < 7) into(`day:${day.toISOString()}`, day.toLocaleDateString('en-GB', { weekday: 'long' }), x)
    else {
      const monday = new Date(day.getFullYear(), day.getMonth(), day.getDate() - ((day.getDay() + 6) % 7))
      into(`week:${monday.toISOString()}`, `Week of ${monday.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`, x)
    }
  }
  return groups.sort((a, b) => Number(b.key === 'settle') - Number(a.key === 'settle'))
}

/**
 * What every visible row shares, so no row repeats it: the card, when they all come from one, and
 * the repositories every one names. Nothing with a single row, which has nothing to repeat.
 */
export function feedShared(items: FeedItem[], reposOf: (c: CardLink | null) => string[]): { card: string | null; repos: Set<string> } {
  if (items.length < 2) return { card: null, repos: new Set() }
  const cards = new Set(items.map((x) => x.card?.task ?? ''))
  const card = cards.size === 1 && !cards.has('') ? [...cards][0] : null
  const [first, ...rest] = items.map((x) => reposOf(x.card))
  return { card, repos: new Set(first.filter((r) => rest.every((rs) => rs.includes(r)))) }
}

/** A group's rows, with several from one card gathered under it where the first of them stood; single rows alone. */
export function feedRuns(items: FeedItem[]): { card: CardLink | null; items: FeedItem[] }[] {
  const count = new Map<string, number>()
  for (const x of items) if (x.card) count.set(x.card.task, (count.get(x.card.task) ?? 0) + 1)
  const runs: { card: CardLink | null; items: FeedItem[] }[] = []
  for (const x of items) {
    const many = x.card && (count.get(x.card.task) ?? 0) > 1
    const run = many ? runs.find((r) => r.card?.task === x.card!.task) : null
    if (run) run.items.push(x)
    else runs.push({ card: many ? x.card : null, items: [x] })
  }
  return runs
}

// ------------------------------------------------------------------------------------------------ earlier thinking

/**
 * Earlier thinking where new thinking happens (design.md section 19): on a card while it plans, and in New card, the
 * record's most relevant earlier decisions and behaviours; and a plan question an earlier decision already answers.
 * Both stay silent unless something scores well: a few shared words are not enough, and nothing is shown as filler.
 */

// Words every title has ("Add …", "Make … handle …") say nothing about what it is about.
const GENERIC = new Set(['add', 'make', 'show', 'fix', 'new', 'use', 'let', 'allow', 'support', 'handle', 'update', 'change', 'with', 'from', 'into',
  'that', 'this', 'and', 'not', 'its', 'their', 'should', 'can', 'be', 'as', 'by', 'at', 'or', 'only', 'any', 'all', 'one', 'so', 'than', 'then', 'there',
  'them', 'they', 'our', 'you', 'your', 'has', 'have', 'get', 'gets', 'more', 'less', 'each', 'every', 'when'])

/** The words of a text that say what it is about, stemmed, once each. */
export function contentWords(text: string): string[] {
  const words = text.toLowerCase().split(/[\s/]+/).map((w) => w.replace(/[^\p{L}\p{N}-]/gu, '').replace(/^-+|-+$/g, ''))
  return [...new Set(words.filter((w) => w.length > 2 && !STOP.has(w) && !GENERIC.has(w)).map(stem))]
}

/** Several repositories' records as one (a card across repositories asks each). */
export function mergeRecords(rs: RepoRecord[]): RepoRecord {
  const one = <T extends { id: string }>(xs: T[]) => [...new Map(xs.map((x) => [x.id, x])).values()]
  return {
    repo: rs.length === 1 ? rs[0].repo : null,
    behaviours: one(rs.flatMap((r) => r.behaviours)),
    decisions: one(rs.flatMap((r) => r.decisions)),
    evidence: one(rs.flatMap((r) => r.evidence)),
    cards: [...new Map(rs.flatMap((r) => r.cards).map((c) => [c.task, c])).values()]
  }
}

export interface EarlierItem {
  kind: 'decision' | 'behaviour'
  id: string
  /** One sentence: the decision as chosen over what and why, or the behaviour. */
  text: string
  card: CardLink | null
  at: string | null
  /** The behaviour whose history a click opens (`<card>/<id>`). */
  uid: string
  score: number
}

/** A decision still standing: chosen, and not replaced by a later one. */
function standing(r: RepoRecord): RecDecision[] {
  const replaced = new Set(r.decisions.map((d) => d.supersedes).filter(Boolean))
  return r.decisions.filter((d) => d.chosen !== null && !d.superseded_by && !replaced.has(d.id))
}

/**
 * Up to three earlier decisions and behaviours most about `query` (a card's title and its ticket's), from cards other
 * than `task`. Each must share at least two of the query's words, and at least two in five of them; else nothing.
 * Each has a date (what has none cannot say when it was thought), and the same sentence shows once.
 */
export function earlierThinking(r: RepoRecord, query: string, opts: { task?: string | null; limit?: number } = {}): EarlierItem[] {
  const words = contentWords(query)
  if (words.length < 2) return []
  const need = Math.max(2, Math.ceil(words.length * 0.4))
  const score = (text: string) => {
    const own = contentWords(text).join(' ')
    return words.filter((w) => own.includes(w)).length
  }
  const other = (c: CardLink | null) => !opts.task || c?.task !== opts.task
  const behaviours = new Map(r.behaviours.map((b) => [b.id, b]))
  const decisions = new Map(r.decisions.map((d) => [d.id, d]))
  const out: EarlierItem[] = []
  for (const d of standing(r)) {
    if (!other(d.card) || !d.at) continue
    // A click opens the history of the behaviour it settles; one about none has no history to open.
    const uid = d.about.find((id) => behaviours.has(id)) ?? r.behaviours.find((b) => b.decisions.includes(d.id))?.id
    if (!uid) continue
    const s = score([d.title, d.chosen, d.why, ...d.options].filter(Boolean).join(' '))
    const was = d.supersedes ? decisions.get(d.supersedes) : null
    // A triage decision is about its finding: "Empty state is not translated: Chose ‘Drop’ because …".
    const text = d.source === 'triage' ? `${displayText(d.title)}: ${decisionSentence(d, was)}` : decisionSentence(d, was)
    if (s >= need) out.push({ kind: 'decision', id: d.id, text, card: d.card, at: d.at, uid, score: s })
  }
  for (const b of r.behaviours) {
    if (!other(b.card) || b.status === 'dropped' || !b.at) continue
    const s = score([b.statement, b.before, b.after].filter(Boolean).join(' '))
    if (s >= need) out.push({ kind: 'behaviour', id: b.id, text: behaviourTitle(b), card: b.card, at: b.at, uid: b.id, score: s })
  }
  const at = (x: EarlierItem) => x.at ?? ''
  const seen = new Set<string>()
  return out
    .sort((a, b) => b.score - a.score || Number(a.kind === 'behaviour') - Number(b.kind === 'behaviour') || (at(a) < at(b) ? 1 : at(a) > at(b) ? -1 : 0))
    .filter((x) => !seen.has(x.text) && Boolean(seen.add(x.text)))
    .slice(0, opts.limit ?? 3)
}

export interface DecidedBefore {
  d: RecDecision
  /** The answer to give the plan question: the plan's own option that says the same, else the earlier choice. */
  answer: string
  /** "Decided before on ‘Export invoices as CSV’: Email a link because invoices can be large". */
  line: string
}

/**
 * An earlier decision (another card's, still standing) that answers the plan question `q`: its question says the same
 * thing (most of the words of each, and two of them when both have two). Null when none comes close.
 */
export function decidedBefore(r: RepoRecord, q: { question: string; options?: string[] }, task?: string | null, about?: string): DecidedBefore | null {
  const qw = contentWords(q.question)
  if (!qw.length) return null
  // The same question on an unrelated card is not an answer ("Round?" on a rate-limit card): with `about` (what this
  // card is about), the earlier card's title shares two of its words, or all of a shorter one's.
  const aw = about === undefined ? null : contentWords(about)
  const related = (c: CardLink | null) => {
    if (!aw) return true
    const cw = contentWords(c?.title ?? '')
    return cw.filter((w) => aw.includes(w)).length >= Math.max(1, Math.min(2, aw.length, cw.length))
  }
  let best: { d: RecDecision; dice: number } | null = null
  for (const d of standing(r)) {
    if ((task && d.card?.task === task) || !related(d.card)) continue
    const dw = contentWords(d.title)
    if (!dw.length) continue
    const shared = qw.filter((w) => dw.includes(w)).length
    const dice = (2 * shared) / (qw.length + dw.length)
    if (shared < Math.min(2, qw.length, dw.length) || dice < 0.5) continue
    if (!best || dice > best.dice || (dice === best.dice && (d.at ?? '') > (best.d.at ?? ''))) best = { d, dice }
  }
  if (!best) return null
  const d = best.d
  const cw = contentWords(d.chosen!)
  const option = (q.options ?? []).map((o) => ({ o, n: contentWords(o).filter((w) => cw.includes(w)).length })).sort((a, b) => b.n - a.n)[0]
  const answer = option && option.n > 0 ? option.o : d.chosen!
  const where = d.card ? ` on ‘${d.card.title}’` : ''
  return { d, answer, line: `Decided before${where}: ${displayText(d.chosen!)}${because(d.why)}` }
}

/** What Use this sends: the answer, citing the decision it comes from. */
export function citedAnswer(x: DecidedBefore): string {
  return `${x.answer}, as decided before${x.d.card ? ` on ‘${x.d.card.title}’` : ''}${because(x.d.why)}`
}

// ------------------------------------------------------------------------------------------------ ask about this

export type AskEntity = 'decision' | 'evidence'

/**
 * The suggestion for "I don't get it": Flow says it again in plain words, short and without jargon (what happens, to
 * whom, an example, why it matters, what the fix or the other choice changes). The words are sent as they are; every
 * thread's opening tells Flow how to answer them, and a message typed to the same effect (bin/flow PLAIN_WORDS).
 * On the threads whose subject can be technical: a finding and a decision. A passage's own "What does this mean?" and
 * a piece of evidence's "What exactly does this show?" already ask it.
 */
export const EXPLAIN_SIMPLY = 'Can you explain it simply?'

/** The suggested questions for a thread about a decision or a piece of evidence. */
export const ASK_SUGGESTIONS: Record<AskEntity, string[]> = {
  decision: ['Why this over the alternatives?', 'What would change if we chose differently?', 'Where does the code do this?', EXPLAIN_SIMPLY],
  evidence: ['What exactly does this show?', 'What doesn’t it cover?', 'Is it still current?']
}

/**
 * The thread's key for a decision or piece of evidence: the record's uid, `<card>/<id>` (lib/flowrecord.py). An id
 * from the repository's record already carries its card. Its conversation is `thread:<key>`, kept per entity, so
 * going back to the row reopens it.
 */
export function askKey(task: string, id: string): string {
  return id.includes('/') ? id : `${task}/${id}`
}

export const askSession = (key: string): `thread:${string}` => `thread:${key}`

/** The card an entity's thread lives on: the card part of its uid. */
export const askTask = (key: string): string => key.split('/')[0]

/** What the thread quotes at its top: the decision as asked and chosen, or the evidence as named and seen. */
export function askQuote(kind: AskEntity, e: RecDecision | RecEvidence): { text: string; where: string } {
  if (kind === 'decision') {
    const d = e as RecDecision
    const chosen = d.chosen === null ? `Open${d.recommended ? `; Flow recommends ${displayText(d.recommended)}` : ''}` : displayText(d.chosen)
    return { text: [displayText(d.title), `→ ${chosen}${d.chosen !== null ? because(d.why) : ''}`].join('\n'), where: d.chosen === null ? 'An open decision' : 'A decision' }
  }
  const v = e as RecEvidence
  const name = v.kind === 'observation' ? 'What you saw' : displayText(v.title)
  return { text: [name, displayText(v.observed)].filter(Boolean).join('\n'), where: `Evidence · ${KIND_LABEL[v.kind]}` }
}

/** "1 reply", "3 replies": a thread's turns, each one answered. */
export const repliesLine = (n: number): string => `${n} ${n === 1 ? 'reply' : 'replies'}`

// ------------------------------------------------------------------------------------------------ a highlighted passage

/** Whitespace folded, so the same passage gives the same key however the page wraps it. */
const folded = (s: string) => s.replace(/\s+/g, ' ').trim()

/**
 * The thread of a passage highlighted on a card that is no decision, evidence, finding or behaviour row:
 * `ask:<hash>` of where it is and its words, so highlighting it again reopens the same conversation.
 */
export function passageKey(where: string, text: string): string {
  // cyrb53: a short, stable hash; the engine takes ask:[0-9a-z]{6,24}.
  const str = `${folded(where)}\u0000${folded(text)}`
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return `ask:${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36).padStart(8, '0')}`
}

/** What a passage thread's first message starts with: where the passage is, and the passage quoted. */
export function passagePreface(where: string, text: string): string {
  return `About this passage (${where}):\n\n${text.trim().split('\n').map((l) => '> ' + l).join('\n')}\n\n`
}

/** The passage a thread's first message quotes (the engine keeps it as status `passages`), or null. */
export function passageOf(opened: string): { where: string; text: string } | null {
  const m = /^About this passage \((.*?)\):\n\n((?:> ?.*(?:\n|$))+)/.exec(opened)
  if (!m) return null
  const text = m[2].split('\n').filter((l) => l.startsWith('>')).map((l) => l.replace(/^> ?/, '')).join('\n').trim()
  return text ? { where: m[1], text } : null
}
