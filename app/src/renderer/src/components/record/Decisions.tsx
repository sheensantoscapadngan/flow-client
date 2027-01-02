// The Decisions view (design.md section 19, 0.5.1): only what needs the person is listed. Needs your answer on top:
// the comments on their own pull request, open decisions with their options and Flow's recommendation, the
// walkthrough's risks to decide and points worth raising, each worded as the choice (behaviour/ToDecide.tsx), and the
// findings to decide. Then Worth a second look: a made choice shown again only for one reason, said on its chip (the
// change does not follow it, it conflicts with another, or it was made without the person and it matters), with the
// way to answer it there (Keep it or Change it; on a review Comment on it or Fine as is). Everything else is one line,
// "9 choices on record", which opens in place to the record, with search and filters. Which decision goes where is
// shared/attention.ts's (the engine's `record.attention`, or the same rules on an older record). On a review card the
// same three parts are its Findings tab: deciding on findings is deciding.
import { CircleCheck, ChevronRight, MessageSquareQuote, Search, TriangleAlert } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  acceptChange,
  answerChoices,
  conflictLine,
  alsoLine,
  decidedTitle,
  fromLabel,
  standaloneIds,
  askKey,
  chipNames,
  followedOf,
  ownQuote,
  planOptions,
  quoteAdds,
  keptLine,
  settleConflictRequest,
  settledLine,
  wasLine,
  whoLabel,
  whyLabel,
  type CardRecord,
  type DecisionEntry,
  type DecisionRequest,
  type From,
  type FollowedView,
  type RecBehaviour,
  type RecDecision
} from '../../../../shared/record'
import { answerable, attentionContext, attentionOf, faultsAnswered, faultsOf, reasonLabel, RECORD_FILTERS, recordApart, recordEntries, recordLine, withKept, type FaultItem, type LookEntry, type RecordFilter } from '../../../../shared/attention'
import { parseRef } from '../../../../shared/codeproof'
import type { CodeRef } from '../../../../shared/behaviour'
import { outcomeOf, outcomeTitle, rowReason } from '../../../../shared/decided'
import { useDisplay } from '../../names'
import { couldnt, sentence } from '../../../../shared/errors'
import { itemTitle, pageEntity, pageItems, pageOf } from '../../../../shared/page'
import { decisionReadItem, type ReadItem } from '../../../../shared/readmarks'
import { timeAgo } from '../../api'
import { ask as askFlow } from '../../ask'
import { useIntent } from '../../intent'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { EmptyState } from '../../ui/feedback'
import { DecisionContext } from './DecisionContext'
import { FaultRow } from './FaultRow'
import { PlanAnswerRow } from './PlanAnswerRow'
import { planAnswers, planKey, type PlanAnswer } from '../../../../shared/planquestions'
import { useDecideFold } from '../../decideFold'
import { RecordDecision } from './RecordDecision'
import { AskButton, Replies, useAskThread, useRowKeys } from './Ask'
import { FollowedChip, FollowedDetail, ShowIt, followedSays } from './Followed'
import { ChangeChip } from './ChangeChip'
import { changeStatus, type ChangeStatus } from '../../../../shared/change'
import { dropFocus, peekFocus, takeFocus, usePublished, watchFocus } from './store'
import { useToDecide, type ToDecide } from '../behaviour/ToDecide'
import { CodeSheet, CommentSheet } from '../behaviour/Side'
import { useCodePlaces, type CodePlace } from '../CodePlaces'
import { openReadAround, useReadMarks } from './ReadMark'
import { useCardEngine } from '../Machines'
import type { OpenDecision as PlanQuestion, TaskStatus } from '../../../../shared/types'

export interface DecisionsProps {
  task: string
  record: CardRecord
  /** Answers an open decision with one of its options (the plan's questions go to the plan's conversation). */
  onChoose?: (d: RecDecision, option: string) => unknown
  /** Opens the conversation a decision came from. */
  onConversation?: (from: From) => void
  /** Opens Behaviour at a behaviour's row. */
  onBehaviour?: (id: string) => void
  /** Finds a decision from another card on the Record page. */
  onRecord?: (d: RecDecision) => void
  /** Decisions waiting elsewhere on the card, shown with the open ones: a review's triage, a build's findings. */
  deciding?: ReactNode
  /** Leave out open decisions that `deciding` already shows (a review's untriaged findings). */
  hideOpen?: (d: RecDecision) => boolean
  /** "Record a decision", at the foot. */
  footer?: ReactNode
  /** Around an open decision's answers: a planning card's earlier answer to it, with Use this. */
  answerOpen?: (d: RecDecision, answers: ReactNode) => ReactNode
  /** The conversation a decision settling a conflict is recorded from; without one, a conflict can only be looked at. */
  session?: string
  /** The card's threads and their turns (status `threads`): "2 replies" on a row that has one. */
  threads?: Record<string, number>
  /** Called once a conflict is settled (the card refreshes its record). */
  onRecorded?: () => void
  /** Show it, on a decision not seen yet or out of date: runs the tests that would show it; null where it cannot. */
  onShow?: ((d: RecDecision, f: FollowedView) => Promise<unknown>) | null
  /** The scenarios a test run is rerunning now: a row whose tests they are says Showing it. */
  proving?: string[]
  /** The card, for what its walkthrough and other modules leave to decide (risks, points worth raising, the comments
   * on its pull request); without it, only the record's decisions. */
  change?: { s: TaskStatus; kind: 'build' | 'review' }
  /** Sends a plan question's answer to the plan's conversation again (its row's Try again, Update the plan). */
  onResendAnswer?: (a: PlanAnswer) => void
}

export function Decisions(props: DecisionsProps) {
  return props.change ? <WithChange {...props} change={props.change} /> : <DecisionsView {...props} />
}

function WithChange(props: DecisionsProps & { change: NonNullable<DecisionsProps['change']> }) {
  const { s, kind } = props.change
  const all = useToDecide({ task: props.task, kind, s, session: props.session === 'plan' ? 'plan' : 'discuss', record: props.record, onRecorded: props.onRecorded })
  // On a review the walkthrough's risks and points are Findings rows (record/Findings.tsx), under the finding each
  // restates: not choices here as well.
  const extra = kind === 'review' ? { ...all, choices: null, count: 0, inPlace: [] } : all
  return <DecisionsView {...props} extra={extra} />
}

/**
 * Scrolls to the entity the view was opened at, or is sent to while open, and marks it for a moment; a row folded as
 * read that it is, or sits in, opens, still read (openReadAround). What loads above it a moment later (the
 * walkthrough's choices on Decisions) would push it away, so it is kept in view while the view settles, until the
 * person moves.
 */
