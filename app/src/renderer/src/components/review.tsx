// The review card's panels (design.md sections 6 and 8): reading the change, and Comments (what goes to GitHub, and
// the threads with the author).
// Everything comes from reviewView(); the panels only show it and send the person's choices back.
// The findings themselves are on the Findings tab (record/Findings.tsx).
import { LoaderCircle } from 'lucide-react'
import { OpenableImage } from './Media'
import { useEffect, useMemo, useState } from 'react'
import {
  codeLink,
  drafting,
  draftsDue,
  draftAnchorLine,
  draftPostable,
  draftWork,
  fillBlobLinks,
  keepPicked,
  draftPictures,
  picturesNotPosted,
  postPickedAsk,
  postPickedLabel,
  draftAbout,
  redraftWhy,
  toCommentsPosted,
  type ReviewView
} from '../../../shared/review'
import { heldLine, leftLine, type Left } from '../../../shared/findings'
import { replyToPost, reviewConversations, reviewSince, roundLine, type Conversation, type RoundReply } from '../../../shared/rounds'
import { ThreadStateBadge, Turns } from './Conversation'
import type { Draft, TaskStatus } from '../../../shared/types'
import { fileUrl, flow, WRITTEN_ONCE } from '../api'
import { Behaviour } from './behaviour/Behaviour'
import type { ProofSetup } from './record/Evidence'
import { Markdown } from './Markdown'
import { placeName, useCodePlaces } from './CodePlaces'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { Confirm } from '../ui/confirm'
import { cn } from '../ui/cn'
import { Banner, EmptyState } from '../ui/feedback'
import { openGithub } from './PrChip'
import { privateNote } from '../../../shared/private'
import { LiveLine, ProgressBar, useNow } from './Progress'
import { active, latestAction, whenWords } from '../../../shared/progress'

import type { Toast } from '../intent'
import { cancelRequest, useIntent } from '../intent'


// ------------------------------------------------------------------------------------------------ read

/** The Overview: the change read as behaviour (design.md sections 17 and 18), and before Flow's reading is ready, the PR
 * in the author's words with how far Flow has got. Asking about a part, or commenting on it, goes to the discussion.
 * The findings to decide are the Decisions tab's (QA 2026-12-13: one job per tab). */
