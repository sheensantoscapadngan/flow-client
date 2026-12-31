// Review comments (design.md section 21): the review comments on the person's own PR that asked for something, on the
// card's Decisions tab, in place of the PR's raw feed. Flow reads each one ahead and checks it against the code; it
// never decides, edits or posts by itself. The comments that wait on the person come one at a time: who said it and
// where, what they ask, Flow's read with its evidence, and the suggested choice; then Fix it (made in the background,
// then checked), Push back (asks why in a line, drafts the reply in the person's words and checks the reason against
// the code), Answer (a reply, no code change) or Skip, each acting at once, with Adjust and Ask. A chosen comment
// folds to one row with its state and reply; a reply goes up per row, or several with one confirm (the rows' boxes).
// Nothing here is ever disabled because other work runs (lib/flowintent.py post.replies). "All n on GitHub" keeps
// everything else a click away.
import { ChevronRight, ExternalLink } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import {
  answeredState, commentState, commentsNeed, decided, decidedLine, decisionsFor, fileOf, fixMessage, groupsOf, postedElsewhere, postFailures,
  postNote, pushFile, pushBackHolds, replyMissing, STATE_WORDS, SUGGEST_WORDS, threadsOf, toPosted, whereOf, type AddressAction, type AddressView,
  type CommentsNeed, type CommentState, type ReviewThread, type ThreadGroup
} from '../../../../shared/address'
import { threadDecided, threadUndone } from '../../../../shared/address-overlay'
import { couldnt } from '../../../../shared/errors'
import { toWorking, type Working } from '../../../../shared/progress'
import type { TaskStatus } from '../../../../shared/types'
import { flow } from '../../api'
import { cancelRequest, intentsOf, useIntent, type IntentView } from '../../intent'
import { useResource } from '../../resource'
import { address, readAddressFresh, taskStatus } from '../../resources'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { cn } from '../../ui/cn'
import { useEscape } from '../../ui/escape'
import { Freshness, Skeleton } from '../../ui/feedback'
import { registerBehaviourSlots } from '../behaviour/slots'
import { CopyCommand } from '../Inbox'
import { useInlineAsk } from '../InlineAsk'
import { OnGithub } from '../PrDetails'
import { openGithub } from '../PrChip'
import { ProgressLine } from '../Progress'
import { useCodePlaces, type CodePlace } from '../CodePlaces'
import { refreshInbox, useMinePr } from './mine'
import { addressConversation, reviewerRound } from '../../../../shared/rounds'
import { toPrDetails } from '../../../../shared/github'
import { privateNote } from '../../../../shared/private'
import { ThreadStateBadge, Turns } from '../Conversation'
import { A_TERMINAL } from '../../os'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const said = (t: ReviewThread) => t.comments.at(-1)?.body.trim() ?? ''
const who = (t: ReviewThread) => t.comments.at(-1)?.author ?? 'someone'
const firstLine = (text: string) => text.split('\n').find((l) => l.trim())?.trim() ?? ''

/** How often the comments are read while Decisions shows them (the engine serves what it saved, and asks GitHub at
 * most once a minute itself), and while Flow reads them ahead. */
const ADDRESS_MS = 60_000
const MOVING_MS = 4000

/** The card's address view (renderer/src/resources.ts): what was last read shows at once, on every return to the
 * tab; read when the inbox says its PR has threads waiting (and again as that number moves), and every few seconds
 * while Flow is still reading them. A failed read keeps the threads and says so quietly (Freshness). */
function useAddress(task: string, waiting: number, steady: number | null = ADDRESS_MS) {
  const stored = address.get(task).value
  const st = useResource(address, task, { every: stored?.preparing ? MOVING_MS : steady, arg: undefined, on: waiting > 0 || Boolean(stored?.threads.length || stored?.answered.length) })
  const { refresh } = st
  const counted = useRef(waiting)
  useEffect(() => {
    if (waiting !== counted.current && counted.current > 0 && waiting > 0) refresh()
    counted.current = waiting
  }, [waiting, refresh])
  const view = st.value ?? null
  const freshness = { failing: st.note || Boolean(view?.refreshError), at: view?.fetchedAt ?? st.at, changed: st.changed }
  return { view, freshness }
}

/** What the comments on the card's PR need of the person, for the Decisions tab's count and the Next panel: the same
 * reading the list goes by. Null until the comments were read once (the inbox's count stands in). */
export function useCommentsNeed(task: string, s: TaskStatus | undefined): CommentsNeed | null {
  const mine = useMinePr(s)
  const { view } = useAddress(task, mine?.waiting ?? 0, null)
  return view ? commentsNeed(view) : null
}

/** The clicks here (shared/intent.ts kinds): each shows on its row at once, laid over the view (intent.ts). */
const ADDRESS_KINDS = new Set(['address.decide', 'address.undo', 'address.redraft', 'address.push_back', 'fix.make', 'post.replies'])
const POST = 'address-post'
const fixTarget = (key: string) => `fix:${key}`

/**
 * Posting replies, as a request on the card: never refused, whatever runs. The card's owner starts it at once, or
 * keeps it waiting for what really conflicts with committing and pushing (an edit in progress, a check of the fixes,
 * a fix its reply describes), running an owed check of the edits first (lib/flowintent.py post.replies). `request` is
 * the click while it waits (its line says for what, with Cancel) or fails; the comments are read again once a post
 * that waited has ended.
 */
