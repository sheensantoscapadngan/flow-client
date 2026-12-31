// Review comments (design.md section 21): the review comments on the person's own PR that asked for something, as
// flow home lists them (GET /api/tasks/<task>/address, `flow address` underneath). Flow reads each one ahead and
// checks it against the code: what it asks, whether the reviewer is right and why, a suggested choice, and for a fix
// the change it would make, described only. It never decides, edits or posts by itself: the person chooses Fix it,
// Push back, Answer or Skip, one comment at a time; fixes are made by the card's discussion, which checks its own
// edits; replies go to GitHub only when the person posts them. No Node, no DOM: unit-tested.
import { isReason, reasonLine } from './reasons'
import { privateCount } from './private'

export type AddressAction = 'fix' | 'reply' | 'skip'

export interface ThreadComment {
  author: string
  body: string
  url: string | null
  created: string | null
}

export interface ThreadProposal {
  action: AddressAction | null
  /** What the thread is about, as a behaviour, in a plain line. */
  about: string
  /** For a fix: what will be different afterwards. */
  change: string
  /** The reply as the person would post it (never @-mentioning anyone). */
  reply: string
  /** Claude's read of the thread, with the code it is about. */
  brief: string
  /** An earlier thread asking the same thing: the two are handled as one. */
  sameAs: string | null
  /** Whether the reviewer is right, as Flow read the code; null when it could not tell. */
  right: boolean | null
  /** Why, with the code it rests on (file:line), in a line or two. */
  evidence: string
  /** The person pushed back: their reason, Flow's draft in their words is `reply`, and whether the code bears the
   * reason out (`holds`; `objection` says what in the code says otherwise). */
  pushBack: PushBack | null
}

export interface PushBack {
  reason: string
  holds: boolean
  objection: string | null
}

export interface ReviewThread {
  key: string
  id: string
  url: string
  /** The repository whose PR it is on: null for the card's own, else the linked repository's name (a card across
   * repositories, design.md section 20). */
  repo: string | null
  path: string
  line: number | null
  outdated: boolean
  diffHunk: string
  comments: ThreadComment[]
  proposal: ThreadProposal | null
  /** Why this thread waits on you, in a line (the reply is missing), or null. */
  needsYou: string | null
  /** What the person chose. `status`: a fix decided or applied (made and checked), or a reply that pushed back. */
  decision: { decision: AddressAction; note: string | null; status: 'decided' | 'applied' | 'pushed_back' | null } | null
  /** A fix an earlier Flow made in the code by itself, before Flow stopped deciding alone: it waits on the person to
   * keep it or take it out ("Fix already made"). */
  made: boolean
  reply: string | null
  posted: boolean
  /** The finding you decided on the change that this thread restates (design.md "Answered once"); null for none. */
  decided: ThreadDecided | null
}

/**
 * A finding you decided on the change that a reviewer's thread restates, matched by its spot and its words
 * (lib/flowcarry.py match_threads). `carried`: surely it, the code it saw unchanged; the proposal is then your
 * decision, written by Flow with no draft. `earlier`: only close (or its code changed since), so it waits on you with
 * the decision beside it.
 */
export interface ThreadDecided {
  key: string
  choice: 'fix' | 'drop' | 'note' | 'defer'
  note: string | null
  /** The finding's title as you read it when you decided. */
  read: string
  tier: 'carried' | 'earlier'
  why: 'changed' | 'reworded' | null
  /** For a fix: it is made. */
  made: boolean
}

export interface PushView {
  /** Changed files not committed yet, and commits not pushed (null: the branch has no upstream). */
  files: string[]
  commits: number | null
  /** What only the person can set up before a push: their git identity, gh signed in; each with its command. */
  needs: { problem: string; fix: string }[]
}

/** A reply that went up (Flow's post) or that the person wrote on GitHub themselves, with what the thread was. */
export interface Answered {
  key: string
  url: string | null
  text: string
  by: 'flow' | 'github'
  author: string | null
  /** As a thread's (ReviewThread.repo). */
  repo: string | null
  path: string | null
  line: number | null
  /** The reviewer's comment, its first line. */
  said: string | null
  about: string | null
  decision: AddressAction | null
  status: string | null
  /** How many private details Flow replaced in the reply before posting it (shared/private.ts); `text` is the reply
   * as it went up. */
  private: number
}

