// The review card's panels (design.md sections 6 and 8): reading the change, the comment drafts and the follow-up.
// Everything comes from reviewView(); the panels only show it and send the person's choices back.
// The findings themselves are on the Findings tab (record/Findings.tsx).
import { unreadAsk } from '../../../shared/readmarks'
import { LoaderCircle } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  codeLink,
  drafting,
  draftsDue,
  draftWork,
  type ReviewView
} from '../../../shared/review'
import { currentRound, repliesToPost, repliesUndecided, reviewConversations, reviewSince, roundLine, type Conversation, type ReplyChoice } from '../../../shared/rounds'
import { ThreadStateBadge, Turns } from './Conversation'
import type { Draft, TaskStatus } from '../../../shared/types'
import { fileUrl, flow } from '../api'
import { Behaviour } from './behaviour/Behaviour'
import { Markdown } from './Markdown'
import { FileChip } from './panels'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { Confirm } from '../ui/confirm'
import { Banner, EmptyState } from '../ui/feedback'
import { couldnt } from '../../../shared/errors'
import { displayText, displayTitle } from '../../../shared/display'
import { openGithub } from './PrChip'
import { ProgressBar, useNow } from './Progress'
import { active, whenWords } from '../../../shared/progress'

import type { Toast } from '../starting'


// ------------------------------------------------------------------------------------------------ read

/** The Overview: the change read as behaviour (design.md sections 17 and 18), and before Flow's reading is ready, the PR
 * in the author's words with how far Flow has got. Asking about a part, or commenting on it, goes to the discussion.
 * The findings to decide are the Decisions tab's (QA 2026-12-13: one job per tab). */