function usePost(task: string) {
  const { run, all } = useIntent(task)
  const request = all.find((v) => v.target === POST && v.kind === 'post.replies' && v.phase !== 'done') ?? null
  const waited = useRef<string | null>(null)
  if (request?.phase === 'saved') waited.current = request.id
  // A post that waited goes on in the background: it is over once neither its saved line nor its work is on the card.
  const over = useSyncExternalStore((cb) => taskStatus.listen(task, cb), () => {
    const id = waited.current
    const st = taskStatus.get(task).value
    return Boolean(id) && request?.id !== id && !(st?.entries ?? []).some((e) => e.intent === id)
  })
  useEffect(() => {
    if (!over) return
    waited.current = null
    refreshInbox()
    void readAddressFresh(task)
  }, [over, task])
  const send = (list: { key: string; text: string }[], onAnswer: (a: { state: string; result?: unknown }) => void) =>
    run('post.replies', { replies: list.map(({ key, text }) => ({ key, text })), push: true }, { target: POST, line: true, onAnswer })
  return { send, request }
}

/** A post's click while it waits, where it was clicked: what it waits for or does first, and Cancel. */
function PostWaiting({ request }: { request: IntentView | null }) {
  if (request?.phase !== 'saved') return null
  return (
    <div className="flex flex-wrap items-center gap-x-2 text-[12px] text-muted" data-testid="post-waiting" role="status">
      <span className="min-w-0">{request.line}</span>
      <Button variant="link" size="sm" className="h-auto p-0 text-[12px]" onClick={request.cancel} data-testid="post-waiting-cancel">Cancel</Button>
    </div>
  )
}

/** One reply that can go up: the thread it answers and its words. */
interface Postable { key: string; text: string; thread: ReviewThread }

const postableOf = (v: AddressView): Postable[] =>
  v.waiting.map((k) => v.threads.find((t) => t.key === k)).filter((t): t is ReviewThread => Boolean(t?.reply && !t.posted))
    .map((t) => ({ key: t.key, text: t.reply!, thread: t }))

