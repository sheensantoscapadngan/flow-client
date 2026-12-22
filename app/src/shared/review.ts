// Review cards: the one adapter from what flow says about a review task (`flow status --json`, design.md section 8
// "as built") to what the app shows, and the review board's logic.
import { displayTitle } from './display'
import { asked } from './intent'
import { active, toWorking, type Working } from './progress'
import { runs } from './running'
import type {
  Draft,
  Finding,
  Followup,
  FollowupPoint,
  Phase,
  PostedComment,
  PrInfo,
  PrRef,
  PrState,
  TaskStatus,
  TriageDecision,
  TriageGroupName
} from './types'

// ------------------------------------------------------------------------------------------------ the PR

const PR_URL = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/

/** Only GitHub pages leave the app from a PR chip or a review link. */
export function isGithubUrl(url: unknown): url is string {
  return typeof url === 'string' && /^https:\/\/github\.com\/[^\s]*$/.test(url)
}

/** The task's PR as a chip shows it, or null when there is none (or it is not a GitHub URL). */
export function prRef(pr: PrInfo | string | null | undefined): PrRef | null {
  const info: PrInfo | null | undefined = typeof pr === 'string' ? { url: pr, title: null } : pr
  if (!info?.url || !isGithubUrl(info.url)) return null
  const number = info.number ?? Number(PR_URL.exec(info.url)?.[3] ?? NaN)
  if (!Number.isFinite(number)) return null
  const state: PrState | null = info.state && ['open', 'draft', 'merged', 'closed'].includes(info.state) ? info.state : null
  const ref: PrRef = { url: info.url, number: Number(number), title: info.title ?? null, state }
  // The details, when flow has them: CI as one state, the review decision, conflicts.
  const ci = (info.checks as { state?: unknown } | undefined)?.state
  if (ci === 'passing' || ci === 'failing' || ci === 'running') ref.ci = ci
  const decision = typeof info.review_decision === 'string' ? info.review_decision.toLowerCase() : null
  if (decision === 'approved' || decision === 'changes_requested' || decision === 'review_required') ref.review = decision
  if (info.conflicts) ref.conflicts = true
  return ref
}

/** A link to the PR's code at file:line, for when flow gives none. Null without enough to build one. */
export function codeLink(pr: PrInfo | null | undefined, file: string | null | undefined, line?: number | null): string | null {
  if (!pr?.url || !file) return null
  const m = PR_URL.exec(pr.url)
  const owner = pr.owner ?? m?.[1]
  const repo = pr.repo ?? m?.[2]
  if (!owner || !repo) return null
  const ref = pr.head_sha || pr.head || `refs/pull/${pr.number ?? m?.[3]}/head`
  return `https://github.com/${owner}/${repo}/blob/${ref}/${file.split('/').map(encodeURIComponent).join('/')}${line ? `#L${line}` : ''}`
}

/** A comment's text with each GitHub code link that lacks its commit (`.../blob//src/app.js#L4`, as an older draft
 * could write it) pointing at the PR's head, so it opens. Flow fills these in itself now (bin/flow fill_blob_links);
 * this mends a comment posted before. */
