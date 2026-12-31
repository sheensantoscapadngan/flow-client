// Reviews as the back-and-forth they are (design.md section 29): you comment, the author fixes or replies, you look
// again. Each comment is one conversation across rounds: what you said, what the author did (their words, the commits
// that touched it), what you replied, and where it stands in plain words. The same model reads a review card's
// follow-up (bin/flow followup's ledger, with each thread as GitHub has it now) and a build card's reviewer threads
// (Review comments: the threads on your own PR). Pure, so the views only draw. A round's new findings are not threads:
// they are on the Findings tab, in their round (shared/findings.ts).
import type { AddressView, ReviewThread } from './address'
import type { CommitRef, FollowupPoint } from './types'
import { fillBlobLinks, type ReviewView } from './review'
import { privateNote } from './private'

export type ThreadState = 'fixed' | 'answered' | 'open' | 'new'

export const THREAD_STATE_LABEL: Record<ThreadState, string> = {
  fixed: 'Fixed',
  answered: 'Answered',
  open: 'Still open',
  new: 'New since your last round'
}

export const THREAD_STATE_TONE: Record<ThreadState, 'ready' | 'running' | 'needs' | 'neutral'> = {
  fixed: 'ready',
  answered: 'running',
  open: 'needs',
  new: 'neutral'
}

/** One turn in a thread. `you` is the person using the app; `round` the round it belongs to, counted from 1. */
export interface Turn {
  you: boolean
  name: string
  kind: 'said' | 'changed'
  round: number
  text: string
  commits?: CommitRef[]
  url?: string | null
  /** Said after your last round: the person has not looked at it yet. */
  fresh?: boolean
  /** Under what you posted: how many private details Flow replaced in it before posting (shared/private.ts). */
  note?: string | null
}