export function ReviewComments({ task, s }: { task: string; s: TaskStatus }) {
  const mine = useMinePr(s)
  const { view, freshness } = useAddress(task, mine?.waiting ?? 0)
  const { run, all } = useIntent(task)
  const { send: sendPost, request: postRequest } = usePost(task)
  const inline = useInlineAsk()
  const [note, setNote] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [confirm, setConfirm] = useState<Postable[] | null>(null)
  const [fixW, setFixW] = useState<Record<string, Working | null>>({})
  const details = toPrDetails(s.pr)
  const allOnGithub = details?.comments && details.links.conversation
    ? <OnGithub url={details.links.conversation} label={`All ${details.comments.count} on GitHub`} /> : null
  if (!view || (!view.threads.length && !view.answered.length)) return allOnGithub ? <Section freshness={null} github={allOnGithub} empty /> : null

  const need = commentsNeed(view)
  const groups = groupsOf(view)
  const made = (g: ThreadGroup) => threadsOf(g).some((t) => t.made)
  // The groups as read here (commentsNeed reads its own): the one to choose on is the first that waits on a choice.
  const current = groups.find((g) => need.needs.some((n) => n.lead.key === g.lead.key) && !decided(g) && !made(g))
  // "2 of 3": where the person is in the comments gone through one by one (an earlier Flow's fix waits on its row).
  const through = groups.filter((g) => !made(g))
  const busy = (key: string, kind: string) => all.some((v) => v.target === key && v.kind === kind && v.phase !== 'failed' && v.phase !== 'done')
  const fixing = (key: string) => all.some((v) => v.target === fixTarget(key) && v.kind === 'fix.make' && v.phase !== 'failed' && v.phase !== 'done')
  const failures = all.filter((v) => v.phase === 'failed' && ADDRESS_KINDS.has(v.kind))
  const postable = postableOf(view)

  const decideThreads = (list: { key: string; action: AddressAction; reply: string }[], o: { applied?: boolean; pushBack?: boolean } = {}) => {
    for (const d of list)
      run('address.decide', { key: d.key, action: d.action, reply: d.reply, note: 'decided in the app', ...(o.applied ? { applied: true } : {}),
        ...(o.pushBack ? { push_back: true } : {}) }, {
        target: d.key, line: true, address: (v) => threadDecided(v, d.key, d.action, d.reply, Boolean(o.applied), Boolean(o.pushBack)),
        onAnswer: (a) => a.state === 'done' && d.action === 'skip' && refreshInbox()
      })
  }

  // Fix it: decided at once, then made in the background by the card's discussion, which checks its own edits; once
  // made and checked, its reply can go up with it.
  const makeFix = (g: ThreadGroup) => {
    const threads = threadsOf(g)
    const key = g.lead.key
    setFixW((w) => ({ ...w, [key]: null }))
    run('fix.make', {}, {
      target: fixTarget(key), line: true,
      via: async () => {
        let failed: string | null = null
        const r = await flow().fix(task, null, (l) => {
          if (l.type === 'flow' && l.event === 'progress') setFixW((w) => ({ ...w, [key]: toWorking(l) }))
          if (l.type === 'flow' && l.event === 'exit' && Number(l.code ?? 0)) failed = String(l.error ?? 'The fix stopped.')
        }, { message: fixMessage(threads), noNext: true })
        setFixW((w) => ({ ...w, [key]: null }))
        if (!r.ok || failed) {
          // A post clicked to go once this is made waits for it no more: it is taken back, and the fix's own failure is
          // said here with Try again.
          for (const v of intentsOf(task)) if (v.kind === 'post.replies' && v.phase === 'saved') cancelRequest(task, v.id)
          return { ok: false, error: r.error ?? failed ?? undefined }
        }
        // Made: each comment's reply as chosen (read now, so a reply written meanwhile stands), else its own draft.
        const now = address.get(task).value?.threads ?? []
        decideThreads(decisionsFor(g, 'fix', fixReply(g)).map((d) => ({ ...d, reply: now.find((x) => x.key === d.key)?.reply || d.reply })), { applied: true })
        return { ok: true }
      }
    })
  }

  const choose = (g: ThreadGroup, act: AddressAction, reply?: string) => {
    if (act === 'fix') {
      decideThreads(decisionsFor(g, 'fix', reply ?? fixReply(g)))
      makeFix(g)
    } else decideThreads(decisionsFor(g, act, reply))
  }

  // The reply Flow drafted for a thread, once a redraft or a push back is done: from its answer when it carries the
  // view, else from the comments read again (a slow request answers only that it ended).
  const draftOf = async (result: unknown, key: string): Promise<string | null> => {
    const from = (v: AddressView | null | undefined) => v?.threads?.find((x) => x.key === key)?.proposal?.reply || null
    // A push back answers with the new proposal itself; a redraft with the view.
    const r = result as (AddressView & { reply?: string }) | undefined
    const said = from(r) ?? (typeof r?.reply === 'string' && r.reply ? r.reply : null)
    await readAddressFresh(task)
    return said ?? from(address.get(task).value)
  }

  // Push back: Flow drafts the reply in the person's words and checks their reason against the code; the comment is
  // then theirs as pushed back, with the draft as its reply (and what the code says otherwise, before it goes up).
  // Every comment of the group asking the same thing gets the same reply.
  const pushBack = (g: ThreadGroup, reason: string) => {
    const t = g.lead
    run('address.push_back', { key: t.key, reason }, {
      target: t.key, line: true,
      onAnswer: (a) => {
        if (a.state !== 'done') return
        void draftOf(a.result, t.key).then((next) => next && decideThreads(threadsOf(g).map((x) => ({ key: x.key, action: 'reply' as const, reply: next })), { pushBack: true }))
      }
    })
  }

  const redraft = (t: ReviewThread, hint: string, then?: AddressAction) =>
    run('address.redraft', { key: t.key, hint }, {
      target: t.key, line: true,
      onAnswer: (a) => {
        if (a.state !== 'done') return
        void draftOf(a.result, t.key).then((next) => then && next && decideThreads([{ key: t.key, action: then, reply: next }]))
      }
    })

  // A fix an earlier Flow made by itself: keep it (your decision, as made), or take it out of the code; for every
  // comment of the group it answers.
  const keep = (g: ThreadGroup) =>
    decideThreads(threadsOf(g).filter((t) => t.made).map((t) => ({ key: t.key, action: 'fix' as const, reply: t.reply || fixReply(g) })), { applied: true })
  const takeOut = (g: ThreadGroup) => {
    for (const t of threadsOf(g).filter((x) => x.made)) run('address.undo', { key: t.key }, { target: t.key, line: true, address: (v) => threadUndone(v, t.key) })
  }

  // Post: the confirm sheet shows exactly what goes up; a fix a reply describes that is not made yet is made first
  // (the post waits for it), and one that waits says so where it was clicked.
  const post = (list: Postable[]) => {
    setConfirm(null)
    setNote(null)
    setPicked(new Set())
    for (const g of groups) if (threadsOf(g).some((t) => list.some((p) => p.key === t.key) && t.decision?.decision === 'fix' && t.decision.status !== 'applied' && !fixing(g.lead.key))) makeFix(g)
    sendPost(list, (a) => {
      if (a.state !== 'done') return
      const n = postedNote(toPosted(a.result), list)
      if (n) setNote(n)
      refreshInbox()
      void readAddressFresh(task)
    })
  }

  // The comments chosen on (or an earlier Flow's fix to keep or take out), each folded to its row; the ones still to
  // come wait their turn as "n of m".
  const rows = groups.filter((g) => g !== current && (decided(g) || made(g)))
  const answered = view.answered
  const pickedList = postable.filter((p) => picked.has(p.key))
  const yours = need.needs.length
  const line = yours ? `${plural(need.comments, 'comment')} ${need.comments === 1 ? 'waits' : 'wait'} on you${view.preparing ? ' · Flow is reading them' : ''}`
    : view.preparing ? 'Flow is reading them' : null
  const unmade = (list: Postable[]) => list.filter((p) => p.thread.decision?.decision === 'fix' && p.thread.decision.status !== 'applied').length

  return (
    <Section freshness={<Freshness {...freshness} couldnt="Couldn't check for new comments just now" />} github={allOnGithub} line={line}>
      <div className="flex flex-col gap-3" data-testid="review-comments-list" data-intent-region="">
        {note && <div className="text-[12px] text-failed" data-testid="reviewers-error">{note}</div>}
        {/* A linked repository's PR that could not be read just now: its comments stay as last read, and it says so. */}
        {view.prs.filter((p) => p.error && !p.primary).map((p) => (
          <div key={p.name ?? p.url} className="text-[12px] text-muted" data-testid="pr-unread">
            Couldn’t read the comments on {p.name}’s PR just now: they’re as last read.
          </div>
        ))}
        {failures.map((f) => (
          <div key={f.id} className="flex flex-wrap items-center gap-x-2 text-[12px] text-failed" role="alert" data-testid="reviewers-error">
            <span className="min-w-0">{f.line}</span>
            <Button variant="link" size="sm" className="h-auto p-0 text-[12px]" onClick={f.retry} data-testid="reviewers-retry">Try again</Button>
            <Button variant="link" size="sm" className="h-auto p-0 text-[12px] text-muted" onClick={f.dismiss}>Dismiss</Button>
          </div>
        ))}
        {current && (
          <Choosing key={current.lead.key} g={current} at={through.indexOf(current) + 1} of={through.length}
            me={details?.author?.login ?? null} onChoose={choose} onPushBack={pushBack} onRedraft={(t, hint) => redraft(t, hint)}
            pushingBack={busy(current.lead.key, 'address.push_back')} redrafting={busy(current.lead.key, 'address.redraft')}
            onAsk={(el) => inline?.open(el, {
              key: `pr:${current.lead.id}`, task, suggestions: ['Is the reviewer right?', 'What would the fix change?', 'Say the reply differently'],
              quote: { text: `${who(current.lead)} on ${whereOf(current.lead)}: “${said(current.lead)}”`, where: 'Review comments', about: null, item: null }
            })} />
        )}
        {(rows.length > 0 || answered.length > 0) && (
          <ul className="m-0 flex list-none flex-col divide-y divide-border rounded-lg border border-border bg-surface p-0" data-testid="comment-rows">
            {rows.map((g) => {
              const t = g.lead
              const state = commentState(t, fixing(t.key))
              // The group's replies go up together: one row, one Post, one box.
              const mine = state === 'fix_made' ? [] : postable.filter((x) => threadsOf(g).some((y) => y.key === x.key))
              const on = mine.length > 0 && mine.every((x) => picked.has(x.key))
              return (
                <CommentRow key={t.key} state={state} who={who(t)} where={placeOf(t)} url={t.url} what={t.proposal?.about || firstLine(said(t))}
                  also={g.also.length} reply={t.reply} posted={t.posted} objection={pushBackHolds(t.proposal) ? null : t.proposal?.pushBack?.objection ?? null}
                  progress={fixW[t.key] ?? null}
                  pick={mine.length ? { on, set: (v) => setPicked((x) => { const n = new Set(x); for (const m of mine) if (v) n.add(m.key); else n.delete(m.key); return n }) } : null}
                  onPost={mine.length ? () => setConfirm(mine) : undefined}
                  missing={replyMissing(t) ? <ReplyMissing t={t} onUse={(l) => decideThreads(l)} onRedraft={redraft} redrafting={busy(t.key, 'address.redraft')} /> : null}
                  made={state === 'fix_made' ? { keep: () => keep(g), takeOut: () => takeOut(g), undoing: busy(t.key, 'address.undo') } : null}
                  onFix={state === 'to_fix' ? () => makeFix(g) : undefined} />
              )
            })}
            {answered.map((a) => <CommentRow key={a.key} state={answeredState(a)} who={a.author ?? 'someone'} where={placeOf(a)} url={a.url}
              what={a.about || firstLine(a.said ?? '') || 'A review comment'} also={0} reply={a.text} posted note={privateNote(a.private)} objection={null} progress={null} pick={null} made={null} missing={null} />)}
          </ul>
        )}
        <PostWaiting request={postRequest} />
        {pickedList.length > 0 && postRequest?.phase !== 'saved' && (
          <div className="flex flex-wrap items-center gap-2" data-testid="post-picked">
            <Button size="sm" variant="default" onClick={() => setConfirm(pickedList)} data-testid="post-replies" data-intent="post.replies">
              Post {plural(pickedList.length, 'reply', 'replies')} and push
            </Button>
            <span className="text-[12px] text-muted" data-testid="post-held">{unmade(pickedList) ? `Posting makes the ${unmade(pickedList) === 1 ? 'fix' : `${unmade(pickedList)} fixes`} first` : postNote(view, 0) ?? 'Nothing goes to GitHub until you post.'}</span>
          </div>
        )}
      </div>
      {confirm && <PostSheet view={view} list={confirm} onCancel={() => setConfirm(null)} onPost={() => post(confirm)} />}
    </Section>
  )
}

