// The Behaviour tab (design.md sections 17 and 18): the evidence page the engine builds from what the tests saw
// (record.page, page/EvidencePage.tsx). Before the build, the plan's intended behaviour; on a review, how far Flow's
// reading has got, under "The author says" (AuthorSays, which the review card puts at the top). Something built with no
// page means Flow could not build it: a plain line says so. How the code does it is How it's built's (HowBuilt.tsx),
// what needs a choice the Decisions tab's; the frame here (Shell) serves those too.
import { ChevronRight, MessageSquare, MessageSquarePlus } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  hasWalkthrough,
  itemKeys,
  checkRows,
  intended,
  planFromMarkdown,
  withRecord,
  toWalkthrough,
  type BehaviourModel,
  type CodeRef,
  type Walkthrough
} from '../../../../shared/behaviour'
import { nowDoing } from '../../../../shared/logic'
import { couldnt } from '../../../../shared/errors'
import { reviewReading } from '../../../../shared/stages'
import { behaviourShows, pageOf } from '../../../../shared/page'
import { docWriting } from '../../../../shared/built'
import { cardLines, threadKey } from '../../../../shared/changethis'
import { cardRecord, passagePreface, type CardRecord } from '../../../../shared/record'
import { testsSeen } from '../../../../shared/tests'
import { AUTHOR_OPEN_KEY, authorWords, readAuthorOpen, storeAuthorOpen, toPrDetails } from '../../../../shared/github'
import type { TaskStatus } from '../../../../shared/types'
import { flow } from '../../api'
import { useResource } from '../../resource'
import { walkthrough } from '../../resources'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { Banner, Skeleton } from '../../ui/feedback'
import { useChangeTurns } from '../../changeThis'
import { useCardEngine } from '../Machines'
import { usePublished } from '../record/store'
import { ProofProvider, ProofRunTests, type ProofSetup } from '../record/Evidence'
import { BehaviourProvider, type AskKind, type BehaviourCtx, type Quote } from './context'
import { MediaViewer, type Zoomed } from '../Media'
import { askChapter } from './DetailsByArea'
import { cardEnded } from '../Done'
import { useInlineAsk } from '../InlineAsk'
import { IntendedView } from './Intended'
import { Md } from './Md'
import { AskSheet, CodeSheet, CommentSheet } from './Side'
import { EvidencePage } from './page/EvidencePage'

export interface BehaviourProps {
  task: string
  kind: 'build' | 'review'
  s: TaskStatus
  /** The conversation "Ask about this" goes to: the plan's before the build, the discussion after. */
  session: 'plan' | 'discuss'
  /** The card's proof and what runs it (record/Evidence.tsx), for the page's items. Absent, an item shows its proof
   * as read only. */
  proof?: ProofSetup | null
}

/** What makes the walkthrough or plan worth reading again: a new page, a stage finishing, the plan changing. */
function readKey(s: TaskStatus): string {
  const d1 = (s as { walkthrough?: { generated?: unknown; diff?: unknown } | null }).walkthrough
  return JSON.stringify([d1?.generated, d1?.diff, s.pages?.map((p) => p.href), s.phase, (s.stages ?? []).map((st) => st.finished ?? st.status)])
}

const hasCriteria = (s: TaskStatus) => {
  const p = (s.plan ?? {}) as Record<string, unknown>
  return Array.isArray(p.acceptance_criteria ?? p.criteria) && ((p.acceptance_criteria ?? p.criteria) as unknown[]).length > 0
}

/**
 * The walkthrough and the plan as this card's status has them, read again when either changes: what the Behaviour
 * view reads, and what the Decisions tab takes its change-wide parts from. One read per card for every view that
 * shows it (renderer/src/resources.ts), kept across tab switches: a view that mounts while a new read is under way
 * shows the card's last read, never an empty frame that fills a moment later.
 */
export function useWalkthrough(task: string, kind: 'build' | 'review', s: TaskStatus, enabled = true) {
  const has = hasWalkthrough(s)
  const wantPlan = kind === 'build' && Boolean(s.plan?.exists) && !hasCriteria(s)
  const st = useResource(walkthrough, task, {
    every: null, arg: { walkthrough: has !== false, written: has === true, plan: wantPlan }, version: `${readKey(s)}\n${has}\n${wantPlan}`, on: enabled
  })
  const read = st.value ?? null
  const error = st.error ? couldnt('read the walkthrough', st.error) : null

  const w = useMemo(() => (read?.walkthrough ? toWalkthrough(read.walkthrough) : null), [read])
  // The record decides what is proven (the card's header counts from it); the plan and the test pass only without one.
  const plan = useMemo(() => withRecord(intended(s, read?.plan ? planFromMarkdown(read.plan) : null, w?.tests ?? []), cardRecord(s)), [s, read, w])
  return { read, error, w, plan }
}