export function OverviewPanel({ s, proof = null }: { s: TaskStatus; v?: ReviewView; proof?: ProofSetup | null }) {
  return (
    <div data-testid="read">
      <Behaviour task={s.task!.name} kind="review" s={s} session="discuss" proof={proof} />
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ comments

// ------------------------------------------------------------------------------------------------ posting

/** A draft by the decision ids it covers, as a post names it. */
export const draftKey = (d: Pick<Draft, 'ids'>) => [...d.ids].sort().join(',')

/** One Post on a comment or a reply: going up from the moment it is pressed (its request, intent.ts), then why it did
 * not go up, said on it, with Try again. */
type PostState = { busy: true } | { busy: false; error: string; retry: () => void }

/** One drafted reply to post, under its thread's key (`reply:<id>`). */
export interface ReplyPost {
  key: string
  reply: RoundReply
}

export interface Posting {
  /** By draft (draftKey) or thread (`reply:<id>`). */
  state: Record<string, PostState>
  /** A post is going up (Comment on all clear defects waits for it before posting its own together). */
  busy: boolean
  /** The drafted comments posted from here, each with the review it went up in, before the status says so. */
  posted: Record<string, string | null>
  /** Posts these drafted comments at once, as one review on the PR, under `key` (a failure is said there). */
  postDrafts: (drafts: Draft[], key?: string) => void
  /** Posts one reply on a thread after a round (or none: Don't reply), under `reply:<id>`. */
  postReply: (key: string, reply: RoundReply) => void
  /** Posts these replies at once, in one call, each on its thread. */
  postReplies: (replies: ReplyPost[]) => void
  /** A Flow too old to post one comment by itself (on another machine) posts every draft together: the drafts it
   * would post, while the person is asked. */
  all: Draft[] | null
  setAll: (d: Draft[] | null) => void
}

/** Comment on all clear defects' own post: no row shows it, so a failure is a toast with Try again. */
export const TOGETHER = 'together'

/** A post's request names every item it sends, by key, with spaces between (a key has none). */
const keysOf = (target: string) => target.split(' ')

/** The thread a replies post stopped on (the engine stops at the first reply GitHub refuses; the ones before it are
 * up, the ones after it wait), by the post's request. Module-level, as the requests are. */
const stoppedOn = new Map<string, string>()

/**
 * Posting a review's comments and replies (design.md section 31): each Post sends its own at once, and none waits for
 * another. Several picked together go up in one call: the comments as one review, the replies in one post; each item
 * shows the post's state as its own. A Flow too old to post one comment by itself posts every draft together, as
 * before: then `all` asks first.
 */
export function usePosting(task: string, toast: Toast): Posting {
  const { run, all: requests } = useIntent(task, toast)
  const [posted, setPosted] = useState<Record<string, string | null>>({})
  const [all, setAll] = useState<Draft[] | null>(null)
  // A new post on an item takes the place of an earlier failed one that sent it with others: that failure's line and
  // Try again are over for every item it named.
  const clearFailed = (keys: string[]) => {
    for (const r of requests) if (r.phase === 'failed' && r.target && keysOf(r.target).some((k) => keys.includes(k))) r.dismiss()
  }
  const postDrafts = (drafts: Draft[], key = drafts.map(draftKey).join(' ')) => {
    if (key !== TOGETHER) clearFailed(keysOf(key))
    void run('post.comments', { drafts: drafts.map((d) => d.ids) }, {
      target: key, line: key !== TOGETHER,
      onAnswer: (a) => {
        if (a.state !== 'done') return
        if (a.result === null) return setAll(drafts)
        const up = toCommentsPosted(a.result).posted
        setPosted((m) => ({ ...m, ...Object.fromEntries(up.map((p) => [draftKey(p), p.url])) }))
      }
    })
  }
  const postReplies = (list: ReplyPost[]) => {
    if (!list.length) return
    const keys = list.map((x) => x.key)
    clearFailed(keys)
    const req = run('post.replies', { replies: list.map((x) => x.reply) }, {
      target: keys.join(' '), line: true,
      via: async () => {
        const r = await flow().postReplies(task, list.map((x) => x.reply))
        if (!r.ok) return r
        const failed = r.value?.failed
        if (!failed) return { ok: true }
        stoppedOn.set(req.id, `reply:${failed.id}`)
        return { ok: false, error: failed.error }
      }
    })
  }
  const postReply = (key: string, reply: RoundReply) => postReplies([{ key, reply }])
  const state = useMemo(() => {
    const m: Record<string, PostState> = {}
    for (const r of requests) {
      if (!r.target || (r.kind !== 'post.comments' && r.kind !== 'post.replies')) continue
      const keys = keysOf(r.target)
      if (r.phase === 'failed') {
        // Comments go up as one review, so all of them failed, and Try again sends them together again. Replies go up
        // one after another: only the one GitHub refused says why (all of them, when the post itself failed), and its
        // Try again sends that reply alone, never one that went up before it.
        const replies = (r.args.replies ?? []) as RoundReply[]
        const stop = stoppedOn.get(r.id)
        for (const k of keys) {
          if (r.kind === 'post.replies' && keys.length > 1) {
            if (stop && stop !== k) continue
            const reply = replies.find((x) => `reply:${x.id}` === k)
            m[k] = { busy: false, error: r.line ?? '', retry: reply ? () => postReply(k, reply) : r.retry }
          } else m[k] = { busy: false, error: r.line ?? '', retry: r.retry }
        }
      } else if (r.phase !== 'done' && r.phase !== 'not_needed' && r.phase !== 'late') for (const k of keys) m[k] = { busy: true }
    }
    return m
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requests])
  return { state, busy: Object.values(state).some((x) => x.busy), posted, postDrafts, postReply, postReplies, all, setAll }
}

/** Comment on all clear defects: the decisions whose comments go up together once Flow has drafted them all. The pick
 * is a request the card's owner keeps (post.comments with `together`, lib/flowintent.py): saved at the click, posted
 * by the engine once every one is drafted, whether or not this card is open, and kept across a restart. Read from the
 * card's requests (the click's own until the engine lists it); null takes it back. */
export function useTogether(task: string, s: TaskStatus | null | undefined, toast: Toast): [string[] | null, (ids: string[] | null) => void] {
  const { run, all } = useIntent(task, toast)
  const mine = all.find((r) => r.kind === 'post.comments' && r.target === TOGETHER && ['pending', 'started', 'saved'].includes(r.phase))
  const owned = (s?.intents ?? []).find((i) => i.kind === 'post.comments' && Array.isArray(i.args?.together) && ['saved', 'starting'].includes(i.state))
  const ids = (owned?.args?.together ?? mine?.args.together ?? null) as string[] | null
  return [ids?.length ? ids : null, (x) => {
    if (x?.length) return void run('post.comments', { together: x }, { target: TOGETHER })
    if (mine) mine.cancel()
    else if (owned) cancelRequest(task, owned.id)
  }]
}

/**
 * The Comments tab (design.md section 31): everything between you and the PR's author, in two parts.
 *
 * At the top, the new comments Flow drafted from the findings you comment on, each with its words, Post and Edit:
 * Post sends that one comment to GitHub at once, on its line, and it then says Posted with a link to it.
 *
 * Below, once your review is up, the threads with the author, round by round: a line says where the rounds stand, and
 * each comment you posted is one conversation with its state (Fixed, Answered, Still open, New since your last round).
 * After a round, each thread's drafted reply has its own Post this reply, Edit and Don't reply, which act at once.
 *
 * Posting several at once is the person's choice, never a queue: each comment and reply that can go up now has a
 * checkbox, with Select all above them; nothing is picked until they pick it. Once something is, one Post names what
 * goes up ("Post 2 comments and 1 reply"), and one confirm sends it: the comments together as one review, the replies
 * in one post. Each then shows its own result, as its own Post would; what failed stays picked.
 */
export function CommentsPanel({ s, v, toast, onDraft, posting, onViewChanges, newFindings = 0, onFindings, held = null }: {
  s: TaskStatus
  v: ReviewView
  toast: Toast
  /** Draft again. */
  onDraft?: () => void
  /** Each comment's and reply's own Post (usePosting, kept by the card). */
  posting: Posting
  /** Opens View changes on what changed since your last review. */
  onViewChanges?: () => void
  /** Findings new to decide (on the Findings tab), and the way there. */
  newFindings?: number
  onFindings?: () => void
  /** Your comments waiting for the rest of the findings to be decided (shared/findings.ts heldComments), and what is
   * left: said at the top, with the way to them (`onFindings`), in place of an empty tab. */
  held?: { comments: number; left: Left } | null
}) {
  const task = s.task!.name
  // Save shows the new words at once, laid over the card's status until Flow has them (intent.ts); a failure puts the
  // old words back, with why and Try again.
  const { run } = useIntent(task, toast)
  const drafts = v.drafts
  const author = v.pr?.author ?? 'the author'

  // Claude drafts by itself once triage is applied, and again for the drafts a change to triage, or a new turn in their
  // finding's thread, touched (only those, never one the person edited).
  // While a test pass runs too: drafting is text only (design.md section 6). Starting it counts as drafting, so the
  // tab never shows the raised findings with nothing said about them.
  const due = draftsDue(v)
  const owed = due.ids.length + due.stale.length > 0
  const writing = drafting(s, v)
  const note = writing ? <DraftingNote s={s} count={due.ids.length + due.stale.length} again={due.stale.length > 0 ? redraftWhy(v) : null} />
    : owed ? <DraftFailed s={s} onDraft={onDraft} /> : null

  // The threads with the author, and Flow's replies on them after a round.
  const list = useMemo(() => reviewConversations(v), [v])
  const line = roundLine(v, list)
  const checkingRound = Boolean(s.running?.some((r) => r.command === 'followup'))
  const up = v.posted.length > 0 || v.drafts.some((d) => d.posted) || list.length > 0 || v.followup.rounds.length > 0

  // What can go up now: every drafted comment and reply not up yet, whatever the review is doing (design.md section 31).
  const unposted = drafts.filter((d) => !d.posted)
  // A comment posted from here stays where it was, as Posted with its link, until the card is opened again.
  const shown = drafts.filter((d) => !d.posted || draftKey(d) in posting.posted)
  const drafted = list.some((c) => c.draft)
  // The round is read and something waits on the person: the tab says what it is for at its top.
  const replying = v.stage === 'round' && !checkingRound && (drafted || newFindings > 0 || unposted.length > 0)

  const nothing = !shown.length && !up && !held
  const raisedOnly = !unposted.length && v.toDraft.length > 0 && v.stage === 'comments'

  // Picking several to post at once (opt-in): by draftKey and `reply:<id>`. What can be picked is what its own Post
  // could send; one going up now stays picked (and stays so when it fails), but is not sent twice.
  const pickable = new Map<string, { draft: Draft } | { reply: Conversation }>([
    ...shown.filter((d) => draftPostable(d) && !(draftKey(d) in posting.posted)).map((d) => [draftKey(d), { draft: d }] as const),
    ...list.filter((c) => c.draft && replyToPost(c, c.draft.text)).map((c) => [`reply:${c.id}`, { reply: c }] as const)
  ])
  const [picks, setPicks] = useState<string[]>([])
  const picked = keepPicked(picks, new Set(pickable.keys()))
  // What leaves the pick (posted, or drafted again) does not come back picked.
  useEffect(() => {
    if (picked.length !== picks.length) setPicks(picked)
  }, [picked.length, picks.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (key: string, on: boolean) => setPicks((p) => (on ? (p.includes(key) ? p : [...p, key]) : p.filter((k) => k !== key)))
  const going = (key: string) => Boolean(posting.state[key]?.busy)
  const ready = picked.filter((k) => !going(k))
  const free = [...pickable.keys()].filter((k) => !going(k))
  const allPicked = free.length > 0 && free.every((k) => picked.includes(k))
  const count = (keys: string[]) => {
    const drafts = keys.flatMap((k) => { const x = pickable.get(k); return x && 'draft' in x ? [x.draft] : [] })
    const replies = keys.flatMap((k) => { const x = pickable.get(k); return x && 'reply' in x ? [{ key: k, reply: replyToPost(x.reply, x.reply.draft!.text)! }] : [] })
    return { drafts, replies }
  }
  // The one confirm, for what was picked when Post was pressed (less what went since).
  const [asking, setAsking] = useState<string[] | null>(null)
  const ask = asking ? count(asking.filter((k) => pickable.has(k) && !going(k))) : null
  const asked = ask ? ask.drafts.length + ask.replies.length : 0
  useEffect(() => {
    if (asking && !asked) setAsking(null)
  }, [asking, asked])
  const postPicked = () => {
    if (!ask) return
    setAsking(null)
    // Shown going up at once on each item (usePosting); the engine posts in the background.
    if (ask.drafts.length) posting.postDrafts(ask.drafts)
    if (ask.replies.length) posting.postReplies(ask.replies)
  }
  const now = count(ready)
  return (
    <div className="flex flex-col gap-4" data-testid="comments">
      {replying && (
        <div className="flex min-w-0 flex-col gap-1" data-testid="round-head">
          <h2 className="m-0 text-[15px] font-semibold">Reply to {author}'s changes</h2>
          <p className="m-0 text-[13px] text-muted" data-testid="round-intro">
            {drafted ? 'Flow drafted your replies. Post each as it is, edit it first, or let the thread be.'
              : newFindings ? 'Flow found something new in what changed.'
              : 'Your new comments are drafted.'}
            {' '}Each goes to GitHub when you post it.
          </p>
          {newFindings > 0 && (
            <p className="m-0 text-[13px] text-muted" data-testid="round-findings">
              {newFindings === 1 ? '1 new finding' : `${newFindings} new findings`} to decide first, on Findings.{' '}
              {onFindings && <Button variant="link" size="sm" className="text-[13px]" onClick={onFindings} data-testid="round-findings-go">Go through {newFindings === 1 ? 'it' : 'them'}</Button>}
            </p>
          )}
        </div>
      )}

      {/* Comments you decided that wait for the rest of the findings: why nothing is drafted yet, and the way to them. */}
      {held && (
        <p className="m-0 text-[13px] text-muted" data-testid="comments-held" data-count={held.comments}>
          {heldLine(held.comments)} {leftLine(held.left)}{' '}
          {onFindings && <Button variant="link" size="sm" className="text-[13px]" onClick={onFindings} data-testid="comments-held-go">Go through {held.left.total === 1 ? 'it' : 'them'}</Button>}
        </p>
      )}

      {/* Select all, and once something is picked, the one Post for it. Nothing is picked until the person picks it. */}
      {pickable.size > 0 && (
        <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted" data-testid="pick-row">
          <label className="inline-flex cursor-pointer items-center gap-1.5 select-none hover:text-text">
            <Checkbox checked={allPicked} disabled={!free.length} onChange={(e) => setPicks(e.currentTarget.checked ? [...new Set([...picked, ...free])] : picked.filter(going))}
              data-testid="pick-all" />
            Select all
          </label>
          {ready.length > 0 && (
            <Button size="sm" className="ml-auto" onClick={() => setAsking(ready)} data-testid="post-picked">
              {postPickedLabel(now.drafts.length, now.replies.length)}
            </Button>
          )}
        </div>
      )}
      {ask && asked > 0 && (() => {
        const q = postPickedAsk(ask.drafts.length, ask.replies.length)
        const pictures = ask.drafts.reduce((n, d) => n + draftPictures(d).length, 0)
        return (
          <Confirm title={q.title} action="Post" testid="post-picked-confirm" onCancel={() => setAsking(null)} onConfirm={postPicked}>
            {q.line}
            {/* What does not go up, said before it goes: a picture is Flow's context, and stays here. */}
            {pictures > 0 && <span className="mt-1.5 block" data-testid="post-picked-pictures">{picturesNotPosted(pictures)}</span>}
          </Confirm>
        )
      })()}

      {/* The new comments, each with its own Post. What is posted is on GitHub, and its thread is below. */}
      {(note || shown.length > 0 || nothing) && (
        <div className="flex flex-col gap-3" data-testid="to-post">
          {/* Raised findings with no draft yet: drafting, or why it stopped (the tab has nothing else to show). */}
          {raisedOnly && !writing ? <DraftFailed s={s} onDraft={onDraft} always /> : note}
          {raisedOnly ? (!writing && (
            <EmptyState title={`You raised ${v.toDraft.length} finding${v.toDraft.length === 1 ? '' : 's'}`}
              line="Flow writes a comment for each; you read each one before you post it." />
          )) : nothing && !writing ? (
            <EmptyState title="No comments" line={v.triage.complete ? 'You dropped every finding.' : 'Comments are drafted for the findings you comment on.'} />
          ) : null}
          {shown.map((d) => {
            const key = draftKey(d)
            const st = posting.state[key]
            return (
              <DraftCard key={d.n} task={task} s={s} d={d} v={v} editable={!d.stale && !d.posted} redrafting={writing}
                pick={!d.posted && !(key in posting.posted) ? { on: picked.includes(key), can: pickable.has(key) && !st?.busy, set: (on) => pick(key, on) } : null}
                postedUrl={key in posting.posted ? posting.posted[key] : undefined}
                // Posting waits only while Flow is still drafting this comment (its words would change). Never while its
                // own post goes up: a second press joins that post (intent.ts), so it stays a press, not a dead button.
                canPost={!d.stale && !d.posted} posting={Boolean(st?.busy)}
                why={d.stale ? 'It goes up once Flow has drafted it again' : undefined}
                error={st && !st.busy ? st : null}
                onPost={() => posting.postDrafts([d], key)}
                onSave={(body) => void run('draft.edit', { n: d.n, body }, { target: `draft:${d.n}`, status: (x) => withDraft(x, d.n, body) })} />
            )
          })}
        </div>
      )}

      {/* The threads with the author, round by round: empty before the first review is up. */}
      {up && (
        <div className={cn('flex flex-col gap-3', shown.length > 0 && 'border-t border-border pt-4')} data-testid="threads-part">
          {line && (
            <div className="flex min-h-6 min-w-0 items-center gap-2 text-[12px] text-muted" data-testid="round-line">
              <span className="min-w-0 truncate">{line}</span>
              {onViewChanges && reviewSince(v) && (
                <Button variant="ghost" size="sm" className="ml-auto" onClick={onViewChanges} data-testid="round-changes">What changed</Button>
              )}
            </div>
          )}
          {checkingRound && <p role="status" className="m-0 inline-flex items-center gap-1.5 text-[12px] text-muted" data-testid="round-checking"><LoaderCircle className="size-3 animate-spin" aria-hidden />Checking each of your comments against what changed…</p>}
          {!list.length && !checkingRound && (
            <EmptyState title="Waiting on the author" line={`When ${author} pushes or replies, your comments show what they did.`} />
          )}
          {list.length > 0 && (
            <div className="flex flex-col gap-3" data-testid="threads">
              {list.map((c) => (
                <ConversationCard key={c.id} c={c} v={v} posting={posting}
                  pick={pickable.has(`reply:${c.id}`) ? { on: picked.includes(`reply:${c.id}`), can: !going(`reply:${c.id}`), set: (on) => pick(`reply:${c.id}`, on) } : null} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Claude drafting the comments, where they will appear: "Drafting 3 comments… about 1 min left", with the bar of
 * `flow comments --draft-only`'s progress. Nothing goes to GitHub from here.
 */
/** What a redraft writes again, by why it is due (redraftWhy); a first drafting says what happens next. */
const AGAIN = {
  decision: 'Only the drafts whose decision changed.',
  conversation: 'Only the drafts whose findings you said more about since.',
  both: 'Only the drafts whose decision changed, or whose findings you said more about since.'
}

function DraftingNote({ s, count, again }: { s: TaskStatus; count: number; again: 'decision' | 'conversation' | 'both' | null }) {
  const w = draftWork(s)
  const on = active(w) ? w : null
  const now = useNow(Boolean(on))
  const n = `${count} comment${count === 1 ? '' : 's'}`
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-surface px-4 py-3" data-testid="drafting" aria-live="polite">
      <div className="flex min-w-0 items-baseline gap-2 text-[13px]">
        <span className="min-w-0 flex-1 font-medium" data-testid="drafting-line">{again ? `Drafting ${n} again…` : `Drafting ${n}…`}</span>
        {on && <span className="flex-none text-[12px] text-muted tabular-nums" data-testid="drafting-left">{whenWords(on, now)}</span>}
      </div>
      {on && <ProgressBar w={on} now={now} testid="drafting-bar" />}
      {on && <LiveLine w={on} now={now} />}
      <p className="m-0 text-[12px] text-muted">
        {again ? `${AGAIN[again]} Your other drafts, and your edits to them, stay as they are.`
          : 'They appear here for you to read and edit. Each goes to GitHub only when you post it.'}
      </p>
    </div>
  )
}

/** Drafting stopped before the drafts were written: what it last said, a click away, and Draft again. `always`: also
 * when it stopped before it kept any progress (the comments tab has nothing else to show). */
function DraftFailed({ s, onDraft, always = false }: { s: TaskStatus; onDraft?: () => void; always?: boolean }) {
  const w = draftWork(s)
  const failed = w?.state === 'failed' || w?.state === 'stopped'
  if (!failed && !always) return null
  return (
    <Banner tone="failed" testid="drafting-failed">
      <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1">Flow didn't finish the drafts. Draft again tries once more.</span>
        {onDraft && <Button variant="outline" size="sm" onClick={onDraft} data-testid="draft-again">Draft again</Button>}
      </span>
      {/* The last thing it did, in plain words (never its raw output). */}
      {failed && latestAction(w) && (
        <p className="m-0 mt-1 text-[12px] text-muted" data-testid="drafting-failed-last">Last: {latestAction(w)!.text}</p>
      )}
    </Banner>
  )
}

/** Picking an item to post with others: whether it is picked, whether it can be picked now, and the change. */
type Picking = { on: boolean; can: boolean; set: (on: boolean) => void }

/** An item's checkbox for posting it with others, named for what it is (a real checkbox, so keyboard and labels work). */
function PickBox({ pick, label, testid }: { pick: Picking; label: string; testid: string }) {
  return <Checkbox checked={pick.on} disabled={!pick.can} onChange={(e) => pick.set(e.currentTarget.checked)} aria-label={label} title={label} data-testid={testid} />
}

/** A drafted comment: what it is about and where it goes, its words, and Post (it goes up at once), Edit. Once posted
 * from here: Posted, with its link on GitHub. Its checkbox picks it to post with others. */
function DraftCard({ task, s, d, v, editable, canPost, posting, why, error, postedUrl, onPost, onSave, redrafting, pick }: {
  task: string
  s: Pick<TaskStatus, 'discuss'>
  d: Draft
  v: ReviewView
  editable: boolean
  canPost: boolean
  posting: boolean
  /** Why Post waits, when it does. */
  why?: string
  /** Why it did not go up, with Try again. */
  error: { error: string; retry: () => void } | null
  /** Posted from here: the review it went up in (undefined: not posted from here). */
  postedUrl?: string | null
  onPost: () => void
  /** Saves new words: shown at once. */
  onSave: (body: string) => void
  redrafting: boolean
  /** Its checkbox, while it is still to post. */
  pick: Picking | null
}) {
  const [editing, setEditing] = useState(false)
  // Editing takes it out of the pick: it goes up with others only as saved, once picked again.
  const edit = () => (setEditing(true), pick?.set(false))
  const [body, setBody] = useState(d.body)
  useEffect(() => {
    if (!editing) setBody(d.body)
  }, [d.body, editing])
  // What it is about leads: the findings' titles, never their keys.
  const about = draftAbout(s, v, d.ids)
  const posted = Boolean(d.posted) || postedUrl !== undefined
  const link = posted ? (postedUrl ?? d.url ?? d.link ?? v.pr?.url ?? null) : (d.link ?? codeLink(v.pr, d.file, d.line))
  // Where it goes, behind its `</>` control beside Edit and Post: the place opens on GitHub.
  const places = useCodePlaces([{ places: d.file ? [{ path: d.file, line: d.line ?? null, open: link ? () => openGithub(link) : null }] : [], testid: 'draft-where' }], 'mb-1.5')
  return (
    <div className="group/draft min-w-0 rounded-lg border border-border bg-surface px-4 py-3" data-testid="draft" data-posted={posted} data-stale={Boolean(d.stale)} data-intent-region="" {...places.row}>
      <div className="mb-1.5 flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {pick && !posted && <PickBox pick={{ ...pick, can: pick.can && !editing }} label={`Select the comment: ${about || 'this comment'}`} testid="draft-pick" />}
        <span className="min-w-0 flex-1 basis-40 truncate text-[12px] text-muted" title={about}>{about || (d.page ? `A comment on ${d.page}` : d.file ? 'A comment on the code' : 'A general comment')}</span>
        {d.stale && !posted && <span className="text-[12px] text-muted" data-testid="draft-stale">{redrafting ? 'Drafting it again…' : d.stale_reason === 'conversation' ? 'You said more about it since' : 'Its decision changed'}</span>}
        {!editing && places.toggle}
        {posted ? (
          <span className="flex flex-none items-center gap-1.5 text-[12px]" data-testid="draft-posted">
            <Badge tone="ready">Posted</Badge>
            {link && <Button variant="link" size="sm" className="text-[12px] text-muted" onClick={() => openGithub(link)} data-testid="draft-posted-link">Open on GitHub</Button>}
          </span>
        ) : !editing && (
          <span className="flex flex-none items-center gap-1">
            {editable && !posting && <Button variant="ghost" size="sm" onClick={edit} data-testid="draft-edit">Edit</Button>}
            <Button size="sm" disabled={!canPost} onClick={onPost} data-testid="draft-post" data-intent="post.comments" aria-busy={posting || undefined}
              data-phase={posting ? 'pending' : undefined}>{posting && <LoaderCircle className="animate-spin" aria-hidden />}{posting ? 'Posting…' : 'Post'}</Button>
          </span>
        )}
      </div>
      {!editing && places.list}
      {editing ? (
        <div className="flex flex-col gap-2">
          <textarea className="min-h-24 w-full text-[13px]" value={body} onChange={(e) => setBody(e.target.value)} rows={4} autoFocus data-testid="draft-body" />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => (setEditing(false), setBody(d.body))}>Cancel</Button>
            <Button variant="default" size="sm" disabled={!body.trim()} title={body.trim() ? undefined : 'Write the comment first'}
              onClick={() => (onSave(body.trim()), setEditing(false))} data-testid="draft-save" data-intent="draft.edit">Save</Button>
          </div>
        </div>
      ) : (
        <div className="min-w-0 text-[13px] [&_p:last-child]:mb-0" onDoubleClick={() => editable && edit()}><Markdown text={fillBlobLinks(d.body, v.pr)} /></div>
      )}
      {/* What Flow replaced in it before it went up (design.md section 54): the text above is the comment as posted. */}
      {posted && !editing && privateNote(d.private) && <p className="m-0 mt-1.5 text-[12px] text-muted" data-testid="draft-private">{privateNote(d.private)}</p>}
      {/* Where it goes up, once the author pushed past the commit it was found on: a quiet line, never a hold. One whose
          commit is gone (a force-push) says why it can't, and what to do. */}
      {!editing && draftAnchorLine(d, v.pr?.author ?? undefined) && (
        <p className={cn('m-0 mt-1.5 text-[12px]', d.gone ? 'text-needs' : 'text-muted')} data-testid="draft-anchor" data-gone={Boolean(d.gone) || undefined}>
          {draftAnchorLine(d, v.pr?.author ?? undefined)}
        </p>
      )}
      {/* Why Post can't go, said where it is (a disabled button shows no tooltip). */}
      {!canPost && !posted && why && !editing && <p className="m-0 mt-1.5 text-[12px] text-muted" data-testid="draft-post-held">{why}.</p>}
      {error && (
        <p role="alert" className="m-0 mt-1.5 flex flex-wrap items-center gap-x-2 text-[12px] text-failed" data-testid="draft-post-error">
          <span data-testid="draft-post-why">Couldn't post it: {error.error}</span>
          <Button variant="link" size="sm" className="text-[12px]" onClick={error.retry} data-testid="draft-post-retry">Try again</Button>
        </p>
      )}
      {draftPictures(d).length > 0 && <DraftShots task={task} d={d} posted={posted} link={link} />}
    </div>
  )
}

/** A drafted comment shows its pictures: the screenshot of the screen it was made on, and the ones you attached to the
 * findings it raises. GitHub's API takes no images, so none goes up with the comment: before it is posted that is said
 * here, in words; once it is, each picture can be copied here and pasted into the comment there. */
function DraftShots({ task, d, posted, link }: { task: string; d: Draft; posted: boolean; link: string | null }) {
  const shots = draftPictures(d)
  // Told apart in tests and by a screen reader: the pane's screenshot, or pictures of your own.
  const mine = !d.screenshot
  const [copied, setCopied] = useState<{ id: string; ok: boolean } | null>(null)
  const copy = async (id: string) => {
    try {
      let blob = await (await fetch(fileUrl(task, `attachments/${id}`, WRITTEN_ONCE))).blob()
      if (blob.type !== 'image/png') {
        // The clipboard takes PNG only.
        const img = await createImageBitmap(blob)
        const c = document.createElement('canvas')
        c.width = img.width
        c.height = img.height
        c.getContext('2d')!.drawImage(img, 0, 0)
        blob = await new Promise<Blob>((done, fail) => c.toBlob((b) => (b ? done(b) : fail(new Error('no image'))), 'image/png'))
      }
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      setCopied({ id, ok: true })
    } catch {
      setCopied({ id, ok: false })
    }
  }
  return (
    <div className="mt-2 flex min-w-0 flex-col gap-2" data-testid={mine ? 'draft-pictures' : 'draft-screenshot'}>
      <div className="flex min-w-0 flex-wrap items-start gap-2">
        {shots.map((shot, i) => (
          <div key={shot.id} className="flex min-w-0 flex-col items-start gap-1" data-testid="draft-picture">
            <OpenableImage src={fileUrl(task, `attachments/${shot.id}`, WRITTEN_ONCE)} alt={i === 0 && d.screenshot ? `Screenshot of ${d.page ?? 'the page'}` : shot.name}
              label={i === 0 && d.screenshot ? undefined : `Open ${shot.name}`}
              className={cn('block max-w-full rounded-md border border-border object-contain', shots.length === 1 ? 'max-h-56' : 'max-h-28')} />
            {posted && (
              <Button variant="ghost" size="sm" onClick={() => void copy(shot.id)} data-testid="copy-screenshot">
                {copied?.id === shot.id && copied.ok ? 'Copied' : shots.length === 1 ? (mine ? 'Copy picture' : 'Copy screenshot') : 'Copy'}
              </Button>
            )}
          </div>
        ))}
      </div>
      {posted ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted" data-testid="draft-screenshot-note">
          <span className="min-w-0">{mine ? picturesNotPosted(shots.length, true)
            : shots.length === 1 ? "GitHub can't take images from Flow. Add this screenshot to the comment on GitHub yourself."
            : "GitHub can't take images from Flow. Add these pictures to the comment on GitHub yourself."}</span>
          {link && <Button variant="ghost" size="sm" onClick={() => openGithub(link)}>Open on GitHub</Button>}
          {copied && !copied.ok && <span>Couldn't copy it. Drag the image above instead.</span>}
        </div>
      ) : (
        <p className="m-0 text-[12px] text-muted" data-testid="draft-pictures-not-posted">{picturesNotPosted(shots.length)}</p>
      )}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ threads

/** One thread: its state, where it is, the turns, and after a round Flow's drafted reply with its own Post. */
function ConversationCard({ c, v, posting, pick }: {
  c: Conversation
  v: ReviewView
  posting: Posting
  /** Its drafted reply's checkbox, while the reply can go up. */
  pick: Picking | null
}) {
  const link = c.url ?? codeLink(v.pr, c.file, c.line)
  // Where it is, behind its `</>` control: the place opens the thread on GitHub.
  const places = useCodePlaces([{ places: c.file ? [{ path: c.file, line: c.line ?? null, open: link ? () => openGithub(link) : null }] : [], testid: 'thread-where' }], '')
  return (
    <div className="group/conv flex min-w-0 flex-col gap-2.5 rounded-lg border border-border bg-surface px-4 py-3" data-testid="thread" data-state={c.state} {...places.row}>
      <div className="flex min-h-6 min-w-0 items-center gap-2">
        <ThreadStateBadge state={c.state} />
        {!c.file && <span className="text-[12px] text-muted">General</span>}
        {c.round > 1 && <span className="text-[12px] text-muted">from round {c.round}</span>}
        {places.toggle && <span className="ml-auto flex-none">{places.toggle}</span>}
      </div>
      {places.list}
      <Turns c={c} />
      {c.draft && <ReplyDraft c={c} posting={posting} pick={pick} />}
      {!c.draft && c.answered && <ReplyDone answered={c.answered} />}
    </div>
  )
}

/** Flow's draft reply on a thread after a round, each choice acting at once: Post this reply sends it to GitHub (as
 * drafted, or as edited with Edit); Don't reply posts nothing, and the thread counts as handled for this round. Either
 * shows going up from the press, and a failure says why on the reply, with Try again. Its checkbox picks it to post
 * with others, as drafted. */
function ReplyDraft({ c, posting, pick }: { c: Conversation; posting: Posting; pick: Picking | null }) {
  const [editing, setEditing] = useState(false)
  const [body, setBody] = useState(c.draft!.text)
  const key = `reply:${c.id}`
  const st = posting.state[key]
  const [which, setWhich] = useState<'post' | 'skip' | null>(null)
  const send = (text: string | null) => {
    const reply = replyToPost(c, text)
    if (!reply) return
    setWhich(text === null ? 'skip' : 'post')
    setEditing(false)
    posting.postReply(key, reply)
  }
  const busy = Boolean(st?.busy)
  // Editing takes it out of the pick: an edited reply goes up from its own Post this reply.
  const edit = () => (setBody(c.draft!.text), setEditing(true), pick?.set(false))
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-md bg-surface-2 px-3 py-2" data-testid="reply-draft" data-intent-region="">
      <div className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted">
        {pick && <PickBox pick={{ ...pick, can: pick.can && !editing }} label={`Select the reply${c.file ? ` on ${placeName({ path: c.file, line: c.line })}` : ''}`} testid="reply-pick" />}
        <span className="font-medium text-text" data-testid="reply-label">Draft reply</span>
        {c.draft!.resolve && <span>· resolves the thread</span>}
        {busy && <span data-testid="reply-going">{which === 'skip' ? '· No reply this round' : '· Posting…'}</span>}
        {!editing && !busy && (
          <span className="ml-auto flex flex-none items-center gap-1">
            <Button size="sm" onClick={() => send(c.draft!.text)} data-testid="reply-post" data-intent="post.replies">Post this reply</Button>
            <Button variant="ghost" size="sm" onClick={edit} data-testid="reply-edit">Edit</Button>
            <Button variant="ghost" size="sm" onClick={() => send(null)} data-testid="reply-skip" data-intent="post.replies">Don't reply</Button>
          </span>
        )}
      </div>
      {editing ? (
        <div className="flex flex-col gap-2">
          <textarea className="min-h-16 w-full text-[13px]" value={body} onChange={(e) => setBody(e.target.value)} rows={3} autoFocus data-testid="reply-body" />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
            <Button size="sm" disabled={!body.trim()} title={body.trim() ? undefined : 'Write the reply first'} onClick={() => send(body)} data-testid="reply-save" data-intent="post.replies">Post this reply</Button>
          </div>
        </div>
      ) : (
        <div className="min-w-0 text-[13px] [&_p]:my-0.5" onDoubleClick={() => !busy && edit()}><Markdown text={c.draft!.text} /></div>
      )}
      {st && !st.busy && (
        <p role="alert" className="m-0 flex flex-wrap items-center gap-x-2 text-[12px] text-failed" data-testid="reply-error">
          {st.error}
          <Button variant="link" size="sm" className="text-[12px]" onClick={st.retry} data-testid="reply-retry">Try again</Button>
        </p>
      )}
    </div>
  )
}

/** What became of this round's drafted reply: posted (its words are the thread's last turn), with its link; or none. */
function ReplyDone({ answered }: { answered: NonNullable<Conversation['answered']> }) {
  if (!answered.text)
    return <p className="m-0 text-[12px] text-muted" data-testid="reply-done" data-done="skip">No reply this round, nothing posted.</p>
  return (
    <p className="m-0 flex items-center gap-1.5 text-[12px] text-muted" data-testid="reply-done" data-done="posted">
      <Badge tone="ready">Posted</Badge>
      {answered.resolved && <span>and resolved</span>}
      {answered.url && <Button variant="link" size="sm" className="text-[12px] text-muted" onClick={() => openGithub(answered.url!)} data-testid="reply-done-link">Open on GitHub</Button>}
    </p>
  )
}

/** A drafted comment's new words, as the card shows them the moment Save is pressed. */
function withDraft(s: TaskStatus, n: number, body: string): TaskStatus {
  const c = s.comments
  return c ? { ...s, comments: { ...c, drafts: (c.drafts ?? []).map((d) => (d.n === n ? { ...d, body } : d)) } } : s
}