export function useFocus(task: string) {
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let watch: ResizeObserver | null = null
    let stop: ReturnType<typeof setTimeout> | undefined
    const release = () => {
      watch?.disconnect()
      watch = null
      clearTimeout(stop)
      for (const ev of ['wheel', 'pointerdown', 'keydown']) window.removeEventListener(ev, release, { capture: true })
    }
    // Only an entity this view holds: another open view leaves it for the one that has it.
    const go = () => {
      const id = peekFocus(task)
      const el = id ? root.current?.querySelector<HTMLElement>(`[data-entity="${CSS.escape(id)}"]`) : null
      if (!el || !root.current) return
      takeFocus(task)
      release()
      openReadAround(task, el)
      el.scrollIntoView({ block: 'center' })
      el.dataset.focused = 'true'
      setTimeout(() => delete el.dataset.focused, 1600)
      watch = new ResizeObserver(() => el.isConnected && el.scrollIntoView({ block: 'center' }))
      watch.observe(root.current)
      for (const ev of ['wheel', 'pointerdown', 'keydown']) window.addEventListener(ev, release, { once: true, capture: true })
      stop = setTimeout(release, 5000)
    }
    // Opened at it: taken whether or not it is here, as a view opened elsewhere would leave it unused.
    const frame = requestAnimationFrame(() => (go(), dropFocus(task)))
    const unwatch = watchFocus((t) => t === task && go())
    return () => (cancelAnimationFrame(frame), unwatch(), release())
  }, [task])
  return root
}

const panel = 'rounded-[10px] border border-border bg-surface transition-shadow duration-150 data-[focused=true]:ring-2 data-[focused=true]:ring-ring/60'