export function fillBlobLinks(text: string, pr: PrInfo | null | undefined): string {
  if (!text.includes('/blob//')) return text
  const m = pr?.url ? PR_URL.exec(pr.url) : null
  const ref = pr?.head_sha || pr?.head || (m ? `refs/pull/${pr?.number ?? m[3]}/head` : null)
  return ref ? text.replace(/(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/blob)\/\//g, `$1/${ref}/`) : text
}

/** What POST /api/tasks/<t>/comments/post answers: the drafts that went up (by the decision ids each covers), each
 * with the review it went up in. */
export interface CommentsPosted {
  posted: { ids: string[]; url: string | null }[]
}

/** Comment on all clear defects (design.md section 32) posts their comments together, as one review, once Flow has
 * drafted every one: the drafts still to post then (none when they are all up), or null while one is still to draft,
 * or to draft again. `ids`: the decisions' ids (a row's draftId). */
export function togetherReady(v: Pick<ReviewView, 'drafts'>, ids: readonly string[]): Draft[] | null {
  const drafts = ids.map((id) => v.drafts.find((d) => d.ids.includes(id)))
  if (drafts.some((d) => !d || (d.stale && !d.posted))) return null
  return [...new Map(drafts.filter((d): d is Draft => Boolean(d) && !d!.posted).map((d) => [d.n, d])).values()]
}

/** A drafted comment whose own Post can go up now: Flow is not drafting it again, and it is not up yet. Nothing else
 * holds it (design.md section 31): it goes up on the commit its finding was found on, so the author's push, a follow-up
 * round or a review running never does; only another post goes first. One going up at this moment still counts: it
 * stays picked until it is up, and stays picked when it fails. */
export const draftPostable = (d: Pick<Draft, 'posted' | 'stale'>): boolean => !d.stale && !d.posted

/** What a drafted comment says of where it goes up, once the PR moved past the commit it was found on, or that commit
 * is gone (bin/flow draft_anchor): a quiet line, never a reason to hold it. Null while it is on the PR's head. */
export function draftAnchorLine(d: Pick<Draft, 'posted' | 'behind' | 'gone' | 'commit'>, author = 'The author'): string | null {
  if (d.posted) return null
  if (d.gone) return `Can't go up: ${d.gone}.`
  if (d.behind) return `${author} pushed since; this goes up on the commit it was found on${d.commit ? ` (${d.commit.slice(0, 7)})` : ''}, and GitHub marks it outdated if those lines changed.`
  return null
}

/** The picked items still postable, in the order they were picked: an item posted or drafted again leaves the pick. */
export const keepPicked = (picked: readonly string[], postable: ReadonlySet<string>): string[] => picked.filter((k) => postable.has(k))

const several = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const pickedWords = (comments: number, replies: number) =>
  [comments && several(comments, 'comment', 'comments'), replies && several(replies, 'reply', 'replies')].filter(Boolean).join(' and ')

/** The Comments tab's one Post for the items the person picked: "Post 3 comments", "Post 2 comments and 1 reply". */
export const postPickedLabel = (comments: number, replies: number): string => `Post ${pickedWords(comments, replies)}`

/** A drafted comment's pictures (in the task's attachments): the screenshot of the screen it was made on, then the
 * ones the person attached to the findings it raises. */
export const draftPictures = (d: Pick<Draft, 'screenshot' | 'pictures'>): { id: string; name: string }[] =>
  [...(d.screenshot ? [d.screenshot] : []), ...(d.pictures ?? [])]

/** That pictures never go up with a comment, said where the comment is posted from: GitHub's API takes no images, so
 * only the words are posted and the person adds the picture there themselves. `posted`: the comment is up already. */
export function picturesNotPosted(n: number, posted = false): string | null {
  if (!n) return null
  const [these, it] = n === 1 ? ['This picture', 'it'] : ['These pictures', 'them']
  return posted
    ? `${these} ${n === 1 ? 'was' : 'were'} not posted: GitHub takes no images from Flow. Add ${it} to the comment on GitHub yourself.`
    : `${these} ${n === 1 ? 'is' : 'are'} not posted: GitHub takes no images from Flow. Only the words go up; add ${it} on GitHub yourself afterwards.`
}

/** The one confirm before the picked items go up: what goes up, and how. The comments go up together as one review; each
 * reply goes on its own thread. */
export function postPickedAsk(comments: number, replies: number): { title: string; line: string } {
  const what = pickedWords(comments, replies)
  const together = comments > 1 ? 'The comments go up together as one review' : 'The comment goes up as a review'
  const threads = replies > 1 ? 'each reply on its own thread' : 'the reply on its thread'
  if (!replies) return comments > 1
    ? { title: `Post ${what} to the PR as one review?`, line: 'They go up together, each where it was drafted.' }
    : { title: `Post ${what} to the PR?`, line: 'It goes up as a review of its own.' }
  if (!comments) return { title: `Post ${what} to the PR?`, line: replies > 1 ? 'Each goes on its own thread.' : 'It goes on its thread.' }
  return { title: `Post ${what} to the PR?`, line: `${together}, and ${threads}.` }
}

export function toCommentsPosted(raw: unknown): CommentsPosted {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const list = Array.isArray(r.posted) ? r.posted.filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object') : []
  return {
    posted: list.filter((p) => Array.isArray(p.ids)).map((p) => ({
      ids: (p.ids as unknown[]).filter((i): i is string => typeof i === 'string'),
      url: typeof p.url === 'string' && isGithubUrl(p.url) ? p.url : null
    }))
  }
}

// ------------------------------------------------------------------------------------------------ board

// flow's order: the reviews run, you read the walkthrough, triage, then the comments go up and the author answers.
export const REVIEW_PHASES = ['reviewing', 'ready_to_read', 'triage', 'comments', 'waiting_on_author', 'round'] as const
export type ReviewPhase = (typeof REVIEW_PHASES)[number]

// A review's column and its page's step: shared/stages.ts (reviewStage).

export const REVIEW_PHASE_LABEL: Record<ReviewPhase, string> = {
  reviewing: 'Reviewing',
  ready_to_read: 'Ready to read',
  triage: 'Findings',
  comments: 'Comments',
  waiting_on_author: 'Waiting on author',
  round: 'New round'
}

export function isReviewPhase(p: unknown): p is ReviewPhase {
  return typeof p === 'string' && (REVIEW_PHASES as readonly string[]).includes(p)
}

/** A review's column. A stop (needs_you) stays where the review is, highlighted, as on the build board. */
export function reviewColumnOf(phase: Phase | undefined, view?: ReviewView): ReviewPhase {
  if (view) return view.stage
  return isReviewPhase(phase) ? phase : 'triage'
}

// ------------------------------------------------------------------------------------------------ the view

export interface ReviewView {
  phase: Phase
  stage: ReviewPhase // where the review is, even during a stop
  running: boolean
  pr: PrInfo | null
  findings: Map<string, Finding>
  /** What a newer, confirmed review no longer finds: off the open list, each with why (`resolved`). */
  resolved: (Finding & { resolved: string })[]
  groups: Record<TriageGroupName, string[]>
  byLikelihood: { likelihood: string; keys: string[] }[] | null
  /** `notes`: the engine keeps the person's own note on a decision (Add a note); false with an older one. */
  triage: { started: boolean; complete: boolean; notes?: boolean }
  decisions: Map<string, TriageDecision> // by finding key
  drafts: Draft[]
  posted: PostedComment[]
  toDraft: string[]
  followup: Followup
  pages: { name: string; href: string }[]
  rounds: number
}

const GROUPS: TriageGroupName[] = ['judgment', 'defect', 'cleanup', 'unsure']

/** flow's finding, with the confirmation's reach and impact under the names the app shows. */
function normalize(f: Finding): Finding {
  return {
    ...f,
    likelihood: f.likelihood ?? (f.confirmation_reach as Finding['likelihood']) ?? null,
    likelihood_why: f.likelihood_why ?? f.confirmation_reach_why,
    impact: f.impact ?? f.confirmation_impact ?? null,
    impact_why: f.impact_why ?? f.confirmation_impact_why,
    evidence: f.evidence ?? f.confirmation_evidence
  }
}

/**
 * Where the review is. flow's phase, except that flow reads stale review stages as "reviewing" even when nothing
 * runs: after the author pushes and after each follow-up round the PR's head has moved past what the reviews saw.
 * Then the review is waiting on the author, or due a follow-up round.
 */
function stageOf(s: TaskStatus, v: Omit<ReviewView, 'stage' | 'phase'>): ReviewPhase {
  const posted = v.posted.length > 0 || v.drafts.some((d) => d.posted)
  // Once your review is up: an older engine reads a follow-up round's stale reports as reviewing, and says it waits on
  // the author when a finding came after you posted. A review asked for and still starting is reviewing (asked).
  if (posted && ((s.phase === 'reviewing' && !v.running && !asked(s).length) || s.phase === 'waiting_on_author')) return afterPosted(v)
  if (isReviewPhase(s.phase)) return s.phase
  // A test run (Show it working, Prove it) is the person's own ask on the Evidence list: the review stays where it was.
  if (runs(s).some((r) => r.command !== 'test')) return 'reviewing'
  if (v.followup.author_pushed) return 'round'
  if (!v.triage.started) return 'ready_to_read'
  if (!v.triage.complete) return 'triage'
  if (v.drafts.some((d) => !d.posted) || v.toDraft.length) return 'comments'
  return posted ? afterPosted(v) : 'ready_to_read'
}

/** Where a review is once your comments are up (design.md section 31), as bin/flow review_phase says it: the author's
 * turn only once nothing waits on you. Their new commits to read; your replies after a round; anything new to decide
 * (a case you added that fails after you posted, a round's own findings); the comments that raised. */
function afterPosted(v: Omit<ReviewView, 'stage' | 'phase'>): ReviewPhase {
  if (v.followup.author_pushed || repliesDue(v)) return 'round'
  if (newToDecide(v).length) return 'triage'
  // A draft left unposted once the engine says it waits on the author is one held back from the post, not a later
  // batch: a later batch is in the engine's own phase (comments, or round after a follow-up round).
  if (v.toDraft.length) return v.followup.rounds.length ? 'round' : 'comments'
  if (v.followup.rounds.length && v.drafts.some((d) => !d.posted)) return 'round'
  return 'waiting_on_author'
}

/** The latest round's drafted replies not posted yet. */
export function repliesDue(v: Pick<ReviewView, 'followup'>): boolean {
  const latest = v.followup.rounds.length
  return latest > 0 && v.followup.points.some((p) => {
    const h = p.history.at(-1)
    return h && h.round === latest && h.reply && !(p.replied ?? []).some((x) => x.round === latest + 1)
  })
}

/** What is new to decide: findings no decision covers (none restating an earlier one), and the latest follow-up
 * round's own findings not decided yet. Keys, as the Findings tab's rows have them. */
export function newToDecide(v: Pick<ReviewView, 'findings' | 'groups' | 'decisions' | 'followup'>): string[] {
  const own = GROUPS.flatMap((g) => v.groups[g]).filter((k) => !v.decisions.has(k) && !v.findings.get(k)?.same_as)
  const latest = v.followup.rounds.length
  // `decision` null: the engine says it is not decided; absent (an older engine), it is not counted.
  const later = (v.followup.findings ?? []).filter((f) => f.round === latest && f.decision === null && !f.raised && !f.same_as).map((f) => f.key)
  return [...own, ...later]
}

export function reviewView(s: TaskStatus): ReviewView {
  const findings = new Map<string, Finding>()
  for (const f of s.findings?.open ?? []) findings.set(f.key, normalize(f))
  const groups = { judgment: [], defect: [], cleanup: [], unsure: [] } as Record<TriageGroupName, string[]>
  let byLikelihood: ReviewView['byLikelihood'] = null
  for (const g of s.triage?.groups ?? []) {
    if (!GROUPS.includes(g.name)) continue
    groups[g.name] = [...g.keys]
    if (g.name === 'defect' && g.by_likelihood) byLikelihood = g.by_likelihood
  }
  const decisions = new Map<string, TriageDecision>()
  for (const d of s.triage?.decisions ?? []) decisions.set(d.key ?? d.id, d) // newest wins
  const followup: Followup = {
    rounds: s.followup?.rounds ?? [],
    points: s.followup?.points ?? [],
    author_pushed: Boolean(s.followup?.author_pushed),
    since: s.followup?.since ?? null,
    findings: s.followup?.findings ?? [],
    auto: s.followup?.auto ?? null
  }
  const base = {
    running: runs(s).length > 0,
    // The author as a login, whether flow gives a login or (with the PR's details) a person.
    pr: s.pr ? { ...s.pr, author: typeof s.pr.author === 'string' ? s.pr.author : ((s.pr.author as { login?: string } | null)?.login ?? null) } : null,
    findings,
    resolved: (s.findings?.resolved ?? []).filter((f) => f && typeof f.resolved === 'string'),
    groups,
    byLikelihood,
    triage: { started: Boolean(s.triage?.started), complete: Boolean(s.triage?.complete), notes: Boolean(s.triage?.notes) },
    decisions,
    drafts: s.comments?.drafts ?? [],
    posted: s.comments?.posted ?? [],
    toDraft: s.comments?.to_draft ?? [],
    followup,
    pages: s.pages ?? [],
    rounds: followup.rounds.length
  }
  const stage = stageOf(s, base)
  return { ...base, phase: s.phase ?? stage, stage }
}

/** Whether Flow checks the author's new commits by itself, and has not yet (lib/flowautoreview.py, `followup.auto`):
 * the round is then not the person's to start, though they still can. When it runs, the card's run says so. */
export function autoReviewSoon(f: Pick<Followup, 'auto'>): boolean {
  const a = f.auto && typeof f.auto === 'object' ? (f.auto as { state?: unknown }) : null
  return Boolean(a && ['waiting', 'held', 'due'].includes(String(a.state)))
}

/** After a follow-up round: Claude's replies on your threads not posted yet, or a new comment (a raised finding) not
 * posted. What keeps the round your turn once the author's push is read. */
export function roundWaiting(v: Pick<ReviewView, 'followup' | 'drafts' | 'toDraft'>): boolean {
  if (!v.followup.rounds.length) return false
  return repliesDue(v) || v.drafts.some((d) => !d.posted) || v.toDraft.length > 0
}

// ------------------------------------------------------------------------------------------------ strip and action

export interface ReviewStep {
  id: ReviewPhase
  label: string
  status: 'pending' | 'running' | 'done'
  detail: string
}

export function reviewStrip(v: ReviewView): ReviewStep[] {
  const at = REVIEW_PHASES.indexOf(v.stage)
  const { findings: total, left } = triageLeft(v)
  const unposted = v.drafts.filter((d) => !d.posted).length
  const posted = v.posted.length || v.drafts.filter((d) => d.posted).length
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  const steps: [ReviewPhase, string, string][] = [
    ['reviewing', 'Review', v.running ? '' : at === 0 && total ? 'out of date' : total ? plural(total, 'finding') : ''],
    ['ready_to_read', 'Read', ''],
    // What is left, the review's one count of it.
    ['triage', 'Findings', left ? `${left} to decide` : ''],
    ['comments', 'Comments', posted ? `${posted} posted` : unposted ? plural(unposted, 'draft') : ''],
    ['waiting_on_author', 'Waiting', ''],
    ['round', `Round ${v.stage === 'round' ? v.rounds + 1 : v.rounds}`, '']
  ]
  return steps
    // Round N shows only once there is one.
    .filter(([id]) => id !== 'round' || v.rounds > 0 || v.stage === 'round')
    .map(([id, label, detail]) => {
      const i = REVIEW_PHASES.indexOf(id)
      return { id, label, detail: i <= at ? detail : '', status: i < at ? 'done' : i === at ? 'running' : 'pending' }
    })
}

/** The step the review is on, in words for the strip ("Triage · 1 to decide"). */
export function reviewStripDetail(steps: ReviewStep[]): string {
  const now = steps.find((x) => x.status === 'running')
  return now ? [now.label, now.detail].filter(Boolean).join(' · ') : ''
}

/**
 * The review card's one top-bar action: the action itself. None in triage (each list has its own) and
 * while waiting on the author (the badge says so); while flow reviews, `reviewSecondary` offers Stop.
 */
export type ReviewPrimary =
  | { kind: 'tab'; label: string; tab: ReviewTab }
  // `post`: Try again on a post of every draft that stopped (an older Flow's); the Next panel never posts.
  | { kind: 'action'; label: string; action: 'draft' | 'post' | 'followup' | 'stop' | 'review'; tone?: 'quiet' }
  | { kind: 'link'; label: string; url: string }
  | { kind: 'wait'; label: string }

/** `triage` is the Decisions tab (design.md section 19: deciding on findings is deciding), `followup` (the
 * Conversation tab until 2026-12-18) is part of Comments, and `evidence` and `pr` (the Evidence and Pull request tabs
 * until 2026-12-18) are Behaviour's (`read`); all kept as aliases for a stored tab or an old link. */
export type ReviewTab = 'pr' | 'triage' | 'read' | 'comments' | 'followup' | 'decisions' | 'evidence' | 'built' | 'code' | 'conversation'

/** Where a tab that moved is now, for a stored tab, a Next panel note or any other link that still names it. */
const REVIEW_TAB_NOW: Partial<Record<ReviewTab, ReviewTab>> = { triage: 'decisions', followup: 'comments', evidence: 'read', pr: 'read' }
export const reviewTabNow = (t: ReviewTab): ReviewTab => REVIEW_TAB_NOW[t] ?? t

/**
 * What is left to draft once triage is applied: the findings raised with no draft yet, and the drafts whose decision
 * changed or went since they were written, or whose finding the person said more about in its thread. Claude drafts
 * these by itself (ReviewCard), and only these.
 */
export function draftsDue(v: ReviewView): { ids: string[]; stale: number[] } {
  return { ids: v.toDraft, stale: v.drafts.filter((d) => d.stale && !d.posted).map((d) => d.n) }
}

/** One key per set of drafts due, so drafting starts once for it (a failed attempt waits for Draft again). A draft
 * that goes stale again later (another turn in its thread) has a new `stale_key`, so it is drafted again by itself. */
export function draftsDueKey(v: ReviewView): string {
  const due = draftsDue(v)
  const key = (n: number) => {
    const k = v.drafts.find((d) => d.n === n)?.stale_key
    return k ? `#${n}:${k}` : `#${n}`
  }
  return due.ids.length || due.stale.length ? [...due.ids, ...due.stale.map(key)].join(' ') : ''
}

/** Why the drafts due again are due: their decisions changed, their findings were talked about since, or both. */
export function redraftWhy(v: ReviewView): 'decision' | 'conversation' | 'both' {
  const why = new Set(v.drafts.filter((d) => d.stale && !d.posted).map((d) => d.stale_reason ?? 'decision'))
  return why.size > 1 ? 'both' : why.has('conversation') ? 'conversation' : 'decision'
}

/** The progress of drafting the comments, running or how it last ended: the engine's own line for it (`drafting`),
 * or the card's `working` when that is the drafting (an older engine, the demo). */
export function draftWork(s: TaskStatus): Working | null {
  const own = toWorking(s.drafting)
  if (own && isDrafting(own)) return own
  const w = toWorking(s.working)
  return w && isDrafting(w) ? w : null
}

/** Whether a progress is the comments being drafted: `flow comments --draft-only`, or `flow comments` at its first
 * step (writing them, before it posts them). The engine's `drafting` also carries other work that runs beside a test
 * pass (posting the comments, Open the PR now, posting replies): that is not drafting. */
const isDrafting = (w: Working) => w.command === 'draft-comments' || (w.command === 'comments' && w.step === 1 && w.of > 1)

/** Work the engine reports beside the card's own progress (`drafting`, while a test pass holds `working`) that is not
 * the comments being drafted: posting them, Open the PR now, posting replies. The Next panel shows it as its own
 * progress line when the card's own has none to show. Null otherwise. */
export function besideWork(s: TaskStatus): Working | null {
  const w = toWorking(s.drafting)
  return w && active(w) && !isDrafting(w) ? w : null
}

/** The request that drafts the comments (ReviewCard starts it by itself; Draft again is the same request). */
const DRAFT = 'start.draft-comments'

/** Whether `flow comments` is under way on the card, from the moment the drafting is asked for to its end: the
 * request on its way (shared/intent.ts asked: the click's own entry, the owner's place while it starts, or saved behind
 * another `flow comments`), the request as the owner keeps it while it runs, or the command holding its lock (an
 * engine without an owner, the demo). Read from those signals alone, so the moment between asking and the command
 * taking its lock is never read as nothing running. */
function commentsGoing(s: TaskStatus): boolean {
  return runs(s).some((r) => r.command === 'comments') || asked(s).some((a) => a.command === 'comments')
    || (s.intents ?? []).some((i) => i.kind === DRAFT && ['starting', 'running'].includes(i.state))
}

/** Whether Claude is drafting the comments now (`flow comments --draft-only`), as against posting them: from the
 * moment it is asked for until the drafts are in. The one reading of it for the whole card: the Next panel, the
 * Comments tab and Draft again (which is offered only when drafts are due and this is false). */
export function drafting(s: TaskStatus, v: ReviewView): boolean {
  if (!commentsGoing(s)) return false
  return active(draftWork(s)) || Boolean(draftsDueKey(v))
}

/** Draft again: drafts are due and no drafting is under way, so the last one ended without them (it stopped or failed,
 * or its request did). Flow drafts by itself once they are due (ReviewCard), so this is never offered while it does. */
function draftAgain(s: TaskStatus, v: ReviewView): ReviewPrimary | null {
  return draftsDueKey(v) && !drafting(s, v) ? { kind: 'action', label: 'Draft again', action: 'draft' } : null
}

/**
 * Whether the comments can be drafted or posted now. They are text only, so they go beside a test pass, a review or a
 * follow-up round, or anything else running on the card (each `flow comments` holds a lock of its own, and each
 * comment goes up on the commit its finding was found on): they wait only for another `flow comments`.
 */
export function commentsFree(s: TaskStatus): boolean {
  return !runs(s).some((r) => r.command === 'comments')
}

/** The one thing next on a review. It never posts: each comment and reply goes up from its own Post on Comments
 * (design.md section 31), so after the findings it leads to what is left to look at there. */
/** The full rerun's label: the card asks first (owes.ts reviewAgainSays). */
export const REVIEW_AGAIN = 'Review again'

export function reviewPrimary(s: TaskStatus, v: ReviewView): ReviewPrimary {
  const none: ReviewPrimary = { kind: 'wait', label: '' }
  if (v.running) {
    // A test pass, a review or a round running: the comments are still drafted and go up (commentsFree), so drafts that
    // did not finish are offered again beside it; only Flow's own next steps wait.
    if (!commentsFree(s)) return none
    const again = draftAgain(s, v)
    if (again) return again
    if (runs(s)[0]?.command === 'followup') return { kind: 'wait', label: 'Review what changed' }
    return v.stage === 'comments' ? commentsPrimary(s, v) : none
  }
  switch (v.stage) {
    case 'reviewing':
      return { kind: 'action', label: REVIEW_AGAIN, action: 'review' }
    case 'ready_to_read':
      return v.triage.complete ? none : { kind: 'tab', label: 'Go through findings', tab: 'decisions' }
    case 'triage':
      return none
    case 'comments':
      return commentsPrimary(s, v)
    case 'waiting_on_author':
      return none
    case 'round':
      // Drafts that did not finish come first, pushed or not. The author pushed: the next round reads only what changed
      // (your comments still go up beside it, on Comments). Otherwise the round is read and your replies wait.
      return draftAgain(s, v) ?? (v.followup.author_pushed ? { kind: 'action', label: 'Review what changed', action: 'followup' }
        : { kind: 'tab', label: 'Read them', tab: 'comments' })
  }
}

/** Draft again when the drafts did not finish; nothing while Flow drafts them; else the drafted comments still to
 * post, on Comments. */
function commentsPrimary(s: TaskStatus, v: ReviewView): ReviewPrimary {
  if (draftsDueKey(v)) return draftAgain(s, v) ?? { kind: 'wait', label: '' }
  const n = v.drafts.filter((d) => !d.posted).length
  return n ? { kind: 'tab', label: n === 1 ? 'Read it' : 'Read them', tab: 'comments' } : { kind: 'wait', label: '' }
}

/** Stop, beside the primary while flow reviews (an outline button that asks first). */
export function reviewSecondary(s: TaskStatus, v: ReviewView): { label: string; confirm: string } | null {
  if (!v.running || runs(s)[0]?.command === 'followup') return null
  return { label: 'Stop', confirm: 'Stop the review? What it found so far is kept.' }
}

export function defaultReviewTab(v: ReviewView): ReviewTab {
  switch (v.stage) {
    case 'reviewing':
      return v.followup.points.length && !v.running ? 'comments' : 'read'
    case 'ready_to_read':
      return 'read'
    case 'triage':
      return 'decisions'
    default:
      // Comments: what is left to post, and once something is posted, its threads with the author.
      return 'comments'
  }
}

export function reviewProgress(v: ReviewView): number {
  return REVIEW_PHASES.indexOf(v.stage) / (REVIEW_PHASES.length - 1)
}

// ------------------------------------------------------------------------------------------------ findings

export function allKeys(v: ReviewView): string[] {
  return GROUPS.flatMap((g) => v.groups[g])
}

/** Decided, being discussed (a thread with messages and no decision yet) and not opened. */
export function triageCounts(v: ReviewView, discussing: ReadonlySet<string> = new Set()) {
  const keys = allKeys(v)
  const decided = keys.filter((k) => v.decisions.has(k)).length
  const inThread = keys.filter((k) => !v.decisions.has(k) && discussing.has(k)).length
  return { total: keys.length, decided, discussing: inThread, notOpened: keys.length - decided - inThread }
}

/**
 * flow's own count of a review's findings, and of those not decided yet: each is decided on its own, nothing by
 * default. The Findings tab counts one row per problem (shared/findings.ts), which is what the page says once it has
 * it; this is the count before that, and the strip's.
 */
export function triageLeft(v: ReviewView): { findings: number; left: number } {
  const keys = allKeys(v)
  return { findings: keys.length, left: keys.filter((k) => !v.decisions.has(k)).length }
}

export const LIKELIHOOD_LABEL: Record<string, string> = {
  everyday: 'Likely',
  realistic: 'Uncommon',
  contrived: 'Unlikely',
  unknown: 'Not judged'
}

// ------------------------------------------------------------------------------------------------ follow-up

export function pointCounts(points: FollowupPoint[]) {
  const counts: Record<string, number> = {}
  for (const p of points) counts[p.status] = (counts[p.status] ?? 0) + 1
  return counts
}

/**
 * What a draft is about, as its row leads with it: the titles of the findings it raises, never their keys. A draft can
 * name the review's own findings, a follow-up round's, or a point it was raised from (a round's finding raised, or one
 * of the person's own), which says it through its finding or, with none, in its own words.
 */
export function draftAbout(s: Pick<TaskStatus, 'discuss'>, v: Pick<ReviewView, 'findings' | 'followup'>, ids: string[]): string {
  const finding = (id: string) => [...v.findings.values()].find((f) => f.id === id || f.key === id)?.title
    ?? (v.followup.findings ?? []).find((f) => f.id === id || f.key === id)?.title
  const titled = (id: string): string | undefined => {
    const own = finding(id)
    if (own) return own
    const p = (s.discuss?.points ?? []).find((x) => x.id === id)
    return (p?.finding && finding(p.finding)) || p?.summary || undefined
  }
  return ids.map((id) => displayTitle(titled(id))).filter(Boolean).join('; ')
}
