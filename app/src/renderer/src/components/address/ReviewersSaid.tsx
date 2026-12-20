// Comments on your pull request (design.md section 21): the review comments on the person's own PR, at the top of the
// card's Decisions tab, only while one needs them (shared/address.ts commentsNeed). It shows itself when the inbox says
// reviewers left comments (no polling per card), then goes through the ones that need the person one at a time: the
// reviewer's words, what it is about as a behaviour (the code behind a click), and Claude's proposal ready to accept.
// Accept (↵), Adjust in a line (e), Skip (s) and Ask (a) each move on. Threads asking the same thing are one. What Flow
// handled alone folds into one closed line, with Undo inside. Every fifth, and at the end: make the accepted fixes
// together, then "Post n replies and push", which shows exactly what goes to GitHub and is the only step that sends
// anything. When nothing needs the person, the section is gone and the Next panel says what Flow handled in a quiet
// line, which opens them read-only (FlowHandledSheet). Every click is a request shown at once (intent.ts).
import { ChevronRight, ExternalLink } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import {
  autoLine, commentsNeed, decided, decidedLine, decisionsFor, fixCount, fixesToMake, fixMessage, groupsOf, handledLine, postList, postNote, replyMissing,
  reviewersLine, threadsOf, toPosted, whereOf, type AddressAction, type AddressView, type CommentsNeed, type ReviewThread, type ThreadGroup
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
import { cn } from '../../ui/cn'
import { useEscape } from '../../ui/escape'
import { Freshness, Skeleton } from '../../ui/feedback'
import { registerBehaviourSlots } from '../behaviour/slots'
import { CopyCommand } from '../Inbox'
import { useInlineAsk } from '../InlineAsk'
import { openGithub } from '../PrChip'
import { ProgressLine } from '../Progress'
import { refreshInbox, useMinePr } from './mine'
import { addressConversation, reviewerRound } from '../../../../shared/rounds'
import { toPrDetails } from '../../../../shared/github'
import { ThreadStateBadge, Turns } from '../Conversation'
import { PrComments } from '../PrDetails'
import { A_TERMINAL } from '../../os'

/** Threads decided in a row before the batch's summary: make its fixes, post its replies. */
const BATCH = 5
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const said = (t: ReviewThread) => t.comments.at(-1)?.body.trim() ?? ''
const who = (t: ReviewThread) => t.comments.at(-1)?.author ?? 'someone'

/** How often the comments are read while Decisions shows them (the engine serves what it saved, and asks GitHub at
 * most once a minute itself), and while Claude reads them or Flow handles them alone. */
const ADDRESS_MS = 60_000
const MOVING_MS = 4000

/** The card's address view (renderer/src/resources.ts): what was last read shows at once, on every return to the
 * tab; read when the inbox says its PR has threads waiting (and again as that number moves), and every few seconds
 * while Claude is still reading them. A failed read keeps the threads and says so quietly (Freshness). `steady`: how
 * often it is read otherwise (the card's own counts ask for none, so the section's return to the tab reads them). */
function useAddress(task: string, waiting: number, steady: number | null = ADDRESS_MS) {
  // What shows now (the hook below re-renders when it changes).
  const stored = address.get(task).value
  // While Claude prepares proposals, or Flow handles the comments alone, the view moves on its own.
  const moving = (stored?.preparing ?? false) || (stored?.auto?.running ?? false)
  const st = useResource(address, task, { every: moving ? MOVING_MS : steady, arg: undefined, on: waiting > 0 || Boolean(stored?.threads.length) })
  const { refresh } = st
  // The inbox's count moving while they show: read again now (the first read is the store's, when they start showing).
  const counted = useRef(waiting)
  useEffect(() => {
    if (waiting !== counted.current && counted.current > 0 && waiting > 0) refresh()
    counted.current = waiting
  }, [waiting, refresh])
  const view = st.value ?? null
  // Saying so quietly: the app could not read them (twice in a row), or Flow could not ask GitHub in the background.
  const freshness = { failing: st.note || Boolean(view?.refreshError), at: view?.fetchedAt ?? st.at, changed: st.changed }
  return { view, freshness }
}

/** What the comments on the card's PR need of the person, for the Decisions tab's count and the Next panel: the same
 * reading the section shows itself by. Null until the comments were read once (the inbox's count stands in). */
export function useCommentsNeed(task: string, s: TaskStatus | undefined): CommentsNeed | null {
  const mine = useMinePr(s?.pr?.url)
  const { view } = useAddress(task, mine?.waiting ?? 0, null)
  return view ? commentsNeed(view) : null
}

/** The clicks here (shared/intent.ts kinds): each shows on its thread at once, laid over the view (intent.ts). */
const ADDRESS_KINDS = new Set(['address.decide', 'address.undo', 'address.redraft', 'fix.make', 'post.replies'])
/** Make the fixes, and Post, as requests on the card. */
const FIXES = 'address-fixes'
const POST = 'address-post'

/** Takes back what Flow decided alone on a group: a fix it made comes back out of the code (Flow does that when the
 * code is free), and the group waits on you. Shown undoing at once. */
function useUndo(task: string, after?: () => void) {
  const { run, all } = useIntent(task)
  const undo = (g: ThreadGroup) => {
    for (const t of threadsOf(g).filter((x) => x.decision?.by === 'flow'))
      run('address.undo', { key: t.key }, { target: t.key, line: true, address: (v) => threadUndone(v, t.key) })
    after?.()
  }
  const undoing = (g: ThreadGroup) =>
    threadsOf(g).some((t) => all.some((v) => v.target === t.key && v.kind === 'address.undo' && v.phase !== 'failed' && v.phase !== 'done'))
  return { undo, undoing }
}

/**
 * Post n replies and push, as a request on the card: never refused, whatever runs. The card's owner starts it at once,
 * or keeps it waiting for what really conflicts with committing and pushing (an edit in progress, a check of the
 * fixes, a fix its reply describes), running an owed check of the edits first (lib/flowintent.py post.replies).
 * `request` is the click while it waits (its line says for what, with Cancel) or fails; what goes up is the post's own
 * answer when it went at once, and the comments are read again once a post that waited has ended.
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
  const send = (view: AddressView, onAnswer: (a: { state: string; result?: unknown }) => void) =>
    run('post.replies', { replies: postList(view).map(({ key, text }) => ({ key, text })), push: true }, { target: POST, line: true, onAnswer })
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

export function ReviewersSaid({ task, s }: { task: string; s: TaskStatus }) {
  const mine = useMinePr(s.pr?.url)
  const { view, freshness } = useAddress(task, mine?.waiting ?? 0)
  // Every click here is a request on the card, shown on its thread at once (intent.ts). A failure is said here, where
  // it was clicked, with Try again; nothing waits for another click to finish.
  const { run, all } = useIntent(task)
  // What went up, or did not, after a post (the post's own answer): a thread that moved on, one GitHub refused.
  const [note, setNote] = useState<string | null>(null)
  const [streak, setStreak] = useState(0)
  const [fixW, setFixW] = useState<Working | null>(null)
  const [answered, setAnswered] = useState<{ key: string; url: string | null; text: string; who: string; posting?: boolean }[] | null>(null)
  const { undo, undoing } = useUndo(task, () => setStreak(0))
  const { send: sendPost, request: postRequest } = usePost(task)
  const inline = useInlineAsk()

  // After posting: one closed line, the replies inside (Posting… until they are up).
  if (answered?.length)
    return (
      <Section>
        <Fold line={answered.some((a) => a.posting) ? `Posting ${plural(answered.length, 'reply', 'replies')}…` : `Answered ${answered.length} · Waiting on the reviewer`}
          testid="reviewers-answered">
          <div className="flex flex-col gap-2" data-intent-region="">
            {answered.map((a) => (
              <div key={a.key} className="flex items-start gap-2 text-[13px]" data-testid="answered" data-posting={a.posting || undefined}>
                <span className={cn('mt-0.5 flex-none text-[11px] font-medium', a.posting ? 'text-muted' : 'text-ready')}>{a.posting ? 'Posting' : 'Answered'}</span>
                <span className="min-w-0 flex-1 text-muted">To {a.who}: {a.text}</span>
                {a.url && <Button size="sm" variant="ghost" onClick={() => openGithub(a.url!)}>On GitHub</Button>}
              </div>
            ))}
          </div>
        </Fold>
      </Section>
    )
  const need = commentsNeed(view)
  // Nothing needs the person: no section (the Next panel says what Flow handled, in a quiet line).
  if (!view || !need.section) return null

  const groups = groupsOf(view)
  // The walk goes through what waits on a decision; one decided with its reply missing says so in its own row.
  const pending = need.needs.filter((g) => !decided(g))
  const current = streak < BATCH ? pending[0] : undefined
  // Flow works through them alone: its progress shows, every thread stays listed and usable, and only Post waits.
  const working = view.auto?.running ?? false
  const w = working ? toWorking(s.working) : null
  const progress = w?.command === 'address-auto' ? w : null
  // "1 of 2" counts only the ones that are yours, not the ones Flow settled alone.
  const yours = groups.filter((g) => !(decided(g) && g.lead.decision?.by === 'flow'))
  // Why Flow's last round did not finish its work: it waits for your own edits, failed, or stopped.
  const autoReason = view.auto && !working && view.auto.status !== 'done' ? view.auto.reason : null
  const toMake = fixesToMake(view)
  const posts = postList(view)
  const failures = all.filter((v) => v.phase === 'failed' && ADDRESS_KINDS.has(v.kind))
  const busy = (key: string, kind: string) => all.some((v) => v.target === key && v.kind === kind && v.phase !== 'failed' && v.phase !== 'done')
  const fixing = all.find((v) => v.target === FIXES && v.phase !== 'failed' && v.phase !== 'done') ?? null

  // One request per thread, all sent at once, each shown decided in the same frame.
  const decideThreads = (list: { key: string; action: AddressAction; reply: string }[], applied = false) => {
    for (const d of list)
      run('address.decide', { key: d.key, action: d.action, reply: d.reply, note: 'decided in the app', ...(applied ? { applied: true } : {}) }, {
        target: d.key, line: true, address: (v) => threadDecided(v, d.key, d.action, d.reply, applied),
        // A skipped thread stops counting on the board's badge (until the reviewer writes again there).
        onAnswer: (a) => a.state === 'done' && d.action === 'skip' && refreshInbox()
      })
  }
  const decide = (g: ThreadGroup, act: AddressAction, reply?: string) => {
    decideThreads(decisionsFor(g, act, reply))
    setStreak((n) => n + 1)
  }

  // Write it again with a hint: the row says so at once, and the new draft shows when Flow has it. `then`: decide with
  // the new draft once it is in (a reply that was missing).
  const redraft = (t: ReviewThread, hint: string, then?: AddressAction) =>
    run('address.redraft', { key: t.key, hint }, {
      target: t.key, line: true,
      onAnswer: (a) => {
        if (a.state !== 'done') return
        // Nothing to lay at the click (the row says Flow is writing it again): the new draft shows once read.
        void readAddressFresh(task)
        if (!then) return
        const next = (a.result as AddressView | undefined)?.threads?.find((x) => x.key === t.key)?.proposal?.reply
        if (next) decideThreads([{ key: t.key, action: then, reply: next }])
      }
    })

  const makeFixes = () => {
    const threads = fixesToMake(view)
    if (!threads.length || fixing) return
    setFixW(null)
    run('fix.make', {}, {
      target: FIXES, line: true,
      via: async () => {
        let failed: string | null = null
        const r = await flow().fix(task, null, (l) => {
          if (l.type === 'flow' && l.event === 'progress') setFixW(toWorking(l))
          if (l.type === 'flow' && l.event === 'exit' && Number(l.code ?? 0)) failed = String(l.error ?? 'The fixes stopped.')
        }, { message: fixMessage(threads), noNext: true })
        setFixW(null)
        if (!r.ok || failed) {
          // A post clicked to go once these are made waits for them no more: it is taken back, and the fix's own
          // failure is said here with Try again.
          for (const v of intentsOf(task)) if (v.kind === 'post.replies' && v.phase === 'saved') cancelRequest(task, v.id)
          return { ok: false, error: r.error ?? failed ?? undefined }
        }
        // Made and checked: their replies can go out with them.
        decideThreads(threads.map((t) => ({ key: t.key, action: 'fix' as const, reply: t.reply ?? '' })), true)
        return { ok: true }
      }
    })
  }

  // Post: the sheet closes, and the replies read Posting at once; what went up then shows with its link. A fix its
  // reply describes that is not made yet is made first (the post waits for it); one that waits says so here instead.
  const post = () => {
    const list = postList(view)
    const byKey = new Map(view.threads.map((t) => [t.key, t]))
    setNote(null)
    if (fixesToMake(view).length && !fixing) makeFixes()
    setAnswered(list.map((p) => ({ key: p.key, url: null, text: p.text, who: who(byKey.get(p.key)!), posting: true })))
    sendPost(view, (a) => {
      if (a.state === 'failed' || a.state === 'saved') return setAnswered(null)
      if (a.state !== 'done') return
      const v = toPosted(a.result)
      const done = v.posted.map((p) => ({ key: p.key, url: p.url, text: list.find((x) => x.key === p.key)?.text ?? '', who: who(byKey.get(p.key)!) }))
      setNote(postedNote(v, list))
      setAnswered(done.length ? done : null)
      refreshInbox()
      void readAddressFresh(task)
    })
  }

  // The section's line says what is yours: what Flow settled alone is the closed line under it.
  const own = { ...view, threads: view.threads.filter((t) => t.decision?.by !== 'flow') }
  const line = autoLine(view) ?? `${reviewersLine(own)}${view.preparing ? ' · Flow is reading them' : ' · Flow has a proposal for each'}`
  const missing = (t: ReviewThread) => <ReplyMissing t={t} onUse={decideThreads} onRedraft={redraft} redrafting={busy(t.key, 'address.redraft')} />
  const handled = <FlowHandled groups={need.handled} undoing={undoing} onUndo={undo} missing={missing} fold />
  return (
    <Section line={line} freshness={<Freshness {...freshness} couldnt="Couldn't check for new comments just now" />}>
      <div className="flex flex-col gap-3" data-testid="reviewers-said" data-intent-region="">
        {note && <div className="text-[12px] text-failed" data-testid="reviewers-error">{note}</div>}
        {failures.map((f) => (
          <div key={f.id} className="flex flex-wrap items-center gap-x-2 text-[12px] text-failed" role="alert" data-testid="reviewers-error">
            <span className="min-w-0">{f.line}</span>
            <Button variant="link" size="sm" className="h-auto p-0 text-[12px]" onClick={f.retry} data-testid="reviewers-retry">Try again</Button>
            <Button variant="link" size="sm" className="h-auto p-0 text-[12px] text-muted" onClick={f.dismiss}>Dismiss</Button>
          </div>
        ))}
        {autoReason && <div className="text-[12px] text-muted" data-testid="auto-reason">{autoReason}</div>}
        {working && (
          <div className="flex flex-col gap-1.5" data-testid="auto-working">
            {progress && <ProgressLine w={progress} className="max-w-[420px]" />}
            <div className="text-[12px] text-muted">You can leave this, or decide any of them yourself. Flow tells you when it's done, and nothing goes to GitHub until you post.</div>
          </div>
        )}
        {current ? (<>
          <Thread key={current.lead.key} g={current} at={yours.findIndex((g) => g.lead.key === current.lead.key) + 1} of={yours.length} me={toPrDetails(s.pr)?.author?.login ?? null}
            onDecide={decide} onRedraft={(t, hint) => redraft(t, hint)} redrafting={busy(current.lead.key, 'address.redraft')}
            onAsk={(el) => inline?.open(el, {
              key: `pr:${current.lead.id}`, task, suggestions: ['Is the reviewer right?', 'What would the fix change?', 'Say the reply differently'],
              quote: { text: `${who(current.lead)} on ${whereOf(current.lead)}: “${said(current.lead)}”`, where: 'Reviewers said', about: null, item: null }
            })} />
          {handled}
        </>) : (
          <Summary view={view} groups={yours} more={pending.length} fixing={fixing ? { n: fixCount(toMake), w: fixW } : null} toMake={fixCount(toMake)} posts={posts.length}
            held={working ? 'Flow is still working through them: posting waits for it' : postNote(view, fixing ? fixCount(toMake) : 0)}
            request={postRequest} onMore={() => setStreak(0)} onFix={makeFixes} handled={handled} onPost={post} missing={missing} />
        )}
      </div>
    </Section>
  )
}

/** Where the comments sit on the Decisions tab: a heading, what they are in a line, then the threads. */
function Section({ line, freshness, children }: { line?: string; freshness?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2" data-testid="reviewers-section">
      <div className="flex items-baseline gap-2">
        <h3 className="m-0 text-[12px] font-medium text-muted">Comments on your pull request</h3>
        {freshness}
      </div>
      <div className="flex flex-col gap-3 rounded-[10px] border border-border bg-surface p-4" data-testid="needs-item" data-needs="reviewers">
        {line && <div className="text-[13px] text-muted" data-testid="reviewers-line">{line}</div>}
        {children}
      </div>
    </section>
  )
}

/** One thing to decide: the reviewer's words, what it is about, the code behind a click, Claude's proposal. */
function Thread({ g, at, of, me, onDecide, onRedraft, redrafting, onAsk }: {
  g: ThreadGroup
  at: number
  of: number
  /** Your login, to tell your replies from the reviewer's in a thread that went back and forth. */
  me: string | null
  onDecide: (g: ThreadGroup, act: AddressAction, reply?: string) => void
  onRedraft: (t: ReviewThread, hint: string) => void
  /** Flow is writing its proposal again. */
  redrafting: boolean
  onAsk: (el: Element) => void
}) {
  const t = g.lead
  const p = t.proposal
  // A thread that went back and forth reads as one conversation across the reviewer's rounds (design.md section 29).
  const conv = t.comments.length > 1 ? addressConversation(t, me) : null
  const [code, setCode] = useState(false)
  const [adjusting, setAdjusting] = useState(false)
  const [hint, setHint] = useState('')
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => box.current?.focus({ preventScroll: true }), [])

  const act = (kind: 'accept' | 'skip') => {
    if (!p) return
    onDecide(g, kind === 'skip' ? 'skip' : p.action ?? 'reply', kind === 'skip' ? undefined : p.reply)
  }
  const redraft = () => {
    if (!hint.trim()) return
    onRedraft(t, hint.trim())
    setAdjusting(false)
    setHint('')
    box.current?.focus({ preventScroll: true })
  }
  const keys = (e: ReactKeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest('input, textarea, button')) return
    const k = e.key.toLowerCase()
    if (k === 'enter') (e.preventDefault(), act('accept'))
    else if (k === 'e' && p) (e.preventDefault(), setAdjusting(true))
    else if (k === 's' && p) (e.preventDefault(), act('skip'))
    else if (k === 'a') (e.preventDefault(), e.stopPropagation(), onAsk(box.current!))
  }
  // Nothing to accept yet: Flow is still reading it.
  const why = p ? undefined : 'Flow is still reading this one'

  return (
    <div ref={box} tabIndex={0} onKeyDown={keys} className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      data-testid="reviewer-thread" data-key={t.key} data-ask-block>
      <div className="flex items-center gap-2 text-[12px] text-muted">
        <span className="tabular-nums" data-testid="thread-at">{at} of {of}</span>
        {conv?.state === 'new' && <ThreadStateBadge state="new" label={`${reviewerRound(conv) ?? 'Round 2'} · new since your reply`} />}
        <span className="flex-1" />
        <button type="button" onClick={() => openGithub(t.url)} className="inline-flex cursor-pointer items-center gap-1 rounded hover:text-text">
          On GitHub <ExternalLink className="size-3" aria-hidden />
        </button>
      </div>

      <div>
        {conv ? <Turns c={conv} /> : <>
          <div className="mb-1 text-[12px] font-medium">{who(t)} said</div>
          <blockquote className="m-0 border-l-2 border-border-strong pl-3 text-[13px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="thread-said">{said(t)}</blockquote>
        </>}
        {g.also.length > 0 && (
          <div className="mt-1.5 flex flex-col gap-0.5 text-[12px] text-muted" data-testid="thread-also">
            <span>and {plural(g.also.length, 'more saying the same', 'more saying the same')}:</span>
            {g.also.map((a) => <span key={a.key} className="pl-3">{who(a)}: “{said(a)}”</span>)}
          </div>
        )}
      </div>

      {t.needsYou && <div className="text-[13px] font-medium" data-testid="thread-needs-you">Needs you: {t.needsYou}</div>}
      {/* The finding you decided on the change that this thread restates: said once, with your reason when it is
          only close (a sure one's reason is in the reply below). */}
      {t.decided && (
        <div className="text-[13px]" data-testid="thread-decided" data-tier={t.decided.tier}>
          {decidedLine(t.decided)}
          {t.decided.tier === 'earlier' && t.decided.note && <span className="text-muted"> Your reason then: {t.decided.note}</span>}
        </div>
      )}
      {p?.about && p.about !== t.decided?.read && <div className="text-[13px]" data-testid="thread-about"><span className="text-muted">About: </span>{p.about}</div>}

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
                <div className="mb-0.5 font-mono text-[11px] text-muted">{x.path}{x.line ? `:${x.line}` : ''}{x.outdated ? ' (outdated)' : ''}</div>
                {x.diffHunk && <pre className="m-0 max-h-48 overflow-auto rounded-md bg-surface-2 p-2 font-mono text-[11px] leading-snug">{x.diffHunk}</pre>}
              </div>
            ))}
            {p?.brief && <div className="text-[12px] text-muted">{p.brief}</div>}
          </div>
        )}
      </div>

      {!p ? (
        <div className="flex flex-col gap-1.5" data-testid="thread-reading">
          <div className="text-[12px] text-muted">Flow is reading this one</div>
          <Skeleton className="h-10" />
        </div>
      ) : (
        <div className={cn('rounded-md border border-border bg-surface-2 px-3 py-2 text-[13px]', redrafting && 'opacity-60')} data-testid="proposal" data-action={p.action ?? ''}>
          {redrafting && <div className="mb-1 text-[12px] text-muted" data-testid="proposal-redrafting">Writing it again…</div>}
          {p.action === 'fix' && (
            <>
              <div><span className="font-medium">Fix it: </span>{p.change}</div>
              <div className="mt-1 text-muted"><span className="font-medium text-text">Reply once it's fixed: </span><span data-testid="proposal-reply">{p.reply}</span></div>
            </>
          )}
          {p.action === 'reply' && <div><span className="font-medium">Reply: </span><span data-testid="proposal-reply">{p.reply}</span></div>}
          {p.action === 'skip' && <div><span className="font-medium">Skip it: </span><span className="text-muted">{p.brief || 'Nothing to change or say.'}</span></div>}
        </div>
      )}

      {adjusting && (
        <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), redraft())}>
          <input autoFocus value={hint} onChange={(e) => setHint(e.target.value)} data-testid="adjust-input"
            onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setAdjusting(false), box.current?.focus())}
            placeholder="What to change, in a line" aria-label="What to change, in a line"
            className="h-8 min-w-0 flex-1 rounded-md border border-border bg-surface px-2.5 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60" />
          <Button size="sm" type="submit" disabled={!hint.trim()} title={hint.trim() ? undefined : 'Say what to change first'} data-testid="adjust-send" data-intent="address.redraft">Write it again</Button>
        </form>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant="default" kbd="↵" disabled={!p} title={why} onClick={() => act('accept')} data-testid="thread-accept" data-intent="address.decide">
          {p?.action === 'skip' ? 'Skip it' : 'Accept'}
        </Button>
        <Button size="sm" variant="outline" kbd="E" disabled={!p} title={why} onClick={() => setAdjusting(true)} data-testid="thread-adjust">Adjust</Button>
        {p?.action !== 'skip' && <Button size="sm" variant="ghost" kbd="S" disabled={!p} title={why} onClick={() => act('skip')} data-testid="thread-skip" data-intent="address.decide">Skip</Button>}
        <Button size="sm" variant="ghost" kbd="A" onClick={(e) => onAsk(e.currentTarget)} data-testid="thread-ask">Ask</Button>
      </div>
    </div>
  )
}