function DecisionsView({ task, record, onChoose, onConversation, onBehaviour, onRecord, deciding, hideOpen, footer, session, onRecorded, answerOpen, threads, onShow = null, proving = [], change, onResendAnswer, extra }: DecisionsProps & { extra?: ToDecide }) {
  const kind = change?.kind ?? 'build'
  const s = change?.s
  const all = useMemo(() => attentionOf(record, attentionContext(s), kind), [record, s, kind])
  // The faults no failure showed and no point is at: answered here, as the tab counts them (the open list's `fault`).
  // Answered, each stays where it was, folded to its answer with Change (decideFold.ts); only those to answer count.
  const faults = useMemo(() => faultsOf(s, kind), [s, kind])
  const answered = useMemo(() => faultsAnswered(s, kind), [s, kind])
  // The plan's questions the person answered here (shared/planquestions.ts): each stays where it was, folded to the
  // answer with Change, saying while the plan takes it in.
  const planned = useMemo(() => planAnswers(s), [s])
  // The decisions made after the build, each with its one status (shared/change.ts): in sight, under their own label,
  // never folded into the record's one line, until the card is done with. Every decision a row shows in place (these,
  // a fault's answer, a choice answered on the page) is that row's alone: the record's line leaves it out.
  const inPlace = extra?.inPlace
  const { v, changes } = useMemo(() => {
    const mine = kind === 'build' ? all.rest.filter((e) => changeStatus(e.d, s)) : []
    return { v: recordApart(all, record, { changes: mine.map((e) => e.d.id), faults: answered.flatMap((f) => [f.answer, ...(f.also ?? [])]), choices: inPlace ?? [],
      questions: planned.map((a) => a.decision) }), changes: mine }
  }, [all, s, kind, answered, record, inPlace, planned])
  const root = useFocus(task)
  const faultFold = useDecideFold(task, [...faults.map((f) => ({ key: f.key, decided: null })), ...answered.map((f) => ({ key: f.key, decided: f.chosen }))], { root })
  const faultOf = new Map<string, FaultItem & { chosen?: string; answer?: string }>([...faults, ...answered].map((f) => [f.key, f]))
  // Ask about this on any decision: its own thread, from a click or `a` on the row in focus.
  const asking = useAskThread(task, session === 'plan' ? 'plan' : 'discuss', record)
  useRowKeys(root, (id, row) => {
    const d = record.decisions.find((x) => x.id === id)
    if (d) asking.ask({ kind: 'decision', e: d }, row)
  })
  const askOf = (d: RecDecision): RowAsk => ({
    open: asking.asking === askKey(task, d.id),
    replies: threads?.[askKey(task, d.id)],
    onAsk: () => asking.ask({ kind: 'decision', e: d })
  })
  const open = v.open.filter((e) => !hideOpen?.(e.d))
  // The plan's questions, open and answered here, as one list in the plan's order: answering one folds its row where it
  // is, and Cancel or a failed save opens it again.
  const asked = s?.plan?.open_decisions ?? []
  const planOpen = new Map(open.filter((e) => e.d.source === 'plan' && e.d.id.startsWith('plan:')).map((e) => [e.d.id, e]))
  const planDone = new Map(planned.map((a) => [a.key, a]))
  const planKeys = [...new Set([...asked.map((q) => planKey(q.id)), ...planOpen.keys()])].filter((k) => planOpen.has(k) || planDone.has(k))
  const planFold = useDecideFold(task, planKeys.map((key) => ({ key, decided: planDone.get(key)?.chosen ?? null })), { root })
  const intents = useIntent(task)
  // The record opens in place when it is what the view was sent to (a search hit, the Next panel), at a note under Notes.
  const [recordOpen, setRecordOpen] = useState<RecordFilter | null>(() => {
    const id = peekFocus(task)
    return v.notes.some((e) => e.d.id === id) ? 'notes' : v.rest.some((e) => e.d.id === id) ? 'all' : null
  })
  useEffect(() => watchFocus((t) => {
    const id = t === task ? peekFocus(task) : null
    if (id && v.notes.some((e) => e.d.id === id)) setRecordOpen('notes')
    else if (id && v.rest.some((e) => e.d.id === id)) setRecordOpen((f) => f ?? 'all')
  }), [task, v])
  const behaviours = new Map(record.behaviours.map((b) => [b.id, b]))
  const aboutOf = (d: RecDecision) => standaloneIds(record, d.about).map((a) => behaviours.get(a)).filter((b): b is RecBehaviour => Boolean(b))
  // Where a second-look choice applies, opened beside it: its code, or a review's comment on it.
  const [code, setCode] = useState<CodeRef | null>(null)
  const [commenting, setCommenting] = useState<RecDecision | null>(null)
  const applies = useApplies(task, s, record)
  const keeping = useKeep(task)
  const engine = useCardEngine(task)
  const row = (e: DecisionEntry, look?: LookEntry) => {
    const f = followedOf(record, e.d)
    const where = look ? applies(e.d, look) : null
    return (
      <Current key={e.d.id} task={task} kind={kind} e={e} f={f} change={kind === 'build' ? changeStatus(e.d, s) : null} about={aboutOf(e.d)} onConversation={onConversation} onBehaviour={onBehaviour} onRecord={onRecord}
        settle={session ? { task, session, onRecorded } : undefined} ask={askOf(e.d)} compact={!look} readItem={look ? decisionReadItem(e.d, record) : null}
        look={look ? {
          label: reasonLabel(look, kind), why: look.why, effect: look.effect, judged: look.judged,
          applies: where, code: codeOf(e.d, look).map((at): CodePlace => ({ ...at, open: () => setCode(at) })),
          keep: answerable(look.why) && engine.has('keepChoice') ? () => keeping.keep(e.d) : null,
          failed: keeping.failed(e.d.id),
          comment: kind === 'review' && look.why === 'unasked' ? () => setCommenting(e.d) : null
        } : undefined}
        onShow={f && onShow ? () => onShow(e.d, f) : null} showing={Boolean(f && proving.length && (f.tests.length ? f.tests.some((t) => proving.includes(t)) : proving.includes('*')))} />
    )
  }
  const choices = extra?.count ?? 0
  // The walkthrough's choices on the page: those left, and those answered here, which stay in place saying what was
  // recorded and what follows, also once none is left (the answer is on the record, whose line leaves it out while it
  // shows here: extra.inPlace).
  const choosing = Boolean(extra?.choices)
  const line = recordLine(v)
  const sheets = (
    <>
      {asking.sheet}
      {code && <CodeSheet key={code.repo + ':' + code.path} task={task} at={code} decisions={record.decisions} record={record} onClose={() => setCode(null)} />}
      {/* Commenting is the person's answer: once the comment is drafted, the choice leaves Worth a second look, kept as
          Fine as is keeps it (decision.keep), at once. */}
      {commenting && <CommentSheet task={task} quote={commentQuote(commenting)} onClose={() => setCommenting(null)}
        onDrafted={engine.has('keepChoice') ? () => keeping.keep(commenting) : undefined} />}
    </>
  )
  const needs = open.length + choices + v.conflicts.length + faults.length
  const planRows = planFold.order.map((k) => {
    const a = planDone.get(k)
    const q = asked.find((x) => planKey(x.id) === k)
    if (a && !planFold.isOpen(k)) return <PlanAnswerRow key={k} task={task} a={a} onChange={() => planFold.toggle(k, true)} onResend={() => onResendAnswer?.(a)}
      onConversation={(el) => q && asking.ask({ kind: 'decision', e: askedAgain(q).d }, el)} />
    const e = planOpen.get(k) ?? (q ? askedAgain(q) : null)
    if (!e) return null
    const failed = intents.forTarget(k).find((i) => i.phase === 'failed') ?? null
    return <OpenDecision key={k} e={e} about={aboutOf(e.d)} onChoose={onChoose} onBehaviour={onBehaviour} answerOpen={answerOpen} ask={askOf(e.d)}
      failed={failed ? { line: failed.line, retry: failed.retry } : null} onKeep={a ? () => planFold.toggle(k, false) : undefined} />
  })
  const faultRows = faultFold.order.map((k) => faultOf.get(k)).filter((f) => f !== undefined).map((f) => {
    const chosen = f.chosen ?? null
    return <FaultRow key={f.key} task={task} f={f} chosen={chosen} answer={f.answer ?? null} open={!chosen || faultFold.isOpen(f.key)}
      onToggle={(to) => faultFold.toggle(f.key, to)} onCode={setCode} />
  })
  if (!needs && !answered.length && !planned.length && !v.look.length && !line && !deciding && !choosing && !changes.length)
    return (
      // The comments on the pull request are something to decide: with them, "No decisions yet" would be wrong.
      <div ref={root} className="flex flex-col gap-6 [&:has([data-testid=reviewers-section])_[data-testid=decisions-empty]]:hidden" data-testid="decisions-view">
        {extra?.top}
        <EmptyState title="No decisions yet" line="Choices made in the plan, the chat and the reviews land here, each with why." testid="decisions-empty" />
        {extra?.quiet}
        {footer && <div className="mt-6 flex justify-center">{footer}</div>}
        {sheets}
      </div>
    )
  return (
    <div ref={root} className="flex flex-col gap-6" data-testid="decisions-view">
      {extra?.top}
      {/* Once nothing needs an answer, the answered faults are under a heading that says so, apart from what follows;
          they were first in the list, so none moves. */}
      {needs === 0 && (answered.length > 0 || planned.length > 0) && (
        <section className="flex flex-col gap-2" data-testid="decisions-answered">
          <Label>Answered</Label>
          {planRows}
          {faultRows}
        </section>
      )}
      {(needs > 0 || deciding || choosing) && (
        <section className="flex flex-col gap-2" data-testid="decisions-open">
          {/* On a review the findings list (deciding) needs no label. The tab counts what needs the person. */}
          {needs > 0 && <Label>Needs your answer</Label>}
          {planRows}
          {open.filter((e) => !planOpen.has(e.d.id)).map((e) => <OpenDecision key={e.d.id} e={e} about={aboutOf(e.d)} onChoose={onChoose} onBehaviour={onBehaviour} answerOpen={answerOpen} ask={askOf(e.d)} />)}
          {/* A conflict waits on the person's answer (settle it, or a newer decision): here, and only here. */}
          {v.conflicts.length > 0 && <div className={cn(panel, 'divide-y divide-border')} data-testid="decisions-conflicts">{v.conflicts.map((l) => row(l.e, l))}</div>}
          {/* Answered while others need an answer: folded where it was, as a decided finding is under its list's count. */}
          {needs > 0 && faultRows}
          {extra?.choices}
          {deciding}
        </section>
      )}
      {changes.length > 0 && (
        <section className="flex flex-col gap-2" data-testid="decisions-changes">
          <Label>Changes since the build · {changes.length}</Label>
          <div className={cn(panel, 'divide-y divide-border')}>{changes.map((e) => row(e))}</div>
        </section>
      )}
      {v.look.length > 0 && (
        <section className="flex flex-col gap-2" data-testid="decisions-look">
          <Label>Worth a second look · {v.look.length}</Label>
          <div className={cn(panel, 'divide-y divide-border')}>{v.look.map((l) => row(l.e, l))}</div>
        </section>
      )}
      {line && (
        <RecordPart line={line} filter={recordOpen} onFilter={setRecordOpen} entries={(f, q) => recordEntries(record, v, f, q)} row={(e) => row(e)} />
      )}
      {extra?.quiet}
      {footer && <div>{footer}</div>}
      {sheets}
    </div>
  )
}