/** The reply a fix posts once it is made, when Flow's read suggested no fix (it is the person's choice). */
const fixReply = (g: ThreadGroup) => (g.lead.proposal?.action === 'fix' && g.lead.proposal.reply) || 'Done.'

/** Where the comments sit on the Decisions tab: a heading, the way to all of them on GitHub, then the list. */
function Section({ line, freshness, github, empty, children }: { line?: string | null; freshness: ReactNode; github: ReactNode; empty?: boolean; children?: ReactNode }) {
  return (
    <section className="flex flex-col gap-2" data-testid="reviewers-section">
      <div className="flex items-baseline gap-2">
        <h3 className="m-0 text-[12px] font-medium text-muted" data-testid="reviewers-title">Review comments</h3>
        {freshness}
        <span className="flex-1" />
        {github}
      </div>
      {!empty && (
        <div className="flex flex-col gap-3 rounded-[10px] border border-border bg-surface p-4" data-testid="needs-item" data-needs="reviewers">
          {line && <div className="text-[13px] text-muted" data-testid="reviewers-line">{line}</div>}
          {children}
        </div>
      )}
    </section>
  )
}

const TONE: Record<CommentState, string> = {
  waiting: 'text-needs', fix_made: 'text-needs', to_fix: 'text-muted', fixing: 'text-running', fixed: 'text-ready', pushed_back: 'text-text',
  answered: 'text-text', skipped: 'text-muted', answered_github: 'text-ready'
}