export function OverviewPanel({ s }: { s: TaskStatus; v?: ReviewView }) {
  return (
    <div data-testid="read">
      <Behaviour task={s.task!.name} kind="review" s={s} session="discuss" />
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ comments

export function CommentsPanel({ s, v, toast, onChanged, onPost, onDraft, acting, canHold, postAsked, held, onHeld, unread = 0 }: { s: TaskStatus; v: ReviewView; toast: Toast; onChanged: () => void; onPost: (hold: number[]) => Promise<void>; /** Draft again. */ onDraft?: () => void; acting: boolean; canHold: boolean; /** Bumped by the top bar's Post review: ask first. */ postAsked: number; held: number[]; onHeld: (held: number[]) => void; /** Behaviours and decisions not read yet (design.md section 28): the Post question says so. */ unread?: number }) {
  const setHeld = onHeld
  const task = s.task!.name
  // What Save sent, shown until flow's status has caught up: `base` is the body flow had before, so once flow says
  // anything else the saved text gives way to it.
  const [saved, setSaved] = useState<Record<number, { body: string; base: string }>>({})
  const withSaved = (list: Draft[]) => list.map((d) => (saved[d.n] && saved[d.n].base === d.body ? { ...d, body: saved[d.n].body } : d))
  // The confirmation lists the drafts as flow has them when Post is pressed, never an older poll.
  const [confirm, setConfirm] = useState<Draft[] | null>(null)
  const [checking, setChecking] = useState(false)
  const drafts = withSaved(v.drafts)
  const ask = useRef<() => void>(undefined)
  useEffect(() => {
    if (postAsked) ask.current?.()
  }, [postAsked])
  // Claude drafts by itself once triage is applied, and again for the drafts a change to triage touched (only those).
  // While a test pass runs too: drafting is text only (design.md section 6). Starting it counts as drafting, so the
  // tab never shows the raised findings with nothing said about them.
  const due = draftsDue(v)
  const owed = due.ids.length + due.stale.length > 0
  const writing = drafting(s, v) || (acting && owed)
  const note = writing ? <DraftingNote s={s} count={due.ids.length + due.stale.length} again={due.stale.length > 0} />
    : owed ? <DraftFailed s={s} onDraft={onDraft} /> : null
  if (!drafts.length)
    return v.toDraft.length && v.stage === 'comments' ? (
      <div className="flex flex-col gap-3" data-testid="comments">
        {writing ? note : <DraftFailed s={s} onDraft={onDraft} always />}
        {!writing && (
          <EmptyState title={`You raised ${v.toDraft.length} finding${v.toDraft.length === 1 ? '' : 's'}`}
            line="Flow writes a comment for each; you edit them before anything goes up." />
        )}
      </div>
    ) : (
      <EmptyState title="No comments" line={v.triage.complete ? 'You dropped every finding.' : 'Comments are drafted for the findings you comment on.'} />
    )
  const unposted = drafts.filter((d) => !d.posted)
  const going = unposted.filter((d) => !held.includes(d.n))
  const posting = v.stage === 'comments'
  // Opens at once with what the card shows, then lists the drafts again as flow has them now; Post waits for that.
  const askPost = async () => {
    const pick = (list: Draft[]) => withSaved(list).filter((d) => !d.posted && !held.includes(d.n))
    setConfirm(pick(v.drafts))
    setChecking(true)
    try {
      const fresh = await flow().task(task)
      setConfirm((c) => (c ? pick(fresh.comments?.drafts ?? v.drafts) : c))
    } catch (e) {
      toast(couldnt('check the drafts', e))
    } finally {
      setChecking(false)
    }
  }

  ask.current = () => void (going.length && askPost())

  return (
    <div className="flex flex-col gap-3" data-testid="comments">
      {note}
      {v.moved && posting && <Banner tone="needs">The PR moved since you went through the findings. Check the drafts still match the code.</Banner>}
      {/* The count is the Next panel's and Post review's; the tab says it only once something is held back. */}
      {posting && unposted.length > 0 && held.length > 0 && (
        <p className="m-0 text-[12px] text-muted" data-testid="post-count">
          {going.length} comment{going.length === 1 ? '' : 's'} will go up, {held.length} held back.
        </p>
      )}
      {/* What is posted is on GitHub, and its thread on Follow-up: only what is still to post is listed here. */}
      {unposted.map((d) => (
        <DraftCard key={d.n} task={task} d={d} v={v} editable={posting && !d.posted && !d.stale} canHold={canHold} held={held.includes(d.n)} redrafting={writing}
          onHold={(h) => setHeld(h ? [...held, d.n] : held.filter((x) => x !== d.n))}
          onSave={async (body) => {
            const base = v.drafts.find((x) => x.n === d.n)?.body ?? d.body
            const r = await flow().editDraft(task, d.n, body)
            if (!r.ok) toast(couldnt('save the draft', r.error))
            else setSaved((m) => ({ ...m, [d.n]: { body, base } }))
            onChanged()
            return r.ok
          }} />
      ))}
      {confirm && (
        <Confirm testid="post-confirm" busy={acting || checking} className="w-[520px]"
          title={`Post ${confirm.length} comment${confirm.length === 1 ? '' : 's'} to #${v.pr?.number ?? ''}?`}
          action={`Post ${confirm.length} comment${confirm.length === 1 ? '' : 's'}`}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void onPost(unposted.filter((d) => held.includes(d.n)).map((d) => d.n)).then(() => setConfirm(null))}>
          <p className="m-0">They go up as one review from you{v.pr?.author ? `; ${v.pr.author} is notified` : ''}.</p>
          <div className="mt-3 flex max-h-[50vh] min-w-0 flex-col gap-2 overflow-y-auto overflow-x-hidden">
            {confirm.map((d) => <ConfirmItem key={d.n} d={d} />)}
          </div>
          {held.length > 0 && <p className="m-0 mt-2 text-[12px]">Held back, not posted: {unposted.filter((d) => held.includes(d.n)).map((d) => `#${d.n}`).join(', ')}</p>}
          {/* The soft gate: what is not read yet is said here, in the one question Post asks. */}
          {unread > 0 && <p className="m-0 mt-2 text-[12px] text-needs" data-testid="post-unread">{unreadAsk(unread, 'post')!.title}. You can post now, or first go through them with Next unread on Behaviour and Findings.</p>}
        </Confirm>
      )}
    </div>
  )
}

/** One comment in the Post confirmation: where, and its body as Markdown, three lines until asked for more (V8). */
function ConfirmItem({ d }: { d: Draft }) {
  const [all, setAll] = useState(false)
  const long = d.body.split('\n').length > 3 || d.body.length > 240
  return (
    // A long path or unbroken code in a comment wraps inside the dialog instead of pushing it wider (flow#30).
    <div className="min-w-0 rounded-md border border-border bg-surface px-3 py-2 text-text [overflow-wrap:anywhere]" data-testid="confirm-item">
      <div className="mb-1 break-all font-mono text-[11px] text-muted">{d.file ? `${d.file}${d.line ? `:${d.line}` : ''}` : 'General'}</div>
      <div className={cn('min-w-0 text-[13px] [&_code]:break-all [&_p]:m-0 [&_pre]:whitespace-pre-wrap', !all && 'line-clamp-3')}><Markdown text={d.body} /></div>
      {long && <button type="button" className="mt-1 cursor-pointer text-[12px] text-muted hover:text-text" onClick={() => setAll((v) => !v)}>{all ? 'Show less' : 'Show all'}</button>}
    </div>
  )
}

/** A comment draft: where it goes and what it is about, the body, and Edit and Hold back on hover. */
/**
 * Claude drafting the comments, where they will appear: "Drafting 3 comments… about 1 min left", with the bar of
 * `flow comments --draft-only`'s progress. Nothing goes to GitHub from here.
 */
function DraftingNote({ s, count, again }: { s: TaskStatus; count: number; again: boolean }) {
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
      <p className="m-0 text-[12px] text-muted">
        {again ? 'Only the drafts whose decision changed. Your other drafts, and your edits to them, stay as they are.'
          : 'They appear here for you to read and edit. Nothing goes to GitHub until you post them.'}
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
      {failed && w.output.length > 0 && (
        <details className="mt-1.5 text-[12px]">
          <summary className="cursor-pointer text-muted">What it last wrote</summary>
          <pre className="m-0 mt-1 whitespace-pre-wrap font-mono text-[11px]">{w.output.slice(-8).join('\n')}</pre>
        </details>
      )}
    </Banner>
  )
}