/** A review's walkthrough choice, quoted for a comment on it: the walkthrough's own item (`flows:DC2`) when it is one. */
function commentQuote(d: RecDecision) {
  const ref = /^walkthrough:(.+)$/.exec(d.id)?.[1]
  return { text: [d.title, d.chosen].filter(Boolean).join(': '), where: 'How it’s built', item: ref ? `flows:${ref}` : null }
}

/**
 * Where a second-look choice applies, as its "Applies to" says it: the Behaviour page's row it is about (the pane
 * opens at it), else How it's built at the choice. Its code is not a place it applies to: it waits behind the row's
 * `</>` control (codeOf).
 */
function useApplies(task: string, s: TaskStatus | undefined, record: CardRecord) {
  const { displayText } = useDisplay()
  const openView = usePublished(task)?.open ?? null
  const page = useMemo(() => pageOf(s), [s])
  const items = useMemo(() => (page ? pageItems(page) : []), [page])
  return (d: RecDecision, look: LookEntry): { label: string; go: () => void } | null => {
    const about = new Set(standaloneIds(record, d.about).concat(d.about))
    const at = items.find((x) => look.rows.includes(x.key))
      ?? items.find((x) => x.kind === 'row' ? x.row.decisions.includes(d.id) || x.row.items.some((i) => about.has(i)) || (d.subject ? x.row.findings.includes(d.subject) : false)
        : x.kind === 'unseen' ? x.unseen.items.some((i) => about.has(i)) : false)
    if (at && openView) return { label: displayText(itemTitle(at)), go: () => openView('behaviour', pageEntity(at.key)) }
    if (d.source === 'walkthrough' && openView) return { label: 'How it’s built', go: () => openView('built', d.id) }
    return null
  }
}

/** Where a second-look choice is in the code: the attention's places, then the decision's own, each once. */
function codeOf(d: RecDecision, look: LookEntry): CodeRef[] {
  const refs = [...look.code, ...(d.code ?? [])].map((r) => parseRef(r)).filter((r) => r !== null)
  return refs.filter((r, i) => refs.findIndex((x) => x.repo === r.repo && x.path === r.path && x.line === r.line) === i).map((r) => ({ ...r, github: null }))
}

/**
 * Keep it and Fine as is (and a comment drafted on it): the choice stays as it is. The row moves out of Worth a second
 * look at the click (the shared click mechanism lays it over the card's record, renderer/src/intent.ts) and the card's
 * owner keeps it in the background (intent decision.keep, POST /api/decisions/keep); a failure puts it back, saying
 * why, with Try again.
 */
function useKeep(task: string) {
  const intents = useIntent(task)
  return {
    keep: (d: RecDecision) => intents.run('decision.keep', { task, id: d.id, ...(d.key ? { key: d.key } : {}) }, {
      target: `keep:${d.id}`, line: true, status: (st) => withKept(st, d.id, d.key ?? null)
    }),
    failed: (id: string) => {
      const x = intents.forTarget(`keep:${id}`).find((i) => i.phase === 'failed')
      return x ? { line: x.line ?? couldnt('keep it', ''), retry: x.retry } : null
    }
  }
}

/** The one line for the rest of the made choices, opening in place to the record: search, filters, compact rows. */
function RecordPart({ line, filter, onFilter, entries, row }: {
  line: string
  filter: RecordFilter | null
  onFilter: (f: RecordFilter | null) => void
  entries: (f: RecordFilter, q: string) => DecisionEntry[]
  row: (e: DecisionEntry) => ReactNode
}) {
  const [q, setQ] = useState('')
  const shown = filter ? entries(filter, q) : []
  return (
    <section className="flex flex-col gap-2" data-testid="decisions-record">
      <button type="button" onClick={() => onFilter(filter ? null : 'all')} aria-expanded={Boolean(filter)} data-testid="decisions-record-line"
        className="inline-flex w-fit cursor-pointer items-center gap-1 text-[12px] font-medium text-muted outline-none hover:text-text focus-visible:text-text">
        <ChevronRight className={cn('size-3 transition-transform duration-150', filter && 'rotate-90')} aria-hidden />
        {line}
      </button>
      {filter && (
        <div className="flex flex-col gap-2" data-testid="decisions-record-open">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex h-7 min-w-[220px] flex-1 items-center gap-1.5 rounded-md border border-border bg-bg px-2 text-[12px] focus-within:ring-2 focus-within:ring-ring/60">
              <Search className="size-3.5 flex-none text-faint" aria-hidden />
              <input value={q} onChange={(ev) => setQ(ev.target.value)} placeholder="Search the record" aria-label="Search the record" autoFocus
                data-testid="decisions-record-search" className="min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-faint"
                onKeyDown={(ev) => ev.key === 'Escape' && q && (ev.preventDefault(), ev.stopPropagation(), setQ(''))} />
            </label>
            <div className="flex flex-wrap gap-1" role="group" aria-label="Show" data-testid="decisions-record-filters">
              {RECORD_FILTERS.map((f) => (
                <Button key={f.id} size="sm" variant={filter === f.id ? 'outline' : 'ghost'} aria-pressed={filter === f.id} onClick={() => onFilter(f.id)}
                  data-testid="decisions-record-filter" data-filter={f.id}>{f.label}</Button>
              ))}
            </div>
          </div>
          {shown.length ? <div className={cn(panel, 'divide-y divide-border')} data-testid="decisions-record-rows">{shown.map(row)}</div>
            : <p className="m-0 text-[12px] text-muted" data-testid="decisions-record-none">{q.trim() ? 'Nothing on the record says that.' : filter === 'notes' ? 'No notes.' : 'None.'}</p>}
        </div>
      )}
    </section>
  )
}

/**
 * A second-look row's "changed since you looked" (`d:<id>`, as 0.5.0's page rows keep `p:<row key>`): looking is
 * opening its thread, its comment or where it applies, never a Mark read; a later answer, reason or status says so.
 */
function useLooked(task: string, item: ReadItem | null) {
  const { marks, set } = useReadMarks(task)
  const was = item ? marks?.[item.key] : undefined
  return {
    changed: Boolean(item && was && was !== item.hash),
    look: () => {
      if (item && marks && was !== item.hash) void set(item, true)
    }
  }
}

/** A row's Ask about this: whether its thread is open, its replies, and what opens it. */
interface RowAsk {
  open: boolean
  replies: number | undefined
  onAsk: () => void
}

/** The row's own keys and focus: `a` asks about it, `j` and `k` move between rows (useRowKeys). */
const askRow = (id: string) => ({ tabIndex: 0, 'data-ask-row': id })