/** Where a reviewer's comment is in the code, as a place: none for a comment on the pull request as a whole. */
const placeOf = (t: { repo: string | null; path: string | null; line: number | null }): CodePlace | null =>
  (t.path ? { repo: t.repo, path: t.path, line: t.line } : null)

/** A comment the person chose on, folded to one row: its state, who, what they asked, the reply (drafted or posted),
 * and what is left to do on it: Post (or its box, to post several with one confirm), Keep or Take it out for a fix an
 * earlier Flow made, Try the fix again. Where it is in the code waits behind its `</>` control, opening on GitHub. */
export function CommentRow({ state, who: by, where, url, what, also, reply, posted, note, objection, progress, pick, onPost, made, missing, onFix }: {
  state: CommentState
  who: string
  where: CodePlace | null
  url: string | null
  what: string
  also: number
  reply: string | null
  posted: boolean
  /** Under a posted reply: what Flow replaced in it before posting (shared/private.ts). */
  note?: string | null
  objection: string | null
  progress: Working | null
  pick: { on: boolean; set: (on: boolean) => void } | null
  onPost?: () => void
  made: { keep: () => void; takeOut: () => void; undoing: boolean } | null
  missing: ReactNode
  onFix?: () => void
}) {
  const places = useCodePlaces([{ places: where ? [{ ...where, open: url ? () => openGithub(url) : null }] : [] }], 'mt-1')
  return (
    <li className="flex min-w-0 items-start gap-2 px-3 py-2 text-[13px]" data-testid="comment-row" data-state={state} data-intent-region="" {...places.row}>
      <span className="mt-0.5 w-4 flex-none">{pick && <Checkbox checked={pick.on} onChange={(e) => pick.set(e.currentTarget.checked)} aria-label="Post this reply with others" data-testid="comment-pick" />}</span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <span className={cn('flex-none text-[12px] font-medium', TONE[state])} data-testid="comment-state">{STATE_WORDS[state]}</span>
          <span className="min-w-0 truncate" data-testid="comment-what">{what}</span>
          {also > 0 && <span className="flex-none text-muted">· {plural(also + 1, 'comment')}</span>}
        </div>
        <div className="mt-0.5 text-[12px] text-muted" data-testid="comment-who">{by}</div>
        {reply && (
          <div className="mt-0.5 text-[12px] text-muted" data-testid="comment-reply">
            <span className="font-medium text-text">{posted ? 'Posted: ' : 'Reply: '}</span>“{reply}”
          </div>
        )}
        {reply && posted && note && <div className="mt-0.5 text-[12px] text-muted" data-testid="comment-private">{note}</div>}
        {objection && <div className="mt-0.5 text-[12px] text-needs" data-testid="comment-objection">The code says otherwise: {objection}</div>}
        {progress && <ProgressLine w={progress} className="mt-1 max-w-[420px]" />}
        {missing}
        {places.list}
      </div>
      <div className="flex flex-none items-center gap-1">
        {places.toggle}
        {made && (made.undoing ? <span className="text-[12px] text-muted" data-testid="made-undoing">Taking it out…</span> : (
          <>
            <Button size="sm" variant="outline" onClick={made.keep} data-testid="made-keep" data-intent="address.decide">Keep</Button>
            <Button size="sm" variant="ghost" onClick={made.takeOut} data-testid="made-take-out" data-intent="address.undo">Take it out</Button>
          </>
        ))}
        {onFix && <Button size="sm" variant="ghost" onClick={onFix} data-testid="comment-fix" data-intent="fix.make">Fix it</Button>}
        {onPost && <Button size="sm" variant="outline" onClick={onPost} data-testid="comment-post" data-intent="post.replies">Post</Button>}
        {url && <Button size="sm" variant="ghost" onClick={() => openGithub(url)} aria-label="On GitHub"><ExternalLink className="size-3" aria-hidden /></Button>}
      </div>
    </li>
  )
}

/** The comment to choose on: the reviewer's words, Flow's read and evidence, the suggested choice, and the four
 * choices, each acting at once. Push back asks why in a line first. */