const DECISION_WORD: Record<AddressAction, string> = { fix: 'Fix', reply: 'Reply', skip: 'Skip' }

/** Takes back what Flow decided alone: the thread then waits on you (a fix comes back out first, which takes a while). */
function UndoButton({ g, undoing, onUndo }: { g: ThreadGroup; undoing: (g: ThreadGroup) => boolean; onUndo: (g: ThreadGroup) => void }) {
  return undoing(g) ? <span className="flex-none text-[12px] text-muted" data-testid="flow-undoing">Undoing…</span> : (
    <Button size="sm" variant="ghost" className="flex-none" onClick={() => onUndo(g)} data-testid="flow-undo" data-intent="address.undo">Undo</Button>
  )
}

/**
 * A thread decided as a fix or a reply with no words to post (group 2 item 5): it says so in the needs colour, and
 * offers Flow's draft when it has one, writing it here, or Flow writing it again from a line.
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
          <Button size="sm" type="submit" disabled={!text.trim()} title={text.trim() ? undefined : 'Write something first'} data-testid="reply-missing-send"
            data-intent={mode === 'write' ? 'address.decide' : 'address.redraft'}>{mode === 'write' ? 'Save the reply' : 'Write it again'}</Button>
          <Button size="sm" type="button" variant="ghost" onClick={() => setMode(null)}>Cancel</Button>
        </form>
      )}
    </div>
  )
}

/** One closed line ("Flow handled 6 · Show") that opens what is under it; open from the start when something inside
 * needs the person (`open`). */
