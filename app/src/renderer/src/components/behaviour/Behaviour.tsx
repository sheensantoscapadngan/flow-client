// The Behaviour view (design.md sections 17 and 18): what the change does for people, each behaviour with its proof.
// Behaviour is where you judge; Decisions is where you choose (2026-12-18: it used to ask the person for nothing; now
// the proof, the tests to run again and the step only the person can do are on each behaviour's row, as the Evidence
// tab had them, and that tab is gone). The Next panel still says where the card stands. One list (2026-12-14): what
// the change is (a headline and its scope), the header line (Test everything again, the project's own checks, the run
// going on), what it does, one row per behaviour with one status, the ones that need the person first and the proven
// ones folded, each opening in place to its before and now, who it affects and its proof, with the walkthrough's
// rules, contracts and cases for existing users folded into the rows they belong to (shared/fold.ts); then the things
// around it, unchanged, and the closing folds: "All N tests Flow ran", "Not tied to a behaviour", "Everything the tests
// captured", and "+ a behaviour to check". How the code does it and what it touches underneath is the How it's built
// tab's (HowBuilt.tsx). What needs a choice is the Decisions tab's. Before the build, the plan's intended behaviour;
// on a review card it is the Overview, under "The author says" (AuthorSays, which the review card puts at the top,
// above the run's wait too), and how far Flow's reading has got until it is ready.
import { ChevronRight, MessageSquare, MessageSquarePlus } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  behaviourModel,
  hasWalkthrough,
  itemKeys,
  checkRows,
  freshness,
  intended,
  planFromMarkdown,
  withRecord,
  toWalkthrough,
  type BehaviourModel,
  type BehaviourRead,
  type CodeRef,
  type Intended,
  type Walkthrough
} from '../../../../shared/behaviour'
import { nowDoing } from '../../../../shared/logic'
import { couldnt } from '../../../../shared/errors'
import { reviewReading } from '../../../../shared/stages'
import { behaviourRows } from '../../../../shared/fold'
import { countsAsBehaviour } from '../../../../shared/record'
import { docWriting } from '../../../../shared/built'
import { cardRecord, contextOf, passageKey, passagePreface } from '../../../../shared/record'
import { descriptionGist, toPrDetails } from '../../../../shared/github'
import type { TaskStatus } from '../../../../shared/types'
import { flow } from '../../api'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { Banner, Skeleton } from '../../ui/feedback'
import { usePublished } from '../record/store'
import { InlineEvidenceProvider } from '../record/InlineEvidence'
import { ProofProvider, type ProofSetup } from '../record/Evidence'
import { StaleMark } from './StaleMark'
import { Stopped } from './Stopped'
import { Askable, BehaviourProvider, type AskKind, type BehaviourCtx, type Quote } from './context'
import { MediaViewer, type Zoomed } from '../Media'
import { askChapter } from './DetailsByArea'
import { cardEnded } from '../Done'
import { CiChecks } from '../PrDetails'
import { useInlineAsk } from '../InlineAsk'
import { IntendedView } from './Intended'
import { Md } from './Md'
import { Lead, WhatItDoes } from './Layers'
import { GlanceStrip } from './Parts'
import { AskSheet, CodeSheet, CommentSheet } from './Side'

export interface BehaviourProps {
  task: string
  kind: 'build' | 'review'
  s: TaskStatus
  /** The conversation "Ask about this" goes to: the plan's before the build, the discussion after. */
  session: 'plan' | 'discuss'
  /** The card's proof and what runs it (record/Evidence.tsx): each row's proof, the header line and the closing
   * folds. Absent, a row shows its proof as read only. */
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
 * view reads, and what the Decisions tab takes its change-wide parts from.
 */
/** The last read of each card's walkthrough, so another tab reading it starts with it rather than an empty frame
 * that fills a moment later and pushes the page down (Decisions reads it too). Read again each time. */
const lastRead = new Map<string, BehaviourRead>()
/** A read under way, shared by everything on the page that wants the same one (the page's counts and the open tab). */
const reading = new Map<string, Promise<BehaviourRead>>()

export function useWalkthrough(task: string, kind: 'build' | 'review', s: TaskStatus, enabled = true) {
  const key = readKey(s)
  const has = hasWalkthrough(s)
  const wantPlan = kind === 'build' && Boolean(s.plan?.exists) && !hasCriteria(s)
  const cacheKey = `${task}\n${key}\n${has}\n${wantPlan}`
  const [read, setRead] = useState<BehaviourRead | null>(() => lastRead.get(cacheKey) ?? null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!enabled) return
    let live = true
    let pending = reading.get(cacheKey)
    if (!pending) {
      const p = flow().behaviour(task, { walkthrough: has !== false, plan: wantPlan })
      const done = () => reading.get(cacheKey) === p && reading.delete(cacheKey)
      p.then(done, done)
      reading.set(cacheKey, (pending = p))
    }
    pending
      .then((r) => {
        lastRead.delete(cacheKey)
        lastRead.set(cacheKey, r)
        if (lastRead.size > 20) lastRead.delete(lastRead.keys().next().value!)
        if (live) (setRead(r), setError(null))
      }, (e) => live && setError(couldnt('read the walkthrough', e)))
    return () => {
      live = false
    }
  }, [task, key, has, wantPlan, cacheKey, enabled])

  const w = useMemo(() => (read?.walkthrough ? toWalkthrough(read.walkthrough) : null), [read])
  // The record decides what is proven (the card's header counts from it); the plan and the test pass only without one.
  const plan = useMemo(() => withRecord(intended(s, read?.plan ? planFromMarkdown(read.plan) : null, w?.tests ?? []), cardRecord(s)), [s, read, w])
  return { read, error, w, plan }
}

