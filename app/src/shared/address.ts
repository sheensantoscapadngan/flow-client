// Reviewers said (design.md section 21): the review comments on the person's own PR, as flow home lists them (GET
// /api/tasks/<task>/address, `flow address` underneath), each with Claude's proposal ready to accept: fix it, reply,
// or skip. Claude drafts; the person confirms. Fixes are made by the card's discussion, which checks its own edits;
// replies go to GitHub only from "Post n replies and push". No Node, no DOM: unit-tested.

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
}

export interface ReviewThread {
  key: string
  id: string
  url: string
  path: string
  line: number | null
  outdated: boolean
  diffHunk: string
  comments: ThreadComment[]
  proposal: ThreadProposal | null
  /** Why this undecided thread waits on you, in a line; null when Flow may settle it alone. */
  needsYou: string | null
  /** `by` is "flow" when Flow decided it alone (`flow address --auto`); you can take that back before posting. */
  decision: { decision: AddressAction; note: string | null; status: 'decided' | 'applied' | null; by: 'flow' | null } | null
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

/** Flow's latest round of handling the comments alone. `status`: reading, fixing or checking while it runs; then done,
 * waiting (for your own uncommitted edits), failed, or stopped. */
export interface AutoRound {
  status: 'reading' | 'fixing' | 'checking' | 'done' | 'waiting' | 'failed' | 'stopped'
  running: boolean
  reason: string | null
}

export interface AddressView {
  pr: { number: number; url: string } | null
  threads: ReviewThread[]
  answered: { key: string; url: string | null; text: string }[]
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
  /** Flow's latest round of handling them alone; null before the first. */
  auto: AutoRound | null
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
const AUTO_STATUSES: AutoRound['status'][] = ['reading', 'fixing', 'checking', 'done', 'waiting', 'failed', 'stopped']

function toAuto(v: unknown): AutoRound | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Raw
  const status = AUTO_STATUSES.includes(r.status as AutoRound['status']) ? (r.status as AutoRound['status']) : null
  return status ? { status, running: r.running === true, reason: str(r.reason) || null } : null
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
    key, id: str(r.id) || key.replace(/-\d+$/, ''), url: str(r.url), path: str(r.path),
    line: typeof r.line === 'number' ? r.line : null, outdated: r.outdated === true, diffHunk: str(r.diff_hunk),
    comments: list(r.comments).map((c) => ({ author: str(c.author) || 'someone', body: str(c.body), url: str(c.url) || null, created: str(c.created) || null })),
    proposal: p ? { action: action(p.action), about: str(p.about), change: str(p.change), reply: str(p.reply), brief: str(p.brief), sameAs: str(p.same_as) || null } : null,
    needsYou: str(r.needs_you) || null,
    decision: d && action(d.decision) ? { decision: action(d.decision)!, note: str(d.note) || null, status: d.status === 'applied' ? 'applied' : d.status === 'decided' ? 'decided' : null,
      by: d.by === 'flow' ? 'flow' : null } : null,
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
    threads: list(r.threads).map(toThread).filter((t): t is ReviewThread => t !== null),
    answered: list(r.answered).map((a) => ({ key: str(a.key), url: str(a.url) || null, text: str(a.text) })).filter((a) => a.key),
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
    auto: toAuto(r.auto),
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

const AUTO_STEP: Partial<Record<AutoRound['status'], string>> = {
  reading: 'Flow is reading the comments', fixing: 'Flow is making the fixes', checking: 'Flow is checking the fixes'
}

/** The groups Flow decided alone, which you can take back before posting. */
export const handledByFlow = (v: AddressView) => groupsOf(v).filter((g) => decided(g) && g.lead.decision?.by === 'flow')

/** The section's line while Flow handles the comments alone: its step; null when no round runs. */
export function autoLine(v: AddressView): string | null {
  const a = v.auto
  return a?.running ? AUTO_STEP[a.status] ?? 'Flow is handling the comments' : null
}

/**
 * What the comments on the person's own PR need of them (design.md section 21): one reading for the Decisions tab's
 * section and count and the Next panel, so none says a number another does not. A group needs them while it waits on
 * their decision (while Flow's round runs, only one it already left to them). The section shows only while something
 * needs them: a comment to decide, or a batch they decided themselves with a fix to make or a reply to post. What Flow
 * settled alone is a closed line under it, or, when nothing needs them, one quiet line in the Next panel.
 */
export interface CommentsNeed {
  /** The groups waiting on the person's decision, in order. */
  needs: ThreadGroup[]
  /** The comments in those groups: what the Next panel and the Decisions tab count. */
  comments: number
  /** The groups Flow settled alone, which can be taken back before posting. */
  handled: ThreadGroup[]
  /** The comments in those groups: "Flow handled 6 comments on the PR". */
  handledComments: number
  /** The section shows on the Decisions tab. */
  section: boolean
}

const commentsIn = (gs: ThreadGroup[]) => gs.reduce((n, g) => n + threadsOf(g).length, 0)

export function commentsNeed(v: AddressView | null): CommentsNeed {
  const groups = v ? groupsOf(v) : []
  const running = v?.auto?.running ?? false
  // A group decided with a reply that has no words still needs them: nothing would go up for it (replyMissing).
  const waits = (g: ThreadGroup) => !decided(g) || threadsOf(g).some(replyMissing)
  const needs = groups.filter((g) => running ? !decided(g) && Boolean(g.lead.needsYou) : waits(g))
  // What Flow settled alone stays listed there, a reply missing in it shown in its row (it needs the person meanwhile).
  const handled = v ? handledByFlow(v) : []
  const yours = (t: ReviewThread) => t.decision?.by !== 'flow'
  const ownBatch = v ? fixesToMake(v).some(yours) || postList(v).some((p) => yours(p.thread)) : false
  return { needs, comments: commentsIn(needs), handled, handledComments: commentsIn(handled), section: needs.length > 0 || ownBatch }
}

/** The quiet line in the Next panel when no comment needs the person and Flow settled some alone. */
export const handledLine = (n: number) => `Flow handled ${n} comment${n === 1 ? '' : 's'} on the PR`

/** Where a thread is, as a person reads it: `format.ts:42`. */
export const whereOf = (t: ReviewThread) => `${t.path.split('/').at(-1) ?? t.path}${t.line ? `:${t.line}` : ''}`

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
    return `${i + 1}. ${t.path}${t.line ? `:${t.line}` : ''}, ${who ? `${who}’s comment` : 'a reviewer’s comment'}. The reviewer said: "${said.slice(0, 600)}". The change: ${t.proposal?.change || t.reply || 'as the reviewer asks'}`
  })
  return `Make these fixes for the review comments on my PR, together, then tell me in a few lines what you changed:\n\n${lines.join('\n')}\n\nChange only what these need; do not commit, push or post anything.`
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
}

/** POST /api/tasks/<task>/address/post: what was posted, where it stopped, and drafts whose thread moved on. */
export interface AddressPosted {
  posted: { key: string; url: string | null }[]
  failed: { key: string; error: string } | null
  stale: string[]
}

export function toPosted(raw: unknown): AddressPosted {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Raw
  const f = r.failed && typeof r.failed === 'object' ? (r.failed as Raw) : null
  return {
    posted: list(r.posted).map((p) => ({ key: str(p.key), url: str(p.url) || null })).filter((p) => p.key),
    failed: f ? { key: str(f.key), error: str(f.error) || 'GitHub did not take it.' } : null,
    stale: Array.isArray(r.stale) ? r.stale.filter((k): k is string => typeof k === 'string') : []
  }
}

/** "Fix it" for Reviewers said: what the discussion is told, and no run resumed after (the person pushes with Post).
 * On a finding: `note`, how the person wants it fixed, in their words; kept on the decision, and the fix follows it. */
export interface FixOptions {
  message?: string
  noNext?: boolean
  note?: string
}