/** A conflict with an earlier card: this card meant to change it. Accepting records that, and settles the conflict. */
function AcceptChange({ other, accept, onRecord, onClose, onRecorded }: {
  other: RecDecision
  accept: DecisionRequest
  onRecord: () => void
  onClose: () => void
  onRecorded: () => void
}) {
  const { displayText } = useDisplay()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const go = async () => {
    setBusy(true)
    setError(null)
    const r = await askFlow(accept.task, 'record.decision', { ...accept })
    setBusy(false)
    if (!r.ok) return setError(couldnt('accept the change', r.error))
    onRecorded()
  }
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-bg px-3 py-2.5" data-testid="accept-change" data-intent-region="">
      <p className="m-0 text-[13px]">
        This change replaces what ‘{other.card?.title ?? 'an earlier change'}’ decided: <span className="font-medium">{displayText(accept.chosen)}</span> instead of {displayText(other.chosen ?? other.title)}.
      </p>
      {busy && <p className="m-0 text-[12px] text-muted" role="status">Checking it against earlier decisions…</p>}
      {error && <p className="m-0 text-[12px] text-failed" role="alert">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="default" size="sm" loading={busy} onClick={() => !busy && void go()} data-testid="accept-change-go" data-intent="record.decision">Accept the change</Button>
        <Button size="sm" onClick={onRecord} data-testid="conflict-record">Record a different answer</Button>
        <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
      </div>
    </div>
  )
}

/** An answer read as a sentence: "yes, a name of only spaces…" starts "Yes". Not a name like "v1". */
const sentenceStart = (t: string) => (/^[a-z]+\b(?![\d-])/.test(t) ? t.charAt(0).toUpperCase() + t.slice(1) : t)

const Label = ({ children }: { children: ReactNode }) => <h3 className="m-0 text-[12px] font-medium text-muted">{children}</h3>

function Meta({ d, onConversation }: { d: RecDecision; onConversation?: (f: From) => void }) {
  const where = fromLabel(d.from)
  const parts: ReactNode[] = [whoLabel(d)]
  if (where) parts.push(
    onConversation && d.from ? (
      <button key="from" type="button" className="cursor-pointer text-muted underline-offset-2 outline-none hover:text-text hover:underline focus-visible:underline"
        onClick={() => onConversation(d.from!)} data-testid="decision-from">{where}</button>
    ) : where
  )
  if (d.at) parts.push(<span key="at" title={new Date(d.at).toLocaleString()}>{timeAgo(d.at)}</span>)
  // A walkthrough decision that restates this one is folded in: listed once, and it says so.
  const also = alsoLine(d)
  if (also) parts.push(<span key="also" data-testid="decision-also">{also}</span>)
  // A recorded decision is checked against the repo's earlier ones; say so while that runs, or when it could not.
  // A discussion's `pending` is a change not made yet, which its chip says (shared/decided.ts).
  if (d.pending && d.source !== 'discuss') parts.push(<span key="check" data-testid="decision-pending">Checking it against earlier decisions…</span>)
  else if (d.check?.verdict === 'failed') parts.push(<span key="check" title={sentence(d.check.error) || undefined}>Not checked against earlier decisions</span>)
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 text-[12px] text-muted">
      {parts.map((p, i) => <span key={i} className="inline-flex items-center gap-1.5">{i > 0 && <span aria-hidden className="text-faint">·</span>}{p}</span>)}
    </div>
  )
}

function About({ items, onBehaviour }: { items: RecBehaviour[]; onBehaviour?: (id: string) => void }) {
  const { plainText } = useDisplay()
  if (!items.length) return null
  return (
    <div className="flex min-w-0 flex-wrap gap-1">
      {chipNames(items).map((name, i) => [items[i], name] as const).map(([b, name]) => (
        <button key={b.id} type="button" title={plainText(b.statement)} onClick={() => onBehaviour?.(b.id)} data-testid="decision-about"
          className="inline-flex h-5 max-w-[280px] cursor-pointer items-center rounded-full bg-surface-2 px-2 text-[11px] font-medium text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
          <span className="truncate">{name}</span>
        </button>
      ))}
    </div>
  )
}

/**
 * Why, in the person's words where there are some: the quote from the conversation, then the reason given. A quote
 * that only says the answer again is left out (picking the suggested answer); the footer still opens the conversation.
 */
function Why({ d }: { d: RecDecision }) {
  const { displayText } = useDisplay()
  // One message may answer several of the plan's questions: each quotes only its own answer.
  const own = ownQuote(d)
  const quote = own && quoteAdds(own, d.chosen) ? own : null
  if (!quote && !d.why) return null
  return (
    <div className="flex flex-col gap-1">
      {quote && (
        <blockquote className="m-0 flex gap-2 border-l-2 border-border pl-2.5 text-[13px] text-text" data-testid="decision-quote">
          <span className="min-w-0">“{displayText(quote)}”</span>
        </blockquote>
      )}
      {d.why && (!quote || !quote.includes(d.why)) && <p className="m-0 text-[13px] text-muted">{quote || d.whyBy ? whyLabel(d) : ''}{displayText(d.why)}</p>}
    </div>
  )
}

/** A plan question answered here, opened again with Change: asked as the plan asks it, answered as any open one. */
function askedAgain(q: PlanQuestion): DecisionEntry {
  const key = planKey(q.id)
  return { d: { id: key, subject: key, title: q.question, question: null, options: planOptions(q.options ?? [], q.recommended), chosen: null, recommended: q.recommended,
    when: q.when ?? null, outcomes: q.outcomes ?? [], why: '', who: 'user', at: null, from: null, about: [], supersedes: null, superseded_by: null, conflicts: [],
    conflictsWith: [], source: 'plan', card: null }, was: [], conflicts: [], settles: [], kept: [] }
}