export function Behaviour({ task, kind, s, session, proof = null }: BehaviourProps) {
  const { read, error, w, plan } = useWalkthrough(task, kind, s)
  const record = useMemo(() => cardRecord(s), [s])
  // The evidence-led page (0.5.0): the record's `page`, built by the engine from what was seen running. It is all in
  // the card's status, so it shows at once, without waiting for the walkthrough.
  const page = useMemo(() => pageOf(s), [s])
  const first = behaviourShows(s, { walkthrough: false, proven: false, kind })
  const withProof = (n: ReactNode) => (proof ? <ProofProvider task={task} setup={proof}>{n}</ProofProvider> : n)
  const shell = (n: ReactNode) => <Shell task={task} kind={kind} session={session} w={null} seen={testsSeen(s)} ended={cardEnded(s)} record={record}>{n}</Shell>
  if (page) return withProof(shell(<EvidencePage task={task} page={page} record={record} ended={Boolean(cardEnded(s))} pr={kind === 'review' || Boolean(s.pr)} />))
  if (first === 'newer') return shell(<NoPage newer />)
  if (error && !read) return <Banner className="mt-2" testid="behaviour-error">{error}</Banner>
  if (!read)
    return (
      <div className="flex flex-col gap-3 pt-2" data-testid="behaviour-loading">
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-20" />
        <Skeleton className="h-40" />
      </div>
    )
  const shows = behaviourShows(s, { walkthrough: Boolean(w), proven: plan.proven, kind })
  // No page and something built: the tests can still be run from here (Run the tests, Retest.tsx).
  return shows === 'reading' ? shell(<ReviewReading s={s} />) : withProof(shell(<><ProofRunTests className="mt-2" />{shows === 'intended' ? <IntendedView plan={plan} /> : <NoPage />}</>))
}

/** Something built and no page to show: Flow could not build it, or a newer Flow wrote one this app cannot read. One
 * quiet, truthful line; the other tabs still hold what Flow found, the decisions and how the change is built. */