export function Behaviour({ task, kind, s, session, proof = null }: BehaviourProps) {
  const { read, error, w, plan } = useWalkthrough(task, kind, s)
  const record = useMemo(() => cardRecord(s), [s])
  if (error && !read) return <Banner className="mt-2" testid="behaviour-error">{error}</Banner>
  if (!read)
    return (
      <div className="flex flex-col gap-3 pt-2" data-testid="behaviour-loading">
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-20" />
        <Skeleton className="h-40" />
      </div>
    )
  const withProof = (n: ReactNode) => (proof ? <ProofProvider task={task} setup={proof}>{n}</ProofProvider> : n)
  if (w) return withProof(<Reading task={task} kind={kind} s={s} session={session} w={w} plan={plan} />)
  // No walkthrough, but proof of the record's behaviours (tests that ran before Flow wrote it, or none written): the
  // record's rows with their proof, as the Evidence tab listed them, rather than the plan alone.
  const rows = proof && record.behaviours.some(countsAsBehaviour) && (record.evidence.length > 0 || (kind === 'build' && plan.proven))
    ? <Rows s={s} plan={plan} record={record} /> : null
  return withProof(
    <Shell task={task} kind={kind} session={session} w={null} ended={cardEnded(s)}>
      {kind === 'review' ? <><ReviewReading s={s} />{rows}</> : plan.proven ? <Unwritten task={task} s={s} plan={plan} rows={rows} /> : rows ?? <IntendedView plan={plan} />}
    </Shell>
  )
}

/** A walkthrough with nothing in it, for the rows of a card Flow wrote none for. */
const NONE = behaviourModel(toWalkthrough({ sections: [] })!, null)

/** What it does, from the record alone: its rows, each with its proof, and the folds after them. */
function Rows({ s, plan, record }: { s: TaskStatus; plan: Intended; record: ReturnType<typeof cardRecord> }) {
  const { items, folded } = useMemo(() => behaviourRows(plan, record, NONE, []), [plan, record])
  const around = useMemo(() => contextOf(record), [record])
  return (
    <InlineEvidenceProvider s={s}>
      <WhatItDoes items={items} folded={folded} record={record} m={NONE} around={around} />
    </InlineEvidenceProvider>
  )
}

/** A tested card Flow wrote no walkthrough for: its record's rows with their proof (`rows`), or the plan and its tests
 * read back in the past tense, then a quiet line saying so with a way to write it. Not an amber warning to open on:
 * nothing is wrong with the change (QA fresh P6). */
function Unwritten({ task, s, plan, rows }: { task: string; s: TaskStatus; plan: Intended; rows?: ReactNode }) {
  const update = useUpdate(task, s)
  return (
    <>
      {update.error && <Banner className="mb-3" testid="update-error">{update.error}</Banner>}
      {rows ?? <IntendedView plan={plan} done />}
      {update.writing ? (
        <p className="m-0 mt-4 text-[12px] text-muted" data-testid="updating">Writing this change's behaviours. This page follows when it is done.</p>
      ) : (
        <p className="m-0 mt-4 flex flex-wrap items-baseline gap-x-2 text-[12px] text-muted" data-testid="unwritten">
          Flow didn't write this change's behaviours, so this is its plan and what its tests showed.
          {!cardEnded(s) && <Button size="sm" variant="link" className="text-[12px]" onClick={() => update.run()} data-testid="write-now">Write them now</Button>}
        </p>
      )}
    </>
  )
}

// ------------------------------------------------------------------------------------------------ the frame

/**
 * What every part can reach: the slide-overs, the media viewer, chapters, and asking about a selection. Exported for
 * the walkthrough's parts on the Decisions tab (`testid` names that frame).
 */