function DraftCard({ task, d, v, editable, canHold, held, onHold, onSave, redrafting }: { task: string; d: Draft; v: ReviewView; editable: boolean; canHold: boolean; held: boolean; onHold: (h: boolean) => void; onSave: (body: string) => Promise<boolean>; redrafting: boolean }) {
  const [editing, setEditing] = useState(false)
  const [body, setBody] = useState(d.body)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!editing) setBody(d.body)
  }, [d.body, editing])
  // What it is about leads: the findings' titles, never their keys.
  const about = d.ids.map((id) => displayTitle([...v.findings.values()].find((f) => f.id === id)?.title)).filter(Boolean).join('; ')
  const link = d.posted ? (d.url ?? d.link ?? v.pr?.url ?? null) : (d.link ?? codeLink(v.pr, d.file, d.line))
  return (
    <div className={cn('group/draft min-w-0 rounded-lg border border-border bg-surface px-4 py-3 transition-opacity duration-150', held && 'opacity-50')}
      data-testid="draft" data-held={held} data-posted={Boolean(d.posted)} data-stale={Boolean(d.stale)}>
      <div className="mb-1.5 flex min-h-6 min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-[12px] text-muted" title={about}>{about || (d.page ? `A comment on ${d.page}` : d.file ? 'A comment on the code' : 'A general comment')}</span>
        {d.posted && (link ? <button type="button" className="cursor-pointer" onClick={() => openGithub(link)}><Badge tone="ready">Posted</Badge></button> : <Badge tone="ready">Posted</Badge>)}
        {held && <span className="text-[12px] text-muted">Held back</span>}
        {d.stale && !d.posted && <span className="text-[12px] text-muted" data-testid="draft-stale">{redrafting ? 'Drafting it again…' : 'Its decision changed'}</span>}
        {/* Where it goes, beside Edit and Hold back: always there, quiet until the draft is hovered. */}
        {d.file && !editing && (
          <button type="button" onClick={() => link && openGithub(link)} disabled={!link} title={link ? 'Open on GitHub' : undefined} data-testid="draft-where"
            className="flex-none cursor-pointer opacity-55 transition-opacity duration-150 group-hover/draft:opacity-100 focus-visible:opacity-100 disabled:cursor-default"><FileChip file={d.file} line={d.line ?? undefined} /></button>
        )}
        {editable && !editing && (
          <span className="flex flex-none items-center gap-1">
            <Button variant="ghost" size="sm" onClick={() => setEditing(true)} data-testid="draft-edit">Edit</Button>
            {canHold && (
              <Button variant="ghost" size="sm" aria-pressed={held} onClick={() => onHold(!held)} data-testid="hold">{held ? 'Include' : 'Hold back'}</Button>
            )}
          </span>
        )}
      </div>
      {editing ? (
        <div className="flex flex-col gap-2">
          <textarea className="min-h-24 w-full text-[13px]" value={body} onChange={(e) => setBody(e.target.value)} rows={4} autoFocus data-testid="draft-body" />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => (setEditing(false), setBody(d.body))}>Cancel</Button>
            <Button variant="default" size="sm" loading={saving} disabled={!body.trim()}
              onClick={async () => {
                setSaving(true)
                if (await onSave(body.trim())) setEditing(false)
                setSaving(false)
              }} data-testid="draft-save">Save</Button>
          </div>
        </div>
      ) : (
        <div className="min-w-0 text-[13px] [&_p:last-child]:mb-0" onDoubleClick={() => editable && setEditing(true)}><Markdown text={d.body} /></div>
      )}
      {d.screenshot && <DraftShot task={task} shot={d.screenshot} page={d.page ?? null} posted={Boolean(d.posted)} link={link} />}
    </div>
  )
}