function Fold({ line, testid, open: needs = false, children }: { line: string; testid: string; open?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(needs)
  useEffect(() => {
    if (needs) setOpen(true)
  }, [needs])
  return (
    <div className="flex flex-col gap-1.5" data-testid={testid}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="fold-toggle"
        className="inline-flex cursor-pointer items-center gap-1 self-start rounded text-[12px] text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
        <ChevronRight className={cn('size-3 transition-transform duration-150', open && 'rotate-90')} aria-hidden />
        {line} · {open ? 'Hide' : 'Show'}
      </button>
      {open && children}
    </div>
  )
}

/** What Flow settled alone, each with what it changed or its reply, and Undo: folded into one closed line under the
 * comments that need you (`fold`; open when a reply in it is missing), or listed open in the sheet the Next panel's
 * quiet line opens. */
function FlowHandled({ groups, undoing, onUndo, missing, fold }: {
  groups: ThreadGroup[]
  undoing: (g: ThreadGroup) => boolean
  onUndo: (g: ThreadGroup) => void
  missing: (t: ReviewThread) => ReactNode
  fold?: boolean
}) {
  if (!groups.length) return null
  const n = groups.reduce((k, g) => k + threadsOf(g).length, 0)
  const list = (
    <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface" data-testid="flow-handled-list">
      {groups.map((g) => {
        const d = g.lead.decision!
        return (
          <div key={g.lead.key} className="flex items-start gap-2 px-3 py-2 text-[13px]" data-testid="flow-handled-item" data-action={d.decision} data-intent-region="">
            <span className="w-10 flex-none text-[12px] font-medium text-muted">{DECISION_WORD[d.decision]}</span>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 gap-1">
                <span className="truncate">{g.lead.proposal?.about || said(g.lead)}</span>
                {g.also.length > 0 && <span className="flex-none text-muted">· {plural(threadsOf(g).length, 'comment')}</span>}
              </div>
              <div className="mt-0.5 text-[12px] text-muted">{d.decision === 'fix' && g.lead.proposal?.change ? g.lead.proposal.change : g.lead.reply ? `“${g.lead.reply}”` : g.lead.proposal?.brief || 'Nothing to change or say.'}</div>
              {replyMissing(g.lead) && missing(g.lead)}
            </div>
            <UndoButton g={g} undoing={undoing} onUndo={onUndo} />
          </div>
        )
      })}
    </div>
  )
  return fold ? <Fold line={`Flow handled ${n}`} testid="flow-handled" open={groups.some((g) => replyMissing(g.lead))}>{list}</Fold> : list
}

/**
 * The Next panel's "Flow handled 6 comments on the PR · Show" (no comment needs the person): what Flow settled alone,
 * read-only, with Undo still there; and Post, since nothing goes to GitHub until the person posts. Closes by itself
 * once nothing is left that Flow handled, or once the replies are posted.
 */
export function FlowHandledSheet({ task, onClose }: { task: string; onClose: () => void }) {
  const stored = address.get(task).value ?? null
  const { undo, undoing } = useUndo(task)
  const { all } = useIntent(task)
  const { send: sendPost, request } = usePost(task)
  const [confirm, setConfirm] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  useEscape(onClose)
  const need = commentsNeed(stored)
  const posts = stored ? postList(stored) : []
  const posting = request?.phase === 'pending' || request?.phase === 'started'
  const failed = all.filter((v) => v.phase === 'failed' && ADDRESS_KINDS.has(v.kind))
  useEffect(() => {
    if (!need.handled.length) onClose()
  }, [need.handled.length, onClose])
  if (!stored || !need.handled.length) return null
  const title = handledLine(need.handledComments)
  // Posted from here: the sheet says Posting… until the answer, then closes (a reply GitHub refused stays said here).
  const post = () => {
    setConfirm(false)
    setNote(null)
    const list = postList(stored)
    sendPost(stored, (a) => {
      if (a.state !== 'done') return
      const v = toPosted(a.result)
      refreshInbox()
      void readAddressFresh(task)
      const n = postedNote(v, list)
      if (n) setNote(n)
      else onClose()
    })
  }
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className="dialog w-[560px] max-w-[calc(100vw-32px)]" data-testid="flow-handled-sheet" data-intent-region="">
        <h2 className="m-0 text-[15px] font-semibold">{title}</h2>
        <div className="flex max-h-[55vh] flex-col gap-2 overflow-auto">
          <FlowHandled groups={need.handled} undoing={undoing} onUndo={undo} missing={() => null} />
          {note && <div className="text-[12px] text-failed" data-testid="reviewers-error">{note}</div>}
          {failed.map((f) => (
            <div key={f.id} className="flex flex-wrap items-center gap-x-2 text-[12px] text-failed" role="alert" data-testid="reviewers-error">
              <span className="min-w-0">{f.line}</span>
              <Button variant="link" size="sm" className="h-auto p-0 text-[12px]" onClick={f.retry} data-testid="reviewers-retry">Try again</Button>
            </div>
          ))}
        </div>
        <div className="flex items-center justify-end gap-2">
          <span className="flex-1 text-[12px] text-muted">
            {request?.phase === 'saved' ? <PostWaiting request={request} />
              : posting ? `Posting ${plural(posts.length, 'reply', 'replies')}…`
              : posts.length ? <span data-testid="post-held">{postNote(stored, 0) ?? 'Nothing goes to GitHub until you post.'}</span> : ''}
          </span>
          <Button variant="ghost" onClick={onClose} data-testid="flow-handled-close">Close</Button>
          {posts.length > 0 && (
            <Button variant="default" loading={posting}
              onClick={() => !posting && setConfirm(true)} data-testid="post-replies">
              Post {plural(posts.length, 'reply', 'replies')} and push
            </Button>
          )}
        </div>
      </div>
      {confirm && <PostSheet view={stored} onCancel={() => setConfirm(false)} onPost={post} />}
    </div>
  )
}