export interface Conversation {
  id: string
  file: string | null
  line: number | null
  url: string | null
  state: ThreadState
  /** The round the thread started in. */
  round: number
  turns: Turn[]
  /** The reply Claude drafted after the latest round, not posted yet; `resolve` when the comment is done. */
  draft: { text: string; resolve: boolean } | null
  /** What became of this round's drafted reply: posted (its text, and its link on GitHub), or let be (no text). */
  answered?: { text: string; url: string | null; resolved: boolean } | null
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const short = (sha: string) => sha.slice(0, 7)

/** The round you are in: your first review is round 1, each follow-up round the next. */
export function currentRound(v: Pick<ReviewView, 'followup'>): number {
  return v.followup.rounds.length + 1
}

/** Where a comment stands now. The author's words or pushed code no round has read yet come first: "New since your
 * last round". Then the latest round's verdict, or, before any round, GitHub's own: resolved is fixed. */
export function pointState(p: FollowupPoint, pushed: boolean): ThreadState {
  const th = p.thread
  if (th && th.new > 0) return 'new'
  if (pushed && th?.outdated && p.status !== 'addressed') return 'new'
  if (p.status === 'addressed') return 'fixed'
  if (p.status === 'pushed-back') return 'answered'
  if (!p.history.length && th?.resolved) return 'fixed'
  return 'open'
}

/** A review card's comments, each one conversation across rounds (the Comments tab). */
export function reviewConversations(v: Pick<ReviewView, 'followup' | 'pr'>): Conversation[] {
  const author = v.pr?.author ?? 'the author'
  const latest = v.followup.rounds.length
  const out: Conversation[] = v.followup.points.map((p) => {
    const start = (p.raised ?? 0) + 1
    // Your comment as posted, its code links mended where an older draft left out the commit.
    const turns: Turn[] = [{ you: true, name: 'You', kind: 'said', round: start, text: fillBlobLinks(p.body ?? '', v.pr), url: p.thread_url ?? null }]
    const heard = new Set<string>()
    for (const h of p.history) {
      // What happened before follow-up round n is what you read in your round n + 1.
      const r = h.round + 1
      for (const c of h.replies ?? []) {
        heard.add(c.body)
        turns.push({ you: false, name: c.author ?? author, kind: 'said', round: r, text: c.body, url: c.url ?? null })
      }
      if (h.commits?.length || (h.what_changed && h.status !== 'open'))
        turns.push({ you: false, name: author, kind: 'changed', round: r, text: h.what_changed ?? '', commits: h.commits ?? [] })
      for (const mine of (p.replied ?? []).filter((x) => x.round === r && x.text))
        turns.push({ you: true, name: 'You', kind: 'said', round: r, text: mine.text, url: mine.url, note: privateNote(mine.private) })
    }
    // The author's words since the last round read the thread: they open your next round, which reads them.
    const th = p.thread
    if (th && th.new > 0) {
      const theirs = th.comments.filter((c) => c.author === author || (author === 'the author' && c.author))
      for (const c of theirs.slice(-th.new).filter((c) => !heard.has(c.body)))
        turns.push({ you: false, name: c.author ?? author, kind: 'said', round: latest + 2, text: c.body, url: c.url ?? null, fresh: true })
    }
    const last = p.history.at(-1)
    const now = latest ? (p.replied ?? []).find((x) => x.round === latest + 1) : undefined
    const draft = last && last.round === latest && !now && last.reply ? { text: last.reply, resolve: last.status === 'addressed' } : null
    const answered = now ? { text: now.text ?? '', url: now.url ?? null, resolved: Boolean(now.resolved) } : null
    return { id: p.id, file: p.file, line: p.line, url: p.thread_url ?? p.link ?? null, state: pointState(p, v.followup.author_pushed), round: start, turns, draft, answered }
  })
  return out
}

/** How many of your comments are where: the round line's counts. */
export function stateCounts(list: Conversation[]): Record<ThreadState, number> {
  const c: Record<ThreadState, number> = { fixed: 0, answered: 0, open: 0, new: 0 }
  for (const x of list) c[x.state]++
  return c
}

/**
 * Rounds at a glance: "Round 2 · you: 5 comments · priya: 3 fixed, 1 answered, 1 open". Before the author has done
 * anything: "Round 1 · you: 3 comments · priya hasn't answered yet". Null before any comment is up.
 */
export function roundLine(v: Pick<ReviewView, 'followup' | 'pr'>, list = reviewConversations(v)): string | null {
  const mine = list
  if (!mine.length) return null
  const author = v.pr?.author ?? 'the author'
  const c = stateCounts(list)
  const moved = c.fixed + c.answered + c.new > 0 || v.followup.rounds.length > 0
  const parts = [c.fixed && `${c.fixed} fixed`, c.answered && `${c.answered} answered`, c.new && `${c.new} new`, c.open && `${c.open} open`].filter(Boolean)
  const said = moved ? `${author}: ${parts.join(', ')}` : `${author} hasn't answered yet`
  return `Round ${currentRound(v)} · you: ${plural(mine.length, 'comment')} · ${said}`
}

/** Whether a comment looks addressed before a round has checked it: GitHub says the code under it changed, or it is
 * resolved, or the last round found it fixed. */
export function looksAddressed(p: FollowupPoint): boolean {
  return p.status === 'addressed' || Boolean(p.thread?.resolved || p.thread?.outdated)
}

/**
 * What the Next panel says once the author pushed after your round: "priya pushed 2 new commits since your review:
 * 3 of your 5 comments look addressed." Without GitHub's count: "priya pushed new commits since your review."
 */
export function sinceLine(v: Pick<ReviewView, 'followup' | 'pr'>): string {
  const author = v.pr?.author ?? 'The author'
  const commits = v.followup.since?.commits
  // A whole review run again after a round is what read it last (`since.round` 0).
  const since = (v.followup.since?.round ?? v.followup.rounds.length) ? 'since your last round' : 'since your review'
  const head = `${author} pushed ${commits?.length ? plural(commits.length, 'new commit') : 'new commits'} ${since}`
  const points = v.followup.points
  if (!points.length) return `${head}.`
  const looks = points.filter(looksAddressed).length
  const replied = points.filter((p) => (p.thread?.new ?? 0) > 0).length
  const tail = looks ? `${looks} of your ${plural(points.length, 'comment')} look${looks === 1 ? 's' : ''} addressed`
    : replied ? `${replied === 1 ? 'a reply' : `replies`} on ${replied} of your ${plural(points.length, 'comment')}`
    : ''
  return tail ? `${head}: ${tail}.` : `${head}.`
}

/** What one thread's Post sends, at once: its drafted reply as written, or as the person changed it (`text`), resolving
 * the thread when the comment is done; with `text` null, Don't reply: nothing goes to GitHub, and the thread counts as
 * handled for this round. Null when there is no draft, or the text is empty. */
export function replyToPost(c: Conversation, text: string | null): RoundReply | null {
  if (!c.draft) return null
  if (text === null) return { id: c.id, text: '', resolve: false }
  const t = text.trim()
  return t ? { id: c.id, text: t, resolve: c.draft.resolve } : null
}

/** "abc1234 Return 0 for an empty list", for a changed turn. */
export function commitLine(c: CommitRef): string {
  return `${short(c.sha)} ${c.subject}`.trim()
}

/** View changes on a review card once the author pushed after your review: what changed since the commit you last
 * reviewed, with how many commits came after it. While a round's replies are being written, that round's own commits
 * (what you are answering). Null before the author pushed anything after your first review. */
export function reviewSince(v: Pick<ReviewView, 'followup'>): { label: string; since: string; commits: number | null } | null {
  const s = v.followup.since
  if (s?.from && s.commits?.length) return { label: 'Since your last review', since: s.from, commits: s.commits.length }
  const last = v.followup.rounds.at(-1)
  if (!last?.from) return null
  return { label: 'Since your last review', since: last.from, commits: last.commits?.length ?? null }
}

/** View changes on your own PR once a reviewer has reviewed it: since the commit their latest review was on, when the
 * branch has moved past it. The most recent such review. Null when no review is behind the PR's head. */
export function reviewerSince(reviews: { login: string; commit?: string | null; submitted?: string | null }[], head: string | null | undefined): { label: string; since: string; commits: null } | null {
  const behind = reviews.filter((r) => r.commit && (!head || !head.startsWith(r.commit) && !r.commit.startsWith(head)))
  const last = behind.sort((a, b) => (b.submitted ?? '').localeCompare(a.submitted ?? ''))[0]
  return last?.commit ? { label: `Since ${last.login}’s review`, since: last.commit, commits: null } : null
}

// ------------------------------------------------------------------------------------------------ your own PR

/**
 * A reviewer's thread on your PR as one conversation: who said what, in order, numbered by the reviewer's rounds
 * (a round starts each time they write after you did). Its state: "New since your last round" when they wrote again
 * after your reply, otherwise still open (it waits on you). `me` is your login, when known; otherwise whoever did not
 * start the thread.
 */
export function addressConversation(t: ReviewThread, me?: string | null): Conversation {
  const starter = t.comments[0]?.author ?? null
  const isMe = (a: string) => (me ? a.toLowerCase() === me.toLowerCase() : a !== starter)
  let round = 1
  let lastMine = false
  const turns: Turn[] = t.comments.map((c, i) => {
    const mine = isMe(c.author)
    if (!mine && lastMine && i > 0) round++
    lastMine = mine
    return { you: mine, name: mine ? 'You' : c.author, kind: 'said', round, text: c.body, url: c.url }
  })
  const answeredBefore = turns.some((x) => x.you)
  const last = turns.at(-1)
  if (last && !last.you && answeredBefore) for (const x of turns) if (x.round === round && !x.you) x.fresh = true
  return { id: t.key, file: t.path || null, line: t.line, url: t.url || null, state: !last?.you && answeredBefore ? 'new' : last?.you ? 'answered' : 'open', round: 1, turns, draft: null }
}

/** "Round 2 with sam" once a reviewer came back after your reply; null for a thread on its first round. */
export function reviewerRound(c: Conversation): string | null {
  const r = c.turns.at(-1)?.round ?? 1
  return r > 1 ? `Round ${r}` : null
}

/** How the build card's threads stand: "2 new since your last round". */
export function addressCounts(v: AddressView, me?: string | null): Record<ThreadState, number> {
  return stateCounts(v.threads.map((t) => addressConversation(t, me)))
}

// ------------------------------------------------------------------------------------------------ posting

/** One reply the person confirmed, as POST /api/tasks/<t>/followup/replies takes it. Empty text with no resolve: the
 * person let the thread be; it counts as handled for this round, and nothing is posted. */
export interface RoundReply {
  id: string
  text: string
  resolve: boolean
}

export interface RepliesPosted {
  posted: { id: string; url: string | null; resolved: boolean }[]
  failed: { id: string; error: string } | null
}

export function toRepliesPosted(raw: unknown): RepliesPosted {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const posted = Array.isArray(r.posted) ? r.posted.filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object') : []
  const f = r.failed && typeof r.failed === 'object' ? (r.failed as Record<string, unknown>) : null
  return {
    posted: posted.filter((p) => typeof p.id === 'string').map((p) => ({ id: p.id as string, url: typeof p.url === 'string' ? p.url : null, resolved: p.resolved === true })),
    failed: f && typeof f.id === 'string' ? { id: f.id, error: typeof f.error === 'string' && f.error ? f.error : 'GitHub did not take it.' } : null
  }
}