/** One PR on the card whose comments are listed: the card's own first, then each linked repository's. */
export interface AddressPr {
  /** The repository's name, as `<repo>:<path>` names its files; null from an engine before PRs were listed. */
  name: string | null
  primary: boolean
  url: string | null
  /** Its last read from GitHub failed: its comments are as read before (plain words), or null. */
  error: string | null
}

export interface AddressView {
  pr: { number: number; url: string } | null
  /** Every PR on the card whose comments are here (one on a card with one repository). */
  prs: AddressPr[]
  threads: ReviewThread[]
  answered: Answered[]
  /** Threads whose reply is drafted and not posted. */
  waiting: string[]
  /** Why those replies cannot be seen to match GitHub yet (not committed, not pushed). */
  problems: string[]
  /** What a post of the replies waits for now, in the engine's line (bin/flow post_wait): a fix not made yet, an edit
   * to the code in progress, a check of the fixes running, or edits owed their check. Never a reason to refuse Post:
   * the click is taken and waits its turn (postNote). */
  held: string | null
  /** The only thing holding the post is edits owed their check, and nothing checks them: Post runs that check first. */
  checkOffer: boolean
  push: PushView | null
  /** Claude is still reading threads that have no proposal yet. */
  preparing: boolean
  /** When the threads were last read from GitHub (ms), null when the engine did not say (before 0.4.3). The engine
   * serves what it saved at once and reads GitHub again in the background, at most once a minute. */
  fetchedAt: number | null
  /** A background read from GitHub is under way. */
  refreshing: boolean
  /** The last background read from GitHub failed: the threads are as of `fetchedAt` (plain words, or null). */
  refreshError: string | null
}

type Raw = Record<string, unknown>
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const list = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter((x): x is Raw => Boolean(x) && typeof x === 'object') : [])
const ACTIONS: AddressAction[] = ['fix', 'reply', 'skip']
const action = (v: unknown): AddressAction | null => (ACTIONS.includes(v as AddressAction) ? (v as AddressAction) : null)

function toPushBack(v: unknown): PushBack | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Raw
  return str(r.reason) ? { reason: str(r.reason), holds: r.holds !== false, objection: str(r.objection) || null } : null
}

function toAnswered(a: Raw): Answered {
  return { key: str(a.key), url: str(a.url) || null, text: str(a.text), by: a.by === 'github' ? 'github' : 'flow',
    author: str(a.author) || null, repo: str(a.repo) || null, path: str(a.path) || null, line: typeof a.line === 'number' ? a.line : null,
    said: str(a.said) || null, about: str(a.about) || null, decision: action(a.decision), status: str(a.status) || null,
    private: privateCount(a.private) }
}

const CHOICES: ThreadDecided['choice'][] = ['fix', 'drop', 'note', 'defer']

function toDecided(v: unknown): ThreadDecided | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Raw
  const choice = CHOICES.includes(r.choice as ThreadDecided['choice']) ? (r.choice as ThreadDecided['choice']) : null
  const tier = r.tier === 'carried' || r.tier === 'earlier' ? r.tier : null
  if (!choice || !tier || !str(r.read)) return null
  return { key: str(r.key), choice, note: str(r.note) || null, read: str(r.read), tier,
    why: r.why === 'changed' || r.why === 'reworded' ? r.why : null, made: r.made === true }
}

const DECIDED_AS: Record<ThreadDecided['choice'], string> = { drop: 'dropped', note: 'noted', defer: 'left for later', fix: 'decided to fix' }

/**
 * What a thread restating a finding you decided says of it, in a line: "You dropped this as “Archived accounts still
 * appear in the export list”." Only close: "Close to “…”, which you dropped. The code there changed since."
 */
export function decidedLine(d: ThreadDecided): string {
  const as = d.choice === 'fix' && d.made ? 'fixed' : DECIDED_AS[d.choice]
  if (d.tier === 'carried') return `You ${as} this as “${d.read}”.`
  return `Close to “${d.read}”, which you ${as}.${d.why === 'changed' ? ' The code there changed since.' : ''}`
}