export function Shell({ task, kind, session, w, openChapter, ended = false, testid = 'behaviour', children }: {
  task: string
  kind: 'build' | 'review'
  session: 'plan' | 'discuss'
  w: Walkthrough | null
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
    const from = document.activeElement
    if (inline && k !== 'comment' && from && root.current?.contains(from)) {
      const key = k === 'discuss' && q.item ? q.item : q.about ? passageKey(`behaviour ${q.about.id}`, '') : passageKey(q.where, q.text)
      return inline.open(from, { key, task, quote: q, preface: key.startsWith('ask:') ? passagePreface(q.where, q.text) : undefined })
    }
    setCode(null)
    setAsking({ q, kind: k })
  }, [inline, task])
  const keys = useMemo(() => (w ? itemKeys(w) : null), [w])
  const pub = usePublished(task)
  const open = pub?.open
  // "Details by area" is How it's built's: a link to a chapter opens it there (DetailsByArea.tsx).
  const toChapter = useCallback((id: string) => (askChapter(task, id), open?.('built')), [task, open])
  const ctx: BehaviourCtx = useMemo(() => ({
    task, kind, w,
    openRef: (r) => (setAsking(null), setCode(r)),
    ask,
    zoom: (src, caption, items) => setZoomed({ ...(items?.find((m) => m.src === src) ?? { src, caption }), items }),
    openChapter: openChapter ?? toChapter,
    keys,
    ended
  }), [task, kind, w, ask, openChapter, toChapter, keys, ended])

  return (
    <BehaviourProvider value={ctx}>
      {/* Room on the right of each row for its ask buttons (Askable): one on a build card, two on a review. */}
      <div ref={root} className={cn('behaviour relative', kind === 'review' ? '[--ask-gutter:9.5rem]' : '[--ask-gutter:4.25rem]')} data-testid={testid}>
        {children}
        {!inline && <SelectionAsk root={root} kind={kind} onAsk={ask} />}
      </div>
      {asking && (asking.kind === 'comment' && kind === 'review'
        ? <CommentSheet key={asking.q.text} task={task} quote={asking.q} onClose={() => setAsking(null)} />
        : <AskSheet task={task} session={session} quote={asking.q} kind={asking.kind} onClose={() => setAsking(null)} />)}
      {/* One sheet per file: another file's chip clicked with the sheet open reads that file, not the last one's. */}
      {code && <CodeSheet key={code.repo + ':' + code.path} task={task} at={code} onClose={() => setCode(null)} />}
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
      setAt({ x: r.left + r.width / 2 - host.left, y: r.top - host.top, q: { text, where: part ?? 'Behaviour' } })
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

// ------------------------------------------------------------------------------------------------ the reading

/**
 * The reading (design.md section 18): what the change is and what it does, each behaviour opening in place to its own
 * before and now, who it affects and its proof; then, behind one quiet line, the things around it, unchanged.
 */
function Reading({ task, kind, s, session, w, plan }: BehaviourProps & { w: Walkthrough; plan: Intended }) {
  // Always the latest: a later round changes the rows themselves, and each changed row says what changed since you
  // read it (design.md section 28). There is no version to pick (2026-12-15).
  const m = useMemo(() => behaviourModel(w, null), [w])
  const ended = cardEnded(s)
  const fresh = freshness(s, w)
  // The record decides what is proven (the card's header counts from it); the plan's own reading only without one.
  const record = useMemo(() => cardRecord(s), [s])
  // The record's rows, then the walkthrough's rules, contracts and cases for existing users folded into them, or rows
  // of their own where they belong to none.
  const { items, folded } = useMemo(() => behaviourRows(plan, record, m, m.w.tests), [plan, record, m])
  // The rows around the change: once, apart, uncounted.
  const around = useMemo(() => contextOf(record), [record])
  const update = useUpdate(task, s)
  // Out of date or being written again: a quiet mark beside the headline, never a banner (design.md section 30).
  const mark = update.writing || fresh.stale
    ? <StaleMark s={s} written={fresh.written ?? null} ended={Boolean(ended)} writing={update.writing} onUpdate={() => update.run(true)} />
    : null
  return (
    <Shell task={task} kind={kind} session={session} w={w} ended={ended}>
      {update.error && <Banner className="mb-3" testid="update-error">{update.error}</Banner>}
      {/* The last build left parts unwritten: why, with Rerun (Stopped.tsx). */}
      <Stopped w={w} writing={update.writing} ended={Boolean(ended)} onRerun={() => update.run()} className="mt-3" />
      <div className="pt-4" data-testid="first-screen">
        <Lead m={m} mark={mark} written={m.inputs || m.story || m.overview.rest || m.overview.glance.length ? <AsWritten m={m} /> : null} />
        {/* Each row's proof, in place: its tests' checks come from the card's test pass. */}
        <InlineEvidenceProvider s={s}>
          <WhatItDoes items={items} folded={folded} record={record} m={m} around={around} />
        </InlineEvidenceProvider>
      </div>

    </Shell>
  )
}

/** The change in the walkthrough's own words (its story, its overview and what each input gets), behind the lead's
 * quiet "As written": the same change the list says, for whoever wants it whole. */
function AsWritten({ m }: { m: BehaviourModel }) {
  return (
    <>
      {/* Each passage can be asked or commented about as a whole, as the rows can; text in it can be selected too. */}
      {m.inputs && <Written text={m.inputs} where="What each input gets" attrs={{ 'data-testid': 'inputs' }} />}
      {m.story && <Written text={m.story} where="The story" />}
      {m.overview.rest && <Written text={m.overview.rest} where="Overview" className={m.story || m.inputs ? 'mt-3' : undefined} />}
      <GlanceStrip items={m.overview.glance} />
    </>
  )
}

/** One passage of the change as written, asked about with its words quoted. */
function Written({ text, where, attrs, className }: { text: string; where: string; attrs?: Record<string, string>; className?: string }) {
  return (
    <Askable quote={() => ({ text, where })} attrs={{ 'data-part': where, ...attrs }} className={cn('pr-[var(--ask-gutter,4rem)]', className)}>
      <Md text={text} where={where} />
    </Askable>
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

/** Whether flow doc runs for this task: its lock, its command, or its stage. */
export const docRuns = docWriting

/**
 * Update: flow doc, detached (POST …/doc). Writing shows from the click until flow's run ends; the page then reads the
 * new walkthrough.json by itself, since its status says it changed. `run(true)` is Update now: every part written again
 * (`flow doc --force`); otherwise only what is missing or about files that changed.
 */
export function useUpdate(task: string, s: TaskStatus) {
  const [phase, setPhase] = useState<'idle' | 'starting' | 'seen'>('idle')
  const [error, setError] = useState<string | null>(null)
  const runs = docRuns(s)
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

/** A part Codex did not check while others were checked. */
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
          {running ? `${now ? `Now: ${nowDoing(now.name)}. ` : ''}The behaviour, screens and rules show here once the reviews finish.` : stopped ? 'Try again to have Flow finish reading it.' : 'Start the review to have Flow read it.'}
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

/**
 * "The author says" (design.md section 32): the PR's description at the top of a review's Behaviour, the claims its rows
 * are checked against, with the view's highlight-to-ask. Before Flow has read the PR it is there in full with the PR's
 * size, View changes (`onChanges`) and the PR's checks on GitHub, above the run's wait, so the tab is never only a
 * wait. Once Flow's own summary is there (the walkthrough's headline, under it) it folds to two lines, opened in place,
 * and the checks are on the header line of what it does (record/Evidence.tsx ProofHeader).
 */
export function AuthorSays({ s, onChanges }: { s: TaskStatus; onChanges?: () => void }) {
  const d = toPrDetails(s.pr)
  const body = d?.body.trim() ?? ''
  const summary = hasWalkthrough(s) === true
  const [open, setOpen] = useState(false)
  const folded = summary && !open
  const gist = useMemo(() => (folded ? descriptionGist(body) : ''), [folded, body])
  const size = d && d.additions != null && d.deletions != null
    ? `+${d.additions} −${d.deletions}${d.changedFiles != null ? ` in ${d.changedFiles} ${d.changedFiles === 1 ? 'file' : 'files'}` : ''}` : null
  return (
    <Shell task={s.task?.name ?? ''} kind="review" session="discuss" w={null} ended={cardEnded(s)} testid="author-says">
      <section className="mb-5" data-folded={summary ? String(folded) : undefined}>
        <div className="mb-2 text-[12px] font-medium text-muted">The author says</div>
        {!d ? (
          <p className="m-0 text-[13px] text-muted" data-testid="pr-loading">{s.pr?.url ? 'Getting the pull request from GitHub…' : 'No pull request yet.'}</p>
        ) : !body ? (
          <p className="m-0 text-[13px] text-muted" data-testid="author-words-none">The author left the PR description empty.</p>
        ) : folded ? (
          <button type="button" onClick={() => setOpen(true)} data-testid="author-words" data-part="PR description" title="Read all of it"
            className="w-full cursor-pointer rounded-[10px] border border-border px-4 py-2 text-left text-[13px] outline-none transition-colors duration-150 hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60">
            <span className="line-clamp-2" data-testid="author-words-gist">{gist}</span>
          </button>
        ) : (
          <div className="rounded-[10px] border border-border px-4 py-1" data-part="PR description" data-testid="author-words">
            <Md text={body} where="PR description" />
          </div>
        )}
        {(summary && body) || (!summary && size) ? (
          <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted">
            {summary && body && (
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
        {/* The PR's checks, until Flow's reading puts them on Behaviour's header beside the project's own. */}
        {!summary && <CiChecks d={d} className="mt-3" />}
      </section>
    </Shell>
  )
}