export function Choosing({ g, at, of, me, onChoose, onPushBack, onRedraft, pushingBack, redrafting, onAsk }: {
  g: ThreadGroup
  at: number
  of: number
  me: string | null
  onChoose: (g: ThreadGroup, act: AddressAction, reply?: string) => void
  onPushBack: (g: ThreadGroup, reason: string) => void
  onRedraft: (t: ReviewThread, hint: string) => void
  pushingBack: boolean
  redrafting: boolean
  onAsk: (el: Element) => void
}) {
  const t = g.lead
  const p = t.proposal
  const conv = t.comments.length > 1 ? addressConversation(t, me) : null
  const [code, setCode] = useState(false)
  const [mode, setMode] = useState<'push' | 'answer' | 'adjust' | null>(null)
  const [text, setText] = useState('')
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => box.current?.focus({ preventScroll: true }), [])

  const open = (m: 'push' | 'answer' | 'adjust') => {
    setMode(m)
    setText(m === 'answer' ? (p?.action === 'reply' ? p.reply : '') : '')
  }
  const answer = () => (p?.action === 'reply' && p.reply ? onChoose(g, 'reply', p.reply) : open('answer'))
  const send = () => {
    const words = text.trim()
    if (!words) return
    if (mode === 'push') onPushBack(g, words)
    else if (mode === 'answer') onChoose(g, 'reply', words)
    else onRedraft(t, words)
    setMode(null)
    setText('')
    box.current?.focus({ preventScroll: true })
  }
  const keys = (e: ReactKeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest('input, textarea, button')) return
    const k = e.key.toLowerCase()
    // ↵ takes Flow's suggestion: the person's choice, made with one key.
    if (e.key === 'Enter' && p?.action) {
      e.preventDefault()
      if (p.action === 'reply') answer()
      else onChoose(g, p.action)
    } else if (k === 'f') (e.preventDefault(), onChoose(g, 'fix'))
    else if (k === 'p') (e.preventDefault(), open('push'))
    else if (k === 'r') (e.preventDefault(), answer())
    else if (k === 's') (e.preventDefault(), onChoose(g, 'skip'))
    else if (k === 'e') (e.preventDefault(), open('adjust'))
    else if (k === 'a') (e.preventDefault(), e.stopPropagation(), onAsk(box.current!))
  }
  const placeholder = mode === 'push' ? 'Why you disagree, in a line' : mode === 'answer' ? 'The answer, as it goes to GitHub' : 'What to change in Flow’s read, in a line'

  return (
    <div ref={box} tabIndex={0} onKeyDown={keys} className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      data-testid="reviewer-thread" data-key={t.key} data-ask-block>
      <div className="flex items-center gap-2 text-[12px] text-muted">
        <span className="tabular-nums" data-testid="thread-at">{at} of {of}</span>
        {/* Who, never where: where it is in the code is under Show the code. */}
        <span data-testid="thread-where">{who(t)}</span>
        {conv?.state === 'new' && <ThreadStateBadge state="new" label={`${reviewerRound(conv) ?? 'Round 2'} · new since your reply`} />}
        <span className="flex-1" />
        <button type="button" onClick={() => openGithub(t.url)} className="inline-flex cursor-pointer items-center gap-1 rounded hover:text-text">
          On GitHub <ExternalLink className="size-3" aria-hidden />
        </button>
      </div>

      <div>
        {conv ? <Turns c={conv} /> : (
          <blockquote className="m-0 border-l-2 border-border-strong pl-3 text-[13px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="thread-said">{said(t)}</blockquote>
        )}
        {g.also.length > 0 && (
          <div className="mt-1.5 flex flex-col gap-0.5 text-[12px] text-muted" data-testid="thread-also">
            <span>and {plural(g.also.length, 'more saying the same', 'more saying the same')}:</span>
            {g.also.map((a) => <span key={a.key} className="pl-3">{who(a)}: “{said(a)}”</span>)}
          </div>
        )}
      </div>

      {t.decided && (
        <div className="text-[13px]" data-testid="thread-decided" data-tier={t.decided.tier}>
          {decidedLine(t.decided)}
          {t.decided.tier === 'earlier' && t.decided.note && <span className="text-muted"> Your reason then: {t.decided.note}</span>}
        </div>
      )}

      <div>
        <button type="button" aria-expanded={code} onClick={() => setCode((v) => !v)} data-testid="thread-code"
          className="inline-flex cursor-pointer items-center gap-1 rounded text-[12px] text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
          <ChevronRight className={cn('size-3 transition-transform duration-150', code && 'rotate-90')} aria-hidden />
          {code ? 'Hide the code' : 'Show the code'}
        </button>
        {code && (
          <div className="mt-1.5 flex flex-col gap-2" data-testid="thread-hunks">
            {threadsOf(g).map((x) => (
              <div key={x.key}>
                <div className="mb-0.5 font-mono text-[11px] text-muted">{fileOf(x)}{x.line ? `:${x.line}` : ''}{x.outdated ? ' (outdated)' : ''}</div>
                {x.diffHunk && <pre className="m-0 max-h-48 overflow-auto rounded-md bg-surface-2 p-2 font-mono text-[11px] leading-snug">{x.diffHunk}</pre>}
              </div>
            ))}
            {p?.brief && <div className="text-[12px] text-muted">{p.brief}</div>}
          </div>
        )}
      </div>

      {!p ? (
        <div className="flex flex-col gap-1.5" data-testid="thread-reading">
          <div className="text-[12px] text-muted">Flow is reading this one. You can choose now, or wait for its read.</div>
          <Skeleton className="h-10" />
        </div>
      ) : (
        <div className={cn('flex flex-col gap-1 rounded-md border border-border bg-surface-2 px-3 py-2 text-[13px]', (redrafting || pushingBack) && 'opacity-60')} data-testid="proposal" data-action={p.action ?? ''}>
          {redrafting && <div className="text-[12px] text-muted" data-testid="proposal-redrafting">Reading it again…</div>}
          {pushingBack && <div className="text-[12px] text-muted" data-testid="proposal-pushing-back">Drafting your reply and checking your reason against the code…</div>}
          {p.about && <div data-testid="thread-about"><span className="font-medium">They ask: </span>{p.about}</div>}
          {(p.right !== null || p.evidence) && (
            <div data-testid="thread-read"><span className="font-medium">Flow’s read: </span>
              {p.right === true ? 'They’re right. ' : p.right === false ? 'They’re not right. ' : ''}<span className="text-muted">{p.evidence}</span>
            </div>
          )}
          {p.action && <div data-testid="thread-suggested"><span className="font-medium">Suggested: </span>{SUGGEST_WORDS[p.action]}
            {p.action === 'fix' && p.change ? <span className="text-muted">: {p.change}</span> : null}</div>}
          {p.action !== 'skip' && p.reply && <div className="text-muted"><span className="font-medium text-text">Reply{p.action === 'fix' ? ' once it’s fixed' : ''}: </span><span data-testid="proposal-reply">{p.reply}</span></div>}
        </div>
      )}

      {mode && (
        <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), send())}>
          <input autoFocus value={text} onChange={(e) => setText(e.target.value)} data-testid={mode === 'push' ? 'push-back-input' : mode === 'answer' ? 'answer-input' : 'adjust-input'}
            onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setMode(null), box.current?.focus())}
            placeholder={placeholder} aria-label={placeholder}
            className="h-8 min-w-0 flex-1 rounded-md border border-border bg-surface px-2.5 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60" />
          <Button size="sm" type="submit" data-testid={mode === 'push' ? 'push-back-send' : mode === 'answer' ? 'answer-send' : 'adjust-send'}
            data-intent={mode === 'push' ? 'address.push_back' : mode === 'answer' ? 'address.decide' : 'address.redraft'}>
            {mode === 'push' ? 'Draft my reply' : mode === 'answer' ? 'Answer' : 'Read it again'}
          </Button>
          <Button size="sm" type="button" variant="ghost" onClick={() => setMode(null)}>Cancel</Button>
        </form>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant={p?.action === 'fix' ? 'default' : 'outline'} kbd="F" onClick={() => onChoose(g, 'fix')} data-testid="choose-fix" data-intent="fix.make">Fix it</Button>
        <Button size="sm" variant="outline" kbd="P" onClick={() => open('push')} data-testid="choose-push-back">Push back</Button>
        <Button size="sm" variant={p?.action === 'reply' ? 'default' : 'outline'} kbd="R" onClick={answer} data-testid="choose-answer" data-intent="address.decide">Answer</Button>
        <Button size="sm" variant={p?.action === 'skip' ? 'default' : 'ghost'} kbd="S" onClick={() => onChoose(g, 'skip')} data-testid="choose-skip" data-intent="address.decide">Skip</Button>
        <span className="flex-1" />
        <Button size="sm" variant="ghost" kbd="E" onClick={() => open('adjust')} data-testid="thread-adjust">Adjust</Button>
        <Button size="sm" variant="ghost" kbd="A" onClick={(e) => onAsk(e.currentTarget)} data-testid="thread-ask">Ask</Button>
      </div>
    </div>
  )
}