function toThread(r: Raw): ReviewThread | null {
  const key = str(r.key)
  if (!key) return null
  const p = r.proposal && typeof r.proposal === 'object' ? (r.proposal as Raw) : null
  const d = r.decision && typeof r.decision === 'object' ? (r.decision as Raw) : null
  return {
    key, id: str(r.id) || key.replace(/-\d+$/, ''), url: str(r.url), repo: str(r.repo) || null, path: str(r.path),
    line: typeof r.line === 'number' ? r.line : null, outdated: r.outdated === true, diffHunk: str(r.diff_hunk),
    comments: list(r.comments).map((c) => ({ author: str(c.author) || 'someone', body: str(c.body), url: str(c.url) || null, created: str(c.created) || null })),
    proposal: p ? { action: action(p.action), about: str(p.about), change: str(p.change), reply: str(p.reply), brief: str(p.brief), sameAs: str(p.same_as) || null,
      right: typeof p.right === 'boolean' ? p.right : null, evidence: str(p.evidence), pushBack: toPushBack(p.push_back) } : null,
    needsYou: str(r.needs_you) || null,
    decision: d && action(d.decision) ? { decision: action(d.decision)!, note: str(d.note) || null,
      status: d.status === 'applied' || d.status === 'decided' || d.status === 'pushed_back' ? d.status : null } : null,
    made: r.made === true,
    reply: str(r.reply) || null, posted: r.posted === true, decided: toDecided(r.decided)
  }
}

/** GET /api/tasks/<task>/address as the app shows it. */
export function toAddress(raw: unknown): AddressView {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Raw
  const pr = r.pr && typeof r.pr === 'object' ? (r.pr as Raw) : null
  const push = r.push && typeof r.push === 'object' ? (r.push as Raw) : null
  return {
    pr: pr && typeof pr.number === 'number' ? { number: pr.number, url: str(pr.url) } : null,
    prs: list(r.prs).map((p) => ({ name: str(p.name) || null, primary: p.primary === true, url: str(p.url) || null, error: str(p.error) || null })),
    threads: list(r.threads).map(toThread).filter((t): t is ReviewThread => t !== null),
    answered: list(r.answered).map(toAnswered).filter((a) => a.key),
    waiting: Array.isArray(r.waiting) ? r.waiting.filter((k): k is string => typeof k === 'string') : [],
    problems: Array.isArray(r.problems) ? r.problems.filter((k): k is string => typeof k === 'string') : [],
    held: str(r.held) || null,
    checkOffer: r.check_offer === true,
    push: push ? {
      files: Array.isArray(push.files) ? push.files.filter((f): f is string => typeof f === 'string') : [],
      commits: typeof push.commits === 'number' ? push.commits : null,
      needs: list(push.needs).map((n) => ({ problem: str(n.problem), fix: str(n.fix) })).filter((n) => n.problem)
    } : null,
    preparing: r.preparing === true,
    fetchedAt: typeof r.fetched_at === 'number' ? r.fetched_at * 1000 : null,
    refreshing: r.refreshing === true,
    refreshError: str(r.refresh_error) || null
  }
}

/** One thing to decide: a thread, with the later threads that ask the same thing (`same_as`). */
export interface ThreadGroup {
  lead: ReviewThread
  also: ReviewThread[]
}

export function groupsOf(v: AddressView): ThreadGroup[] {
  const out: ThreadGroup[] = []
  const byLead = new Map<string, ThreadGroup>()
  for (const t of v.threads) {
    const lead = t.proposal?.sameAs ? byLead.get(t.proposal.sameAs) : undefined
    if (lead) lead.also.push(t)
    else {
      const g = { lead: t, also: [] }
      out.push(g)
      byLead.set(t.key, g)
    }
  }
  return out
}

export const threadsOf = (g: ThreadGroup) => [g.lead, ...g.also]
export const decided = (g: ThreadGroup) => threadsOf(g).every((t) => t.decision)

/** A thread decided as a fix or a reply whose reply has no words: nothing would go up for it, so it needs the person
 * (group 2 item 5). */