function OpenDecision({ e, about, onChoose, onBehaviour, answerOpen, ask, failed = null, onKeep }: {
  e: DecisionEntry
  about: RecBehaviour[]
  onChoose?: (d: RecDecision, o: string) => unknown
  onBehaviour?: (id: string) => void
  answerOpen?: DecisionsProps['answerOpen']
  ask: RowAsk
  /** Its answer was not saved: why, with Try again (a plan question's, laid over at the click). */
  failed?: { line: string | null; retry: () => void } | null
  /** Opened again to change its answer: Cancel leaves the answer as it was. */
  onKeep?: () => void
}) {
  const { displayText } = useDisplay()
  const d = e.d
  const [busy, setBusy] = useState<string | null>(null)
  const [own, setOwn] = useState(false)
  const choices = answerChoices(d)
  const send = (answer: string) => {
    setBusy(answer)
    return Promise.resolve(onChoose?.(d, answer)).finally(() => setBusy(null))
  }
  return (
    <div className={cn(panel, 'group/ask flex flex-col gap-2.5 p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring/60')} data-entity={d.id} data-testid="decision-open" {...askRow(d.id)}>
      <div className="flex items-start gap-2.5">
        <span className="mt-[7px] size-1.5 flex-none rounded-full bg-needs" aria-hidden />
        <div className="min-w-0 flex-1 text-[13px] font-medium [overflow-wrap:anywhere]">{displayText(d.title)}</div>
        <Replies n={ask.replies} onClick={ask.onAsk} />
        <AskButton onClick={ask.onAsk} open={ask.open} className="-my-0.5" />
      </div>
      {d.recommended && (
        <p className="m-0 pl-4 text-[13px] text-muted [overflow-wrap:anywhere]" data-testid="decision-recommends">Flow recommends <span className="font-medium text-text">{displayText(d.recommended)}</span>{d.why ? `. ${displayText(d.why)}` : ''}</p>
      )}
      {d.from?.quote && <div className="pl-4"><Why d={{ ...d, why: d.recommended ? '' : d.why }} /></div>}
      {/* When it matters and what each answer means, so it is answered from here without asking first. */}
      <div className="pl-4 empty:hidden"><DecisionContext when={d.when} outcomes={d.outcomes} testid="decision" /></div>
      {(choices.length > 0 || onChoose) && (() => {
        // A long answer wraps inside the card, its button growing taller, never running past the card's edge.
        const answers = (
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {choices.length > 0 && (
                <div className="contents" data-testid="decision-options">
                  {choices.map((c) => (
                    <Button key={c.answer} variant="outline" size="sm" disabled={!onChoose || busy !== null} loading={busy === c.answer}
                      className="h-auto min-h-7 max-w-full justify-start whitespace-normal py-1 text-left"
                      title={c.short ? c.answer : undefined} data-testid={c.short ? 'decision-use-recommended' : 'decision-option'}
                      onClick={() => void send(c.answer)}>
                      {c.short ? 'Use Flow’s recommendation' : <span className="min-w-0 [overflow-wrap:anywhere]">{displayText(c.answer)}</span>}
                      {c.recommended && !c.short && <span className="flex-none text-[11px] font-medium text-muted">Flow recommends</span>}
                    </Button>
                  ))}
                </div>
              )}
              {onChoose && !own && (
                <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => setOwn(true)} data-testid="decision-own">Your own answer</Button>
              )}
              {onKeep && <Button variant="ghost" size="sm" onClick={onKeep} data-testid="decision-keep">Cancel</Button>}
            </div>
            {own && <OwnAnswer busy={busy !== null} onSend={send} onCancel={() => setOwn(false)} />}
          </div>
        )
        return <div className="min-w-0 pl-4">{answerOpen ? answerOpen(d, answers) : answers}</div>
      })()}
      {/* A plan question's answer folds its row at the click (PlanAnswerRow); any other is recorded, after a check that
          takes seconds. */}
      {busy !== null && !d.id.startsWith('plan:') && (
        <p className="m-0 pl-4 text-[12px] text-muted" role="status" data-testid="decision-checking">Checking it against earlier decisions…</p>
      )}
      {failed && (
        <p className="m-0 flex flex-wrap items-center gap-2 pl-4 text-[12px] text-failed" role="alert" data-testid="decision-failed">
          {failed.line}
          <button type="button" onClick={failed.retry} className="cursor-pointer font-medium underline-offset-2 outline-none hover:underline focus-visible:underline">Try again</button>
        </p>
      )}
      {about.length > 0 && <div className="pl-4"><About items={about} onBehaviour={onBehaviour} /></div>}
    </div>
  )
}

/**
 * An answer in the person's own words, sent the way a chosen option is (a plan question to the plan's conversation,
 * any other recorded). Enter sends, Shift+Enter starts a new line, Escape puts it away.
 */
function OwnAnswer({ busy, onSend, onCancel }: { busy: boolean; onSend: (answer: string) => Promise<unknown>; onCancel: () => void }) {
  const [text, setText] = useState('')
  const answer = text.trim()
  const send = () => {
    if (!answer || busy) return
    void onSend(answer).then(() => (setText(''), onCancel()), () => undefined)
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid="decision-own-answer">
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} autoFocus disabled={busy}
        placeholder="Answer in your own words" aria-label="Your own answer" data-testid="decision-own-text"
        className="block max-h-40 min-h-[52px] w-full resize-none rounded-md border border-border bg-bg px-2.5 py-1.5 text-[13px] leading-5 text-text outline-none [field-sizing:content] placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-60"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), send())
          else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), onCancel())
        }} />
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" disabled={!answer} loading={busy} onClick={send} data-testid="decision-own-send">Answer</Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}

/** What a Worth-a-second-look row adds: why it is there, what a different answer would change, where it applies, and
 * the way to answer it. */
interface LookRow {
  label: string
  why: LookEntry['why']
  effect: string | null
  judged: boolean
  applies: { label: string; go: () => void } | null
  /** Where the choice is in the code, behind the row's `</>` control. */
  code: CodePlace[]
  /** Keep it (Fine as is on a review); null where the card's Flow cannot keep a choice yet. */
  keep: (() => void) | null
  /** Keep it failed: why, with Try again. */
  failed: { line: string; retry: () => void } | null
  /** On a review, Comment on it. */
  comment: (() => void) | null
}