/**
 * A comment chosen as a fix or an answer with no reply to post: it says so in the needs colour, and offers Flow's
 * draft when it has one, writing it here, or Flow writing it again from a line.
 */
function ReplyMissing({ t, onUse, onRedraft, redrafting }: {
  t: ReviewThread
  onUse: (list: { key: string; action: AddressAction; reply: string }[]) => void
  onRedraft: (t: ReviewThread, hint: string, then?: AddressAction) => void
  redrafting: boolean
}) {
  const [mode, setMode] = useState<'write' | 'again' | null>(null)
  const [text, setText] = useState('')
  const act = t.decision!.decision
  const draft = t.proposal?.reply?.trim() ?? ''
  const send = () => {
    if (!text.trim()) return
    if (mode === 'write') onUse([{ key: t.key, action: act, reply: text.trim() }])
    else onRedraft(t, text.trim(), act)
    setMode(null)
    setText('')
  }
  return (
    <div className="mt-1 flex min-w-0 flex-col gap-1.5" data-testid="reply-missing" data-intent-region="">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]">
        <span className="font-medium text-needs">{redrafting ? 'Flow is writing the reply again…' : 'Reply missing'}</span>
        {!redrafting && !mode && (
          <>
            {draft && <Button variant="link" size="sm" className="h-auto p-0 text-[12px]" onClick={() => onUse([{ key: t.key, action: act, reply: draft }])}
              data-testid="reply-use-draft" data-intent="address.decide">Use Flow's draft</Button>}
            <Button variant="link" size="sm" className="h-auto p-0 text-[12px]" onClick={() => setMode('write')} data-testid="reply-write">Write it</Button>
            <Button variant="link" size="sm" className="h-auto p-0 text-[12px]" onClick={() => setMode('again')} data-testid="reply-again">Write it again</Button>
          </>
        )}
      </div>
      {mode && (
        <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), send())}>
          <input autoFocus value={text} onChange={(e) => setText(e.target.value)} data-testid="reply-missing-input"
            onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setMode(null))}
            placeholder={mode === 'write' ? 'The reply, as it goes to GitHub' : 'What the reply should say, in a line'}
            aria-label={mode === 'write' ? 'The reply' : 'What the reply should say'}
            className="h-8 min-w-0 flex-1 rounded-md border border-border bg-surface px-2.5 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60" />
          <Button size="sm" type="submit" data-testid="reply-missing-send"
            data-intent={mode === 'write' ? 'address.decide' : 'address.redraft'}>{mode === 'write' ? 'Save the reply' : 'Write it again'}</Button>
          <Button size="sm" type="button" variant="ghost" onClick={() => setMode(null)}>Cancel</Button>
        </form>
      )}
    </div>
  )
}