export const replyMissing = (t: ReviewThread): boolean =>
  Boolean(t.decision && t.decision.decision !== 'skip' && !t.reply?.trim() && !t.posted)

/**
 * "3 comments from lead and sam", or "4 comments in 3 threads from lead, sam and lint-bot" once Claude finds comments
 * asking the same thing. Comments are what the board's tile counts (GitHub's, before anything is grouped); threads are
 * what the person goes through ("1 of 3"), so this line, which sits between the two, says both only when they differ.
 */
export function reviewersLine(v: AddressView): string {
  const who = [...new Set(v.threads.map((t) => t.comments.at(-1)?.author).filter((a): a is string => Boolean(a)))]
  const names = who.length <= 2 ? who.join(' and ') : `${who.slice(0, -1).join(', ')} and ${who.at(-1)}`
  const n = v.threads.length
  const groups = groupsOf(v).length
  return `${n} comment${n === 1 ? '' : 's'}${groups < n ? ` in ${groups} thread${groups === 1 ? '' : 's'}` : ''}${names ? ` from ${names}` : ''}`
}

/**
 * What the comments on the person's own PR need of them (design.md section 21): one reading for the Decisions tab's
 * list and count and the Next panel, so none says a number another does not. A group needs them while it waits on
 * their choice: not chosen yet, a fix an earlier Flow made that they have not kept or taken out, or a reply chosen with
 * no words.
 */
export interface CommentsNeed {
  /** The groups waiting on the person's choice, in order. */
  needs: ThreadGroup[]
  /** The comments in those groups: what the Next panel and the Decisions tab count. */
  comments: number
}

const commentsIn = (gs: ThreadGroup[]) => gs.reduce((n, g) => n + threadsOf(g).length, 0)

export function commentsNeed(v: AddressView | null): CommentsNeed {
  const groups = v ? groupsOf(v) : []
  const needs = groups.filter((g) => !decided(g) || threadsOf(g).some((t) => t.made || replyMissing(t)))
  return { needs, comments: commentsIn(needs) }
}

/** Where a comment is, as the list shows it on its row (design.md section 21, "Review comments"). */
export type CommentState = 'waiting' | 'fix_made' | 'to_fix' | 'fixing' | 'fixed' | 'pushed_back' | 'answered' | 'skipped' | 'answered_github'

export const STATE_WORDS: Record<CommentState, string> = {
  waiting: 'Waiting on you', fix_made: 'Fix already made', to_fix: 'To fix', fixing: 'Fixing', fixed: 'Fixed',
  pushed_back: 'Pushed back', answered: 'Answered', skipped: 'Skipped', answered_github: 'Answered on GitHub'
}

/** A thread's state from what the person chose (`fixing`: its fix is being made now). */
export function commentState(t: ReviewThread, fixing = false): CommentState {
  if (t.made && !t.decision) return 'fix_made'
  const d = t.decision
  if (!d) return 'waiting'
  if (d.decision === 'skip') return 'skipped'
  if (d.decision === 'fix') return d.status === 'applied' ? 'fixed' : fixing ? 'fixing' : 'to_fix'
  return d.status === 'pushed_back' ? 'pushed_back' : 'answered'
}

/** A reply that went up: by the person on GitHub, else as what they chose. */
export function answeredState(a: Answered): CommentState {
  if (a.by === 'github') return 'answered_github'
  if (a.decision === 'fix') return 'fixed'
  return a.status === 'pushed_back' ? 'pushed_back' : 'answered'
}

/** The suggested choice in words, for Flow's read of a comment. */
export const SUGGEST_WORDS: Record<AddressAction, string> = { fix: 'Fix it', reply: 'Answer', skip: 'Skip' }

/** What a reply that pushes back would post, and whether it may go as it is: the code bears the person's reason out,
 * or it does not and the reply waits on the person (they post it anyway, or change it). */
export const pushBackHolds = (p: ThreadProposal | null): boolean => !p?.pushBack || p.pushBack.holds