/** What a post's answer leaves to say: a reply GitHub refused, or threads that moved on while the person read. */
function postedNote(v: ReturnType<typeof toPosted>, list: ReturnType<typeof postList>): string | null {
  if (v.failed) return couldnt(`post the reply on ${whereOf(list.find((x) => x.key === v.failed!.key)?.thread ?? list[0].thread)}`, v.failed.error)
  if (v.stale.length) return `${plural(v.stale.length, 'thread')} moved on while you read: read ${v.stale.length === 1 ? 'it' : 'them'} again.`
  return null
}

/** The batch so far: what was decided, the fixes to make (with their progress), then what changed and Post. */
function Summary({ view, groups, more, fixing, toMake, posts, held, request, handled, onMore, onFix, onPost, missing }: {
  view: AddressView
  /** The person's own groups (what Flow settled alone is `handled`, folded). */
  groups: ThreadGroup[]
  handled: ReactNode
  more: number
  fixing: { n: number; w: Working | null } | null
  toMake: number
  posts: number
  /** What a click on Post does first or waits for, in a line (postNote); null when it posts at once. Never disables it. */
  held: string | null
  /** The click on Post while it waits or failed (usePost). */
  request: IntentView | null
  onMore: () => void
  onFix: () => void
  onPost: () => void
  missing: (t: ReviewThread) => ReactNode
}) {
  const [confirm, setConfirm] = useState(false)
  const done = groups.filter(decided)
  const changed = done.filter((g) => g.lead.decision?.decision === 'fix' && g.lead.decision.status === 'applied' && g.lead.proposal?.change)
  return (
    <div className="flex flex-col gap-3" data-testid="reviewers-summary" data-intent-region="">
      <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
        {done.map((g) => {
          const d = g.lead.decision!
          return (
            <div key={g.lead.key} className="flex items-start gap-2 px-3 py-2 text-[13px]" data-testid="decided" data-action={d.decision} data-intent-region="">
              <span className="w-10 flex-none text-[12px] font-medium text-muted">{DECISION_WORD[d.decision]}</span>
              <div className="min-w-0 flex-1">
                <div className="truncate">{g.lead.proposal?.about || said(g.lead)}</div>
                {g.lead.reply && <div className="mt-0.5 text-[12px] text-muted">“{g.lead.reply}”</div>}
                {replyMissing(g.lead) && missing(g.lead)}
              </div>
              {d.decision === 'fix' && <span className="flex-none text-[11px] text-muted">{d.status === 'applied' ? 'Made' : 'To make'}</span>}
            </div>
          )
        })}
      </div>
      {handled}

      {changed.length > 0 && (
        <div data-testid="what-changed">
          <div className="mb-1 text-[12px] font-medium text-muted">What changed</div>
          <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5 text-[13px]">
            {changed.map((g) => <li key={g.lead.key}>{g.lead.proposal!.change}</li>)}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {more > 0 && <Button size="sm" variant="outline" onClick={onMore} data-testid="reviewers-more">Go on with the next {plural(more, 'thread')}</Button>}
        {(toMake > 0 || fixing) && (
          <Button size="sm" variant="outline" loading={Boolean(fixing)} onClick={onFix} data-testid="make-fixes" data-intent="fix.make">
            {fixing ? `Making the ${fixing.n === 1 ? 'fix' : `${fixing.n} fixes`}…` : `Make the ${toMake === 1 ? 'fix' : `${toMake} fixes`}`}
          </Button>
        )}
        {posts > 0 && (
          <Button size="sm" variant="default" onClick={() => setConfirm(true)} data-testid="post-replies" data-intent="post.replies">
            Post {plural(posts, 'reply', 'replies')} and push
          </Button>
        )}
      </div>
      {fixing?.w && <ProgressLine w={fixing.w} className="max-w-[420px]" />}
      {request?.phase === 'saved' ? <PostWaiting request={request} />
        : posts > 0 && held && <div className="text-[12px] text-muted" data-testid="post-held">{held}.</div>}
      {posts === 0 && !more && !toMake && <div className="text-[12px] text-muted">Nothing to post: every thread is skipped.</div>}
      {confirm && <PostSheet view={view} onCancel={() => setConfirm(false)} onPost={() => (setConfirm(false), onPost())} />}
    </div>
  )
}

/** Exactly what goes to GitHub: each reply under its thread, the changes pushed to the PR's branch, and what only the
 * person can set up first. Cancel sends nothing; Post closes it at once, the replies reading Posting until they are up. */
function PostSheet({ view, onCancel, onPost }: { view: AddressView; onCancel: () => void; onPost: () => void }) {
  useEscape(onCancel)
  const list = postList(view)
  const push = view.push
  const needs = push?.needs ?? []
  const pushes = (push?.files.length ?? 0) > 0 || (push?.commits ?? 0) > 0
  const title = `Post ${plural(list.length, 'reply', 'replies')} and push`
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
            </div>
          ))}
          {pushes && (
            <div className="text-muted" data-testid="post-push">
              First, the fixes are committed as you and pushed to the PR's own branch{push!.files.length ? `: ${push!.files.map((f) => f.split('/').at(-1)).join(', ')}` : ''}.
            </div>
          )}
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

// The card's Decisions tab shows it first, with the latest comments others left on the PR's conversation under it
// (they were the Pull request tab's until 2026-12-18); importing this module registers it.
registerBehaviourSlots({ toDecide: (p) => (p.kind === 'build' ? (
  <>
    <ReviewersSaid task={p.task} s={p.s} />
    <PrComments d={toPrDetails(p.s.pr)} title="Latest comments on your pull request" />
  </>
) : null) })