/** What a post's answer leaves to say: a reply GitHub refused (one per PR it stopped on, and what went up on the
 * others), or threads that moved on while the person read. */
function postedNote(v: ReturnType<typeof toPosted>, list: Postable[]): string | null {
  const failed = postFailures(v)
  if (failed.length)
    return [...failed.map((f) => couldnt(`post the reply on ${whereOf(list.find((x) => x.key === f.key)?.thread ?? list[0].thread)}`, f.error)),
      postedElsewhere(v)].filter(Boolean).join(' ')
  if (v.stale.length) return `${plural(v.stale.length, 'thread')} moved on while you read: read ${v.stale.length === 1 ? 'it' : 'them'} again.`
  return null
}

/** Exactly what goes to GitHub: each reply under its comment, the changes pushed to the PR's branch, what the code says
 * against a reply that pushes back, and what only the person can set up first. Cancel sends nothing. */
export function PostSheet({ view, list, onCancel, onPost }: { view: AddressView; list: Postable[]; onCancel: () => void; onPost: () => void }) {
  useEscape(onCancel)
  const push = view.push
  const needs = push?.needs ?? []
  const pushes = (push?.files.length ?? 0) > 0 || (push?.commits ?? 0) > 0
  const title = `Post ${plural(list.length, 'reply', 'replies')} and push`
  const note = postNote(view, 0)
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div role="alertdialog" aria-modal="true" aria-label={title} className="dialog w-[560px] max-w-[calc(100vw-32px)]" data-testid="post-sheet">
        <h2 className="m-0 text-[15px] font-semibold">{title}</h2>
        <div className="flex max-h-[50vh] flex-col gap-2 overflow-auto text-[13px]">
          <div className="text-muted">These go to GitHub as you see them, each under its comment:</div>
          {list.map((r) => (
            <div key={r.key} data-testid="post-item" data-key={r.key}>
              <div className="mb-0.5 text-[12px] text-muted">To {who(r.thread)} on {whereOf(r.thread)}</div>
              <div className="rounded-md border border-border bg-surface-2 px-3 py-2 whitespace-pre-wrap" data-testid="post-text">{r.text}</div>
              {!pushBackHolds(r.thread.proposal) && r.thread.proposal?.pushBack?.objection && (
                <div className="mt-1 text-[12px] text-needs" data-testid="post-objection">The code says otherwise: {r.thread.proposal.pushBack.objection}</div>
              )}
            </div>
          ))}
          {pushes && (
            <div className="text-muted" data-testid="post-push">
              First, the fixes are committed as you and pushed to {new Set(list.map((x) => x.thread.repo)).size > 1 ? "each PR's" : "the PR's"} own branch{push!.files.length ? `: ${push!.files.map(pushFile).join(', ')}` : ''}.
            </div>
          )}
          {note && <div className="text-muted" data-testid="post-note">{note}.</div>}
          {needs.map((n) => (
            <div key={n.problem} className="flex flex-col items-start gap-1.5" data-testid="post-needs">
              <span className="text-text">{n.problem} Run this in {A_TERMINAL}, then try again:</span>
              <CopyCommand command={n.fix} />
            </div>
          ))}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel} data-testid="post-cancel">Cancel</Button>
          <Button variant="default" autoFocus disabled={needs.length > 0} title={needs.length ? 'Set up what is above first' : undefined} onClick={onPost}
            data-testid="post-ok" data-intent="post.replies">{title}</Button>
        </div>
      </div>
    </div>
  )
}

// The card's Decisions tab shows it first, in place of the PR's raw comments (importing this module registers it).
registerBehaviourSlots({ toDecide: (p) => (p.kind === 'build' ? <ReviewComments task={p.task} s={p.s} /> : null) })