/** A thread's file as findings name one: `src/format.ts`, or `api:handlers/orders.go` on a linked repository's PR. */
export const fileOf = (t: { repo: string | null; path: string | null }) => (t.repo ? `${t.repo}:${t.path ?? ''}` : t.path ?? '')

/** Where a thread is, as a person reads it: `format.ts:42`, or `api:orders.go:42` on a linked repository's PR (only a
 * card across repositories has one). */
export const whereOf = (t: { repo: string | null; path: string | null; line: number | null }) =>
  t.path ? `${t.repo ? `${t.repo}:` : ''}${t.path.split('/').at(-1) ?? t.path}${t.line ? `:${t.line}` : ''}` : ''

/** A file a push commits, as the confirm sheet names it: `format.ts`, or `api:orders.go` in a linked repository (the
 * engine names those `<repo>:<path>`, PushView.files). */
export const pushFile = (f: string) => f.replace(/^((?:[^/:]+:)?).*\//, '$1')

/** What a decision on a group sends for each of its threads: the reply is each thread's own draft, else the lead's. */
export function decisionsFor(g: ThreadGroup, act: AddressAction, reply?: string): { key: string; action: AddressAction; reply: string }[] {
  return threadsOf(g).map((t) => ({
    key: t.key, action: act,
    reply: act === 'skip' ? '' : (t === g.lead ? reply : null) ?? (t.proposal?.reply || g.lead.proposal?.reply || '')
  }))
}

/** The threads decided as fixes whose fix is not made yet: what "Make the fixes" makes. */
export const fixesToMake = (v: AddressView) => v.threads.filter((t) => t.decision?.decision === 'fix' && t.decision.status !== 'applied')

/** How many fixes those are as the person decided them: threads asking the same thing are one fix. */
export function fixCount(threads: ReviewThread[]): number {
  const keys = new Set(threads.map((t) => t.key))
  return threads.filter((t) => !t.proposal?.sameAs || !keys.has(t.proposal.sameAs)).length
}

/**
 * What "Make the fixes" says to the card's discussion: each reviewer's words and the agreed change, so the
 * discussion makes them together (and checks its own edits, as every fix on the card is checked).
 */
export function fixMessage(threads: ReviewThread[]): string {
  const lines = threads.map((t, i) => {
    const said = (t.comments.at(-1)?.body ?? '').replace(/\s+/g, ' ').trim()
    // The comment by who left it and where, never its GitHub link or id: the discussion may write what it is told on
    // the record, which people read (bin/flow address_who).
    const who = t.comments.find((c) => c.author && c.author !== 'someone')?.author
    return `${i + 1}. ${fileOf(t)}${t.line ? `:${t.line}` : ''}, ${who ? `${who}’s comment` : 'a reviewer’s comment'}. The reviewer said: "${said.slice(0, 600)}". The change: ${t.proposal?.change || t.reply || 'as the reviewer asks'}`
  })
  // A comment on a linked repository's PR is fixed in that repository's own worktree, never the card's.
  const linked = threads.some((t) => t.repo)
    ? '\n\nA file named `<repository>:<path>` is in that linked repository: make its fix in its own worktree.' : ''
  return `Make these fixes for the review comments on my PR${linked ? 's' : ''}, together, then tell me in a few lines what you changed:\n\n${lines.join('\n')}${linked}\n\nChange only what these need; do not commit, push or post anything.`
}

/** The replies "Post n replies and push" sends: exactly the drafts shown, each under its thread. */
export function postList(v: AddressView): { key: string; text: string; thread: ReviewThread }[] {
  return v.waiting.map((k) => v.threads.find((t) => t.key === k)).filter((t): t is ReviewThread => Boolean(t?.reply))
    .map((t) => ({ key: t.key, text: t.reply!, thread: t }))
}

/** What a click on "Post n replies and push" does first or waits for, in a line beside it; null when it posts at once.
 * Never a reason to disable it: the click is taken at once and waits its turn only for what really conflicts with
 * committing and pushing (lib/flowintent.py post.replies), saying so where it was clicked, with Cancel. */
export function postNote(v: AddressView, fixing: number): string | null {
  if (fixing) return `Posts once the ${fixing === 1 ? 'fix is' : `${fixing} fixes are`} made`
  const unmade = fixCount(fixesToMake(v))
  if (unmade) return `Posting makes the ${unmade === 1 ? 'fix' : `${unmade} fixes`} first: ${unmade === 1 ? 'its reply describes it' : 'their replies describe them'}`
  if (v.checkOffer) return 'Your edits haven’t been checked yet: posting checks them first'
  return v.held ? `${v.held}: posting waits for it` : null
}

/** The Build board's word for a card whose PR has reviewers waiting on its author. */
export function reviewersChip(waiting: number, changesRequested: boolean): string | null {
  if (waiting > 0) return `${waiting} comment${waiting === 1 ? '' : 's'} to address`
  return changesRequested ? 'Changes requested' : null
}

/** What the person decided on one thread (POST /api/tasks/<task>/address/threads/<key>). */
export interface AddressDecision {
  action: AddressAction
  reply?: string
  note?: string
  /** A fix is made and checked. */
  applied?: boolean
  /** A reply that disagrees with the reviewer (status pushed_back). */
  push_back?: boolean
}

type Failed = { key: string; error: string } | null

/** What a post did on one PR of the card: each PR's replies go on their own, and what stops one stops no other. */
export interface PostedPr {
  name: string | null
  primary: boolean
  posted: { key: string; url: string | null }[]
  failed: Failed
}

/** POST /api/tasks/<task>/address/post: what was posted, where it stopped, and drafts whose thread moved on; `prs`
 * says it per PR (empty from an engine before a card's PRs were posted to one by one). */
export interface AddressPosted {
  posted: { key: string; url: string | null }[]
  failed: Failed
  stale: string[]
  prs: PostedPr[]
}

const toPostedList = (v: unknown) => list(v).map((p) => ({ key: str(p.key), url: str(p.url) || null })).filter((p) => p.key)
const toFailed = (v: unknown): Failed => {
  const f = v && typeof v === 'object' ? (v as Raw) : null
  if (!f) return null
  // A refusal with a reason code (GitHub would not give the PR's threads) is worded by the app, never the engine.
  const reason = f.reason as { code?: unknown; fields?: Record<string, unknown> } | null | undefined
  const worded = reason && isReason(reason.code) ? reasonLine({ code: reason.code, fields: reason.fields ?? {} }) : ''
  return { key: str(f.key), error: worded || str(f.error) || 'GitHub did not take it.' }
}

export function toPosted(raw: unknown): AddressPosted {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Raw
  return {
    posted: toPostedList(r.posted),
    failed: toFailed(r.failed),
    stale: Array.isArray(r.stale) ? r.stale.filter((k): k is string => typeof k === 'string') : [],
    prs: list(r.prs).map((p) => ({ name: str(p.name) || null, primary: p.primary === true, posted: toPostedList(p.posted), failed: toFailed(p.failed) }))
  }
}

/** Each reply GitHub refused, one per PR it stopped on (the first only, from an engine before `prs`). */
export const postFailures = (v: AddressPosted): NonNullable<Failed>[] => {
  const each = v.prs.map((p) => p.failed).filter((f): f is NonNullable<Failed> => Boolean(f))
  return each.length ? each : v.failed ? [v.failed] : []
}

/** On a post across PRs that stopped on one: what went up anyway, PR by PR ("2 replies on shop’s PR and 1 on api’s PR
 * went up."), so a failure never reads as if nothing was posted; null otherwise. */
export function postedElsewhere(v: AddressPosted): string | null {
  const up = v.prs.filter((p) => p.posted.length && p.name)
  if (!postFailures(v).length || !up.length) return null
  const n = (p: PostedPr, i: number) => `${p.posted.length}${i ? '' : ` ${p.posted.length === 1 ? 'reply' : 'replies'}`}`
  return `${up.map((p, i) => `${n(p, i)} on ${p.name}’s PR`).join(' and ')} went up.`
}

/** "Fix it" for Review comments: what the discussion is told, and no run resumed after (the person pushes with Post).
 * On a finding: `note`, how the person wants it fixed, in their words; kept on the decision, and the fix follows it. */
export interface FixOptions {
  message?: string
  noNext?: boolean
  note?: string
}