/** A comment made on a screen of the app shows its screenshot. GitHub's API takes no images, so once the comment is
 * posted the person adds the screenshot by hand: copy it here, paste it into the comment there. */
function DraftShot({ task, shot, page, posted, link }: { task: string; shot: { id: string; name: string }; page: string | null; posted: boolean; link: string | null }) {
  const src = fileUrl(task, `attachments/${shot.id}`)
  const [copied, setCopied] = useState<boolean | null>(null)
  const copy = async () => {
    try {
      let blob = await (await fetch(src)).blob()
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
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  return (
    <div className="mt-2 flex min-w-0 flex-col gap-2" data-testid="draft-screenshot">
      <img src={src} alt={`Screenshot of ${page ?? 'the page'}`} title={shot.name}
        className="max-h-56 max-w-full self-start rounded-md border border-border object-contain" />
      {posted && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted" data-testid="draft-screenshot-note">
          <span className="min-w-0">GitHub can't take images from Flow. Add this screenshot to the comment on GitHub yourself.</span>
          <Button variant="ghost" size="sm" onClick={() => void copy()} data-testid="copy-screenshot">
            {copied ? 'Copied' : 'Copy screenshot'}
          </Button>
          {link && <Button variant="ghost" size="sm" onClick={() => openGithub(link)}>Open on GitHub</Button>}
          {copied === false && <span>Couldn't copy it. Drag the image above instead.</span>}
        </div>
      )}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ follow-up

/** What the person said about each of Claude's replies this round, kept in this app until they post (per card and
 * round), so a reload does not lose their clicks. */
function useRoundChoices(task: string, round: number): [Record<string, ReplyChoice>, (id: string, c: ReplyChoice | null) => void] {
  const key = `flow.roundReplies.${task}.${round}`
  const [choices, set] = useState<Record<string, ReplyChoice>>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, ReplyChoice>
    } catch {
      return {}
    }
  })
  const change = (id: string, c: ReplyChoice | null) =>
    set((m) => {
      const next = { ...m }
      if (c) next[id] = c
      else delete next[id]
      try {
        localStorage.setItem(key, JSON.stringify(next))
      } catch {
        // Kept for as long as the card is open.
      }
      return next
    })
  return [choices, change]
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * The follow-up (design.md section 31): the review as rounds of back-and-forth. Once a round is read, the tab opens on
 * what it is for: a heading and one line (Flow drafted your replies; choose, edit, post together; nothing goes to
 * GitHub until you post), then a bar that stays at the top while you scroll, with what is chosen so far and Post. A
 * line says where the rounds stand; then each comment you posted is one conversation (what you said, what the author
 * did, what you replied) with its state in plain words, and Flow's draft reply on each: Post this reply, Edit, or
 * Don't reply. The round's new findings join the list. Post sends the replies and any new comments together, after
 * one confirmation.
 */
export function FollowupPanel({ s, v, toast, onChanged, onPostComments, postAsked, unread = 0, onViewChanges }: {
  s: TaskStatus
  v: ReviewView
  toast: Toast
  onChanged: () => void
  /** Posts the new comments (the review's own Post), after the replies. */
  onPostComments: () => Promise<void>
  /** Bumped by the Next panel's Post your replies: ask first. */
  postAsked: number
  unread?: number
  /** Opens View changes on what changed since your last review. */
  onViewChanges?: () => void
}) {
  const task = s.task!.name
  const list = useMemo(() => reviewConversations(v), [v])
  const line = roundLine(v, list)
  const round = currentRound(v)
  const [choices, choose] = useRoundChoices(task, round)
  const [confirm, setConfirm] = useState(false)
  const [posting, setPosting] = useState(false)
  const author = v.pr?.author ?? 'the author'
  const running = s.running?.some((r) => r.command === 'followup')
  const replies = repliesToPost(list, choices)
  const comments = v.drafts.filter((d) => !d.posted)
  const writing = replies.filter((r) => r.text)
  const undecided = repliesUndecided(list, choices).length
  const drafted = list.some((c) => c.draft)
  const findingsOpen = list.filter((c) => c.finding && !c.finding.raised && !choices[c.id]).length
  // The round is read and something waits on the person: the tab says what it is for, and Post sits at its top.
  const replying = v.stage === 'round' && !v.followup.author_pushed && !running && (drafted || findingsOpen > 0 || comments.length > 0)
  const canPost = v.stage === 'round' && !v.followup.author_pushed && (replies.length > 0 || comments.length > 0)
  // "2 replies and 1 comment": the top bar's Post and the question it opens say the same.
  const going = [writing.length && count(writing.length, 'reply', 'replies'), comments.length && count(comments.length, 'comment')].filter(Boolean).join(' and ')
  const postLabel = going ? `Post ${going}` : 'Post your replies'
  const progress = [
    going && `${going.replace(/comments?$/, (w) => `new ${w}`)} to post`,
    replies.length > writing.length && `${replies.length - writing.length} without a reply`,
    undecided + findingsOpen > 0 && `${undecided + findingsOpen} still to look at`
  ].filter(Boolean).join(' · ') || 'Nothing chosen yet'
  const ask = useRef<() => void>(undefined)
  ask.current = () => canPost && setConfirm(true)
  useEffect(() => {
    if (postAsked) ask.current?.()
  }, [postAsked])
  const kept = new Map((s.discuss?.points ?? []).filter((p) => p.finding).map((p) => [`${p.round}:${p.finding}`, p.id]))

  const post = async () => {
    setPosting(true)
    try {
      if (replies.length) {
        const r = await flow().postReplies(task, replies)
        if (!r.ok) return toast(couldnt('post your replies', r.error))
        if (r.value?.failed) return toast(`Not every reply went up: ${r.value.failed.error}`)
      }
      if (comments.length) await onPostComments()
      setConfirm(false)
      onChanged()
    } finally {
      setPosting(false)
    }
  }

  return (
    <div className="flex flex-col gap-4" data-testid="followup">
      {replying && (
        <div className="flex min-w-0 flex-col gap-1" data-testid="round-head">
          <h2 className="m-0 text-[15px] font-semibold">Reply to {author}'s changes</h2>
          <p className="m-0 text-[13px] text-muted" data-testid="round-intro">
            {drafted ? 'Flow drafted your replies. Choose the ones to post, edit any, then post them together.'
              : findingsOpen ? 'Flow found something new in what changed. Raise it as a comment or let it go, then post.'
              : 'Your new comments are ready.'}
            {' '}Nothing goes to GitHub until you post.
          </p>
        </div>
      )}
      {/* Stays at the top of the page while you scroll the threads, so Post is always one click away. */}
      {replying && (
        <div className="sticky top-0 z-10 -my-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-bg py-2" data-testid="round-post">
          <span className="min-w-0 flex-1 text-[12px] text-muted" data-testid="round-progress">{progress}</span>
          <Button size="sm" disabled={!canPost} onClick={() => setConfirm(true)} data-testid="round-post-button">{postLabel}</Button>
        </div>
      )}
      {line && (
        <div className="flex min-h-6 min-w-0 items-center gap-2 text-[12px] text-muted" data-testid="round-line">
          <span className="min-w-0 truncate">{line}</span>
          {onViewChanges && reviewSince(v) && (
            <Button variant="ghost" size="sm" className="ml-auto" onClick={onViewChanges} data-testid="round-changes">What changed</Button>
          )}
        </div>
      )}
      {running && <p role="status" className="m-0 inline-flex items-center gap-1.5 text-[12px] text-muted" data-testid="round-checking"><LoaderCircle className="size-3 animate-spin" aria-hidden />Checking each of your comments against what changed…</p>}
      {!list.length && !running && (
        <EmptyState title="Waiting on the author" line={`When ${author} pushes or replies, your comments show what they did.`} />
      )}
      {list.length > 0 && (
        <div className="flex flex-col gap-3" data-testid="threads">
          {list.map((c) => (
            <ConversationCard key={c.id} task={task} c={c} v={v} s={s} choice={choices[c.id] ?? null} onChoose={(x) => choose(c.id, x)}
              keptAs={c.finding ? kept.get(`${c.finding.round}:${c.finding.id}`) ?? null : null} onChanged={onChanged} toast={toast} />
          ))}
        </div>
      )}
      {confirm && (
        <Confirm testid="round-confirm" busy={posting} className="w-[520px]"
          title={`Post your replies to #${v.pr?.number ?? ''}?`}
          action={postLabel}
          onCancel={() => setConfirm(false)} onConfirm={() => void post()}>
          <p className="m-0">They go up from you{v.pr?.author ? `; ${v.pr.author} is notified` : ''}.</p>
          <div className="mt-3 flex max-h-[50vh] min-w-0 flex-col gap-2 overflow-y-auto overflow-x-hidden">
            {writing.map((r) => {
              const c = list.find((x) => x.id === r.id)
              return (
                <div key={r.id} className="rounded-md border border-border bg-surface px-3 py-2 text-text" data-testid="confirm-reply">
                  <div className="mb-1 font-mono text-[11px] text-muted">Reply on {c?.file ? `${c.file}${c.line ? `:${c.line}` : ''}` : 'your comment'}{r.resolve ? ', then resolve it' : ''}</div>
                  <div className="text-[13px] [&_p]:m-0"><Markdown text={r.text} /></div>
                </div>
              )
            })}
            {comments.map((d) => <ConfirmItem key={d.n} d={d} />)}
          </div>
          {replies.length > writing.length && <p className="m-0 mt-2 text-[12px]">{replies.length - writing.length} left as {replies.length - writing.length === 1 ? 'it is' : 'they are'}, nothing posted.</p>}
          {undecided > 0 && <p className="m-0 mt-2 text-[12px]">{count(undecided, 'reply', 'replies')} you haven't chosen yet stay for later.</p>}
          {unread > 0 && <p className="m-0 mt-2 text-[12px] text-needs" data-testid="post-unread">{unreadAsk(unread, 'post')!.title}. You can post now, or first go through them with Next unread on Behaviour and Findings.</p>}
        </Confirm>
      )}
    </div>
  )
}

/** One thread: its state, where it is, the turns, and after a round Claude's reply (or, for a new finding, Raise it). */
function ConversationCard({ task, c, v, s, choice, onChoose, keptAs, onChanged, toast }: {
  task: string
  c: Conversation
  v: ReviewView
  s: TaskStatus
  choice: ReplyChoice | null
  onChoose: (c: ReplyChoice | null) => void
  keptAs: string | null
  onChanged: () => void
  toast: Toast
}) {
  const link = c.url ?? codeLink(v.pr, c.file, c.line)
  const f = c.finding
  return (
    <div className="group/conv flex min-w-0 flex-col gap-2.5 rounded-lg border border-border bg-surface px-4 py-3" data-testid="thread" data-state={c.state} data-finding={Boolean(f)}>
      <div className="flex min-h-6 min-w-0 items-center gap-2">
        {f ? <Badge className="flex-none" data-testid="thread-state" data-state="new">New in round {c.round}</Badge> : <ThreadStateBadge state={c.state} />}
        {c.file ? (
          <button type="button" onClick={() => link && openGithub(link)} disabled={!link} title={link ? 'Open on GitHub' : undefined}
            className="flex-none cursor-pointer disabled:cursor-default" data-testid="thread-where">
            <FileChip file={c.file} line={c.line ?? undefined} />
          </button>
        ) : <span className="text-[12px] text-muted">General</span>}
        {!f && c.round > 1 && <span className="text-[12px] text-muted">from round {c.round}</span>}
      </div>
      {f ? <NewFinding task={task} f={f} v={v} s={s} keptAs={keptAs} choice={choice} onChoose={onChoose} onChanged={onChanged} toast={toast} /> : <Turns c={c} />}
      {c.draft && <ReplyDraft c={c} choice={choice} onChoose={onChoose} />}
    </div>
  )
}

/** Flow's draft reply on a thread after a round: Post this reply (as drafted), Edit (then post), or Don't reply (nothing
 * posted, the thread counts as handled). Choosing only marks it; the tab's Post sends what is chosen. */
function ReplyDraft({ c, choice, onChoose }: { c: Conversation; choice: ReplyChoice | null; onChoose: (c: ReplyChoice | null) => void }) {
  const [editing, setEditing] = useState(false)
  const text = choice?.keep ? (choice.text ?? c.draft!.text) : c.draft!.text
  const [body, setBody] = useState(text)
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5 rounded-md bg-surface-2 px-3 py-2', choice && !choice.keep && 'opacity-60')} data-testid="reply-draft" data-choice={choice ? (choice.keep ? 'keep' : 'skip') : 'open'}>
      <div className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted">
        <span className="font-medium text-text" data-testid="reply-label">{choice?.keep ? 'Your reply' : 'Draft reply'}</span>
        {c.draft!.resolve && <span>· resolves the thread</span>}
        <span className="ml-auto flex flex-none items-center gap-1">
          {!choice && !editing && <>
            <Button size="sm" onClick={() => onChoose({ keep: true })} data-testid="reply-keep">Post this reply</Button>
            <Button variant="ghost" size="sm" onClick={() => (setBody(text), setEditing(true))} data-testid="reply-edit">Edit</Button>
            <Button variant="ghost" size="sm" onClick={() => onChoose({ keep: false })} data-testid="reply-skip">Don't reply</Button>
          </>}
          {choice && <>
            <span className={choice.keep ? 'text-ready' : ''} data-testid="reply-choice">{choice.keep ? 'Will be posted' : 'No reply, nothing posted'}</span>
            <Button variant="ghost" size="sm" onClick={() => onChoose(null)} data-testid="reply-undo">Undo</Button>
          </>}
        </span>
      </div>
      {editing ? (
        <div className="flex flex-col gap-2">
          <textarea className="min-h-16 w-full text-[13px]" value={body} onChange={(e) => setBody(e.target.value)} rows={3} autoFocus data-testid="reply-body" />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
            <Button size="sm" disabled={!body.trim()} onClick={() => (onChoose({ keep: true, text: body.trim() }), setEditing(false))} data-testid="reply-save">Post this reply</Button>
          </div>
        </div>
      ) : (
        <div className="min-w-0 text-[13px] [&_p]:my-0.5" onDoubleClick={() => !choice && (setBody(text), setEditing(true))}><Markdown text={text} /></div>
      )}
    </div>
  )
}

/** A finding the round's own review raised: what it is and Claude's fix; Raise it keeps it as a comment, which Claude
 * then drafts and Post sends with the replies. */
function NewFinding({ task, f, v, s, keptAs, choice, onChoose, onChanged, toast }: {
  task: string
  f: NonNullable<Conversation['finding']>
  v: ReviewView
  s: TaskStatus
  keptAs: string | null
  choice: ReplyChoice | null
  onChoose: (c: ReplyChoice | null) => void
  onChanged: () => void
  toast: Toast
}) {
  const [busy, setBusy] = useState(false)
  const draft = keptAs ? v.drafts.find((d) => d.ids.includes(keptAs)) : undefined
  const raise = async () => {
    setBusy(true)
    const r = await flow().raiseFinding(task, f.id)
    setBusy(false)
    if (!r.ok) toast(couldnt('keep it as a comment', r.error))
    onChanged()
  }
  const let_go = choice && !choice.keep
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', let_go && 'opacity-60')} data-testid="new-finding" data-raised={f.raised}>
      <div className="text-[13px] font-medium">{displayTitle(f.title)}</div>
      {f.fix && <div className="text-[12px] text-muted">{displayText(f.fix)}</div>}
      {f.raised ? (
        draft ? (
          <div className="flex min-w-0 flex-col gap-1 rounded-md bg-surface-2 px-3 py-2" data-testid="new-comment">
            <span className="text-[12px] text-muted"><span className="font-medium text-text">Your new comment</span> · drafted by Flow{draft.posted ? ', posted' : ''}</span>
            <div className="min-w-0 text-[13px] [&_p]:my-0.5"><Markdown text={draft.body} /></div>
          </div>
        ) : <span className="text-[12px] text-muted" data-testid="new-comment-drafting">{drafting(s, v) ? 'Drafting the comment…' : 'Kept. Flow drafts the comment next.'}</span>
      ) : (
        <div className="flex items-center gap-1">
          {let_go ? <>
            <span className="text-[12px] text-muted">Not raised</span>
            <Button variant="ghost" size="sm" onClick={() => onChoose(null)}>Undo</Button>
          </> : <>
            <Button variant="outline" size="sm" loading={busy} onClick={() => void raise()} data-testid="finding-raise">Raise it</Button>
            <Button variant="ghost" size="sm" onClick={() => onChoose({ keep: false })} data-testid="finding-drop">Let it go</Button>
          </>}
        </div>
      )}
    </div>
  )
}