function NoPage({ newer = false }: { newer?: boolean }) {
  return (
    <div className="mt-2 rounded-[10px] border border-border bg-surface px-4 py-3" role="status" data-testid="no-page" data-newer={newer ? 'true' : undefined}>
      <div className="text-[13px] font-medium">{newer ? 'A newer Flow wrote this page' : 'Flow couldn’t build this page'}</div>
      <p className="m-0 mt-0.5 text-[12px] text-muted">
        {newer
          ? 'Update the Flow app to see it. What Flow found, the decisions and how the change is built are on the other tabs.'
          : 'What Flow found, the decisions and how the change is built are on the other tabs.'}
      </p>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ the frame

/**
 * What every part can reach: the slide-overs, the media viewer, chapters, and asking about a selection. Exported for
 * the walkthrough's parts on the Decisions tab (`testid` names that frame).
 */
export function Shell({ task, kind, session, w, seen, openChapter, ended = false, testid = 'behaviour', record = null, children }: {
  task: string
  kind: 'build' | 'review'
  session: 'plan' | 'discuss'
  w: Walkthrough | null
  /** When the card's newest test result was seen (shared/tests.ts testsSeen), for the pictures its words name. */
  seen: string | null
  /** The card's record: the code opened beside the view says why it is like this, from its choices. */
  record?: CardRecord | null
  openChapter?: (id: string) => void
  ended?: boolean
  testid?: string
  children: ReactNode
}) {
  const [asking, setAsking] = useState<{ q: Quote; kind: AskKind } | null>(null)
  const [code, setCode] = useState<CodeRef | null>(null)
  const [zoomed, setZoomed] = useState<Zoomed | null>(null)
  const root = useRef<HTMLDivElement>(null)
  // On a card, asking opens in line under the part (InlineAsk), and the card's highlight pill serves the view; a
  // comment on a review still drafts in the slide-over.
  const inline = useInlineAsk()
  const ask = useCallback((q: Quote, k: AskKind = 'ask') => {
    const at = document.activeElement
    const from = root.current?.contains(at) ? at : k === 'change' ? root.current : null
    if (inline && k !== 'comment' && from) {
      const key = k === 'discuss' && q.item ? q.item : threadKey(q)
      return inline.open(from, { key, task, quote: q, preface: key.startsWith('ask:') ? passagePreface(q.where, q.text) : undefined, change: k === 'change' })
    }
    setCode(null)
    setAsking({ q, kind: k })
  }, [inline, task])
  const keys = useMemo(() => (w ? itemKeys(w) : null), [w])
  const pub = usePublished(task)
  const open = pub?.open
  // "Details by area" is How it's built's: a link to a chapter opens it there (DetailsByArea.tsx).
  const toChapter = useCallback((id: string) => (askChapter(task, id), open?.('built')), [task, open])
  // Change, beside every Ask on the person's own change, and what becomes of each: worked out once for the whole view.
  const engine = useCardEngine(task)
  const change = kind === 'build' && !ended && Boolean(inline) && engine.has('changeThis')
  const s = pub?.s
  const turnOf = useChangeTurns(task, s)
  const changes = useMemo(() => (kind === 'build' ? cardLines(s, record ?? pub?.record, turnOf) : null), [kind, s, record, pub?.record, turnOf])
  const ctx: BehaviourCtx = useMemo(() => ({
    task, kind, w, seen, change, changes,
    openRef: (r) => (setAsking(null), setCode(r)),
    ask,
    zoom: (src, caption, items) => setZoomed({ ...(items?.find((m) => m.src === src) ?? { src, caption }), items }),
    openChapter: openChapter ?? toChapter,
    keys,
    ended
  }), [task, kind, w, seen, change, changes, ask, openChapter, toChapter, keys, ended])

  return (
    <BehaviourProvider value={ctx}>
      {/* Room on the right of each row for its buttons (Askable): Ask and Change on a build card, Ask and Raise on a
          review, Ask alone on a finished one. */}
      <div ref={root} className={cn('behaviour relative', kind === 'review' || change ? '[--ask-gutter:9.5rem]' : '[--ask-gutter:4.25rem]')} data-testid={testid}>
        {children}
        {!inline && <SelectionAsk root={root} kind={kind} onAsk={ask} />}
      </div>
      {asking && (asking.kind === 'comment' && kind === 'review'
        ? <CommentSheet key={asking.q.text} task={task} quote={asking.q} onClose={() => setAsking(null)} />
        : <AskSheet task={task} session={session} quote={asking.q} kind={asking.kind} onClose={() => setAsking(null)} />)}
      {/* One sheet per file: another file's chip clicked with the sheet open reads that file, not the last one's. */}
      {code && <CodeSheet key={code.repo + ':' + code.path} task={task} at={code} decisions={record?.decisions} record={record} onClose={() => setCode(null)} />}
      {zoomed && <MediaViewer zoom={zoomed} onClose={() => setZoomed(null)} />}
    </BehaviourProvider>
  )
}

/** Select any text in the view and ask about it (or, on a review, raise it as a finding of your own). */
function SelectionAsk({ root, kind, onAsk }: { root: React.RefObject<HTMLDivElement | null>; kind: 'build' | 'review'; onAsk: (q: Quote, k: AskKind) => void }) {
  const [at, setAt] = useState<{ x: number; y: number; q: Quote } | null>(null)
  useEffect(() => {
    const el = root.current
    if (!el) return
    const up = () => {
      const sel = window.getSelection()
      const text = sel?.toString().trim() ?? ''
      if (!sel || sel.rangeCount === 0 || text.length < 3 || !el.contains(sel.anchorNode)) return setAt(null)
      const r = sel.getRangeAt(0).getBoundingClientRect()
      const host = el.getBoundingClientRect()
      const part = (sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement)?.closest('[data-part]')?.getAttribute('data-part')
      setAt({ x: r.left + r.width / 2 - host.left, y: r.top - host.top, q: { text, where: part ?? 'Behavior' } })
    }
    const clear = () => !window.getSelection()?.toString().trim() && setAt(null)
    el.addEventListener('mouseup', up)
    document.addEventListener('selectionchange', clear)
    return () => {
      el.removeEventListener('mouseup', up)
      document.removeEventListener('selectionchange', clear)
    }
  }, [root])
  if (!at) return null
  const go = (k: AskKind) => (onAsk(at.q, k), window.getSelection()?.removeAllRanges(), setAt(null))
  return (
    <div className="absolute z-20 flex -translate-x-1/2 -translate-y-full gap-1 rounded-[10px] border border-border bg-surface-raised p-1 shadow-[var(--shadow-raised)]"
      style={{ left: Math.max(at.x, 80), top: at.y - 6 }} data-testid="selection-ask" onMouseDown={(e) => e.preventDefault()}>
      <Button variant="ghost" size="sm" onClick={() => go('ask')}><MessageSquare />Ask about this</Button>
      {kind === 'review' && <Button variant="ghost" size="sm" onClick={() => go('comment')} data-testid="raise-finding"><MessageSquarePlus />Raise as finding</Button>}
    </div>
  )
}

/** A heading over reference rows: How it's built's parts. */
export function Cluster({ title, testid, children }: { title: string; testid: string; children: ReactNode }) {
  return (
    <section className="mt-5" data-testid={testid}>
      <h3 className="m-0 mb-1 text-[12px] font-medium text-muted">{title}</h3>
      {/* Rows a part groups itself (the rules) read as the cluster's own: one hairline between rows. */}
      <div className="border-t border-border [&_.show-rows]:border-t-0 [&_.show-rows>*]:border-b">{children}</div>
    </section>
  )
}

/**
 * Update: flow doc, detached (POST …/doc). Writing shows from the click until flow's run ends; the page then reads the
 * new walkthrough.json by itself, since its status says it changed. `run(true)` is Update now: every part written again
 * (`flow doc --force`); otherwise only what is missing or about files that changed.
 */
export function useUpdate(task: string, s: TaskStatus) {
  const [phase, setPhase] = useState<'idle' | 'starting' | 'seen'>('idle')
  const [error, setError] = useState<string | null>(null)
  const runs = docWriting(s)
  // When the walkthrough was written, as status has it: a new one ends the wait even if no poll saw flow doc run.
  const written = JSON.stringify((s as { walkthrough?: { generated?: unknown } | null }).walkthrough?.generated ?? null)
  const [at, setAt] = useState(written)
  useEffect(() => {
    if (phase === 'starting' && runs) setPhase('seen')
    else if ((phase === 'seen' && !runs) || (phase !== 'idle' && written !== at)) setPhase('idle')
  }, [phase, runs, written, at])
  // A run that ends before the card's next poll sees it: stop waiting after a while.
  useEffect(() => {
    if (phase !== 'starting') return
    const t = setTimeout(() => setPhase('idle'), 20_000)
    return () => clearTimeout(t)
  }, [phase])
  const run = (force = false) => {
    setError(null)
    setAt(written)
    setPhase('starting')
    flow().behaviourDoc(task, force).catch((e) => (setPhase('idle'), setError(couldnt('write the walkthrough again', e))))
  }
  return { writing: runs || phase === 'starting', run, error }
}

/** A part the check (on Code review's tool) did not go over while others were checked. */
export function unchecked(m: BehaviourModel, id: string): boolean {
  const sec = m.w.sections.find((x) => x.id === id)
  return Boolean(sec?.md && !sec.check && checkRows(m.w).some((r) => r.check))
}

// ------------------------------------------------------------------------------------------------ a review, before the reading

/** Until Flow's reading is ready: how far Flow has got (the author's words are above it, AuthorSays). */
function ReviewReading({ s }: { s: TaskStatus }) {
  const { stages, done, now, running, stopped } = reviewReading(s)
  return (
    <>
      <div className="rounded-[10px] border border-border bg-surface px-4 py-3" data-testid="reading">
        <div className="flex items-center gap-2 text-[13px] font-medium">
          {running && <span className="size-1.5 animate-pulse rounded-full bg-running" aria-hidden />}
          {running ? 'Flow is reading the change' : stopped && done > 0 ? 'Flow stopped reading this change' : 'Flow has not read this change'}
          <span className="flex-1" />
          {stages.length > 0 && <span className="text-[12px] font-normal text-muted tabular-nums" data-testid="reading-progress">{done} of {stages.length} steps done</span>}
        </div>
        <p className="m-0 mt-0.5 text-[12px] text-muted">
          {running ? `${now ? `Now: ${nowDoing(now.name)}. ` : ''}The behavior, screens and rules show here once the reviews finish.` : stopped ? 'Try again to have Flow finish reading it.' : 'Start the review to have Flow read it.'}
        </p>
        {stages.length > 0 && (
          <div className="mt-2.5 flex h-1 gap-px overflow-hidden rounded-full" aria-hidden>
            {/* One colour, how far it has got: not pass and fail. */}
            {/* Filled from the left, as many as are done: reviews finish in any order. */}
            {stages.map((st, i) => <div key={st.name ?? i} className={cn('h-full flex-1', i < done ? 'bg-running' : 'bg-running/20')} />)}
          </div>
        )}
      </div>
    </>
  )
}

/** Whether "The author says" is open: the person's last choice on any review, kept across restarts (collapsed until
 * they open it once). */
function useAuthorOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => {
    try {
      return readAuthorOpen(localStorage.getItem(AUTHOR_OPEN_KEY))
    } catch {
      return false
    }
  })
  return [open, (next: boolean) => {
    setOpen(next)
    try {
      const v = storeAuthorOpen(next)
      if (v == null) localStorage.removeItem(AUTHOR_OPEN_KEY)
      else localStorage.setItem(AUTHOR_OPEN_KEY, v)
    } catch {
      // Not kept: it holds for as long as the card is open.
    }
  }]
}