function Current({ task, kind, e, f, change = null, about, onConversation, onBehaviour, onRecord, settle, ask, onShow, showing, compact = false, look, readItem }: {
  task: string
  /** Made after the build: where making the code follow it stands, the row's one status in place of whether it's
   * followed. */
  change?: ChangeStatus | null
  /** The card's kind: dropping a point on someone else's PR is not raising it. */
  kind?: 'build' | 'review'
  /** A row of the record (the one line, opened): what was asked, the answer, who chose it and its status. */
  compact?: boolean
  /** A row of Worth a second look. */
  look?: LookRow
  /** A second-look row as it was looked at: "changed since you looked". */
  readItem?: ReadItem | null
  e: DecisionEntry
  /** Whether it's followed; null for no status (about the work, or nothing you could see shows it). */
  f: FollowedView | null
  onShow: (() => unknown) | null
  showing: boolean
  about: RecBehaviour[]
  onConversation?: (f: From) => void
  onBehaviour?: (id: string) => void
  onRecord?: (d: RecDecision) => void
  settle?: { task: string; session: string; onRecorded?: () => void }
  ask: RowAsk
}) {
  const { displayText } = useDisplay()
  const d = e.d
  const seen = useLooked(task, readItem ?? null)
  const [open, setOpen] = useState(() => peekFocus(task) === d.id)
  useEffect(() => (compact ? watchFocus((t) => t === task && peekFocus(task) === d.id && setOpen(true)) : undefined), [compact, task, d.id])
  // An answer on a finding or a review point, said as what happens to it ("Won’t fix"), as a chip under the title.
  const outcome = outcomeOf(d, kind)
  // Whether it is followed says more than its chip and Show it; when not, Show it sits on the footer line.
  const says = f ? followedSays(f) : false
  const [folded, setFolded] = useState(true)
  // Settling a conflict: choose (accept another card's change, or record what holds now), then record.
  const [settling, setSettling] = useState<'choose' | 'record' | null>(null)
  // Settled without a new decision: both stand, or this one wins (kept by the engine, never raised again unless one
  // of them changes). The conflict it is about, while it is sent; what went wrong, when it could not be.
  const [keeping, setKeeping] = useState<string | null>(null)
  const [keepError, setKeepError] = useState<string | null>(null)
  const engine = useCardEngine(settle?.task ?? task)
  const keep = async (withId: string, how: 'both' | 'wins') => {
    if (!settle) return
    setKeeping(withId)
    setKeepError(null)
    const req = settleConflictRequest(settle.task, d, withId, how)
    const r = await askFlow(req.task, 'record.decision', { ...req })
    setKeeping(null)
    if (!r.ok) return setKeepError(couldnt(how === 'both' ? 'keep both' : 'settle it', r.error))
    settle.onRecorded?.()
  }
  const other = e.conflicts.find((c): c is RecDecision => typeof c !== 'string') ?? null
  const accept = settle && other ? acceptChange(settle.task, d, other, settle.session) : null
  // Change the decision, from its Needs-you item: what holds now, recorded to replace it.
  const self = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = self.current
    if (!el || !settle) return
    const change = () => (setOpen(true), setSettling('record'))
    el.addEventListener('flow-change', change)
    return () => el.removeEventListener('flow-change', change)
  }, [settle, open])
  const onAsk = () => (seen.look(), ask.onAsk())
  const places = useCodePlaces([{ places: look?.code ?? [] }], '')
  // A row of the record is its one line until opened (a click on it, or sent to it): then all of it, as before.
  const fold = compact ? (
    <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} data-testid="decision-fold"
      className="inline-flex flex-none cursor-pointer items-center rounded-sm p-0.5 text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60"
      title={open ? 'Fold it' : 'Open it'}>
      <ChevronRight className={cn('size-3.5 transition-transform duration-150', open && 'rotate-90')} aria-hidden />
    </button>
  ) : null
  if (compact && !open) return (
    <div ref={self} className="group/ask flex flex-col gap-1 px-4 py-2.5 outline-none focus-visible:bg-hover data-[focused=true]:bg-hover" data-entity={d.id} data-testid="decision"
      data-followed={f?.state} data-change={change ?? undefined} data-compact="" {...askRow(d.id)}>
      <div className="flex min-w-0 items-start gap-2">
        {fold}
        <div className="min-w-0 flex-1 cursor-pointer text-[13px]" onClick={() => setOpen(true)}>
          <span className="text-muted">{displayText(outcome ? outcomeTitle(d) : decidedTitle(d))}</span>
          <div className="mt-0.5 font-medium text-text" data-testid="decision-chosen" data-outcome={outcome ? d.chosen?.toLowerCase() : undefined}>{outcome ? outcome.label : sentenceStart(displayText(d.chosen))}</div>
        </div>
        <Replies n={ask.replies} onClick={onAsk} />
        <AskButton onClick={onAsk} open={ask.open} />
        {change ? <ChangeChip status={change} className="mt-px" /> : f && <FollowedChip f={f} className="mt-px" />}
      </div>
      <div className="pl-5"><Meta d={d} onConversation={onConversation} /></div>
    </div>
  )
  return (
    <div ref={self} className="group/ask flex flex-col gap-2 px-4 py-3 outline-none focus-visible:bg-hover data-[focused=true]:bg-hover" data-entity={d.id} data-testid="decision"
      data-followed={f?.state} data-change={change ?? undefined} data-look={look?.why} {...askRow(d.id)} {...places.row}>
      {look && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={look.why === 'unasked' ? 'neutral' : look.why === 'not_followed' ? 'failed' : 'needs'} data-testid="decision-reason">{look.label}</Badge>
          {!look.judged && <span className="text-[11px] text-muted" data-testid="decision-not-judged">Not judged yet</span>}
        </div>
      )}
      <div className="flex min-w-0 items-start gap-2">
        {fold}
        <div className="min-w-0 flex-1 text-[13px]">
          {outcome ? (
            <>
              <span className="text-text">{displayText(outcomeTitle(d))}</span>
              <div className="mt-1 flex">
                <Badge tone={outcome.tone} data-testid="decision-chosen" data-outcome={d.chosen?.toLowerCase()}>{outcome.label}</Badge>
              </div>
            </>
          ) : (
            <>
              <span className="text-muted">{displayText(decidedTitle(d))}</span>
              <div className="mt-0.5 font-medium text-text" data-testid="decision-chosen">{sentenceStart(displayText(d.chosen))}</div>
            </>
          )}
        </div>
        <Replies n={ask.replies} onClick={onAsk} />
        {places.toggle}
        <AskButton onClick={onAsk} open={ask.open} />
        {/* Not followed is already why it is here, said once by its reason chip. */}
        {change ? <ChangeChip status={change} className="mt-px" /> : f && look?.why !== 'not_followed' && <FollowedChip f={f} className="mt-px" />}
      </div>
      {seen.changed && <p className="m-0 text-[12px] text-needs" data-testid="decision-changed">Changed since you looked</p>}
      {/* What a different answer would change, in the person's words. */}
      {look?.effect && <p className="m-0 text-[13px] text-text" data-testid="decision-effect">{displayText(look.effect)}</p>}
      {/* The reason, unless it only says the title again. */}
      <Why d={{ ...d, why: rowReason(d) }} />
      {f && says && <FollowedDetail task={d.card?.task ?? task} f={f} onBehaviour={onBehaviour} onShow={onShow} showing={showing} />}
      {places.list}
      {e.conflicts.map((c, i) => {
        const with_ = typeof c === 'string' ? null : c
        return (
          <div key={i} className="flex min-w-0 items-start gap-2 rounded-md bg-needs-soft px-2.5 py-1.5 text-[12px] text-needs" data-testid="decision-conflict">
            <TriangleAlert className="mt-px size-3.5 flex-none" aria-hidden />
            <span className="min-w-0 flex-1">{conflictLine(c)}</span>
            {with_ && onRecord && (
              <button type="button" className="flex-none cursor-pointer font-medium underline-offset-2 outline-none hover:underline focus-visible:underline"
                onClick={() => onRecord(with_)} data-testid="conflict-open">Open</button>
            )}
            {/* Settled by accepting the change, or by recording what holds now, which replaces this decision. */}
            {settle && i === 0 && !settling && (
              <button type="button" className="flex-none cursor-pointer font-medium underline-offset-2 outline-none hover:underline focus-visible:underline"
                onClick={() => setSettling(accept ? 'choose' : 'record')} data-testid="conflict-settle">Settle it</button>
            )}
            {/* Or without a new decision: both stand, or (two of this card's own) this one wins. Only where the card's
                Flow keeps that (an older one would record it as one more decision); Settle it still works there. */}
            {settle && !settling && engine.has('settleConflict') && (
              <span className="flex flex-none items-center gap-2">
                <button type="button" disabled={keeping !== null} className="cursor-pointer font-medium underline-offset-2 outline-none hover:underline focus-visible:underline disabled:cursor-default disabled:opacity-60"
                  onClick={() => void keep(typeof c === 'string' ? c : c.id, 'both')} data-testid="conflict-keep-both" data-intent="record.decision">Keep both</button>
                {(typeof c === 'string' ? !c.includes('/') : !c.card || c.card.task === d.card?.task) && (
                  <button type="button" disabled={keeping !== null} className="cursor-pointer font-medium underline-offset-2 outline-none hover:underline focus-visible:underline disabled:cursor-default disabled:opacity-60"
                    onClick={() => void keep(typeof c === 'string' ? c : c.id, 'wins')} data-testid="conflict-wins" data-intent="record.decision">This one wins</button>
                )}
              </span>
            )}
          </div>
        )
      })}
      {keeping && <p className="m-0 text-[12px] text-muted" role="status" data-testid="conflict-keeping">Settling it…</p>}
      {keepError && <p className="m-0 text-[12px] text-failed" role="alert">{keepError}</p>}
      {/* A conflict the person settled without a new decision: said once, quietly, never amber. */}
      {e.kept.map((k, i) => (
        <div key={`kept-${i}`} className="flex min-w-0 items-start gap-2 text-[12px] text-muted" data-testid="decision-kept">
          <CircleCheck className="mt-px size-3.5 flex-none text-ready" aria-hidden />
          <span className="min-w-0 flex-1">{keptLine(k, d)}</span>
        </div>
      ))}
      {/* A conflict this newer answer settled, by taking the place of one side: said once, quietly, never amber. */}
      {e.settles.map((x, i) => (
        <div key={`settles-${i}`} className="flex min-w-0 items-start gap-2 text-[12px] text-muted" data-testid="decision-settles">
          <CircleCheck className="mt-px size-3.5 flex-none text-ready" aria-hidden />
          <span className="min-w-0 flex-1">{settledLine(x)}</span>
        </div>
      ))}
      {settle && settling === 'choose' && accept && other && (
        <AcceptChange other={other} accept={accept} onRecord={() => setSettling('record')} onClose={() => setSettling(null)} onRecorded={() => settle.onRecorded?.()} />
      )}
      {settle && settling === 'record' && (
        <RecordDecision task={settle.task} from="decisions" session={settle.session} supersedes={d} startOpen
          onClose={() => setSettling(null)} onRecorded={() => settle.onRecorded?.()} />
      )}
      <div className="flex min-w-0 items-center gap-2">
        <div className="min-w-0 flex-1"><Meta d={d} onConversation={onConversation} /></div>
        {f && !says && <ShowIt f={f} onShow={onShow} showing={showing} />}
      </div>
      {look && (look.keep || look.comment || (settle && look.why !== 'conflict') || look.applies) && !settling && (
        <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="decision-look-actions">
          {look.comment && <Button size="sm" onClick={() => (seen.look(), look.comment!())} data-testid="decision-comment">Comment on it</Button>}
          {look.keep && <Button size="sm" onClick={look.keep} data-testid="decision-keep" data-intent="decision.keep">{kind === 'review' ? 'Fine as is' : 'Keep it'}</Button>}
          {kind !== 'review' && settle && look.why !== 'conflict' && <Button variant="ghost" size="sm" onClick={() => setSettling('record')} data-testid="decision-change">Change it</Button>}
          {look.applies && (
            <button type="button" onClick={() => (seen.look(), look.applies!.go())} data-testid="decision-applies"
              className="ml-auto inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-sm text-[12px] text-muted underline-offset-2 outline-none hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
              <span className="flex-none">Applies to:</span><span className="min-w-0 truncate font-medium text-text">{look.applies.label}</span><ChevronRight className="size-3 flex-none" aria-hidden />
            </button>
          )}
        </div>
      )}
      {look?.failed && (
        <p className="m-0 flex flex-wrap items-center gap-2 text-[12px] text-failed" role="alert" data-testid="decision-keep-failed">
          {look.failed.line}
          <button type="button" onClick={look.failed.retry} className="cursor-pointer font-medium underline-offset-2 outline-none hover:underline focus-visible:underline">Try again</button>
        </p>
      )}
      <About items={about} onBehaviour={onBehaviour} />
      {e.was.length > 0 && (
        <div>
          <button type="button" aria-expanded={!folded} onClick={() => setFolded((v) => !v)} data-testid="decision-was"
            className="inline-flex max-w-full cursor-pointer items-center gap-1 text-left text-[12px] text-muted outline-none hover:text-text focus-visible:text-text">
            <ChevronRight className={cn('size-3 flex-none transition-transform duration-150', !folded && 'rotate-90')} aria-hidden />
            <span className="min-w-0 truncate">{wasLine(e.was[0], d, kind)}</span>
          </button>
          {!folded && (
            <div className="mt-2 flex flex-col gap-3 border-l border-border pl-4" data-testid="decision-history">
              {e.was.map((old) => (
                <div key={old.id} className="flex flex-col gap-1">
                  <div className="text-[13px] text-muted line-through decoration-faint">{outcomeOf(old, kind)?.label ?? (old.chosen ? displayText(old.chosen) : 'Open')}</div>
                  {old.from?.quote ? (
                    <div className="flex gap-1.5 text-[12px] text-muted"><MessageSquareQuote className="mt-px size-3.5 flex-none" aria-hidden />“{displayText(ownQuote(old))}”</div>
                  ) : rowReason(old) ? <div className="text-[12px] text-muted">{displayText(rowReason(old))}</div> : null}
                  <Meta d={old} onConversation={onConversation} />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