/**
 * "The author says" (design.md section 32): the PR's description at the top of a review's Behaviour, the claims its rows
 * are checked against, with the view's highlight-to-ask. Collapsed by default, before Flow has read the PR and after:
 * a few lines of its words, opened in place with Read all, so a long description never pushes the card's own content
 * down. Open or collapsed is the person's choice, kept for every review (useAuthorOpen). Before Flow has read the PR
 * the PR's size and View changes (`onChanges`) are under it, above the run's wait, so the tab is never only a wait.
 * The PR's checks on GitHub are not on Behaviour (0.4.3).
 */
export function AuthorSays({ s, onChanges }: { s: TaskStatus; onChanges?: () => void }) {
  const d = toPrDetails(s.pr)
  const body = d?.body.trim() ?? ''
  const summary = hasWalkthrough(s) === true
  const [open, setOpen] = useAuthorOpen()
  const words = useMemo(() => authorWords(body, open), [body, open])
  const folds = words.kind === 'preview' || (words.kind === 'full' && words.folds)
  const size = d && d.additions != null && d.deletions != null
    ? `+${d.additions} −${d.deletions}${d.changedFiles != null ? ` in ${d.changedFiles} ${d.changedFiles === 1 ? 'file' : 'files'}` : ''}` : null
  return (
    <Shell task={s.task?.name ?? ''} kind="review" session="discuss" w={null} seen={testsSeen(s)} ended={cardEnded(s)} testid="author-says">
      <section className="mb-5" data-folded={folds ? String(words.kind === 'preview') : undefined}>
        <div className="mb-2 text-[12px] font-medium text-muted">The author says</div>
        {!d ? (
          <p className="m-0 text-[13px] text-muted" data-testid="pr-loading">{s.pr?.url ? 'Getting the pull request from GitHub…' : 'No pull request yet.'}</p>
        ) : words.kind === 'none' ? (
          <p className="m-0 text-[13px] text-muted" data-testid="author-words-none">The author left the PR description empty.</p>
        ) : words.kind === 'preview' ? (
          <button type="button" onClick={() => setOpen(true)} data-testid="author-words" data-part="PR description" aria-expanded={false}
            className="w-full cursor-pointer rounded-[10px] border border-border px-4 py-2 text-left text-[13px] outline-none transition-colors duration-150 hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60">
            <span className="line-clamp-3" data-testid="author-words-gist">{words.gist}</span>
          </button>
        ) : (
          <div className="rounded-[10px] border border-border px-4 py-1" data-part="PR description" data-testid="author-words">
            <Md text={body} where="PR description" />
          </div>
        )}
        {folds || (!summary && size) ? (
          <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted">
            {folds && (
              <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} data-testid="author-words-toggle"
                className="inline-flex cursor-pointer items-center gap-1 rounded-sm outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
                {open ? 'Show less' : 'Read all'}
              </button>
            )}
            {/* The size and the diff before Flow has read it; after, both are in the head row and ⋯. */}
            {!summary && size && (onChanges ? (
              <button type="button" onClick={onChanges} data-testid="pr-size-line" title="View changes"
                className="inline-flex cursor-pointer items-center gap-1 rounded-sm underline-offset-2 outline-none hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
                {size}<span aria-hidden className="text-faint">·</span>View changes<ChevronRight className="size-3" aria-hidden />
              </button>
            ) : <span data-testid="pr-size-line">{size}</span>)}
          </div>
        ) : null}
      </section>
    </Shell>
  )
}
